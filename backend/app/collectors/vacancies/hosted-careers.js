/**
 * SIGNAL-FIRST: Follow a verified employer's linked career subdomain or hosted tenant within a
 * small crawl budget.
 */

import { internalHtml, links, structuredData } from "../websites/html.js";
import { publicWebsiteUrl } from "../websites/public-website.js";
import { titleSignals } from "./signals.js";
import { vacancyClosed } from "./job-evidence.js";

const personio =
  /^(?:[a-z0-9-]+\.jobs\.|[a-z0-9-]+-jobs\.)personio\.(?:de|com)$/i;
const greenhouse = /^(?:boards|job-boards(?:\.eu)?)\.greenhouse\.io$/i;
const lever = /^jobs(?:\.eu)?\.lever\.co$/i;

/**
 * SOURCE VALIDATION: Recognize trusted URL shapes for provider tenants and company career
 * subdomains. Identify the tenant scope and index or detail role.
 */
export function careerBoard(url, companySite) {
  const companyHost = companySite?.hostname.replace(/^www\./u, "");
  const ownCareerSite =
    companyHost &&
    ["jobs", "careers", "karriere"].some(
      (part) => url.hostname === `${part}.${companyHost}`,
    );
  if (ownCareerSite) {
    const index = /^\/(?:[a-z]{2}\/?)?$/iu.test(url.pathname);
    return { key: url.origin, detail: !index, index };
  }
  if (personio.test(url.hostname))
    return {
      key: url.origin,
      provider: "personio",
      detail: /^\/job\/\d+\/?$/u.test(url.pathname),
      index: url.pathname === "/",
    };
  if (!greenhouse.test(url.hostname) && !lever.test(url.hostname)) return null;
  const [tenant, kind, id, ...rest] = url.pathname.split("/").filter(Boolean);
  if (!tenant || !/^[a-z0-9_-]+$/i.test(tenant) || rest.length) return null;
  const detail = greenhouse.test(url.hostname)
    ? kind === "jobs" && /^\d+$/.test(id ?? "")
    : !id && /^[a-f0-9-]{36}$/i.test(kind ?? "");
  const provider = greenhouse.test(url.hostname) ? "greenhouse" : "lever";
  return {
    key: `${provider}:${url.hostname.includes(".eu.") ? "eu" : "global"}:${tenant}`,
    detail,
    index: !kind,
    provider,
  };
}

/**
 * BUYING SIGNALS: Look for a public application action and reject a listing that explicitly
 * reports closure.
 */
export function acceptsApplications(html) {
  const content = internalHtml(html);
  return (
    /(?:jetzt bewerben|apply now|bewerbungsformular|\/apply(?:[/"?#]|$))/iu.test(
      content,
    ) && !vacancyClosed(content.replace(/<[^>]*>/gu, " "))
  );
}

// IDENTITY MATCHING: The company website must establish the board link before its tenant can contribute evidence.
/**
 * SIGNAL-FIRST: Read trusted board index and detail pages. Return observations without crossing
 * tenants or treating unverified links as employer evidence.
 */
export async function collectHostedPostings(
  officialLinks,
  readPage,
  companySite,
  { readBoard, employer } = {},
) {
  const trusted = new Map();
  for (const href of officialLinks ?? []) {
    const url = publicWebsiteUrl(href);
    const board = url && careerBoard(url, companySite);
    if (board?.index || board?.detail) trusted.set(url.href, { url, board });
  }
  const seeds = [...trusted.values()];
  const indices = seeds.filter(({ board }) => board.index).slice(0, 2);
  const detailLinks = seeds
    .filter(({ board }) => board.detail)
    .map(({ url, board }) => ({ url, key: board.key, label: "" }));
  const read = async (url, key) => {
    const page = await readPage(url).catch(() => null);
    return page && careerBoard(page.url, companySite)?.key === key
      ? page
      : null;
  };
  const indexPages = await Promise.all(
    indices.map(async ({ url, board }) => ({
      index: await read(url, board.key),
      board,
      url,
    })),
  );
  for (const { index, board } of indexPages.filter(({ index }) => index)) {
    for (const { href, label } of links(internalHtml(index.html))) {
      const url = publicWebsiteUrl(href, index.url);
      const scope = url && careerBoard(url, companySite);
      if (scope?.key === board.key && scope.detail)
        detailLinks.push({ url, key: scope.key, label, listed: true });
    }
  }
  const unique = [
    ...new Map(detailLinks.map((item) => [item.url.href, item])).values(),
  ]
    .sort((a, b) => titleSignals(b.label).length - titleSignals(a.label).length)
    .slice(0, 4);
  const details = await Promise.all(
    unique.map(async ({ url, key, listed }) => ({
      page: await read(url, key),
      listed,
    })),
  );
  const pages = [
    ...indexPages.map(({ index }) => ({ page: index, listed: false })),
    ...details,
  ];
  const structured = pages
    .filter(({ page }) => page)
    .flatMap(({ page: { url, html }, listed }) => {
      const postings = structuredData(html, /(?:^|\/)JobPosting$/i);
      const closed =
        careerBoard(url, companySite).detail &&
        vacancyClosed(internalHtml(html).replace(/<[^>]*>/gu, " "));
      return postings.map((posting) => ({
        page: url,
        posting,
        single: postings.length === 1,
        hostedBoard: careerBoard(url, companySite).key,
        closed,
        ...(listed &&
          !closed &&
          acceptsApplications(html) && { activeSource: "employer_listing" }),
      }));
    });
  if (!readBoard) return structured;
  const feeds = await Promise.all(
    indexPages
      .filter(({ board }) => board.provider)
      .map(async ({ url, board }) => {
        const rows = await readBoard(url, board, employer).catch(() => []);
        return rows
          .filter(
            ({ page }) => careerBoard(page, companySite)?.key === board.key,
          )
          .map((row) => ({
            page: row.page,
            single: true,
            hostedBoard: board.key,
            activeSource: row.activeSource,
            posting: {
              title: row.title,
              hiringOrganization: { name: row.employer },
              jobLocation: row.jobLocation,
              description: row.description,
              datePosted: row.publishedAt,
              validThrough: row.expiresAt,
            },
          }));
      }),
  );
  return [...structured, ...feeds.flat()];
}
