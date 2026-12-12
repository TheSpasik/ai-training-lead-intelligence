/**
 * DATA ENRICHMENT: Parse and crawl selected first-party pages for organization contacts, company
 * facts and links to stronger evidence.
 */

import {
  centralContact,
  germanMobile,
  organizationEmail,
  organizationPhone,
} from "../evidence/organization-contacts.js";
import {
  publicWebsiteUrl,
  readPublicWebsitePage,
  sameWebsite,
} from "./public-website.js";
import {
  currentHeadcountLowerBound,
  employeeCountCandidates,
  employeeRangeCandidates,
  employeeRangeConflict,
  headcountChoices,
  headcountConflict,
  liveCompanyHeadcount,
  publishedEmployeeEstimate,
} from "../evidence/headcount.js";
import { businessIdentity } from "../evidence/business-identity.js";
import { businessText, industryFact } from "../evidence/industry.js";

import { entities, links, internalHtml, structuredData } from "./html.js";
import {
  companyNewsLinks,
  companyNewsPath,
  initiativeEvidenceDate,
  publishedTraining,
  readCompanyInitiative,
  trainingBenefit,
  trainingPage,
} from "./company-news.js";
import { companyFeedLinks } from "./company-feeds.js";
import { careersPath } from "../vacancies/company-careers.js";
import { vacancyClosed } from "../vacancies/job-evidence.js";
import { legalNameParts } from "../evidence/company-identity.js";
import { officeDutyExcerpts, officePage } from "../evidence/office-work.js";

/**
 * TARGETED RESEARCH: Prioritize contact and legal links so the short crawl can find the company's
 * central business details.
 */
const contactPage =
  /(?:^|[\s/_-])(?:kontakt(?:ieren)?|contact(?:-us)?|impressum|imprint|legal[- ]notice|get[- ]in[- ]touch|kundenservice|customer[- ]service|standorte|locations|über[- ]uns|about[- ]us)(?=$|[\s/_.-])/iu;
const mainContactPath =
  /kontakt|contact|impressum|imprint|legal-notice|in-touch/iu;
const companyInfoPath =
  /(?:^|[\s/_-])(?:über|ueber|uber-uns|about(?:[- ]us)?|unternehmen|company|team|kennzahlen|firmenprofil|zahlen(?:[- ]und[- ]fakten)?|fakten|facts|presse|press|leistungen|services|produkte|products|angebot|lösungen|loesungen|solutions|karriere|careers?|jobs?|stellenangebote|geschichte|leitung|unternehmensleitung|geschäftsführung|geschaeftsfuehrung|management)(?=$|[\s/_.-])/iu;
const factsPath =
  /kennzahlen|zahlen|facts|firmenprofil|unternehmensprofil|groundingpage|geschäftsbericht|geschaeftsbericht|jahresbericht|\/team\/?$|\/presse\/?$|\/press\/?$|\/about(?:-us)?\/?$|\/unternehmen\/?$/iu;
const organisationInfoPath =
  /\/unternehmen\/|\/(?:ueber-uns|über-uns|unser-unternehmen|wer-wir-sind|gruppe|group|beteiligungen|konzernstruktur)(?:\/|$)/iu;
const faxOrMobile = /(?:\bfax\b|telefax|whatsapp|\bmobil\b|\bmobile\b)/i;
const personnelPage =
  /\/(?:team|ansprechpartner|mitarbeitende|management|geschaeftsfuehrung)(?:[\/_.-]|$)/iu;
const personalPhoneLabel =
  /\b(?:durchwahl|direktwahl|diensthandy|persönlich(?:e[rsnm]?)?|datenschutzbeauftragte|personalabteilung|pressesprecher|bewerbung|recruiting|direct dial)\b/iu;
/**
 * SOURCE VALIDATION: Recognize organization-level contact categories in structured metadata
 * before selecting a public number.
 */
const centralContactPoint =
  /^(?:general(?: inquiries)?|customer (?:service|support)|switchboard|zentrale|office|reception|kontakt|unternehmenskontakt|telefonzentrale|hauptnummer|main office)$/iu;

