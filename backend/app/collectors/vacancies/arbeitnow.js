/**
 * SIGNAL-FIRST: Acquire and normalize optional Arbeitnow jobs and use verified employer links as
 * company-research hints.
 */

import { normalizeName, SourceError } from "../companies/wikidata.js";
import {
  contactEvidence,
  organizationEmail,
  organizationPhone,
  websiteDomain,
} from "../evidence/organization-contacts.js";
import { employerHeadcountFromVacancy } from "../evidence/headcount.js";
import { stripLegalForm } from "../websites/web-search.js";
import { matchesPlace } from "../companies/german-region.js";

import {
  descriptionSignals,
  text,
  titleSignals,
  visibleJobText,
  words,
} from "./signals.js";
import { vacancySearchExcerpts } from "./search-keywords.js";

const endpoint = "https://www.arbeitnow.com/api/job-board-api?page=1";
const allowedHosts = new Set(["www.arbeitnow.com", "arbeitnow.com"]);
const germanLocation = words(
  "germany|deutschland|berlin|hamburg|munich|münchen|frankfurt|leipzig|stuttgart|erkrath|" +
    "cologne|köln|düsseldorf|duesseldorf|dresden|hanover|hannover|nürnberg|nuremberg|" +
    "bonn|essen|bremen|karlsruhe|münster|dortmund|aachen|potsdam|freiburg|mainz|kiel|mannheim",
);
/**
 * SIGNAL-FIRST: Request a bounded page of work listings and normalize them with known employer
 * domains and source options.
 */
export async function fetchJobs(
  limit,
  fetchImpl = fetch,
  employerDomains = new Map(),
  page = 1,
  options,
) {
  let response;
  try {
    response = await fetchImpl(
      page === 1 ? endpoint : endpoint.replace("page=1", `page=${page}`),
      {
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      },
    );
  } catch (error) {
    throw new SourceError(`Arbeitnow connection failed (${error.name}).`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new SourceError(`Arbeitnow returned HTTP ${response.status}.`);
  }
  try {
    return normalizeJobs(
      await response.json(),
      limit,
      employerDomains,
      options,
    );
  } catch {
    throw new SourceError("Arbeitnow returned an invalid job response.");
  }
}

function brandMatchesDomain(employer, domain) {
  const parts =
    normalizeName(employer)
      .replace(/\s+(?:gmbh|ag|ug|kg|ltd|se)\b.*$/, "")
      .match(/[a-z0-9]+/g) ?? [];
  if (!domain || !parts.length) return false;
  const brand = domain.split(".")[0].replace(/-/g, "");
  return brand.length >= 4 && (brand === parts.join("") || brand === parts[0]);
}

/**
 * DATA ENRICHMENT: Look for a credible official website linked by the provider for the named
 * employer.
 */
export async function fetchEmployerWebsite(profile, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(profile.source_url, {
      signal: AbortSignal.timeout(5500),
      redirect: "error",
    });
    if (
      !response.ok ||
      !/^text\/html\b/i.test(response.headers.get("content-type") ?? "")
    ) {
      await response.body?.cancel();
      return null;
    }
    const html = (await response.text()).slice(0, 400_000);
    const sites = new Map();
    for (const [, href, label] of html.matchAll(
      /<a\b[^>]*\shref=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    )) {
      const domain = websiteDomain(href);
      const labelDomain = websiteDomain(
        `https://${label
          .replace(/<[^>]*>/g, "")
          .replace(/[↗\s]+$/gu, "")
          .trim()}`,
      );
      if (
        domain &&
        labelDomain === domain &&
        brandMatchesDomain(profile.name, domain)
      )
        sites.set(domain, href);
    }
    return sites.size === 1 ? sites.values().next().value : null;
  } catch {
    return null;
  }
}

/**
 * BUYING SIGNALS: Extract short public task, size and contact evidence from the posting without
 * treating the whole description as a verified company fact.
 */
