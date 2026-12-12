/**
 * DISCOVERY: Rank the research backlog, allocate slots between acquisition paths and preview call
 * qualification before persistence.
 */

import {
  industryCategory,
  industryFact,
  businessText,
} from "../../collectors/evidence/industry.js";
import {
  hasNewerExactHeadcount,
  headcountChoices,
  liveCompanyHeadcount,
} from "../../collectors/evidence/headcount.js";
import { publicWebsiteUrl } from "../../collectors/websites/public-website.js";
import { hasLegalName } from "../../collectors/companies/wikidata.js";
import { websitePageData } from "../../collectors/websites/website-contacts.js";
import {
  assessCall,
  exclusionReasons,
  jobSignal,
} from "../qualification/call-list.js";
import { scoreCompany } from "../qualification/scoring.js";
import { excludedIndustries, scoring } from "../../config/lead-rules.js";

/**
 * DISCOVERY: Collect jobs from the candidate and linked source employers for one evaluation.
 */
export const entryJobs = (entry) => [
  ...(entry.jobs ?? []),
  ...(entry.additionalEmployers ?? []).flatMap((item) => item.jobs),
];

/**
 * COMPANY-FIRST: Interleave company-first and signal-first candidates within the budget. Backfill
 * unused capacity from the other cohort.
 */
export function allocateResearch(companies, signals, limit, percent) {
  // Split the research budget between company-first and signal-first candidates and backfill unused slots.
  const n = Math.min(
    companies.length,
    Math.max(Math.ceil((limit * percent) / 100), limit - signals.length),
  );
  const m = Math.min(signals.length, limit - n);
  const batch = [];
  // Interleave to test both paths even when a run ends early at the ready target.
  for (let i = 0, c = 0, s = 0; i < n + m; i++) {
    if (c < n && (s === m || (c + 1) * (n + m) <= (i + 1) * n)) {
      batch.push({ ...companies[c++], researchPath: "company" });
    } else {
      batch.push({ ...signals[s++], researchPath: "signal" });
    }
  }
  return batch;
}

function jobHeadcount(entry, jobs) {
  const counts = headcountChoices(
    jobs
      .flatMap((job) => job.headcounts ?? [])
      .filter(({ approximate }) => !approximate),
  );
  return counts.length === 1 && entry.profile.employee_count == null
    ? counts[0]
    : null;
}

function assess(entry, jobs, count) {
  return scoreCompany({
    ...entry.profile,
    ...(count
      ? {
          employee_count: count.count,
          employee_count_as_of: count.observed_on,
          employee_count_source_url: count.source_url,
        }
      : {}),
    jobs,
    sources: [],
  });
}

/**
 * DISCOVERY: Prefer candidates with useful known size, core business and signals. Weak clues
 * affect scheduling only.
 */
export function rankForResearch(entry) {
  const jobs = entryJobs(entry);
  const headcount = jobHeadcount(entry, jobs);
  const score = assess(entry, jobs, headcount);
  const size = score.reasons.find(({ code }) => code === "size");
  const signal = jobSignal({ jobs }, score);
  const ranges = jobs
    .filter(
      ({ published_at }) =>
        Date.parse(published_at) >= Date.now() - 60 * 86400_000,
    )
    .flatMap((job) => job.employeeRanges ?? []);
  const [minimum, maximum] = scoring.employeeRange;
  const countHint =
    size.status === "matched" ||
    (ranges.length > 0 &&
      ranges.every(({ min, max }) => min >= minimum && max <= maximum));
  const approximateHint = jobs.some((job) =>
    job.headcounts?.some(
      ({ count, approximate }) => approximate && count >= 5 && count <= 80,
    ),
  );
  const sizeHint =
    entry.siteSize >= minimum && entry.siteSize <= maximum
      ? 30
      : entry.siteSize > maximum
        ? -40
        : 0;
  const siteHint = entry.profile.website
    ? 14
    : jobs.some(({ website_hint }) => website_hint)
      ? 4
      : 0;
  const teachingJobs = jobs.filter(({ title }) =>
    /(?:dozent|trainer|lecturer).*weiterbildung|geförderte weiterbildung|bildungsgutschein/iu.test(
      title,
    ),
  );
  const declared = (entry.profile.industries ?? [])
    .map(industryCategory)
    .filter(Boolean);
  const sector =
    entry.siteSector === "IT und Software"
      ? entry.siteSector
      : declared.length === 1
        ? declared[0]
        : (entry.siteSector ?? industryCategory(entry.profile.name));
  const sectorHint = sector
    ? excludedIndustries.has(sector)
      ? -40
      : declared.length || entry.siteSector
        ? 38
        : 20
    : 0;
  const process = jobs.some(
    (job) =>
      job.signals.some((tag) =>
        ["process", "digitalization", "erp", "training"].includes(tag),
      ) ||
      /sachbearbeit|finance|operations|geschäftsprozess|personalentwicklung|kaufmännisch|office management|qualitätsmanagement/iu.test(
        job.title,
      ),
  );
  const softwareRole =
    signal?.type === "ai" &&
    !process &&
    /(?:developer|entwickl|software|engineer|data scientist)/iu.test(
      signal.title,
    );
  const canVerifyOnWebsite = Boolean(
    siteHint &&
    (process || jobs.some(({ signals }) => signals.length)) &&
    !excludedIndustries.has(sector),
  );
  // Use weak clues only to allocate research time. The call checks still require published evidence.
  const researchRank =
    (signal ? 35 : 0) +
    (countHint ? 70 : approximateHint ? 20 : 0) +
    sizeHint +
    siteHint +
    Math.min(score.total, 45) +
    sectorHint +
    (process ? 18 : 0) -
    (softwareRole && (!sector || excludedIndustries.has(sector)) ? 25 : 0) +
    (hasLegalName(entry.profile.name) ? 6 : 0) -
    (size.status === "outside" ? 100 : 0) -
    (teachingJobs.length ? 35 : 0) -
    Math.min(24, Math.max(0, jobs.length - 4) * 2);
  const excluded = exclusionReasons(
    { ...entry.profile, sources: [entry.profile] },
    score,
  );
  return { entry, score, signal, canVerifyOnWebsite, researchRank, excluded };
}

