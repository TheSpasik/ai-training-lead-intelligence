/**
 * SOURCE VALIDATION: Validate human-submitted evidence against the company's official site before
 * it can supplement qualification.
 */

import { organizationPhone } from "../../collectors/evidence/organization-contacts.js";
import { businessIdentity } from "../../collectors/evidence/business-identity.js";
import { legalNameParts } from "../../collectors/evidence/company-identity.js";
import {
  businessText,
  industryFact,
} from "../../collectors/evidence/industry.js";
import {
  employeeCountCandidates,
  employeeRangeCandidates,
  liveCompanyHeadcount,
} from "../../collectors/evidence/headcount.js";
import { explicitOfficeDuty } from "../../collectors/evidence/office-work.js";
import {
  publishedTraining,
  readCompanyInitiative,
  trainingBenefit,
  trainingPage,
} from "../../collectors/websites/company-news.js";
import { careersPath } from "../../collectors/vacancies/company-careers.js";
import {
  readPublicWebsitePage,
  publicWebsiteUrl,
  sameWebsite,
} from "../../collectors/websites/public-website.js";
import { websitePageData } from "../../collectors/websites/website-contacts.js";
import { classifyBusiness } from "./business-classification.js";
import { scoring } from "../../config/lead-rules.js";

/**
 * QUALIFICATION: List the supported manual checks. Each has a field-specific verification path.
 */
export const manualFields = [
  "seat",
  "headcount",
  "core_activity",
  "office",
  "phone",
  "signal",
];
const clean = (text) => text.replace(/\s+/gu, " ").trim();

/**
 * SOURCE VALIDATION: Reread the official source for a supplied value, quote and observation date.
 * Return a verified fact only if the page, entity and field all support it.
 */
export async function verifyManualEvidence(
  company,
  field,
  input,
  readPage = readPublicWebsitePage,
  now = new Date(),
) {
  const { value, quote, source_url, observed_on } = input ?? {};
  const today = now.toISOString().slice(0, 10);
  if (
    !manualFields.includes(field) ||
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 200 ||
    typeof quote !== "string" ||
    quote.trim().length < 8 ||
    quote.length > 380 ||
    quote.includes("@") ||
    typeof source_url !== "string" ||
    source_url.length > 1024 ||
    typeof observed_on !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(observed_on) ||
    !Number.isFinite(Date.parse(observed_on)) ||
    new Date(observed_on).toISOString().slice(0, 10) !== observed_on ||
    observed_on > today
  )
    return null;
  const official = publicWebsiteUrl(company.website);
  const source = publicWebsiteUrl(source_url);
  if (
    !official ||
    !source ||
    !sameWebsite(official, source) ||
    company.business_identity?.site_identity_conflict
  )
    return null;
  const page = await readPage(source);
  if (!page || !sameWebsite(official, page.url)) return null;
  const parsed = websitePageData(page, page.url.hostname, {
    employer: company.name,
    includeEmail: false,
  });
  const expected = legalNameParts(
    company.business_identity?.legal_name?.value ?? company.name,
  );
  const declared = legalNameParts(
    businessIdentity(page, parsed, company.name).legal_name?.value,
  );
  if (
    expected.form &&
    declared.form &&
    (expected.form !== declared.form || expected.brand !== declared.brand)
  )
    return null;
  const excerpt = clean(quote);
  const sourceLink = page.url.href;
  if (!clean(parsed.plain).includes(excerpt)) return null;
  const match = await supportedFact(
    company,
    field,
    value.trim(),
    excerpt,
    page,
    parsed,
    observed_on,
    now,
  );
  return (
    match && {
      value: value.trim(),
      quote: excerpt,
      source_url: sourceLink,
      observed_on,
      verified_at: now.toISOString(),
      provenance: "manual_public_source",
      fact: match,
    }
  );
}

/**
 * SOURCE VALIDATION: Interpret the exact quote through the relevant field parser so manual input
 * cannot bypass normal headcount, business or signal rules.
 */