function jobProfileDetails(
  description,
  linkedDomain,
  employer,
  titleTags,
  sourceUrl,
  publishedAt,
  includeEmail,
) {
  if (typeof description !== "string")
    return { company_website: null, contact_evidence: [], signal_context: {} };
  const html = description
    .slice(0, 50_000)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const anchors = [
    ...html.matchAll(
      /<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi,
    ),
  ];
  const plain = visibleJobText(html);
  const websites = new Map();
  const explicitWebsite =
    /^(?:company website|official website|unternehmenswebsite|offizielle website|firmenwebsite)$/i;
  for (const [, double, single, label] of anchors) {
    const href = double ?? single;
    const domain = websiteDomain(href);
    const labelText = label.replace(/<[^>]*>/g, "").trim();
    const matchingBrand =
      brandMatchesDomain(employer, domain) &&
      (normalizeName(labelText) === normalizeName(employer) ||
        websiteDomain(`https://${labelText}`) === domain ||
        /^(?:our (?:company|website)|(?:unsere? )?website|unternehmen|about us|learn more|mehr erfahren)$/i.test(
          labelText,
        ));
    if (!explicitWebsite.test(labelText) && !matchingBrand) continue;
    if (domain && (!linkedDomain || linkedDomain === domain))
      websites.set(domain, href);
  }
  const company_website =
    websites.size === 1 ? websites.values().next().value : null;
  const domains = new Set(
    [linkedDomain, websiteDomain(company_website ?? "")].filter(Boolean),
  );
  const mailLinks = includeEmail
    ? anchors
        .map(([, double, single]) => double ?? single)
        .filter((url) => /^mailto:/i.test(url))
    : [];
  const mailText = includeEmail
    ? (plain.match(/[\p{L}\p{N}_.+'-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu) ?? [])
    : [];
  const businessLabel =
    /^(?:telefonzentrale|zentrale|unternehmenszentrale|switchboard|head office)$/i;
  const phoneLinks = anchors
    .filter(
      ([, double, single, label]) =>
        /^tel:/i.test(double ?? single) && businessLabel.test(label.trim()),
    )
    .map(([, double, single]) => double ?? single);
  const phoneText = [
    ...plain.matchAll(
      /\b(?:telefonzentrale|zentrale|unternehmenszentrale|switchboard|head office)\s*:\s*([+0][\d .()/\-]*\d)(?![\d\w])/gi,
    ),
  ].map(([, phone]) => phone);
  const size = employerHeadcountFromVacancy(
    plain,
    stripLegalForm(employer),
    sourceUrl,
    publishedAt,
  );
  return {
    company_website,
    signal_context: descriptionSignals(html, titleTags),
    ...size,
    contact_evidence: contactEvidence(
      [...mailLinks, ...mailText].map((email) =>
        organizationEmail(email, domains),
      ),
      [...phoneLinks, ...phoneText].map(organizationPhone),
    ),
  };
}

/**
 * SOURCE VALIDATION: Read provider rows, preserve attribution and scope German candidates.
 * Extract signal context and allowed contacts when available.
 */
export function normalizeJobs(
  payload,
  limit,
  employerDomains = new Map(),
  { includeEmail = true, verifiedGermanRegion } = {},
) {
  if (!Array.isArray(payload?.data)) throw new TypeError("Missing job list");
  const jobs = new Map();
  for (const row of payload.data) {
    const title = text(row, "title", 250);
    const employer = text(row, "company_name", 160);
    const location = text(row, "location", 160);
    if (
      !title ||
      !employer ||
      (!germanLocation.test(location) &&
        !(verifiedGermanRegion && matchesPlace(location, verifiedGermanRegion)))
    )
      continue;
    const url = URL.parse(text(row, "url", 600));
    if (
      !url ||
      url.protocol !== "https:" ||
      !allowedHosts.has(url.host) ||
      url.username ||
      url.password
    )
      continue;
    const match =
      /^\/jobs\/companies\/([a-zA-Z0-9-]+)\/([a-zA-Z0-9-]+)\/?$/.exec(
        url.pathname,
      );
    if (!match) continue;

    const [, employerId, jobSlug] = match;
    const jobId = `${employerId}/${jobSlug}`;
    if (jobs.has(jobId)) continue;
    const timestamp = row.created_at;
    const publishedAt =
      Number.isSafeInteger(timestamp) &&
      timestamp > 0 &&
      timestamp < 4_102_444_800
        ? new Date(timestamp * 1000).toISOString().replace(".000Z", "+00:00")
        : null;
    const signals = titleSignals(title);
    const sourceUrl = `https://www.arbeitnow.com/jobs/companies/${jobId}`;
    const details = jobProfileDetails(
      row.description,
      employerDomains.get(employerId),
      employer,
      signals,
      sourceUrl,
      publishedAt,
      includeEmail,
    );
    jobs.set(jobId, {
      external_id: jobId,
      employer_id: employerId,
      employer,
      title,
      location,
      source_url: sourceUrl,
      search_excerpts: vacancySearchExcerpts(row.description),
      published_at: publishedAt,
      signals: [...signals, ...Object.keys(details.signal_context)],
      ...details,
    });
  }
  return [...jobs.values()]
    .sort(
      (a, b) =>
        Number(Boolean(b.signals.length)) - Number(Boolean(a.signals.length)) ||
        (b.published_at ?? "").localeCompare(a.published_at ?? ""),
    )
    .slice(0, limit);
}
