/**
 * SIGNAL-FIRST: Read the supported attributed vacancy APIs and normalize them into evidence for
 * German employer research.
 */

import {
  descriptionSignals,
  text,
  titleSignals,
  visibleJobText,
} from "./signals.js";
import { activeJobEvidence } from "./job-evidence.js";
import { placeKey } from "../companies/german-region.js";
import { vacancySearchExcerpts } from "./search-keywords.js";
import { employerHeadcountFromVacancy } from "../evidence/headcount.js";
import { stripLegalForm } from "../websites/web-search.js";

const german = /(?:^|[^\p{L}])(?:germany|deutschland)(?:$|[^\p{L}])/iu;
const jobicyCache = new WeakMap();
const remotiveCache = new WeakMap();
/**
 * CACHE: Keep the provider's city catalogue reusable across regional requests.
 */
const cityCatalogCache = new WeakMap();
const studentJobsEndpoint = "https://www.workingstudentjobs.de/api/v1/jobs";
const studentJobsRef = "ai-training-lead-intelligence";
/**
 * KEYWORD MATCHING: Use a bounded set of relevant roles and business topics when the user has not
 * supplied search terms.
 */
const defaultTerms = [
  "Prozessmanagement",
  "Digitalisierung von Geschäftsprozessen",
  "ERP",
  "Personalentwicklung",
  "Operations",
  "Process Improvement",
];
const studentCities = new Map([
  ["berlin", "berlin"],
  ["hamburg", "hamburg"],
  ["münchen", "munich"],
  ["munich", "munich"],
  ["frankfurt", "frankfurt"],
  ["stuttgart", "stuttgart"],
  ["köln", "cologne"],
  ["cologne", "cologne"],
  ["düsseldorf", "duesseldorf"],
  ["bonn", "bonn"],
  ["dortmund", "dortmund"],
  ["leipzig", "leipzig"],
]);

function providerUrl(value, domain, path) {
  const url = URL.parse(value ?? "");
  if (
    url?.protocol !== "https:" ||
    ![domain, `www.${domain}`].includes(url.host) ||
    url.username ||
    url.password ||
    !path.test(url.pathname)
  )
    return null;
  return url.origin + url.pathname;
}

function date(value) {
  const timestamp =
    typeof value === "number" ? value * 1000 : Date.parse(value ?? "");
  return Number.isFinite(timestamp) &&
    timestamp > 0 &&
    timestamp < 4_102_444_800_000
    ? new Date(timestamp).toISOString()
    : null;
}

/**
 * SOURCE VALIDATION: Build comparable job observations while preserving provider attribution and
 * available timing evidence.
 */
function posting({
  id,
  employerId,
  employer,
  title,
  sourceUrl,
  employerUrl,
  location,
  published,
  expires,
  websiteHint,
  description,
  activeSource,
  firstSeen,
  benefits,
  skills,
}) {
  if (!id || !employerId || !employer || !title || !sourceUrl) return null;
  const expiresAt = date(expires);
  if (expiresAt && expiresAt <= new Date().toISOString()) return null;
  const titleTags = titleSignals(title);
  const signal_context = descriptionSignals(description, titleTags, benefits);
  const activity = activeSource ? activeJobEvidence(activeSource) : {};
  const publishedAt = date(published);
  const size =
    typeof description === "string"
      ? employerHeadcountFromVacancy(
          visibleJobText(description),
          stripLegalForm(employer),
          sourceUrl,
          publishedAt,
          activity.active_verified_at,
        )
      : {};
  return {
    external_id: id,
    employer_id: employerId,
    employer,
    title,
    location,
    source_url: sourceUrl,
    employer_url: employerUrl || sourceUrl,
    published_at: publishedAt,
    expires_at: expiresAt,
    signals: [...new Set([...titleTags, ...Object.keys(signal_context)])],
    signal_context,
    search_excerpts: [
      ...vacancySearchExcerpts(description),
      ...(Array.isArray(skills)
        ? skills
            .filter((skill) => typeof skill === "string" && skill.length <= 80)
            .slice(0, 20)
        : []),
    ],
    ...(websiteHint && { website_hint: websiteHint }),
    ...size,
    ...activity,
    ...(firstSeen && { first_seen_at: date(firstSeen) }),
  };
}