async function supportedFact(
  company,
  field,
  value,
  quote,
  page,
  parsed,
  observedOn,
  now,
) {
  const source_url = page.url.href;
  const cited = (fact) => fact && clean(fact.value).includes(quote);
  if (field === "seat") {
    const identity = businessIdentity(page, parsed, company.name);
    if (
      identity.seat_country?.value === "DE" &&
      /^(?:DE|Deutschland)$/iu.test(value) &&
      /\b(?:Deutschland|Germany|(?:[A-Z]{1,2}-)?\d{5})\b/u.test(quote)
    )
      return identity.seat_country;
  }
  if (field === "headcount") {
    const range = employeeRangeCandidates(quote, source_url).find(
      (item) =>
        Number(value.split(/[–-]/u)[0]) === item.min &&
        Number(value.split(/[–-]/u)[1]) === item.max,
    );
    if (range) {
      const period = quote.match(
        /\b(?:stand|im geschäftsjahr|as of)\s*[: ]*(20\d{2})\b/iu,
      )?.[1];
      const published = liveCompanyHeadcount(
        { ...range, observed_on: period },
        page.url,
      );
      if (published.observed_on || published.checked_on)
        return { range: published };
    }
    const count = employeeCountCandidates(quote, source_url).find(
      (item) => item.count === Number(value) && !item.approximate,
    );
    const published = count && liveCompanyHeadcount(count, page.url);
    if (published?.observed_on || published?.checked_on)
      return { count: published };
  }
  if (
    field === "office" &&
    (explicitOfficeDuty(quote) ||
      cited(businessIdentity(page, parsed, company.name).office_work))
  ) {
    return { value: quote, source_url, basis: "manually_verified" };
  }
  if (
    field === "phone" &&
    parsed.businessPhone &&
    organizationPhone(value) === parsed.businessPhone.value &&
    organizationPhone(quote.match(/[+0][\d .()/-]+\d/u)?.[0] ?? "") ===
      parsed.businessPhone.value
  ) {
    return parsed.businessPhone;
  }
  if (field === "core_activity") {
    const result = await classifyBusiness(
      company,
      [industryFact(page, parsed)],
      businessText(page, parsed),
    );
    if (
      !result.industry_conflict &&
      result.it_core?.value === false &&
      cited(result.core_activity)
    ) {
      return { activity: result.core_activity, industry: result.industry };
    }
  }
  if (field === "signal") {
    const initiative = readCompanyInitiative(page, { today: now });
    if (
      (cited(initiative) || initiative?.status_excerpt?.includes(quote)) &&
      [initiative.observed_on, initiative.status_confirmed_on].includes(
        observedOn,
      )
    )
      return { digital_initiative: initiative };
    const content = parsed.mainText ?? parsed.plain;
    const benefit =
      (careersPath.test(page.url.pathname) ||
      trainingPage.test(page.url.pathname)
        ? trainingBenefit(content, page.url, now)
        : null) ?? publishedTraining(content, page.url, now);
    if (cited(benefit)) return { training_benefit: benefit };
  }
  return null;
}

/**
 * QUALIFICATION: Supplement unresolved checks with verified facts while preserving conflicts,
 * dates and established exclusions.
 */
export function withManualEvidence(company, baseline) {
  const facts = { ...company.business_identity };
  const result = { ...company, business_identity: facts };
  const website = publicWebsiteUrl(company.website);
  const applied = [];
  for (const { field, fact, source_url } of company.manual_evidence ?? []) {
    const check = field === "headcount" ? "size" : field;
    const source = publicWebsiteUrl(source_url);
    if (
      !website ||
      !source ||
      !sameWebsite(website, source) ||
      baseline.qualification_checks[check] ||
      applied.includes(field)
    )
      continue;
    if (field === "seat" && !facts.seat_conflict) facts.seat_country = fact;
    else if (
      field === "headcount" &&
      !facts.employee_conflict &&
      !facts.employee_lower_bound
    ) {
      if (fact.range) {
        const year = Number(
          (fact.range.observed_on ?? fact.range.checked_on)?.slice(0, 4),
        );
        const current = new Date().getUTCFullYear();
        if (
          !(year >= current - scoring.maxHeadcountAgeYears && year <= current)
        )
          continue;
        facts.employee_range ??= fact.range;
      }
      if (fact.count)
        Object.assign(result, {
          employee_count: fact.count.count,
          employee_count_as_of: fact.count.observed_on,
          employee_count_checked_on: fact.count.checked_on,
          employee_count_source_url: source_url,
          employee_count_approximate: false,
        });
    } else if (
      field === "core_activity" &&
      !facts.industry_conflict &&
      facts.it_core?.value !== true
    ) {
      facts.core_activity = fact.activity;
      facts.industry ??= fact.industry;
    } else if (field === "office") facts.office_work = fact;
    else if (field === "phone") {
      facts.business_phone = fact;
      result.contact = {
        ...company.contact,
        name: company.contact?.name ?? "Unternehmenskontakt",
        phone: fact.value,
        phone_source_url: source_url,
      };
    } else if (field === "signal") Object.assign(facts, fact);
    else continue;
    applied.push(field);
  }
  return { company: result, applied };
}
