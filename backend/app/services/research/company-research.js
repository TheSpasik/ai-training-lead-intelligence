/**
 * DATA ENRICHMENT: Find and verify an official site, then reconcile size, contacts, industry,
 * management and other company evidence.
 */

import {
  employeeRangeConflict,
  headcountChoices,
  headcountConflict,
  liveCompanyHeadcount,
  publishedEmployeeEstimate,
} from "../../collectors/evidence/headcount.js";
import { businessIdentity } from "../../collectors/evidence/business-identity.js";
import {
  businessText,
  industryFact,
} from "../../collectors/evidence/industry.js";
import { researchHimalayas } from "../../collectors/companies/himalayas-company.js";
import { createOpenRegister } from "../../collectors/companies/openregister.js";
import { websiteDomain } from "../../collectors/evidence/organization-contacts.js";
import {
  publicWebsiteUrl,
  readPublicWebsitePage,
  sameWebsite,
} from "../../collectors/websites/public-website.js";
import {
  companyNameKey,
  createCompanyWebSearch,
  findWikipediaCompany,
  stripLegalForm,
} from "../../collectors/websites/web-search.js";
import {
  findWebsiteContacts,
  websitePageData,
} from "../../collectors/websites/website-contacts.js";
import { hasLegalName } from "../../collectors/companies/wikidata.js";
import { legalNameParts } from "../../collectors/evidence/company-identity.js";
import {
  classifyBusiness,
  resolvePublishedIndustry,
  structuredIndustries,
} from "./business-classification.js";
import { scoring } from "../../config/lead-rules.js";
import {
  selectOfficePhone,
  selectOfficeWork,
} from "../../integrations/ai/contact-selection.js";
import { createExaClient } from "../../integrations/ai/exa.js";
import { jobSignal } from "../qualification/call-list.js";
import {
  jobTiming,
  officeJob,
  vacancyClosed,
} from "../../collectors/vacancies/job-evidence.js";
import { scoreCompany } from "../qualification/scoring.js";
import {
  companyFactLinks,
  prioritizeFactLinks,
} from "../../collectors/websites/company-sitemap.js";
import { officeDutyExcerpts } from "../../collectors/evidence/office-work.js";
import {
  companyNewsLinks,
  initiativeEvidenceDate,
  publishedTraining,
  readCompanyInitiative,
  trainingBenefit,
  trainingPage,
} from "../../collectors/websites/company-news.js";
import { careersPath } from "../../collectors/vacancies/company-careers.js";

function matchesBrand(name, url) {
  const words = companyNameKey(name)
    .replace(/\s+(?:gmbh|ag|kg|se|ug|ltd)\b.*$/u, "")
    .split(" ");
  const host = url.hostname
    .replace(/^www\./, "")
    .split(".")[0]
    .replaceAll("-", "");
  return host.length >= 4 && (host === words[0] || host === words.join(""));
}

/**
 * IDENTITY MATCHING: Use declared legal or organization identity to verify whether a plausible
 * domain belongs to the candidate.
 */
function isOfficialPage(page, profile) {
  // A plausible domain is only a hint. Check the named employer on the page before using its facts.
  const content = websitePageData(page, websiteDomain(page.url.href));
  const key = companyNameKey(profile.name);
  const declared = content.organizations.some(({ legalName, name }) =>
    [legalName, name].some(
      (value) => typeof value === "string" && companyNameKey(value) === key,
    ),
  );
  const corporateSite = content.organizations.some(({ url }) => {
    const self = publicWebsiteUrl(url, page.url);
    return self && sameWebsite(self, page.url);
  });
  const heading = ` ${companyNameKey(content.heading)} `.includes(` ${key} `);
  const legalName =
    /impressum|imprint|legal[-_]notice/i.test(page.url.pathname) &&
    content.plain
      .split("\n")
      .some(
        (line) =>
          companyNameKey(line.split(/[,;]/u, 1)[0]) === key ||
          (!hasLegalName(profile.name) &&
            hasLegalName(line) &&
            companyNameKey(stripLegalForm(line)) === key),
      );
  if (hasLegalName(profile.name))
    return (
      (matchesBrand(profile.name, page.url) &&
        (declared || legalName || heading)) ||
      (declared && corporateSite && legalName)
    );
  return (
    matchesBrand(profile.name, page.url) && (declared || heading || legalName)
  );
}

