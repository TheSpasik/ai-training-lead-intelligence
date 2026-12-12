/**
 * COMPANY-FIRST: Query and normalize Wikidata company records while retaining source identifiers,
 * dates and structured evidence.
 */

import { setTimeout as delay } from "node:timers/promises";
import {
  contactEvidence,
  organizationEmail,
  organizationPhone,
  websiteDomain,
} from "../evidence/organization-contacts.js";

const qidPattern = /^Q[1-9][0-9]*$/;
const entityPrefix = "http://www.wikidata.org/entity/";

/**
 * COMPANY-FIRST: Carry a safe provider failure category and transport details for retries and run
 * diagnostics.
 */
export class SourceError extends Error {
  constructor(message, diagnostic) {
    super(message);
    this.diagnostic = diagnostic;
  }
}

/**
 * COMPANY-FIRST: Recognize Wikidata entity identifiers before they are inserted into a query or
 * used for manual linking.
 */
export function isQid(value) {
  return typeof value === "string" && qidPattern.test(value);
}

/**
 * IDENTITY MATCHING: Normalize company name text for stored search and matching keys.
 */
export function normalizeName(name) {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .trim()
    .replace(/\s+/gu, " ");
}

/**
 * IDENTITY MATCHING: Identify a name containing a recognized legal form for stricter
 * company-resolution checks.
 */
export function hasLegalName(name) {
  return /\b(?:g?gmbh|ag|ug|kg|se|e\.?\s*k\.?|(?:mit )beschränkter haftung)(?:\s+\(haftungsbeschränkt\))?$/iu.test(
    name,
  );
}

/**
 * REGIONAL SEARCH: Generate the SPARQL query from validated bounds, identity, seat and optional
 * industry or headcount criteria.
 */
function companyQuery(selection, limit, includeEmail, industryIds, compact) {
  const companyType = industryIds
    ? `VALUES ?type { wd:Q4830453 wd:Q783794 wd:Q460178 wd:Q897103 }
          ?company wdt:P31 ?type ; wdt:P17 wd:Q183 .`
    : "?company wdt:P31 wd:Q4830453 ; wdt:P17 wd:Q183 .";
  return `
    SELECT ?company ?companyLabel ?website ?industryLabel ?employees ?employeeDate ?datePrecision
           ?employeeRank ?companyEmail ?companyPhone ?germanSeat ?seatLabel ?parent ?dissolved WHERE {
      {
        SELECT DISTINCT ?company WHERE {
          ${companyType}
          ${selection}
        }
        ORDER BY STR(?company)
        LIMIT ${limit}
      }
      OPTIONAL { ?company wdt:P856 ?website . }
      OPTIONAL { ?company wdt:P452 ?industry . }
      ${includeEmail ? "OPTIONAL { ?company wdt:P968 ?companyEmail . }" : ""}
      ${compact ? "" : "OPTIONAL { ?company wdt:P1329 ?companyPhone . }"}
      OPTIONAL {
        ?company wdt:P159 ?seat .
        ?seat wdt:P17 wd:Q183 .
        BIND(true AS ?germanSeat)
      }
      OPTIONAL { ?company wdt:P749 ?parent . }
      OPTIONAL { ?company wdt:P576 ?dissolved . FILTER(?dissolved <= NOW()) }
      OPTIONAL {
        ?company p:P1128 ?statement .
        ?statement ps:P1128 ?employees ; wikibase:rank ?employeeRank .
        FILTER(?employeeRank != wikibase:DeprecatedRank)
        OPTIONAL {
          ?statement pqv:P585 ?dateValue .
          ?dateValue wikibase:timeValue ?employeeDate ; wikibase:timePrecision ?datePrecision .
        }
      }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "de,en" . }
    }
  `;
}

/**
 * COMPANY-FIRST: Request a bounded set of company records from the configured endpoint and return
 * normalized profiles. Transport failures include retry diagnostics.
 */