// Homepage evidence changes research order. The full entity and ICP checks run later.
/**
 * DATA ENRICHMENT: Inspect a bounded first-party homepage and use early size or industry evidence
 * for ranking.
 */
export async function screenCompanySite(entry, readPage) {
  const hint = entryJobs(entry).find(
    ({ website_hint }) => website_hint,
  )?.website_hint;
  const url = publicWebsiteUrl(entry.profile.website ?? hint);
  if (!url) return;
  try {
    const page = await readPage(url);
    if (!page) return;
    const parsed = websitePageData(page, page.url.hostname, {
      includeEmail: false,
    });
    const counts = headcountChoices(
      parsed.headcounts
        .map((candidate) => liveCompanyHeadcount(candidate, page.url))
        .filter(
          ({ approximate, checked_on, observed_on }) =>
            !approximate && (checked_on || observed_on),
        ),
    );
    if (counts.length === 1) entry.siteSize = counts[0].count;
    const observed = industryFact(page, parsed);
    if (observed?.conflict) return;
    entry.siteSector = businessText(page, parsed).some(
      ({ owned_product }) => owned_product,
    )
      ? "IT und Software"
      : observed?.value;
  } catch {
    // ERROR HANDLING: Keep the initial source evidence available when website screening fails.
  }
}

/**
 * SIGNAL-FIRST: Diversify the shortlist across vacancy providers before backfilling unused slots.
 */
export function variedSources(ranked, maxFromSource) {
  const counts = new Map();
  const first = [];
  const rest = [];
  for (const candidate of ranked) {
    const source = candidate.entry.employer
      ? "arbeitnow"
      : (candidate.entry.additionalEmployers?.[0]?.source ??
        candidate.entry.source);
    const count = counts.get(source) ?? 0;
    (count < maxFromSource ? first : rest).push(candidate);
    counts.set(source, count + 1);
  }
  return [...first, ...rest];
}

/**
 * QUALIFICATION: Assemble a provisional company from sourced observations and use the same score
 * and call checks as the persisted profile.
 */
export function qualifyEntry(entry) {
  const { profile, employer, webHeadcount, webContact, businessIdentity } =
    entry;
  const sources = [
    profile,
    employer,
    ...(entry.additionalEmployers ?? []).map((item) => item.profile),
  ].filter(Boolean);
  const sourcedPhone = sources
    .flatMap((source) => source.evidence)
    .find(({ field }) => field === "contact_phone")?.value;
  const count =
    webHeadcount &&
    (profile.employee_count == null ||
      hasNewerExactHeadcount(webHeadcount, profile.employee_count_as_of))
      ? webHeadcount
      : null;
  const company = {
    ...profile,
    ...(count
      ? {
          employee_count: count.count,
          employee_count_as_of: count.observed_on,
          employee_count_checked_on: count.checked_on,
          employee_count_source_url: count.source_url,
          employee_count_approximate: count.approximate,
        }
      : {}),
    country_code:
      businessIdentity?.seat_country?.value ??
      (profile.country_code === "ZZ" ? null : profile.country_code),
    contact: {
      phone: webContact?.phone ?? sourcedPhone,
      phone_source_url: webContact?.phone_source_url,
    },
    jobs: entryJobs(entry),
    sources,
    business_identity: businessIdentity,
  };
  const score = scoreCompany(company);
  return { entry, score, call: assessCall(company, score) };
}
