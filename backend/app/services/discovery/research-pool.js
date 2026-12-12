/**
 * CACHE: Remember candidate observations and attempted sources so repeated searches can continue
 * useful unfinished research.
 */

import {
  qualificationBlockers,
  missingEvidenceCount,
} from "../research/qualification-blockers.js";
import { prioritizeFactLinks } from "../../collectors/websites/company-sitemap.js";
import {
  publicWebsiteUrl,
  sameWebsite,
} from "../../collectors/websites/public-website.js";

/**
 * IDENTITY MATCHING: Use provider plus external ID as the stable candidate key across runs.
 */
export const candidateKey = ({ source, profile }) =>
  `${source}:${profile.external_id}`;

const day = 86_400_000;

// TARGETED RESEARCH: A current signal and verified seat plus size or core business can justify
// several related lookups. Material identity and ownership conflicts still require review.
export function promisingProviderCandidate(blockers) {
  return !blockers.seat && !blockers.signal &&
    (!blockers.headcount || !blockers.core_activity) &&
    !blockers.identity && !blockers.group && missingEvidenceCount(blockers) <= 4;
}

function registerProfile(entry) {
  return {
    ...entry.profile,
    business_identity: { ...entry.profile.business_identity, ...entry.businessIdentity },
  };
}

/**
 * CACHE: Suppress immediate repeats when the recent source and jobs are unchanged. Failed reads
 * have a shorter retry window.
 */
export function recentCandidate(cached, candidate, jobs, now) {
  const previous =
    cached.get(candidateKey(candidate)) ??
    (candidate.additionalEmployers ?? [])
      .map(candidateKey)
      .map((key) => cached.get(key))
      .find(Boolean);
  if (
    !previous ||
    now - previous.researchedAt >= (previous.failed ? 3_600_000 : day)
  )
    return false;
  const existing = new Set(
    [
      ...(previous.entry.jobs ?? []),
      ...(previous.entry.additionalEmployers ?? []).flatMap(
        (item) => item.jobs,
      ),
    ].map(({ external_id }) => external_id),
  );
  return jobs.every(({ external_id }) => existing.has(external_id));
}

/**
 * CACHE: Recover recent ready or near-ready unsaved entries while excluding identities already
 * known or in the active batch.
 */
export function resumeCandidates(
  rows,
  known,
  active,
  limit,
  now = Date.now(),
  blockerLimit = 2,
) {
  const keys = new Set(active.map(candidateKey));
  return rows
    .filter(
      ({ keys: aliases, status, blockers, failed, researchedAt }) =>
        !failed &&
        (status === "ready" ||
          (status === "review" &&
            missingEvidenceCount(blockers) <= blockerLimit)) &&
        now - researchedAt < day &&
        !aliases.some((id) => known.has(id) || keys.has(id)),
    )
    .slice(0, limit)
    .map(({ entry }) => ({ ...structuredClone(entry), reused: true }));
}

/**
 * TARGETED RESEARCH: Recover saved candidates when a relevant untried source remains.
 */
export function revisitReviewCandidates(
  rows,
  known,
  active,
  providers,
  now = Date.now(),
) {
  const activeKeys = new Set(active.map(candidateKey));
  return rows
    .filter(({ entry, status, blockers, keys, researchedAt, failed }) => {
      const missing = missingEvidenceCount(blockers);
      if (status !== "saved" || failed || !missing || now - researchedAt >= day ||
          !keys.some((key) => known.has(key)) ||
          keys.some((key) => activeKeys.has(key))) return false;
      const { exa, register, website, ollama } =
        followupSources({ ...entry, reused: true }, blockers, providers);
      return (missing <= 2 && (exa || register || website || ollama)) ||
        ((exa || register) && promisingProviderCandidate(blockers));
    })
    .slice(0, 3)
    .map(({ entry }) => ({
      ...structuredClone(entry),
      reused: true,
      revisit: true,
    }));
}