export async function fetchWikidata(
  config,
  {
    limit,
    after = null,
    qids = null,
    names = null,
    requireWebsite = false,
    requireGermanSeat = false,
    headquarters = null,
    state = false,
    employeeRange = null,
    employeeSince = null,
    industryIds,
    includeEmail = true,
    compact = false,
    attempts = 2,
    onAttempt,
  },
  fetchImpl = fetch,
) {
  let selection = "";
  if (qids) {
    if (!qids.length) return [];
    if (!qids.every(isQid))
      throw new SourceError("Stored Wikidata IDs are invalid.");
    selection = `VALUES ?company { ${qids.map((qid) => `wd:${qid}`).join(" ")} }`;
    limit = qids.length;
  } else if (names) {
    const terms = [...new Set(names)]
      .slice(0, 24)
      .flatMap((name) =>
        ["de", "en"].map((language) => `${JSON.stringify(name)}@${language}`),
      );
    if (!terms.length) return [];
    selection = `VALUES ?matchedLabel { ${terms.join(" ")} }
      { ?company rdfs:label ?matchedLabel . } UNION { ?company skos:altLabel ?matchedLabel . }`;
  } else if (after) {
    if (!isQid(after))
      throw new SourceError("Stored Wikidata cursor is invalid.");
    selection = `FILTER(STR(?company) > "${entityPrefix}${after}")`;
  }
  if (requireWebsite) selection += " ?company wdt:P856 ?officialSite .";
  if (industryIds?.length) {
    if (industryIds.length > 12 || !industryIds.every(isQid))
      throw new SourceError("Invalid industry identifiers.");
    selection += ` VALUES ?sector { ${industryIds.map((id) => `wd:${id}`).join(" ")} }
      ?company wdt:P452 ?sector .
      FILTER NOT EXISTS { ?company wdt:P749 ?owner . }
      FILTER NOT EXISTS { ?company wdt:P576 ?ended . FILTER(?ended <= NOW()) }`;
  }
  if (requireGermanSeat)
    selection +=
      " ?company wdt:P159 ?germanHeadquarters . ?germanHeadquarters wdt:P17 wd:Q183 .";
  if (headquarters && isQid(headquarters)) {
    const regionPath = state ? "(wdt:P131?/wdt:P131?/wdt:P131?)" : "wdt:P131?";
    selection += ` ?company wdt:P159 ?regionalHeadquarters . ?regionalHeadquarters ${regionPath} wd:${headquarters} .`;
  }
  if (
    employeeRange?.length === 2 &&
    employeeRange.every(Number.isSafeInteger)
  ) {
    const [min, max] = employeeRange;
    const dated =
      typeof employeeSince === "string" && /^\d{4}-01-01$/u.test(employeeSince);
    selection += dated
      ? ` ?company p:P1128 ?sizeStatement .
          ?sizeStatement ps:P1128 ?size ; pq:P585 ?sizeDate ; wikibase:rank ?sizeRank .
          FILTER(?sizeRank != wikibase:DeprecatedRank && ?sizeDate >= "${employeeSince}T00:00:00Z"^^xsd:dateTime)`
      : " ?company wdt:P1128 ?size .";
    selection += ` FILTER(?size >= ${min} && ?size <= ${max})`;
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new SourceError("Wikidata limit must be between 1 and 50.");

  let url;
  try {
    url = new URL(config.wikidataEndpoint);
  } catch {
    throw new SourceError("Check the configured Wikidata endpoint.");
  }
  url.searchParams.set(
    "query",
    companyQuery(selection, limit, includeEmail, industryIds?.length, compact),
  );
  url.searchParams.set("timeout", "12s");
  const response = await requestWikidata(
    url,
    config.wikidataUserAgent,
    fetchImpl,
    attempts,
    onAttempt,
  );
  try {
    return normalizeWikidata(await response.json());
  } catch {
    throw new SourceError("Wikidata returned an invalid SPARQL result.", {
      category: "invalid_response",
      http_status: response.status,
    });
  }
}

/**
 * ERROR HANDLING: Handle the transport response and preserve details needed by callers to decide
 * retries or cooldown.
 */
async function requestWikidata(url, userAgent, fetchImpl, attempts, onAttempt) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          Accept: "application/sparql-results+json",
          "User-Agent": userAgent,
        },
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
    } catch (error) {
      const category =
        ["TimeoutError", "AbortError"].includes(error.name) ||
        /TIM(?:EOUT|EDOUT)/u.test(error.cause?.code ?? "")
          ? "timeout"
          : "network";
      onAttempt?.({ category });
      if (attempt + 1 < attempts) {
        await delay(1000);
        continue;
      }
      throw new SourceError(
        `Wikidata connection failed (${category === "timeout" ? "TimeoutError" : "network"}).`,
        { category },
      );
    }
    if (response.ok) {
      onAttempt?.({ http_status: response.status });
      return response;
    }
    const retryAfter = response.headers.get("Retry-After");
    const milliseconds =
      retryAfter === null
        ? 1000
        : Math.max(
            1000,
            /^\d+$/.test(retryAfter)
              ? Number(retryAfter) * 1000
              : Date.parse(retryAfter) - Date.now(),
          );
    await response.body?.cancel();
    const diagnostic = {
      http_status: response.status,
      category:
        response.status === 429
          ? "rate_limit"
          : response.status === 504
            ? "timeout"
            : "http",
      ...(retryAfter &&
        Number.isFinite(milliseconds) && { retry_after_ms: milliseconds }),
    };
    onAttempt?.(diagnostic);
    if (
      attempt + 1 < attempts &&
      [429, 500, 502, 503, 504].includes(response.status) &&
      milliseconds <= 5000
    ) {
      await delay(milliseconds);
      continue;
    }
    throw new SourceError(
      `Wikidata returned HTTP ${response.status}.${retryAfter ? " Please wait before retrying." : ""}`,
      diagnostic,
    );
  }
}

function value(row, key) {
  const term = row[key]?.value ?? "";
  if (typeof term !== "string")
    throw new TypeError(`Invalid SPARQL field ${key}`);
  return term.trim();
}

