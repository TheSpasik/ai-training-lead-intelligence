/**
 * TARGETED RESEARCH: Use official sitemap candidates to locate useful company facts beyond the
 * first crawl.
 */

import { entities } from "./html.js";
import {
  publicWebsiteUrl,
  readPublicWebsiteFeed,
  sameWebsite,
} from "./public-website.js";
import { careersPath } from "../vacancies/company-careers.js";
import {
  companyNewsPath,
  initiativeTopic,
  trainingPage,
} from "./company-news.js";
import { officePage } from "../evidence/office-work.js";

const companyFacts =
  /\/(?:zahlen[-_]und[-_]fakten|kennzahlen|company[-_]facts|firmenprofil|unternehmensprofil|groundingpage|factsheet|about[-_]us|ueber[-_]uns|über[-_]uns|unternehmen|team)(?:\/|\.html?$|$)/iu;
const companyContact =
  /\/(?:kontakt|contact|impressum|imprint|legal-notice)(?:\/|\.html?$|$)/iu;
const operations =
  /\/(?:leistungen|produkte|services|fertigung|manufaktur|unternehmensgegenstand|kompetenzen)(?:[\/_-]|\.html?$|$)/iu;
const staffing =
  /\/(?:geschaeftsberichte?|geschäftsberichte?|jahresberichte?|jahresabschl(?:ü|ue)sse|unternehmen[-_]in[-_]zahlen)(?:[\/_-]|\.html?$|$)/iu;

// Sitemaps supply candidate URLs. The ordinary page reader verifies each page and its facts.
/**
 * TARGETED RESEARCH: Read sitemap locations within a bounded scope and return candidate URLs
 * relevant to missing fields.
 */
export async function companyFactLinks(
  site,
  fields,
  readFeed = readPublicWebsiteFeed,
  checkedPages = new Set(),
  limit = 3,
) {
  const index = await readFeed(new URL("/sitemap.xml", site));
  if (!index || !sameWebsite(site, index.url)) return [];
  function locations(page) {
    return [...page.html.matchAll(/<loc>\s*([^<]{1,1200})\s*<\/loc>/giu)]
      .slice(0, 1000)
      .map(([, href]) => publicWebsiteUrl(entities(href.trim()), page.url))
      .filter((url) => url && sameWebsite(site, url));
  }
  const listed = locations(index);
  const indexes = listed
    .filter((url) =>
      /(?:^|\/)(?:page[-_]?sitemap\d*|sitemap[-_]?(?:pages?|static))\.xml$/iu.test(
        url.pathname,
      ),
    )
    .slice(0, 1);
  if (fields.signal) {
    const newsIndex = listed.find((url) =>
      /(?:^|\/)(?:post|news|career|job)[-_]?sitemap\d*\.xml$/iu.test(
        url.pathname,
      ),
    );
    if (newsIndex) indexes.push(newsIndex);
  }
  const nested = (await Promise.all(indexes.map(readFeed)))
    .filter((page) => page && sameWebsite(site, page.url))
    .flatMap(locations);
  return prioritizeFactLinks(
    [...new Map([...listed, ...nested].map((url) => [url.href, url])).values()],
    fields,
    checkedPages,
  ).slice(0, limit);
}

/**
 * TARGETED RESEARCH: Rank untried URLs by the evidence needed so follow-up does not repeat
 * completed pages.
 */
export function prioritizeFactLinks(urls, fields, checkedPages = new Set()) {
  const ranked = urls
    .filter(({ href }) => !checkedPages.has(href))
    .map((url) => ({
      url,
      priority:
        4 * Number(Boolean(fields.office && officePage.test(url.pathname))) +
        3 *
          Number(
            Boolean(
              ((fields.headcount || fields.core_activity) &&
                companyFacts.test(url.pathname)) ||
              (fields.core_activity && operations.test(url.pathname)) ||
              (fields.headcount && staffing.test(url.pathname)) ||
              ((fields.phone || fields.seat) &&
                companyContact.test(url.pathname)),
            ),
          ) +
        3 *
          Number(
            Boolean(
              fields.signal &&
              (trainingPage.test(url.pathname) ||
                (companyNewsPath(url) && initiativeTopic.test(url.pathname))),
            ),
          ) +
        2 *
          Number(
            Boolean(
              (fields.signal || fields.office) &&
              careersPath.test(url.pathname),
            ),
          ),
    }))
    .filter(({ priority }) => priority > 0);
  return ranked
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        a.url.pathname.length - b.url.pathname.length,
    )
    .map(({ url }) => url);
}