/**
 * DATA ENRICHMENT: Parse a fetched page with employer and domain context. Return text, structured
 * organization facts, contact candidates and scope information for research.
 */
export function websitePageData(
  page,
  domain,
  { includeEmail = true, employer } = {},
) {
  const html = internalHtml(page.html);
  const anchors = links(html);
  const plain = entities(
    html
      .replace(
        /<\/?(?:address|br|dd|div|dt|footer|li|p|td|th|tr|section|h[1-6])\b[^>]*>/gi,
        "\n",
      )
      .replace(/<[^>]*>/g, " "),
  );
  const mainHtml = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/iu)?.[1];
  const mainText = mainHtml
    ? entities(
        mainHtml
          .replace(/<(nav|aside|footer)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
          .replace(/<\/?(?:div|h[1-6]|li|p|section|br)\b[^>]*>/gi, "\n")
          .replace(/<[^>]*>/g, " "),
      )
    : undefined;
  const legal = /impressum|imprint|legal-notice/iu.test(page.url.pathname);
  const contacts = legal
    ? plain.split(
        /\n\s*(?:Datenschutzbeauftragte|Aufsichtsbehörde|zuständige Aufsicht|data protection officer)/iu,
      )[0]
    : plain;
  const offices = structuredData(
    page.html,
    /(?:^|\/)(?:Organization|Corporation|LocalBusiness|MedicalBusiness|ProfessionalService|FinancialService|Store|Manufacturer)$/i,
  );
  const expected = employer && legalNameParts(employer);
  const scope = expected
    ? offices.filter((office) => {
        const declared = legalNameParts(office.legalName ?? office.name);
        return (
          declared.brand === expected.brand &&
          (!expected.form || expected.form === declared.form)
        );
      })
    : offices;
  const postings = structuredData(page.html, /(?:^|\/)JobPosting$/i);
  const ownedOffices = scope.length ? scope : expected ? [] : offices;
  const contactPoints = ownedOffices
    .flatMap(({ contactPoint }) => [contactPoint].flat())
    .filter(
      (point) => point && centralContactPoint.test(point.contactType ?? ""),
    );
  const mainContacts = [...ownedOffices, ...contactPoints];
  const emails = [];
  if (includeEmail) {
    const emailText =
      contacts
        .replace(/\s*(?:\[at\]|\(at\)|\[ät\]|\(ät\))\s*/gi, "@")
        .replace(/\s*(?:\[dot\]|\(dot\)|\[punkt\]|\(punkt\))\s*/gi, ".")
        .match(/[\p{L}\p{N}_.+'-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu) ?? [];
    const mailLinks = anchors
      .map(({ href }) => href)
      .filter((href) => /^mailto:/i.test(href));
    const structuredEmail = mainContacts
      .map((office) => office.email)
      .filter((value) => typeof value === "string");
    emails.push(
      ...[...mailLinks, ...emailText, ...structuredEmail]
        .map((address) => organizationEmail(address, [domain]))
        .filter(Boolean),
    );
  }
  const email =
    emails.find((address) =>
      /^(?:info|kontakt|contact|office|zentrale)@/.test(address),
    ) ??
    emails.find(
      (address) => !/^(?:jobs|careers?|karriere|bewerbung)@/.test(address),
    );

  const phoneText = personnelPage.test(page.url.pathname)
    ? []
    : [
        ...contacts.matchAll(
          /\b(?:Telefon(?:zentrale)?|Phone|Tel\.?|Zentrale|Switchboard)\s*[:.]?\s*((?:\+|00|0)[\d .()\/\-]*\d)/gi,
        ),
      ]
        .filter(
          ({ index }) =>
            !personalPhoneLabel.test(
              contacts.slice(Math.max(0, index - 75), index),
            ),
        )
        .map(([, phone]) => phone);
  const faxPrefix = /(?:fax|whatsapp|mobil(?:e|telefon)?)\s*:?\s*$/i;
  const phoneLinks = personnelPage.test(page.url.pathname)
    ? []
    : anchors
        .filter(
          ({ href, label, prefix }) =>
            /^tel:/i.test(href) &&
            !faxOrMobile.test(label) &&
            !faxPrefix.test(prefix) &&
            !personalPhoneLabel.test(label + " " + prefix),
        )
        .map(({ href }) => href);
  const normalizePhones = (values) => [
    ...new Set(
      values
        .map(organizationPhone)
        .filter((value) => value && !germanMobile.test(value)),
    ),
  ];
  const contactHeadingPhone = legal
    ? [
        ...contacts.matchAll(
          /^(?:[ \t]*(?:Kontakt|Contact|Telefonzentrale|Unternehmenskontakt)[ \t]*:?)[\r\n\s]+((?:\+|00|0)[\d .()\/-]+\d)[ \t]*$/gimu,
        ),
      ].map(([, phone]) => phone)
    : [];
  const labeled = normalizePhones([
    ...phoneText,
    ...contactHeadingPhone,
    ...mainContacts
      .map((office) => office.telephone)
      .filter((value) => typeof value === "string"),
  ]);
  const linked = normalizePhones(phoneLinks);
  const lines = contacts
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean);
  const central = new Map();
  function addCentral(label, raw) {
    const value = typeof raw === "string" && organizationPhone(raw);
    if (value) central.set(value, label.trim() + " · " + value);
  }
  for (const [index, line] of lines.entries()) {
    const match = /^(.{3,42}?)\s*[:–]?\s*([+0][\d .()/-]+\d)\s*$/u.exec(line);
    if (match && centralContact.test(match[1].trim()))
      addCentral(match[1], match[2]);
    if (centralContact.test(line.replace(/:$/u, "")))
      addCentral(line, lines[index + 1]);
  }
  for (const { href, label, prefix } of anchors) {
    if (
      /^tel:/iu.test(href) &&
      !faxPrefix.test(prefix) &&
      (centralContact.test(label.replace(/:$/u, "").trim()) ||
        centralContact.test(prefix.replace(/:$/u, "").trim()))
    ) {
      addCentral(
        centralContact.test(label.replace(/:$/u, "").trim()) ? label : prefix,
        href,
      );
    }
  }
  for (const point of contactPoints.filter(({ contactType }) =>
    centralContact.test(contactType),
  )) {
    addCentral(point.contactType, point.telephone);
  }
  const centralPhone = central.size === 1 ? [...central.keys()][0] : null;
  const phone =
    centralPhone ??
    (labeled.length === 1
      ? labeled[0]
      : labeled.length === 0 && linked.length === 1
        ? linked[0]
        : null);
  const businessPhone = centralPhone && {
    value: centralPhone,
    excerpt: central.get(centralPhone),
    source_url: page.url.href,
    basis: "explicit_switchboard",
  };
  const numbers = [...new Set([...labeled, ...linked])].slice(0, 12);
  const phoneCandidates = numbers.map((value) => ({
    value,
    context:
      lines
        .find(
          (line) =>
            organizationPhone(line.match(/[+0][\d .()/\-]*\d/)?.[0] ?? "") ===
            value,
        )
        ?.trim()
        .slice(0, 160) ?? "",
    source_url: page.url.href,
  }));
  const headings = [
    ...html.matchAll(/<(title|h1|h2)\b[^>]*>([^]*?)<\/\1\s*>/gi),
  ]
    .slice(0, 12)
    .map(([, tag, body]) => ({
      tag: tag.toLowerCase(),
      text: entities(body.replace(/<[^>]*>/g, " "))
        .replace(/\s+/gu, " ")
        .trim(),
    }));
  const heading = headings
    .filter(({ tag }) => tag !== "h2")
    .map(({ text }) => text)
    .join(" ");
  const description = [...page.html.matchAll(/<meta\b([^>]+)>/gi)]
    .slice(0, 100)
    .map(([, attributes]) => attributes)
    .filter((attributes) =>
      /(?:name|property)\s*=\s*["'](?:description|og:description)["']/i.test(
        attributes,
      ),
    )
    .map((attributes) =>
      /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes),
    )
    .filter(Boolean)
    .map((match) => entities(match[1] ?? match[2]))
    .join(" ")
    .slice(0, 900);
  return {
    anchors,
    email,
    phone,
    businessPhone,
    phoneCandidates,
    heading,
    headings,
    description,
    plain,
    mainText,
    organizations: offices,
    postings,
    headcounts: employeeCountCandidates(plain, page.url.href, scope),
    employeeRanges: employeeRangeCandidates(plain, page.url.href, scope),
  };
}

