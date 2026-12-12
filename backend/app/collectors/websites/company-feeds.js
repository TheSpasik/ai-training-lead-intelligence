/**
 * BUYING SIGNALS: Use employer-owned RSS and Atom feeds to find dated first-party initiatives for
 * verification.
 */

import { attribute, entities } from "./html.js";
import { readCompanyInitiative } from "./company-news.js";
import {
  publicWebsiteUrl,
  readPublicWebsiteFeed,
  sameWebsite,
} from "./public-website.js";
import { scoring } from "../../config/lead-rules.js";

/**
 * BUYING SIGNALS: Find public feed candidates linked by the company page.
 */
export function companyFeedLinks({ url, html }) {
  return [...html.matchAll(/<link\b[^>]*>/giu)].flatMap(([tag]) => {
    if (
      attribute(tag, "rel")?.toLowerCase() !== "alternate" ||
      !/^application\/(?:rss|atom)\+xml$/iu.test(attribute(tag, "type") ?? "")
    )
      return [];
    const feed = publicWebsiteUrl(attribute(tag, "href"), url);
    return feed && sameWebsite(url, feed) ? [feed.href] : [];
  });
}

function element(entry, name) {
  const match = new RegExp(
    `<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`,
    "iu",
  ).exec(entry);
  return match
    ? entities(match[1].trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u, "$1"))
    : "";
}

/**
 * BUYING SIGNALS: Read a bounded set of feeds and corroborate publication dates and activity on
 * the underlying company articles.
 */
export async function researchCompanyFeed(
  links,
  site,
  readPage,
  readFeed = readPublicWebsiteFeed,
  today = new Date(),
) {
  const feedUrl = links
    .map((link) => publicWebsiteUrl(link))
    .find((url) => url && sameWebsite(site, url));
  if (!feedUrl) return null;
  const feed = await readFeed(feedUrl);
  if (
    !feed ||
    !sameWebsite(site, feed.url) ||
    /<!DOCTYPE|<!ENTITY/iu.test(feed.html)
  )
    return null;
  const articles = [
    ...feed.html.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/giu),
  ]
    .slice(0, 35)
    .flatMap(([, format, entry]) => {
      if (/<source(?:\s|>)/iu.test(entry)) return [];
      // BUYING SIGNALS: Use RSS publication or Atom published dates. An Atom update does not date the original article.
      const rss = format.toLowerCase() === "item";
      const atomLink =
        !rss &&
        [...entry.matchAll(/<link\b[^>]*>/giu)].find(([tag]) =>
          [null, "alternate"].includes(attribute(tag, "rel")),
        );
      const href = rss
        ? element(entry, "link")
        : atomLink && attribute(atomLink[0], "href");
      const url = publicWebsiteUrl(href || "", feed.url);
      const published = Date.parse(
        element(entry, rss ? "pubDate" : "published"),
      );
      if (
        !href ||
        !url ||
        !sameWebsite(site, url) ||
        url.pathname === "/" ||
        published > today ||
        published < today.getTime() - scoring.maxJobAgeDays * 86_400_000 ||
        !Number.isFinite(published)
      )
        return [];
      const relevant =
        /digital|automatis|prozess|software|buchhalt|\berp\b|\bki\b|künstliche|team.{0,12}(?:wachs|ausbau|erweiter)/iu.test(
          element(entry, "title"),
        );
      return [{ url, published, relevant }];
    });
  const selected = [
    ...new Map(
      articles
        .sort(
          (a, b) =>
            Number(b.relevant) - Number(a.relevant) ||
            b.published - a.published,
        )
        .map((article) => [article.url.href, article]),
    ).values(),
  ].slice(0, 3);
  const evidence = await Promise.all(
    selected.map(async ({ url, published }) => {
      const page = await readPage(url);
      if (!page || !sameWebsite(site, page.url)) return null;
      return readCompanyInitiative(page, {
        feedDate: new Date(published).toISOString().slice(0, 10),
        today,
      });
    }),
  );
  return evidence.find(Boolean) ?? null;
}