/**
 * SOURCE VALIDATION: Group SPARQL bindings by entity and emit a single evidence-bearing profile
 * for each QID.
 */
export function normalizeWikidata(payload) {
  const rows = payload?.results?.bindings;
  if (!Array.isArray(rows)) throw new TypeError("Missing SPARQL bindings");
  const companies = new Map();
  for (const row of rows) {
    const qid = /^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9][0-9]*)$/.exec(
      value(row, "company"),
    )?.[1];
    if (!qid) throw new TypeError("Invalid Wikidata entity URI");
    if (!companies.has(qid)) companies.set(qid, []);
    companies.get(qid).push(row);
  }
  return [...companies.keys()]
    .sort()
    .map((qid) => normalizeCompany(qid, companies.get(qid)));
}

function observationDate(raw, precision) {
  const day = raw.slice(0, 10);
  const widths = { 9: 4, 10: 7, 11: 10, "": 10 };
  const width = widths[precision];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !width) return null;
  const millis = Date.parse(day);
  if (
    !Number.isFinite(millis) ||
    new Date(millis).toISOString().slice(0, 10) !== day
  )
    return null;
  return day.slice(0, width);
}

function normalizeCompany(qid, rows) {
  const names = new Set();
  const websites = new Map();
  const industries = new Set();
  const employment = new Map();
  const observedCounts = new Map();
  const parents = new Set(
    rows.map((row) => value(row, "parent")).filter(Boolean),
  );
  const dissolved = rows
    .map((row) => value(row, "dissolved"))
    .filter(Boolean)
    .sort()
    .at(-1);
  const hasGermanSeat = rows.some((row) => value(row, "germanSeat") === "true");
  const cities = [
    ...new Set(
      rows
        .map((row) => value(row, "seatLabel"))
        .filter((label) => label && !isQid(label)),
    ),
  ];
  for (const row of rows) {
    const label = value(row, "companyLabel");
    if (label && label !== qid) names.add(label);
    const website = value(row, "website");
    const domain = websiteDomain(website);
    if (domain) websites.set(website, domain);
    const industry = value(row, "industryLabel");
    if (industry) industries.add(industry);

    const rawCount = value(row, "employees");
    const count = Number(rawCount);
    if (!/^\+?\d+(?:\.0+)?$/.test(rawCount) || !Number.isSafeInteger(count))
      continue;
    const date = observationDate(
      value(row, "employeeDate"),
      value(row, "datePrecision"),
    );
    const preferred = value(row, "employeeRank").endsWith("#PreferredRank");
    const rank = `${date ?? ""}|${Number(preferred)}`;
    if (!employment.has(rank))
      employment.set(rank, { date, counts: new Set() });
    employment.get(rank).counts.add(count);
    observedCounts.set(`${date}|${count}`, {
      field: "employee_count",
      value: count,
      observed_on: date,
    });
  }
  const name = [...names].sort()[0] ?? qid;
  const urls = [...websites.keys()].sort();
  const website =
    urls.find((url) => url.startsWith("https://")) ?? urls[0] ?? null;
  const domains = new Set(websites.values());
  const contacts = contactEvidence(
    rows.map((row) => organizationEmail(value(row, "companyEmail"), domains)),
    rows.map((row) => organizationPhone(value(row, "companyPhone"))),
  );
  // HEADCOUNT: Sort staffing observations by date before claim rank so undated quantities cannot displace dated evidence.
  const best = [...employment.values()]
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    .at(-1);
  const preferred = best && (employment.get(`${best.date ?? ""}|1`) ?? best);
  const datedCount = preferred?.counts.size === 1;
  return {
    external_id: qid,
    source_url: `https://www.wikidata.org/wiki/${qid}`,
    name,
    normalized_name: normalizeName(name),
    country_code: "DE",
    website,
    domain: websites.get(website) ?? null,
    industries: [...industries].sort(),
    employee_count: datedCount ? [...preferred.counts][0] : null,
    employee_count_as_of: datedCount ? preferred.date : null,
    evidence: [
      { field: "country_code", value: "DE" },
      ...(hasGermanSeat ? [{ field: "seat_country", value: "DE" }] : []),
      ...(cities.length === 1 ? [{ field: "city", value: cities[0] }] : []),
      ...[...parents].map((value) => ({ field: "parent_company", value })),
      ...(dissolved
        ? [
            {
              field: "closed",
              value: "Aufgelöst",
              observed_on: dissolved.slice(0, 10),
            },
          ]
        : []),
      ...[...names].sort().map((value) => ({ field: "name", value })),
      ...urls.map((value) => ({ field: "website", value })),
      ...[...industries].sort().map((value) => ({ field: "industry", value })),
      ...contacts,
      ...[...observedCounts.values()].sort(
        (a, b) =>
          (a.observed_on ?? "").localeCompare(b.observed_on ?? "") ||
          a.value - b.value,
      ),
    ],
  };
}