/**
 * TARGETED RESEARCH: Generate a small set of plausible domains from an employer name. Domain
 * guesses require subsequent identity verification.
 */
function possibleSites(name) {
  const brand = companyNameKey(stripLegalForm(name))
    .replaceAll("ä", "ae")
    .replaceAll("ö", "oe")
    .replaceAll("ü", "ue");
  if (brand.length < 5 || !/^[a-z0-9 ]+$/.test(brand)) return [];
  const localBrand = brand.replace(/ (?:de|deutschland|germany)$/u, "");
  const variants = [
    ...new Set([
      localBrand.replaceAll(" ", "-"),
      localBrand.replaceAll(" ", ""),
      brand.replace(/\bcapital\b/g, "cap").replaceAll(" ", ""),
    ]),
  ];
  return variants.flatMap((host) =>
    ["de", "com"].map((suffix) => new URL(`https://${host}.${suffix}/`)),
  );
}

function chooseCount(candidates) {
  const choices = headcountChoices(candidates);
  return choices.length === 1 ? choices[0] : undefined;
}

/**
 * DATA ENRICHMENT: Combine known facts, verified website pages and available register or search
 * results. Return sourced observations while honoring crawl options and targeted blockers.
 */
export async function researchCompany(
  entry,
  config,
  {
    fetchImpl = fetch,
    lookup,
    readPage = readPublicWebsitePage,
    exa = createExaClient(config, fetchImpl),
    webSearch = createCompanyWebSearch(exa).search,
    openRegister = createOpenRegister(config.openRegisterApiKey, fetchImpl, {
      enabled: config.openRegisterEnabled,
      maxCredits: config.openRegisterMaxCredits,
    }),
    includeEmail = true,
    requireManagement = false,
    followup,
  } = {},
) {
  const { employer } = entry;
  // CACHE: Record checked URLs and pending opportunities for research resumed in a later run.
  const trail = (entry.researchTrail ??= {
    checked: [],
    pending: [],
    news: [],
    sitemapFields: [],
    providers: {},
  });
  const profile = {
    ...entry.profile,
    business_identity: {
      ...entry.profile.business_identity,
      ...entry.businessIdentity,
    },
  };
  const [minimum, maximum] = scoring.employeeRange;
  const jobs = [
    ...(entry.jobs ?? []),
    ...(entry.additionalEmployers ?? []).flatMap((item) => item.jobs),
  ];
  const needsHiringEvidence =
    followup?.headcount ||
    !jobSignal({ jobs }, scoreCompany({ ...profile, jobs, sources: [] })) ||
    !jobs.some(officeJob);
  const year = new Date().getUTCFullYear();
  const countYear = Number(
    (profile.employee_count_as_of ?? profile.employee_count_checked_on)?.slice(
      0,
      4,
    ),
  );
  const hasFreshCount = () =>
    !profile.business_identity?.employee_conflict &&
    ((profile.employee_count != null &&
      !profile.employee_count_approximate &&
      countYear >= year - scoring.maxHeadcountAgeYears &&
      countYear <= year) ||
      (followup && !followup.headcount));
  const readSite =
    lookup ??
    (async (website) => {
      const site = await findWebsiteContacts(website, readPage, {
        deep: true,
        includeHeadcount: !hasFreshCount(),
        includeIdentity: true,
        includePostings: needsHiringEvidence,
        includeEmail,
        employer: profile.name,
        includeResearchEvidence: true,
      });
      const legal = site?.identity?.legal_name;
      const expected = legalNameParts(profile.name);
      if (!legal || !expected.form) return site;
      const declared = legalNameParts(legal.value);
      if (
        expected.brand !== declared.brand ||
        expected.form !== declared.form
      ) {
        return {
          identity: {
            site_identity_conflict: {
              value: legal.value,
              source_url: legal.source_url,
            },
          },
        };
      }
      return {
        ...site,
        identity: { ...site.identity, site_identity_conflict: null },
      };
    });
  let official = publicWebsiteUrl(profile.website);
  let verifiedSite = null;
  const cachedSite =
    followup && !lookup && official && entry.siteResearch?.url === official.href
      ? entry.siteResearch.facts
      : null;
  const inspectSite = async (url) => {
    const site =
      url?.href === official?.href && cachedSite
        ? cachedSite
        : await readSite(url.href);
    if (
      !followup &&
      !lookup &&
      site &&
      !site.identity?.website_unavailable &&
      !site.identity?.site_identity_conflict
    ) {
      entry.siteResearch = { url: url.href, facts: site };
    }
    return site;
  };
  const knownContact = new Set(
    [profile, employer]
      .flatMap((item) => item?.evidence ?? [])
      .map(({ field }) => field),
  );
  const [partner, known] = await Promise.all([
    followup ? {} : researchHimalayas(entry, fetchImpl),
    lookup && profile.website
      ? lookup(profile.website)
      : official && !(followup && entry.reused)
        ? inspectSite(official)
        : null,
  ]);
  const facts = {
    ...entry.webContact,
    ...known,
    identity: { ...partner.identity, ...known?.identity },
  };
  const checkedPages = new Set([
    ...trail.checked,
    ...(known?.checkedPages ?? []),
  ]);
  const ranges = [
    partner.identity?.employee_range,
    known?.identity?.employee_range,
    ...jobs
      .filter((job) => jobTiming(job, new Date()))
      .flatMap((job) => job.employeeRanges ?? []),
  ].filter(Boolean);
  if (!includeEmail) {
    delete facts.email;
    delete facts.email_source_url;
  }
  const registeredIndustry = profile.business_identity?.industry;
  const industryCandidates = [
    ...(registeredIndustry &&
    (!known || registeredIndustry.basis === "register_purpose")
      ? [registeredIndustry]
      : []),
    ...(known?.industry_candidates ??
      (known?.identity?.industry ? [known.identity.industry] : [])),
  ];
  const texts = [...(known?.business_text ?? [])];
  const officeQuotes = [...(known?.office_quotes ?? [])];
  const counts = [];
  const industryAvailable = () =>
    resolvePublishedIndustry([
      ...structuredIndustries(profile),
      ...industryCandidates,
    ]).industry;
  // INDUSTRY: Reconcile collected facts and run evidence-checked classification after the
  // first-party reads.
  const finish = async () => {
    const estimate = publishedEmployeeEstimate(
      [facts.headcount, ...counts].filter(Boolean),
    );
    if (estimate) facts.identity.employee_estimate = estimate;
    const conflict = employeeRangeConflict(ranges);
    if (conflict) {
      facts.identity.employee_conflict ??= conflict;
      facts.identity.employee_range = null;
    } else if (ranges.length && !facts.identity.employee_conflict) {
      facts.identity.employee_range = ranges[0];
    }
    const result = await classifyBusiness(profile, industryCandidates, texts, {
      config,
      fetchImpl,
      exa,
    });
    if (
      !result.business_description &&
      facts.identity.business_description?.source_url
    ) {
      result.business_description = facts.identity.business_description;
    }
    if (!result.industry && !result.industry_conflict) {
      if (!official) result.industry_diagnostic = { value: "no_website" };
      else if (facts.identity.site_identity_conflict)
        result.industry_diagnostic = {
          value: "identity_mismatch",
          source_url: official.href,
        };
      else if (facts.identity.website_unavailable)
        result.industry_diagnostic = {
          value: "fetch_failed",
          source_url: official.href,
        };
      else if (facts.identity.website_text_limited && !texts.length)
        result.industry_diagnostic = facts.identity.website_text_limited;
      if (!facts.identity.site_identity_conflict) {
        for (const field of [
          "industry",
          "industry_conflict",
          "classification_confidence",
          "core_activity",
          "it_core",
          "business_description",
        ]) {
          // ERROR HANDLING: Retain previously sourced evidence through an unavailable or inconclusive lookup.
          if (result[field] == null && profile.business_identity?.[field])
            delete result[field];
        }
      }
    }
    Object.assign(facts.identity, result);
    if (
      followup?.office &&
      official &&
      !facts.identity.office_work &&
      !profile.business_identity?.office_work &&
      !facts.identity.site_identity_conflict &&
      (config.ollamaModel || exa.configured)
    ) {
      const scoped = [
        ...new Map(
          [...officeQuotes, ...texts].map((item) => [item.text, item]),
        ).values(),
      ].filter(({ source_url }) => {
        const source = publicWebsiteUrl(source_url);
        return source && sameWebsite(official, source);
      });
      const office = await selectOfficeWork(scoped, config, fetchImpl, exa);
      if (office) facts.identity.office_work = office;
    }
    if (official) {
      trail.checked = [...checkedPages].slice(-60);
      trail.news = [
        ...new Set([...(facts.newsLinks ?? []), ...(trail.news ?? [])]),
      ].slice(0, 12);
      trail.pending = [
        ...new Set([
          ...trail.news,
          ...(facts.pendingPages ?? []),
          ...trail.pending,
        ]),
      ]
        .filter((href) => !checkedPages.has(href))
        .slice(0, 18);
    }
    return { facts, website: verifiedSite };
  };
  const hasPhone = () =>
    facts.phone ||
    (profile.contact?.phone_source_url && profile.contact.phone) ||
    knownContact.has("contact_phone");
  const hasCount = () =>
    hasFreshCount() ||
    (facts.headcount &&
      !facts.headcount.approximate &&
      (facts.headcount.observed_on || facts.headcount.checked_on)) ||
    (facts.identity.employee_range?.min >= minimum &&
      facts.identity.employee_range?.max <= maximum);
  const complete = () =>
    !facts.identity.employee_conflict &&
    !profile.business_identity?.employee_conflict &&
    hasPhone() &&
    hasCount() &&
    industryAvailable() &&
    facts.identity.city &&
    (!requireManagement || facts.identity.management?.source_url);

  const applySite = async (url) => {
    official = url;
    verifiedSite = new URL("/", url).href;
    const found = await inspectSite(new URL(verifiedSite));
    for (const href of found?.checkedPages ?? []) checkedPages.add(href);
    Object.assign(facts, {
      ...found,
      identity: { ...facts.identity, ...found?.identity },
    });
    if (!includeEmail) {
      delete facts.email;
      delete facts.email_source_url;
    }
    industryCandidates.push(
      ...(found?.industry_candidates ??
        (found?.identity?.industry ? [found.identity.industry] : [])),
    );
    texts.push(...(found?.business_text ?? []));
    officeQuotes.push(...(found?.office_quotes ?? []));
    if (found?.identity?.employee_range)
      ranges.push(found.identity.employee_range);
  };
  if (!official && partner.website) await applySite(partner.website);
  if (!official && !lookup) {
    const hints = [
      ...new Set(jobs.map((job) => job.website_hint).filter(Boolean)),
    ]
      .map((value) => publicWebsiteUrl(value))
      .filter(Boolean)
      .slice(0, 2);
    const sites = [...hints, ...possibleSites(profile.name)];
    const checked = (
      await Promise.all(
        sites.slice(0, 6).map((url) => readPage(new URL("/impressum", url))),
      )
    ).filter(Boolean);
    const confirmedHint = (page) => {
      if (!hints.some((hint) => sameWebsite(hint, page.url))) return false;
      const parsed = websitePageData(page, page.url.hostname, {
        includeEmail: false,
      });
      const legal = businessIdentity(page, parsed).legal_name;
      if (legal && companyNameKey(legal.value) === companyNameKey(profile.name))
        return true;
      return parsed.organizations.some(({ name, legalName }) =>
        [name, legalName].some(
          (value) =>
            typeof value === "string" &&
            companyNameKey(value) === companyNameKey(profile.name),
        ),
      );
    };
    const onImprint = checked.find(
      (page) => isOfficialPage(page, profile) || confirmedHint(page),
    );
    const homepages = onImprint
      ? []
      : (await Promise.all(sites.slice(0, 4).map(readPage))).filter(Boolean);
    const matchingHomepage = homepages.find(
      (page) => isOfficialPage(page, profile) || confirmedHint(page),
    );
    const linkedImprints = matchingHomepage
      ? []
      : homepages
          .filter((page) =>
            matchesBrand(
              profile.name.replace(/ (?:DE|Deutschland)$/iu, ""),
              page.url,
            ),
          )
          .flatMap((page) =>
            websitePageData(page, page.url.hostname, { includeEmail: false })
              .anchors.map(({ href }) => publicWebsiteUrl(href, page.url))
              .filter(
                (url) =>
                  url &&
                  sameWebsite(url, page.url) &&
                  /impressum|imprint|legal[-_]notice/iu.test(url.pathname),
              ),
          )
          .slice(0, 3);
    const checkedImprints = await Promise.all(linkedImprints.map(readPage));
    const verified =
      onImprint ??
      matchingHomepage ??
      checkedImprints.find(
        (page) =>
          page &&
          isOfficialPage(page, {
            ...profile,
            name: profile.name.replace(/ DE$/u, " Deutschland"),
          }),
      );
    if (verified) await applySite(verified.url);
  }
  if (
    !hasPhone() &&
    facts.phoneChoices?.length &&
    (config.ollamaModel || exa.configured)
  ) {
    const selected = await selectOfficePhone(
      config.ollamaModel,
      facts.phoneChoices,
      fetchImpl,
      exa,
      config,
    );
    const match = facts.phoneChoices.find(({ value }) => value === selected);
    if (match) {
      facts.phone = match.value;
      facts.phone_source_url = match.source_url;
    }
  }
  if (
    complete() &&
    !followup?.signal &&
    !followup?.office &&
    !followup?.group &&
    !profile.business_identity.group_unclear
  )
    return finish();

  // TARGETED RESEARCH: Limit registry enrichment to candidate profiles with relevant missing or
  // uncertain facts.
  const registryNeeded =
    !followup ||
    followup.headcount ||
    followup.seat ||
    followup.core_activity ||
    followup.phone ||
    followup.management ||
    followup.group;
  const lookupRegister = registryNeeded
    ? openRegister.research({
        ...profile,
        website: official?.href ?? profile.website,
        business_identity: { ...profile.business_identity, ...facts.identity },
      })
    : {};
  const wikiLookup = async () => {
    if (followup || (hasCount() && official)) return null;
    const url = await findWikipediaCompany(
      profile,
      config.wikidataUserAgent,
      fetchImpl,
    );
    return url && (await readPage(url));
  };
  // API COSTS: Spend limited search requests on missing qualification evidence.
  const searchTerms = official
    ? [
        [
          (!followup || followup.headcount) && !hasCount() &&
            "Mitarbeiterzahl Mitarbeitende Kennzahlen",
          (!followup || followup.phone || followup.seat || followup.identity) &&
            (!hasPhone() || !facts.identity.city || followup?.identity) &&
            "Impressum Kontakt Telefon Unternehmenssitz Handelsregister",
          requireManagement &&
            !facts.identity.management?.source_url &&
            "Geschäftsführung Inhaber",
          followup?.group && "Eigentümer Unternehmensgruppe Beteiligungen",
        ].filter(Boolean).join(" "),
        [
          (!followup || followup.core_activity) && !industryAvailable() &&
            "Unternehmensgegenstand Kerngeschäft Leistungen",
          followup?.office && "Organisation Abteilungen Verwaltung Bürotätigkeiten",
        ].filter(Boolean).join(" "),
      ]
        .filter(Boolean)
        .map(
          (query) => `${query} site:${official.hostname.replace(/^www\./, "")}`,
        )
    : [[
        "Offizielle Website Impressum Kontakt",
        profile.city ?? profile.business_identity.city?.value,
      ].filter(Boolean).join(" ")];
  const requestedFields = Object.keys(followup ?? {}).filter(
    (field) => followup[field],
  );
  const inspectSitemap =
    followup &&
    official &&
    !lookup &&
    !facts.identity.site_identity_conflict &&
    requestedFields.some((field) => !trail.sitemapFields.includes(field));
  const [register, wiki, results, sitemap] = await Promise.all([
    lookupRegister,
    wikiLookup(),
    Promise.all(
      searchTerms.map((query) => webSearch(profile.name, query)),
    ).then((rows) => rows.flat()),
    inspectSitemap
      ? companyFactLinks(official, followup, undefined, checkedPages, 12)
      : [],
  ]);
  if (inspectSitemap)
    trail.sitemapFields = [
      ...new Set([...trail.sitemapFields, ...requestedFields]),
    ];
  if (!official && register.website) await applySite(register.website);
  const wikiData = wiki && websitePageData(wiki, wiki.url.hostname);
  const linkedWiki =
    !official && wikiData
      ? wikiData.anchors
          .filter(({ label }) =>
            /website|offizielle|webseite|homepage/i.test(label),
          )
          .map(({ href }) => publicWebsiteUrl(href, wiki.url))
          .filter(Boolean)
      : [];
  const queued =
    followup && official
      ? trail.pending
          .map((href) => publicWebsiteUrl(href))
          .filter((url) => url && sameWebsite(official, url))
      : [];
  const planned = prioritizeFactLinks(
    [
      ...new Map(
        [...sitemap, ...queued].map((url) => [url.href, url]),
      ).values(),
    ],
    followup ?? {},
    checkedPages,
  );
  const linkedNews = new Set([
    ...(facts.newsLinks ?? []),
    ...(trail.news ?? []),
  ]);
  const news = followup?.signal
    ? queued.filter((url) => linkedNews.has(url.href))
    : [];
  trail.pending = [
    ...new Set([...trail.pending, ...planned.map(({ href }) => href)]),
  ].slice(0, 18);
  const options = [
    ...new Map(
      [
        ...planned.slice(0, 4),
        ...news.slice(0, 2),
        ...results,
        ...linkedWiki,
      ].map((url) => [url.href, url]),
    ).values(),
  ];
  const relevant = options.filter((url) =>
    official
      ? sameWebsite(official, url) && !checkedPages.has(url.href)
      : matchesBrand(profile.name, url) ||
        /impressum|imprint|legal[-_]notice/iu.test(url.pathname),
  );
  // SOURCE VALIDATION: Use verified or relevant public pages within the bounded follow-up budget.
  const selectedPages = relevant.slice(0, 5);
  for (const { href } of selectedPages) checkedPages.add(href);
  const pages = (await Promise.all(selectedPages.map(readPage))).filter(
    Boolean,
  );
  for (const { url } of pages) checkedPages.add(url.href);
  if (!official) {
    const confirmed = pages.find((page) => isOfficialPage(page, profile));
    if (confirmed) await applySite(confirmed.url);
  }
  counts.push(...[facts.headcount, register.headcount].filter(Boolean));
  for (const page of pages.filter(
    (item) =>
      official &&
      !facts.identity.site_identity_conflict &&
      sameWebsite(official, item.url),
  )) {
    const parsed = websitePageData(page, websiteDomain(official.href), {
      includeEmail,
      employer: profile.name,
    });
    const identity = businessIdentity(page, parsed, profile.name);
    const declared = legalNameParts(identity.legal_name?.value);
    const expected = legalNameParts(
      profile.business_identity.legal_name?.value ?? profile.name,
    );
    if (
      declared.form &&
      expected.form &&
      (declared.brand !== expected.brand || declared.form !== expected.form)
    )
      continue;
    const industry = industryFact(page, parsed);
    if (industry) industryCandidates.push(industry);
    texts.push(...businessText(page, parsed));
    if (followup?.office)
      officeQuotes.push(...officeDutyExcerpts(page, parsed));
    if (Object.keys(identity).length)
      facts.identity = { ...identity, ...facts.identity };
    if (
      parsed.businessPhone &&
      (!facts.phone || facts.phone === parsed.businessPhone.value)
    ) {
      facts.identity.business_phone = parsed.businessPhone;
    }
    for (const field of includeEmail ? ["phone", "email"] : ["phone"]) {
      if (parsed[field] && !facts[field]) {
        facts[field] = parsed[field];
        facts[`${field}_source_url`] = page.url.href;
      }
    }
    counts.push(
      ...parsed.headcounts.map((candidate) =>
        liveCompanyHeadcount(candidate, page.url),
      ),
    );
    if (
      parsed.employeeRanges.length &&
      !/karriere|careers?|\/jobs?\b/iu.test(page.url.pathname)
    )
      ranges.push(...parsed.employeeRanges);
    if (followup?.signal || followup?.office) {
      facts.newsLinks = [
        ...new Set([...(facts.newsLinks ?? []), ...companyNewsLinks(page)]),
      ].slice(0, 12);
      if (
        careersPath.test(page.url.pathname) ||
        trainingPage.test(page.url.pathname)
      ) {
        facts.identity.training_benefit ??=
          trainingBenefit(parsed.mainText ?? parsed.plain, page.url) ??
          undefined;
      }
      facts.identity.training_benefit ??=
        publishedTraining(parsed.mainText ?? parsed.plain, page.url) ??
        undefined;
      if (careersPath.test(page.url.pathname)) {
        facts.officialCareerLinks = [
          ...new Set([...(facts.officialCareerLinks ?? []), page.url.href]),
        ];
        (facts.postings ??= []).push(
          ...parsed.postings.map((posting) => ({
            page: page.url,
            posting,
            single: parsed.postings.length === 1,
            closed:
              parsed.postings.length === 1 &&
              vacancyClosed(parsed.mainText ?? parsed.plain),
          })),
        );
        const external = parsed.anchors
          .map(({ href }) => publicWebsiteUrl(href, page.url))
          .filter((url) => url && !sameWebsite(official, url))
          .map(({ href }) => href);
        facts.careerLinks = [
          ...new Set([...(facts.careerLinks ?? []), ...external]),
        ];
      }
      const initiative = readCompanyInitiative(page, {
        linkedNews: linkedNews.has(page.url.href),
      });
      if (
        initiative &&
        (!facts.identity.digital_initiative ||
          initiativeEvidenceDate(initiative) >
            initiativeEvidenceDate(facts.identity.digital_initiative))
      ) {
        facts.identity.digital_initiative = initiative;
      }
    }
  }
  facts.identity = { ...facts.identity, ...register.identity };
  if (register.identity?.industry)
    industryCandidates.unshift(register.identity.industry);
  for (const field of includeEmail ? ["phone", "email"] : ["phone"])
    if (register.contact?.[field] && !facts[field]) {
      facts[field] = register.contact[field];
      facts[`${field}_source_url`] = register.contact[`${field}_source_url`];
    }
  if (!hasFreshCount()) {
    const jobCounts = jobs.flatMap((job) => job.headcounts ?? []);
    const wikiCounts =
      wikiData?.headcounts.filter((count) => count.observed_on) ?? [];
    const datedCounts = counts.filter(
      (count) => count.checked_on || count.observed_on,
    );
    const fallbackCounts = [...jobCounts, ...wikiCounts];
    const conflict =
      facts.identity.employee_conflict ??
      headcountConflict(datedCounts.length ? datedCounts : fallbackCounts);
    if (conflict) {
      facts.identity.employee_conflict = conflict;
      delete facts.headcount;
    } else {
      facts.headcount =
        chooseCount(datedCounts) ??
        chooseCount(fallbackCounts) ??
        chooseCount(counts);
      if (
        profile.business_identity?.employee_conflict &&
        !facts.headcount?.approximate &&
        (facts.headcount?.observed_on || facts.headcount?.checked_on)
      ) {
        facts.identity.employee_conflict = null;
      }
    }
  }
  return finish();
}