/**
 * DATA ENRICHMENT: Read a limited set of relevant pages on the official site. Return sourced
 * observations according to the requested fact types and crawl depth.
 */
export async function findWebsiteContacts(
  website,
  readPage = readPublicWebsitePage,
  {
    deep = false,
    includeHeadcount = false,
    includeIdentity = false,
    includePostings = false,
    includeEmail = true,
    includeResearchEvidence = false,
    employer,
  } = {},
) {
  const start = publicWebsiteUrl(website);
  if (!start) return null;
  const root = new URL("/", start);
  const homepage =
    (await readPage(start)) ??
    (start.href === root.href ? null : await readPage(root));
  if (!homepage && !deep) return null;
  const entryPage = homepage ?? { url: root, html: "" };
  const domain = start.hostname.replace(/^www\./, "");
  const first = websitePageData(entryPage, domain, { includeEmail, employer });
  const found = {};
  const candidates = new Map();
  const visited = new Set([start.href, entryPage.url.href]);
  const limit = includeHeadcount ? 10 : deep ? 7 : 2;
  const addLink = (href, base, label = "") => {
    const url = publicWebsiteUrl(href, base);
    let path = url?.pathname;
    try {
      if (path) path = decodeURI(path);
    } catch {
      /* Leave a malformed encoded path untouched. */
    }
    const relevant =
      url &&
      ((includePostings &&
        (companyNewsPath(url) ||
          trainingPage.test(path) ||
          careersPath.test(path))) ||
        (includeIdentity && officePage.test(path)) ||
        (includeHeadcount && factsPath.test(path)) ||
        [path, label].some(
          (part) =>
            contactPage.test(part) ||
            ((includeHeadcount || includeIdentity) &&
              (companyInfoPath.test(part) || organisationInfoPath.test(part))),
        ));
    if (relevant && sameWebsite(start, url) && !visited.has(url.href)) {
      candidates.set(url.href, url);
    }
  };
  for (const { href, label } of first.anchors)
    addLink(href, entryPage.url, label);
  for (const path of ["/kontakt", "/impressum"]) {
    if (candidates.size < limit) addLink(path, entryPage.url);
  }
  if (
    includeHeadcount &&
    ![...candidates.values()].some((url) => companyInfoPath.test(url.pathname))
  ) {
    for (const path of [
      "/unternehmen",
      "/ueber-uns",
      "/about-us",
      "/team",
      "/presse",
    ])
      addLink(path, entryPage.url);
  }
  const parsedPages = [];
  let remaining = limit;
  let careerChecked = false;
  let officeChecked = false;
  let newsChecked = 0;
  while (
    remaining > 0 &&
    candidates.size &&
    (deep || (includeEmail && !first.email) || !first.phone)
  ) {
    const pending = [...candidates.values()];
    if (deep) {
      const rank = (url) =>
        4 * Number(mainContactPath.test(url.pathname)) +
        3 * Number(includeHeadcount && factsPath.test(url.pathname)) +
        Number(companyInfoPath.test(url.pathname)) +
        3 * Number(includeIdentity && organisationInfoPath.test(url.pathname)) +
        3 *
          Number(
            includeIdentity &&
              /impressum|imprint|legal-notice/i.test(url.pathname),
          ) +
        5 *
          Number(
            includeIdentity &&
              !officeChecked &&
              officePage.test(url.pathname) &&
              !mainContactPath.test(url.pathname),
          ) +
        4 * Number(includePostings && trainingPage.test(url.pathname)) +
        6 *
          Number(
            includePostings && !careerChecked && careersPath.test(url.pathname),
          ) +
        4 * Number(includePostings && newsChecked < 2 && companyNewsPath(url));
      pending.sort((a, b) => rank(b) - rank(a));
    }
    const batch = pending.slice(0, Math.min(remaining, 2));
    for (const url of batch) {
      visited.add(url.href);
      candidates.delete(url.href);
      careerChecked ||= careersPath.test(url.pathname);
      officeChecked ||=
        officePage.test(url.pathname) && !mainContactPath.test(url.pathname);
      if (companyNewsPath(url)) newsChecked++;
    }
    remaining -= batch.length;
    for (const page of (await Promise.all(batch.map(readPage))).filter(
      Boolean,
    )) {
      visited.add(page.url.href);
      candidates.delete(page.url.href);
      const parsed = websitePageData(page, domain, { includeEmail, employer });
      parsedPages.push({ page, parsed });
      if (deep)
        for (const { href, label } of parsed.anchors)
          addLink(href, page.url, label);
    }
    if (!deep) break;
  }
  const phoneCandidates = [];
  const pages = [...parsedPages, { page: entryPage, parsed: first }];
  const central = pages
    .map(({ parsed }) => parsed.businessPhone)
    .filter(Boolean);
  const businessPhone =
    new Set(central.map(({ value }) => value)).size === 1 ? central[0] : null;
  for (const { page, parsed } of pages) {
    phoneCandidates.push(...parsed.phoneCandidates);
    for (const field of ["email", "phone"]) {
      if (!found[field] && parsed[field]) {
        found[field] = parsed[field];
        found[`${field}_source_url`] = page.url.href;
      }
    }
  }
  if (includeIdentity) {
    found.postings = pages.flatMap(({ page, parsed }) =>
      parsed.postings.map((posting) => ({
        page: page.url,
        posting,
        single: parsed.postings.length === 1,
        closed:
          parsed.postings.length === 1 &&
          careersPath.test(page.url.pathname) &&
          vacancyClosed(parsed.mainText ?? parsed.plain),
      })),
    );
    found.careerLinks = [
      ...new Set(
        pages.flatMap(({ page, parsed }) =>
          parsed.anchors
            .map(({ href }) => publicWebsiteUrl(href, page.url))
            .filter(Boolean)
            .filter((url) => !sameWebsite(start, url))
            .map(({ href }) => href),
        ),
      ),
    ];
    found.identity = Object.assign(
      {},
      ...pages
        .map(({ page, parsed }) => businessIdentity(page, parsed, employer))
        .reverse(),
    );
    if (businessPhone) {
      found.phone = businessPhone.value;
      found.phone_source_url = businessPhone.source_url;
      found.identity.business_phone = businessPhone;
    }
    found.officialCareerLinks = [
      ...new Set(
        pages.flatMap(({ page, parsed }) =>
          parsed.anchors
            .map(({ href }) => publicWebsiteUrl(href, page.url))
            .filter(
              (url) =>
                url &&
                sameWebsite(start, url) &&
                careersPath.test(url.pathname),
            )
            .map((url) => url.href),
        ),
      ),
    ];
    if (includePostings) {
      found.feedLinks = [
        ...new Set(pages.flatMap(({ page }) => companyFeedLinks(page))),
      ];
      found.newsLinks = [
        ...new Set(pages.flatMap(({ page }) => companyNewsLinks(page))),
      ].slice(0, 12);
      const benefit =
        pages
          .filter(
            ({ page }) =>
              careersPath.test(page.url.pathname) ||
              trainingPage.test(page.url.pathname),
          )
          .map(({ page, parsed }) =>
            trainingBenefit(parsed.mainText ?? parsed.plain, page.url),
          )
          .find(Boolean) ??
        pages
          .map(({ page, parsed }) =>
            publishedTraining(parsed.mainText ?? parsed.plain, page.url),
          )
          .find(Boolean);
      if (benefit) found.identity.training_benefit = benefit;
      const initiative = pages
        .map(({ page }) => readCompanyInitiative(page))
        .filter(Boolean)
        .sort((a, b) =>
          initiativeEvidenceDate(b).localeCompare(initiativeEvidenceDate(a)),
        )[0];
      if (initiative) found.identity.digital_initiative = initiative;
    }
    found.identity.website_unavailable =
      homepage || parsedPages.length
        ? null
        : { value: "Website nicht abrufbar", source_url: start.href };
    if (
      homepage &&
      first.plain.trim().length < 90 &&
      !first.organizations.length &&
      /<script[^>]+src=/iu.test(homepage.html)
    ) {
      found.identity.website_text_limited = {
        value: "js_only_or_empty_shell",
        source_url: homepage.url.href,
      };
    }
    const industries = pages
      .map(({ page, parsed }) => industryFact(page, parsed))
      .filter(Boolean);
    const published = industries.find(({ basis }) => basis === "published");
    const homepageIndustry = industryFact(entryPage, first);
    const industry =
      published ??
      (homepageIndustry?.value
        ? homepageIndustry
        : industries.find(({ value }) => value));
    if (industry) found.identity.industry = industry;
    found.industry_candidates = industries;
    found.business_text = [{ page: entryPage, parsed: first }, ...parsedPages]
      .flatMap(({ page, parsed }) => businessText(page, parsed))
      .sort(
        (a, b) =>
          Number(Boolean(b.purpose || b.owned_product || b.owned_operation)) -
          Number(Boolean(a.purpose || a.owned_product || a.owned_operation)),
      )
      .slice(0, 24);
    const ranges = pages
      .filter(
        ({ page }) =>
          !/karriere|career|\/jobs?\b|\/[12]\d{3}\//iu.test(page.url.pathname),
      )
      .flatMap(({ parsed }) => parsed.employeeRanges);
    const conflict = employeeRangeConflict(ranges);
    if (conflict) found.identity.employee_conflict = conflict;
    else if (ranges.length) found.identity.employee_range = ranges[0];
    const lowerBound = pages
      .map(({ page, parsed }) =>
        currentHeadcountLowerBound(page.url, parsed.plain),
      )
      .find(Boolean);
    if (lowerBound) found.identity.employee_lower_bound = lowerBound;
  }
  const uniquePhones = new Map(
    phoneCandidates
      .filter((item) => item.context)
      .map((item) => [item.value, item]),
  );
  if (includeResearchEvidence) {
    found.checkedPages = [...visited];
    found.pendingPages = [...candidates.keys()].slice(0, 18);
    if (includeIdentity && !found.identity.office_work) {
      found.office_quotes = pages
        .flatMap(({ page, parsed }) => officeDutyExcerpts(page, parsed))
        .slice(0, 6);
    }
    if (!found.phone && uniquePhones.size > 1)
      found.phoneChoices = [...uniquePhones.values()].slice(0, 8);
  }
  // HEADCOUNT: Keep the smaller crawl budget for a known count and reconcile fresh employee evidence already present on fetched pages.
  if (includeHeadcount || includeIdentity) {
    const candidates = pages.flatMap(({ page, parsed }) =>
      parsed.headcounts.map((candidate) =>
        liveCompanyHeadcount(candidate, page.url),
      ),
    );
    const counts = headcountChoices(candidates);
    const estimate = publishedEmployeeEstimate(candidates);
    const conflict = headcountConflict(candidates);
    if (estimate && includeIdentity)
      found.identity.employee_estimate = estimate;
    if (conflict && includeIdentity)
      found.identity.employee_conflict = conflict;
    if (!conflict && counts.length === 1) found.headcount = counts[0];
  }
  return found;
}