function nomadoPosting(row) {
  if (row?.status !== "active" || row.location?.countryCode !== "DE")
    return null;
  const url =
    providerUrl(
      row.canonicalUrl,
      "nomado24.de",
      /^\/[a-z]{2}\/remote-jobs\/job\/[^/]+\/?$/,
    ) ||
    providerUrl(
      row.canonicalUrl,
      "nomado24.com",
      /^\/[a-z]{2}\/remote-jobs\/job\/[^/]+\/?$/,
    );
  const employerUrl = ["nomado24.de", "nomado24.com"]
    .map((host) =>
      providerUrl(
        row.company?.canonicalUrl,
        host,
        /^\/[a-z]{2}\/[^/]+\/[^/]+\/?$/,
      ),
    )
    .find(Boolean);
  return posting({
    id: row.id && `nomado24:${row.id}`,
    employerId: row.company?.id,
    employer: text(row.company ?? {}, "name", 160),
    title: text(row, "title", 250),
    sourceUrl: url,
    employerUrl,
    location:
      text(row.location, "raw", 160) ||
      text(row.location, "city", 160) ||
      "Deutschland",
    published: row.publishedAt,
    expires: row.expiresAt,
    skills: row.skills,
    activeSource: "nomado24",
  });
}

function himalayasPosting(row) {
  if (
    !Array.isArray(row?.locationRestrictions) ||
    row.locationRestrictions.length !== 1 ||
    !/^(?:Germany|Deutschland|DE)$/i.test(row.locationRestrictions[0]) ||
    !date(row.expiryDate)
  )
    return null;
  const url = providerUrl(
    row.guid,
    "himalayas.app",
    /^\/companies\/[\w-]+\/jobs\/[\w-]+\/?$/,
  );
  const employerId = /^[\w-]+$/.test(row.companySlug ?? "")
    ? row.companySlug
    : null;
  return posting({
    id: url && `himalayas:${new URL(url).pathname}`,
    employerId,
    employer: text(row, "companyName", 160),
    title: text(row, "title", 250),
    sourceUrl: url,
    employerUrl: employerId && `https://himalayas.app/companies/${employerId}`,
    location: "Remote · Deutschland",
    // BUYING SIGNALS: Himalayas pubDate is an update timestamp and cannot establish original publication.
    expires: row.expiryDate,
    description: row.description,
    activeSource: "himalayas",
  });
}

function jobicyPosting(row) {
  if (!row || !german.test(row.jobGeo) || !date(row.expiryDate)) return null;
  return posting({
    id: Number.isSafeInteger(row.id) && `jobicy:${row.id}`,
    employerId: row.companySlug,
    employer: text(row, "companyName", 160),
    title: text(row, "jobTitle", 250),
    sourceUrl: providerUrl(row.url, "jobicy.com", /^\/jobs\/[^/]+\/?$/),
    location: text(row, "jobGeo", 160),
    published: row.pubDate,
    expires: row.expiryDate,
  });
}

function studentJobsUrl(value, path) {
  const url = providerUrl(value, "workingstudentjobs.de", path);
  return url && `${url}?ref=${studentJobsRef}`;
}

function studentJobsPosting(row) {
  if (row?.location?.country_code !== "DE") return null;
  const company = row.company ?? {};
  const website = text(company, "website_domain", 253);
  return posting({
    id: /^[a-f0-9-]{36}$/i.test(row.id ?? "") && `workingstudentjobs:${row.id}`,
    employerId: /^[\w-]+$/.test(company.slug ?? "") && company.slug,
    employer: text(company, "name", 160),
    title: text(row, "title", 250),
    sourceUrl: studentJobsUrl(row.url, /^\/jobs\/[\w-]+\/?$/),
    employerUrl: studentJobsUrl(company.url, /^\/jobs\/at\/[\w-]+\/?$/),
    location: text(row.location, "city", 160) || "Deutschland",
    published:
      date(row.posted_at) === date(row.first_seen_at) ? null : row.posted_at,
    expires: row.expires_at,
    activeSource: "workingstudentjobs",
    firstSeen: row.first_seen_at,
    benefits: row.details?.benefits,
    skills: row.skills,
    websiteHint:
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(website) && `https://${website}/`,
  });
}

function remotivePosting(row) {
  if (!row || !german.test(row.candidate_required_location)) return null;
  const employer = text(row, "company_name", 160);
  const location = text(row, "candidate_required_location", 160);
  return posting({
    id: Number.isSafeInteger(row.id) && `remotive:${row.id}`,
    employerId: employer.normalize("NFKC").toLowerCase(),
    employer,
    title: text(row, "title", 250),
    sourceUrl: providerUrl(
      row.url,
      "remotive.com",
      /^\/remote-jobs\/[\w-]+\/[\w-]+\/?$/,
    ),
    location,
    published: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(
      row.publication_date ?? "",
    )
      ? `${row.publication_date}Z`
      : row.publication_date,
  });
}

async function getJobPage(fetchImpl, url) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(8_000),
    redirect: "error",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * REGIONAL SEARCH: Resolve a requested municipality against the WorkingStudentJobs city
 * catalogue.
 */
