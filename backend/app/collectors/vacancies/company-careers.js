/**
 * SIGNAL-FIRST: Find active public vacancies on an employer's own pages and follow eligible
 * hosted board links.
 */

import { titleSignals, visibleJobText } from "./signals.js";
import { trainingBenefit } from "../websites/company-news.js";
import { acceptsApplications } from "./hosted-careers.js";
import { vacancyClosed } from "./job-evidence.js";
import { germanJobLocation } from "./ats-postings.js";
import {
  entities,
  internalHtml,
  links,
  structuredData,
} from "../websites/html.js";
import { publicWebsiteUrl, sameWebsite } from "../websites/public-website.js";

const careerSection =
  "karriere|careers?|jobs?|jobangebote?|stellenangebote?|stellenanzeigen?|vacancies|offene[-_](?:stellen|positionen)";
/**
 * SIGNAL-FIRST: Classify likely career paths so a bounded crawl can prioritize pages with vacancy
 * evidence.
 */
export const careersPath = new RegExp(
  `/(?:${careerSection})(?:[\\/_-]|\\.html?$|$)`,
  "iu",
);
const careerIndex = new RegExp(
  `/(?:${careerSection}|jobportal|(?:karriere|jobs?)[-_]bei[-_][^/]+)(?:\\.html?|/)?$`,
  "iu",
);
const jobNodes = /(?:^|\/)JobPosting$/i;
const closed =
  /(?:keine offenen stellen|keine stellenangebote|no open (?:positions|vacancies))/iu;
const roleTitle =
  /assistenz|buchhalt|sachbearbeit|finance|marketing|kaufmännisch|logistik|management|vertrieb|disposition|werkstudent|praktikum|ingenieur|entwickl|consultant|koordinator|planer/iu;

function isIndex(url) {
  return careerIndex.test(url.pathname);
}

/**
 * BUYING SIGNALS: Derive a posting candidate from visible first-party text when role, scope and
 * application activity support it.
 */
function visibleRole({ url, html }, employer, confirmedCity, inlineHeading) {
  const body = internalHtml(html).match(
    /<(?:main|article)\b[^>]*>([\s\S]*)<\/(?:main|article)>/iu,
  )?.[1];
  if (!body) return [];
  const text = entities(visibleJobText(body));
  const title = body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/iu)?.[1];
  const heading =
    inlineHeading ?? (title ? entities(visibleJobText(title)).trim() : "");
  const place = text.match(
    /(?:standort|arbeitsort|location|einsatzort)\s*[:\-]?\s*([^\n]{2,100})/iu,
  )?.[1];
  const jobLocation = germanJobLocation(place, confirmedCity);
  if (
    !heading ||
    !jobLocation ||
    !(roleTitle.test(heading) || titleSignals(heading).length)
  )
    return [];
  return [
    {
      title: heading,
      url: url.href,
      hiringOrganization: { name: employer },
      jobLocation,
      description: text,
    },
  ];
}

function inlineOpenJobs({ url, html }, employer, confirmedCity) {
  const body = internalHtml(html).match(
    /<(?:main|article)\b[^>]*>([\s\S]*)<\/(?:main|article)>/iu,
  )?.[1];
  if (!body) return [];
  const activeSection =
    /(?:unsere offenen stellen|aktuelle (?:stellenangebote|stellenanzeigen)|open positions|current vacancies)/iu.exec(
      body,
    );
  if (!activeSection) return [];
  const section = body.slice(activeSection.index);
  const headings = [
    ...section.matchAll(/<(h[2-5]|summary)\b[^>]*>([\s\S]*?)<\/\1>/giu),
  ];
  return headings.slice(0, 20).flatMap((node, index) => {
    const heading = entities(visibleJobText(node[2])).trim();
    const content = section.slice(
      node.index,
      headings[index + 1]?.index ?? section.length,
    );
    if (!acceptsApplications(content)) return [];
    return visibleRole(
      { url, html: "<main>" + content + "</main>" },
      employer,
      confirmedCity,
      heading,
    );
  });
}

/**
 * SIGNAL-FIRST: Read verified first-party career pages, direct details and linked hosted sites.
 * Use the employer identity and city when interpreting listings.
 */
export async function collectEmployerPostings(
  careerLinks,
  site,
  employer,
  readPage,
  verifiedIdentity,
  confirmedCity,
) {
  const official = [...new Set(careerLinks ?? [])]
    .map((link) => publicWebsiteUrl(link))
    .filter(
      (url) => url && sameWebsite(site, url) && careersPath.test(url.pathname),
    );
  const indexes = official.filter(isIndex).slice(0, 2);
  if (!indexes.length && verifiedIdentity)
    indexes.push(new URL("/karriere", site), new URL("/stellenangebote", site));
  const pages = (await Promise.all(indexes.map(readPage))).filter(
    (page) => page && sameWebsite(site, page.url),
  );
  const current = pages.filter(({ html }) => !closed.test(internalHtml(html)));
  const result = current.flatMap(({ url, html }) => {
    const jobs = structuredData(html, jobNodes);
    const visible = verifiedIdentity
      ? inlineOpenJobs({ url, html }, employer, confirmedCity)
      : [];
    return [...jobs, ...visible].map((posting) => ({
      page: url,
      posting,
      single: jobs.length === 1,
      ...(posting.url && { activeSource: "employer_listing" }),
    }));
  });
  const linksToJobs = current.flatMap(({ url, html }) =>
    links(internalHtml(html)).flatMap(({ href, label }) => {
      const target = publicWebsiteUrl(href, url);
      if (
        !target ||
        !sameWebsite(site, target) ||
        target.href === url.href ||
        isIndex(target) ||
        (!careersPath.test(target.pathname) &&
          !roleTitle.test(label) &&
          !titleSignals(label).length)
      )
        return [];
      return [
        {
          target,
          label,
          strength:
            titleSignals(label).length * 2 + Number(roleTitle.test(label)),
        },
      ];
    }),
  );
  // Some company homepages link straight to a vacancy, and some career landing pages use
  // nested paths. Read those first-party links within the same detail-page budget.
  const direct = official
    .filter((url) => !isIndex(url))
    .map((target) => ({
      target,
      strength:
        1 + titleSignals(target.pathname.replaceAll(/[-_/]/gu, " ")).length * 2,
    }));
  const detail = [
    ...new Map(
      [...direct, ...linksToJobs].map((item) => [item.target.href, item]),
    ).values(),
  ]
    .sort((a, b) => b.strength - a.strength)
    .slice(0, 4);
  for (const page of (
    await Promise.all(detail.map(({ target }) => readPage(target)))
  ).filter(Boolean)) {
    if (!sameWebsite(site, page.url)) continue;
    const closed = vacancyClosed(
      visibleJobText(internalHtml(page.html)).replace(/\s+/gu, " "),
    );
    if (!closed && !acceptsApplications(page.html)) continue;
    const structured = structuredData(page.html, jobNodes);
    const postings = structured.length
      ? structured
      : verifiedIdentity && !closed
        ? visibleRole(page, employer, confirmedCity)
        : [];
    result.push(
      ...postings.map((posting) => ({
        page: page.url,
        posting,
        single: postings.length === 1,
        closed,
        ...(!closed && { activeSource: "employer_listing" }),
      })),
    );
  }
  const training = current
    .map(({ html, url }) => {
      const body = internalHtml(html);
      return trainingBenefit(
        body.match(/<main\b[^>]*>([\s\S]*)<\/main>/iu)?.[1] ?? body,
        url,
      );
    })
    .find(Boolean);
  return { postings: result, training: training || null };
}