/**
 * TARGETED RESEARCH: Return which sources can still address the active blockers. Check
 * already-read URLs and provider attempts before spending time or credits.
 */
export function followupSources(
  entry,
  blockers,
  { website, exa, register, ollama },
) {
  const {
    checked = [],
    pending = [],
    news = [],
    sitemapFields = [],
    providers = {},
  } = entry.researchTrail ?? {};
  const fields = Object.keys(blockers).filter((field) => blockers[field]);
  const hasUntried = (provider) =>
    !entry.reused ||
    fields.some((field) => !providers[provider]?.includes(field));
  const site = publicWebsiteUrl(entry.profile.website);
  const urls = pending
    .map((href) => publicWebsiteUrl(href))
    .filter((url) => url && site && sameWebsite(site, url));
  const visited = new Set(checked);
  const newSiteEvidence =
    fields.some((field) => !sitemapFields.includes(field)) ||
    prioritizeFactLinks(urls, blockers, visited).length > 0 ||
    (blockers.signal &&
      urls.some(({ href }) => news.includes(href) && !visited.has(href)));
  return {
    website: Boolean(website && site && newSiteEvidence),
    exa: Boolean(exa && hasUntried("exa")),
    register: Boolean(
      (typeof register === "function" ? register(registerProfile(entry)) : register) &&
      fields.some((field) =>
        [
          "headcount",
          "seat",
          "core_activity",
          "phone",
          "management",
          "group",
        ].includes(field),
      ) &&
      hasUntried("register"),
    ),
    ollama: Boolean(
      ollama &&
      (blockers.phone || blockers.core_activity || blockers.office) &&
      hasUntried("ollama"),
    ),
  };
}

/**
 * CACHE: Preserve source facts and the chosen keyword match while dropping transient job excerpts
 * and unnecessary contact data.
 */
function storedEntry(entry) {
  const {
    source,
    profile,
    jobs,
    employer,
    additionalEmployers,
    businessIdentity,
    webHeadcount,
    webContact,
    researchPath,
    researchTrail,
    keywordMatch,
  } = entry;
  // Persist the selected keyword match and source evidence without transient job-page excerpts.
  return {
    source,
    profile,
    jobs: jobs?.map(({ search_excerpts: _excerpts, ...job }) => job),
    employer,
    additionalEmployers: additionalEmployers?.map(storedEntry),
    businessIdentity,
    webHeadcount,
    keywordMatch,
    researchPath,
    researchTrail,
    webContact: webContact?.phone && {
      phone: webContact.phone,
      phone_source_url: webContact.phone_source_url,
    },
  };
}

/**
 * CACHE: Write research state with aliases and blockers. Keep the last successful observation
 * separate from a failed attempt.
 */
export function rememberCandidates(
  cache,
  scope,
  researched,
  selected,
  now = Date.now(),
) {
  const saved = new Set(selected.map(candidateKey));
  const rows = researched
    .filter(({ entry }) => !entry.reused || entry.followupFields?.length)
    .map(({ entry, call, score }) => {
      const key = candidateKey(entry);
      const blockers = qualificationBlockers(call);
      const keys = [
        key,
        ...(entry.additionalEmployers ?? []).map(candidateKey),
        ...(entry.employer ? [`arbeitnow:${entry.employer.external_id}`] : []),
      ];
      return [
        key,
        {
          keys,
          entry: storedEntry(entry),
          researchedAt: now,
          lastSuccessfulAt: entry.enrichmentFailed
            ? (cache.read(scope, key)?.lastSuccessfulAt ?? null)
            : now,
          status: saved.has(key) || entry.revisit ? "saved" : call.status,
          blockers,
          failed: Boolean(entry.enrichmentFailed),
          checked: entry.followupFields ?? [],
          priority:
            100 -
            10 * missingEvidenceCount(blockers) +
            Math.round(score.total / 10),
        },
      ];
    });
  cache.remember(scope, rows);
}
