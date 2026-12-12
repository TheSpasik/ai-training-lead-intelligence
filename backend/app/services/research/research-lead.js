/**
 * DATA ENRICHMENT: Coordinate company research, legal-entity checks and first-party buying
 * signals for a single discovery or refresh entry.
 */

import { fetchEmployerWebsite } from "../../collectors/vacancies/arbeitnow.js";
import { researchLegalEntity } from "../../collectors/companies/gleif.js";
import { websiteDomain } from "../../collectors/evidence/organization-contacts.js";
import {
  employeeRangeConflict,
  headcountChoices,
  headcountConflict,
} from "../../collectors/evidence/headcount.js";
import { companyWebsiteJobs } from "../../collectors/vacancies/structured-jobs.js";
import { collectHostedPostings } from "../../collectors/vacancies/hosted-careers.js";
import { collectEmployerPostings } from "../../collectors/vacancies/company-careers.js";
import { readAtsBoard } from "../../collectors/vacancies/ats-postings.js";
import { jobTiming } from "../../collectors/vacancies/job-evidence.js";
import {
  initiativeEvidenceDate,
  readCompanyInitiative,
} from "../../collectors/websites/company-news.js";
import { researchCompanyFeed } from "../../collectors/websites/company-feeds.js";
import { structuredData } from "../../collectors/websites/html.js";
import {
  publicWebsiteUrl,
  sameWebsite,
} from "../../collectors/websites/public-website.js";
import { researchCompany } from "./company-research.js";
import { qualifyEntry } from "../discovery/ranking.js";
import { legalNameParts } from "../../collectors/evidence/company-identity.js";

/**
 * DATA ENRICHMENT: Enrich the candidate in place through injected source readers and targeted
 * options. Keep evidence, validated job candidates and research context together for the next
 * assessment.
 */