async function studentCity(region, fetchImpl) {
  const place = placeKey(region);
  if (!place) return undefined;
  const known =
    studentCities.get(region.trim().toLowerCase()) ?? studentCities.get(place);
  if (known) return known;
  let catalog = cityCatalogCache.get(fetchImpl);
  if (!catalog || catalog.until <= Date.now()) {
    const url = new URL("https://www.workingstudentjobs.de/api/v1/cities");
    url.searchParams.set("ref", studentJobsRef);
    catalog = {
      until: Date.now() + 3_600_000,
      rows: getJobPage(fetchImpl, url)
        .then(({ data }) => (Array.isArray(data) ? data : []))
        .catch(() => {
          cityCatalogCache.delete(fetchImpl);
          return [];
        }),
    };
    cityCatalogCache.set(fetchImpl, catalog);
  }
  const matches = (await catalog.rows).filter(
    ({ name, slug }) =>
      typeof name === "string" &&
      /^[a-z0-9-]+$/u.test(slug ?? "") &&
      (placeKey(name) === place || placeKey(slug) === place),
  );
  return matches.length === 1 ? matches[0].slug : undefined;
}

/**
 * ERROR HANDLING: Read and normalize a provider page. Bound pagination and pass successful rows
 * onward if a continuation fails.
 */
async function getRows(
  fetchImpl,
  endpoint,
  query,
  list,
  normalize,
  followNext = false,
) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(query);
  const first = await getJobPage(fetchImpl, url);
  const rows = first?.[list];
  if (!Array.isArray(rows)) throw new Error("Missing job list");
  const next = followNext && URL.parse(first.links?.next ?? "");
  const sameEndpoint =
    next &&
    next.origin === url.origin &&
    next.pathname === url.pathname &&
    !next.username &&
    !next.password &&
    next.searchParams.has("cursor");
  // Follow at most one documented continuation. Preserve the first page on an outage.
  const continuation = sameEndpoint
    ? await getJobPage(fetchImpl, next).catch(() => null)
    : null;
  const extra = continuation?.[list];
  return [...rows, ...(Array.isArray(extra) ? extra : [])]
    .map(normalize)
    .filter(Boolean);
}

/**
 * SIGNAL-FIRST: Request jobs from a named provider with optional region and keyword filters.
 * Report partial provider failures and keep successful pages.
 */
export async function fetchPublicJobs(
  source,
  fetchImpl,
  terms,
  region = "",
  onPartial,
) {
  const searchTerms = terms.length ? terms : defaultTerms;
  if (source === "jobicy") {
    let cached = jobicyCache.get(fetchImpl);
    if (!cached || cached.until <= Date.now()) {
      cached = {
        until: Date.now() + 3_600_000,
        request: getRows(
          fetchImpl,
          "https://jobicy.com/api/jobs",
          { geo: "germany", count: 100 },
          "jobs",
          jobicyPosting,
        ),
      };
      jobicyCache.set(fetchImpl, cached);
    }
    return cached.request;
  }
  if (source === "remotive") {
    let cached = remotiveCache.get(fetchImpl);
    if (!cached || cached.until <= Date.now()) {
      cached = {
        until: Date.now() + 21_600_000,
        request: getRows(
          fetchImpl,
          "https://remotive.com/api/remote-jobs",
          {},
          "jobs",
          remotivePosting,
        ),
      };
      remotiveCache.set(fetchImpl, cached);
    }
    return cached.request;
  }
  let queries;
  if (source === "workingstudentjobs") {
    const city = await studentCity(region, fetchImpl);
    const sectors = [
      "operations,logistics,finance,hr",
      "engineering,healthcare,gastronomy-hospitality,marketing,sales",
    ];
    if (terms.length) sectors.push("tech,research");
    queries = sectors.map((field) =>
      getRows(
        fetchImpl,
        studentJobsEndpoint,
        {
          field,
          limit: city ? 100 : 225,
          ref: studentJobsRef,
          ...(city ? { city } : {}),
        },
        "data",
        studentJobsPosting,
        true,
      ),
    );
  } else if (source === "nomado24") {
    queries = [
      getRows(
        fetchImpl,
        "https://api.nomado24.de/api/public/v2/jobs",
        {
          country: "DE",
          work_arrangement: "hybrid",
          limit: 50,
          q: region || searchTerms[0],
        },
        "data",
        nomadoPosting,
      ),
      ...searchTerms.map((q) =>
        getRows(
          fetchImpl,
          "https://api.nomado24.de/api/public/v2/jobs",
          { country: "DE", limit: 40, q },
          "data",
          nomadoPosting,
        ),
      ),
    ];
  } else {
    queries = searchTerms.map((q) =>
      getRows(
        fetchImpl,
        "https://himalayas.app/jobs/api/search",
        { country: "DE", exclude_worldwide: "true", q },
        "jobs",
        himalayasPosting,
      ),
    );
  }
  const results = await Promise.allSettled(queries);
  if (results.every(({ status }) => status === "rejected"))
    throw results[0].reason;
  if (results.some(({ status }) => status === "rejected")) onPartial?.();
  return [
    ...new Map(
      results
        .flatMap(({ value = [] }) => value)
        .map((job) => [job.external_id, job]),
    ).values(),
  ];
}
