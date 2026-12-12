/**
 * SIGNAL-FIRST: Read a verified employer's Personio, Greenhouse or Lever board as a source of
 * company-specific vacancies.
 */

import { entities } from "../websites/html.js";
import {
  readPublicWebsiteFeed,
  readPublicWebsiteJson,
} from "../websites/public-website.js";
import { titleSignals } from "./signals.js";

const germanCity =
  /(?:^|[^\p{L}])(?:deutschland|germany|berlin|münchen|munich|hamburg|stuttgart|köln|cologne|frankfurt|düsseldorf|duesseldorf|bonn|dortmund|leipzig|nürnberg|nuremberg|karlsruhe|freiburg|augsburg|mannheim|bremen|hannover|dresden|essen|münster|mainz|wiesbaden|regensburg|erlangen|ulm|ingolstadt|heilbronn)(?:$|[^\p{L}])/iu;

/**
 * REGIONAL SEARCH: Confirm that an advertised location is compatible with German job geography
 * using the stated or corroborated city.
 */
export function germanJobLocation(value, confirmedCity) {
  const sameCity =
    typeof value === "string" &&
    confirmedCity &&
    value
      .toLocaleLowerCase("de")
      .includes(confirmedCity.toLocaleLowerCase("de"));
  if (typeof value !== "string" || (!germanCity.test(value) && !sameCity))
    return null;
  return {
    address: {
      addressCountry: "DE",
      addressLocality: value.trim().slice(0, 160),
    },
  };
}

function xmlField(xml, name) {
  const raw = new RegExp(
    `<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\/${name}>`,
    "iu",
  ).exec(xml)?.[1];
  return raw
    ? entities(raw.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u, "$1"))
    : "";
}

function personioRows(html, index) {
  if (!html || /<!DOCTYPE|<!ENTITY/iu.test(html)) return [];
  return [...html.matchAll(/<position\b[^>]*>([\s\S]*?)<\/position>/giu)]
    .slice(0, 100)
    .flatMap(([, xml]) => {
      const id = xmlField(xml, "id");
      const employer = xmlField(xml, "subcompany");
      const title = xmlField(xml, "name");
      const jobLocation = germanJobLocation(xmlField(xml, "office"));
      if (!/^\d+$/u.test(id) || !employer || !title || !jobLocation) return [];
      const description = [
        ...xml.matchAll(
          /<jobDescription\b[^>]*>([\s\S]*?)<\/jobDescription>/giu,
        ),
      ]
        .slice(0, 12)
        .map(([, block]) => xmlField(block, "value"))
        .join("\n");
      const page = new URL("/job/" + id, index);
      // BUYING SIGNALS: A Personio position can be active without a verified publication date. Keep the creation timestamp separate.
      return [
        {
          page,
          title,
          employer,
          jobLocation,
          description,
          activeSource: "personio",
        },
      ];
    });
}

/**
 * SIGNAL-FIRST: Read the supported public board feed for the already linked employer. Return
 * normalized posting observations with available dates or activity evidence.
 */
export async function readAtsBoard(
  index,
  board,
  employer,
  { readXml = readPublicWebsiteFeed, readJson = readPublicWebsiteJson } = {},
) {
  if (board.provider === "personio") {
    const response = await readXml(new URL("/xml", index));
    return personioRows(response?.html, index);
  }
  const tenant = index.pathname.split("/")[1];
  if (!/^[\w-]+$/u.test(tenant)) return [];
  const european = index.hostname.includes(".eu.");
  const greenhouse = board.provider === "greenhouse";
  const endpoint = greenhouse
    ? new URL(
        `https://boards-api.greenhouse.io/v1/boards/${tenant}/jobs?content=true`,
      )
    : new URL(
        `https://api${european ? ".eu" : ""}.lever.co/v0/postings/${tenant}?mode=json&limit=50`,
      );
  const data = await readJson(endpoint);
  const jobs = greenhouse ? data?.jobs : data;
  if (!Array.isArray(jobs)) return [];
  const entries = jobs.slice(0, 100).flatMap((row) => {
    const page = URL.parse(
      (greenhouse ? row.absolute_url : row.hostedUrl) ?? "",
    );
    const title = greenhouse ? row.title : row.text;
    const location = greenhouse ? row.location?.name : row.categories?.location;
    const jobLocation = germanJobLocation(location);
    if (!page || typeof title !== "string" || !jobLocation) return [];
    // IDENTITY MATCHING: Require an independently linked Lever tenant because the feed lacks a legal employer name.
    if (!greenhouse && !employer) return [];
    return [{ page, title, jobLocation, row }];
  });
  if (!greenhouse)
    return entries.map(({ page, title, jobLocation, row }) => ({
      page,
      title,
      jobLocation,
      employer,
      description: row.descriptionPlain,
      activeSource: "lever",
    }));
  const candidates = entries
    .filter(({ row }) => Number.isSafeInteger(row.id))
    .sort((a, b) => titleSignals(b.title).length - titleSignals(a.title).length)
    .slice(0, 4);
  const details = await Promise.all(
    candidates.map(async ({ page, title, jobLocation, row }) => {
      const detail = await readJson(
        new URL(endpoint.pathname + "/" + row.id, endpoint),
      );
      if (
        detail?.id !== row.id ||
        typeof detail.company_name !== "string" ||
        !detail.company_name.trim()
      )
        return null;
      return {
        page,
        title,
        jobLocation,
        employer: detail.company_name,
        publishedAt: detail.first_published,
        expiresAt: detail.application_deadline,
        description: detail.content ?? row.content,
        activeSource: "greenhouse",
      };
    }),
  );
  return details.filter(Boolean);
}