export async function researchLead(
  entry,
  config,
  {
    fetchImpl,
    websiteLookup,
    readPage,
    exa,
    webSearch,
    register,
    acceptsJob,
    acceptsOfficialJob = acceptsJob,
    criteria = [],
    readBoard = readAtsBoard,
    followup,
    onSignals,
  },
) {
  const profile = entry.profile;
  if (!profile.website && entry.source === "arbeitnow") {
    const website = await fetchEmployerWebsite(profile, fetchImpl);
    if (website) {
      profile.website = website;
      profile.domain = websiteDomain(website);
      profile.evidence.push({ field: "website", value: website });
    }
  }
  const legalName =
    profile.business_identity?.legal_name?.value ?? profile.name;
  let [registry, research] = await Promise.all([
    followup ? {} : researchLegalEntity(profile, fetchImpl),
    researchCompany(entry, config, {
      fetchImpl,
      lookup: websiteLookup,
      readPage,
      exa,
      webSearch: webSearch.search,
      openRegister: register,
      includeEmail: false,
      requireManagement: criteria.includes("management"),
      followup,
    }).catch(() => null),
  ]);
  const discoveredIdentity = research?.facts.identity;
  const discoveredName = discoveredIdentity?.legal_name?.value;
  const before = legalNameParts(legalName);
  const after = legalNameParts(discoveredName);
  if (
    !registry.lei &&
    !discoveredIdentity?.site_identity_conflict &&
    discoveredName &&
    after.form &&
    (before.brand !== after.brand || before.form !== after.form)
  ) {
    registry = await researchLegalEntity(
      { ...profile, business_identity: discoveredIdentity },
      fetchImpl,
    );
  }
  entry.businessIdentity = {
    ...entry.businessIdentity,
    ...discoveredIdentity,
    ...registry,
  };
  if (!research) {
    entry.enrichmentFailed = true;
    return;
  }
  const { facts, website } = research;
  if (website) {
    profile.website = website;
    profile.domain = websiteDomain(website);
    entry.businessIdentity.website = { value: website, source_url: website };
    if (
      !profile.evidence.some(
        ({ field, value }) => field === "website" && value === website,
      )
    ) {
      profile.evidence.push({ field: "website", value: website });
    }
  }
  if (facts.email || facts.phone)
    entry.webContact = { ...entry.webContact, ...facts };
  if (facts.headcount) entry.webHeadcount = facts.headcount;
  const site = publicWebsiteUrl(profile.website);
  if (!acceptsJob || !site || entry.businessIdentity.site_identity_conflict)
    return;

  // BUYING SIGNALS: Attach accepted employer vacancies and preserve the specific evidence and
  // timing needed by qualification.
  const append = (postings) => {
    const jobs = companyWebsiteJobs(
      postings,
      profile.name,
      profile.website,
    ).filter(acceptsOfficialJob);
    if (!jobs.length) return;
    const combined = new Map(
      (entry.jobs ?? []).map((job) => [job.external_id, job]),
    );
    for (const job of jobs) {
      const previous = combined.get(job.external_id);
      combined.set(job.external_id, {
        ...job,
        closed_at: previous?.closed_at ?? job.closed_at,
        expires_at: job.expires_at ?? previous?.expires_at,
      });
    }
    entry.jobs = [...combined.values()];
    if (
      qualifyEntry(entry).score.reasons[0].status !== "unknown" ||
      entry.businessIdentity.employee_conflict
    )
      return;
    const current = entry.jobs.filter((job) => jobTiming(job, new Date()));
    const counts = current
      .flatMap((job) => job.headcounts ?? [])
      .filter(({ approximate }) => !approximate);
    const ranges = [
      entry.businessIdentity.employee_range,
      ...current.flatMap((job) => job.employeeRanges ?? []),
    ].filter(Boolean);
    const conflict = headcountConflict(counts) ?? employeeRangeConflict(ranges);
    if (conflict) entry.businessIdentity.employee_conflict = conflict;
    else {
      const observed = headcountChoices(counts);
      if (observed.length === 1) entry.webHeadcount = observed[0];
      if (ranges.length && !entry.businessIdentity.employee_range)
        entry.businessIdentity.employee_range = ranges[0];
    }
  };
  onSignals?.();
  append(facts.postings);
  const { call } = qualifyEntry(entry);
  const needOfficeEvidence =
    criteria.includes("office") && !call.search_criteria.office;
  const needSizeEvidence = followup?.headcount && !call.search_criteria.size;
  if (
    (call.status === "excluded" && !needOfficeEvidence) ||
    (call.signal && call.search_criteria.office && !needSizeEvidence)
  )
    return;

  // IDENTITY MATCHING: Allow employer-controlled career research only within the verified company
  // identity and location context.
  const verifiedIdentity = Boolean(
    entry.businessIdentity.legal_name ||
    (entry.source === "wikidata" && profile.website),
  );
  const confirmedCity =
    entry.businessIdentity.seat_country?.value === "DE"
      ? (entry.businessIdentity.city?.value ?? profile.city)
      : undefined;
  const hasSize = call.search_criteria.size;
  const [hosted, own] = await Promise.all([
    collectHostedPostings(facts.careerLinks, readPage, site, {
      readBoard,
      employer: verifiedIdentity ? profile.name : undefined,
    }),
    facts.officialCareerLinks?.length ||
    (verifiedIdentity &&
      (hasSize || needSizeEvidence) &&
      !websiteLookup &&
      !entry.reused)
      ? collectEmployerPostings(
          facts.officialCareerLinks,
          site,
          profile.name,
          readPage,
          verifiedIdentity,
          confirmedCity,
        )
      : null,
  ]);
  append([...hosted, ...(own?.postings ?? [])]);
  if (own?.training) entry.businessIdentity.training_benefit = own.training;
  // TARGETED RESEARCH: Focus further signal research on companies with an already supported size.
  const { call: afterCareers, score } = qualifyEntry(entry);
  if (
    (afterCareers.signal && afterCareers.search_criteria.office) ||
    (!needOfficeEvidence && score.reasons[0].status !== "matched")
  )
    return;
  const { fields } = afterCareers.data_completeness;
  // BUYING SIGNALS: Check official articles for current activity after basic company evidence makes deeper research relevant.
  if (
    !afterCareers.signal &&
    verifiedIdentity &&
    fields.core_activity &&
    fields.phone &&
    !websiteLookup
  ) {
    const trail = entry.researchTrail;
    const checked = new Set(trail.checked);
    const urls = (facts.newsLinks ?? [])
      .map((href) => publicWebsiteUrl(href))
      .filter((url) => url && sameWebsite(site, url) && !checked.has(url.href))
      .slice(0, 3);
    const pages = await Promise.all(urls.map(readPage));
    trail.checked = [
      ...new Set([...trail.checked, ...urls.map(({ href }) => href)]),
    ].slice(-60);
    trail.pending = trail.pending.filter(
      (href) => !urls.some((url) => url.href === href),
    );
    const found = pages
      .filter((page) => page && sameWebsite(site, page.url))
      .map((page) => readCompanyInitiative(page, { linkedNews: true }))
      .filter(Boolean)
      .sort((a, b) =>
        initiativeEvidenceDate(b).localeCompare(initiativeEvidenceDate(a)),
      )[0];
    if (found) {
      entry.businessIdentity.digital_initiative = found;
      if (qualifyEntry(entry).call.signal) return;
    }
  }
  const initiative = facts.feedLinks?.length
    ? await researchCompanyFeed(facts.feedLinks, site, readPage)
    : null;
  if (initiative) {
    entry.businessIdentity.digital_initiative = initiative;
    return;
  }

  // API COSTS: Use optional Exa requests to find additional evidence on the verified company site.
  if (
    !exa?.configured ||
    !fields.core_activity ||
    !fields.seat ||
    (!fields.phone && !fields.headcount)
  )
    return;
  const found = await webSearch.search(
    profile.name,
    `Karriere Stellenangebote Unternehmensmeldung Digitalisierung Geschäftsprozesse site:${site.hostname.replace(/^www\./u, "")}`,
  );
  const urls = found
    .filter((url) => sameWebsite(site, url) && url.pathname !== "/")
    .slice(0, 3);
  const pages = (await Promise.all(urls.map(readPage))).filter(
    (page) => page && sameWebsite(site, page.url),
  );
  for (const page of pages) {
    const jobs = structuredData(page.html, /(?:^|\/)JobPosting$/i);
    append(
      jobs.map((posting) => ({
        page: page.url,
        posting,
        single: jobs.length === 1,
      })),
    );
    const fact = readCompanyInitiative(page);
    if (fact && !entry.businessIdentity.digital_initiative)
      entry.businessIdentity.digital_initiative = fact;
  }
}
