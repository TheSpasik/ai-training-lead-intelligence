/**
 * REGIONAL SEARCH: Use the local Destatis catalogue for suggestions and connect German places to
 * the discovery sources.
 */

import { readFileSync } from "node:fs";
import { isQid } from "./wikidata.js";

const known = new Map([
  ["berlin", "Q64"],
  ["muenchen", "Q1726"],
  ["stuttgart", "Q1022"],
  ["hamburg", "Q1055"],
  ["koeln", "Q365"],
  ["frankfurt", "Q1794"],
  ["duesseldorf", "Q1718"],
  ["leipzig", "Q2079"],
  ["dortmund", "Q1295"],
  ["bonn", "Q586"],
]);
const aliases = new Map([
  ["munich", "muenchen"],
  ["cologne", "koeln"],
]);
const stateQids = new Map([["baden wuerttemberg", "Q985"]]);
/**
 * REGIONAL SEARCH: Recognize requests intended for a German federal state rather than a specific
 * municipality.
 */
export const isStateSearch = (region) => stateQids.has(placeKey(region));
const cache = new Map();
const states = [
  "",
  "Schleswig-Holstein",
  "Hamburg",
  "Niedersachsen",
  "Bremen",
  "Nordrhein-Westfalen",
  "Hessen",
  "Rheinland-Pfalz",
  "Baden-Württemberg",
  "Bayern",
  "Saarland",
  "Berlin",
  "Brandenburg",
  "Mecklenburg-Vorpommern",
  "Sachsen",
  "Sachsen-Anhalt",
  "Thüringen",
];
const collator = new Intl.Collator("de");
const rows = JSON.parse(
  readFileSync(
    new URL("./data/german-municipalities.json", import.meta.url),
    "utf8",
  ),
);
const nameCounts = new Map();
for (const [, name] of rows)
  nameCounts.set(placeKey(name), 1 + (nameCounts.get(placeKey(name)) ?? 0));
const catalog = new Map(
  rows.map(([id, name, district]) => {
    const keys = name.split(" / ").map(placeKey);
    const english = [...aliases]
      .filter(([, canonical]) => keys.includes(canonical))
      .map(([alias]) => alias);
    return [
      id,
      {
        id,
        name,
        state: states[Number(id.slice(0, 2))],
        district,
        ambiguous: nameCounts.get(placeKey(name)) > 1,
        keys,
        searchKeys: [
          ...new Set([
            ...keys,
            ...english,
            ...keys.map((text) => text.replace(/([aou])e/g, "$1")),
          ]),
        ],
      },
    ];
  }),
);

/**
 * REGIONAL SEARCH: Return the local catalogue entry for a valid official municipality identifier.
 */
export function getMunicipality(id) {
  return catalog.get(id);
}

/**
 * REGIONAL SEARCH: Rank matching German municipality suggestions from the local catalogue without
 * a live provider request.
 */
export function suggestMunicipalities(query) {
  const key = placeKey(query);
  if (key.length < 2) return [];
  return [...catalog.values()]
    .flatMap((city) => {
      const keys = city.searchKeys;
      const score = keys.some((name) => name === key)
        ? 0
        : keys.some((name) => name.startsWith(key))
          ? 1
          : keys.some((name) => name.includes(key))
            ? 2
            : 3;
      return score < 3 ? [{ city, score }] : [];
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        collator.compare(a.city.name, b.city.name) ||
        collator.compare(a.city.state, b.city.state),
    )
    .slice(0, 9)
    .map(({ city: { id, name, state, district } }) => ({
      id,
      name,
      state,
      district,
    }));
}

/**
 * REGIONAL SEARCH: Normalize geographic text so German place names can be compared consistently.
 */
export function placeKey(value = "") {
  if (typeof value !== "string") return "";
  const key = value
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("ä", "ae")
    .replaceAll("ö", "oe")
    .replaceAll("ü", "ue")
    .replaceAll("ß", "ss")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return key
    .split(" ")
    .map((word) => aliases.get(word) ?? word)
    .join(" ");
}

/**
 * REGIONAL SEARCH: Check whether a published location supports the requested region or
 * municipality.
 */
export function matchesPlace(value, query, municipality) {
  const wanted = placeKey(query);
  const location = " " + placeKey(value) + " ";
  if (!municipality && isStateSearch(query)) {
    if (location.includes(" " + wanted + " ")) return true;
    return String(value ?? "")
      .split(/[,·|()]/u)
      .map(placeKey)
      .some((part) => {
        const city = locationsByName.get(part);
        return city && placeKey(city.state) === wanted;
      });
  }
  const keys = municipality?.keys ?? [wanted];
  if (
    municipality &&
    ["region", "grossraum", "umgebung", "area", "metropolregion"].some(
      (label) =>
        location.includes(` ${label} ${wanted} `) ||
        location.includes(` ${wanted} ${label} `),
    ) &&
    !String(value ?? "")
      .split(/[,·|()]/u)
      .map(placeKey)
      .some((part) => keys.includes(part))
  )
    return false;
  return (
    !wanted ||
    (keys.some((key) => location.includes(" " + key + " ")) &&
      (!municipality?.ambiguous ||
        location.includes(
          " " + placeKey(municipality.district || municipality.state) + " ",
        )))
  );
}

const locationsByName = new Map(
  [...catalog.values()]
    .filter((item) => !item.ambiguous)
    .flatMap((item) => item.keys.map((key) => [key, item])),
);

/**
 * REGIONAL SEARCH: Resolve the requested German place to a Wikidata entity for the
 * registered-headquarters query.
 */
export async function resolveGermanHeadquarters(
  region,
  config,
  fetchImpl,
  municipality,
) {
  const key = placeKey(region);
  if (!municipality && stateQids.has(key)) return stateQids.get(key);
  if (!key || (known.has(key) && !municipality?.ambiguous))
    return known.get(key);
  const cacheKey = municipality?.id ?? key;
  if (cache.get(cacheKey)?.until > Date.now()) return cache.get(cacheKey).qid;
  const api = new URL("https://www.wikidata.org/w/api.php");
  async function get(query) {
    api.search = new URLSearchParams({ ...query, format: "json" });
    const response = await fetchImpl(api.href, {
      redirect: "error",
      signal: AbortSignal.timeout(4500),
      headers: {
        Accept: "application/json",
        "User-Agent": config.wikidataUserAgent ?? "AITrainingLeadIntelligence/0.1",
      },
    });
    if (!response.ok) throw new Error("Region lookup unavailable");
    return response.json();
  }
  try {
    const results = await get({
      action: "wbsearchentities",
      search: municipality?.name.split(" / ")[0] ?? region.trim(),
      language: "de",
      limit: "12",
      type: "item",
    });
    const ids = [
      ...new Set((results.search ?? []).map(({ id }) => id).filter(isQid)),
    ];
    if (!ids.length) return undefined;
    const { entities } = await get({
      action: "wbgetentities",
      ids: ids.join("|"),
      props: "labels|aliases|claims",
      languages: "de|en",
    });
    const values = (entity, property) =>
      (entity.claims?.[property] ?? [])
        .filter(({ rank }) => rank !== "deprecated")
        .map(({ mainsnak }) => mainsnak?.datavalue?.value);
    const matches = ids.filter((id) => {
      const entity = entities?.[id];
      return (
        entity &&
        values(entity, "P17").some((country) => country?.id === "Q183") &&
        (municipality
          ? values(entity, "P439").includes(municipality.id)
          : values(entity, "P439").some(
              (code) => typeof code === "string" && /^\d{8}$/u.test(code),
            ) &&
            [
              ...Object.values(entity.labels ?? {}),
              ...Object.values(entity.aliases ?? {}).flat(),
            ].some(
              ({ value }) =>
                typeof value === "string" && placeKey(value) === key,
            ))
      );
    });
    const qid = matches.length === 1 ? matches[0] : undefined;
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, {
      qid,
      until: Date.now() + (qid ? 86_400_000 : 600_000),
    });
    return qid;
  } catch {
    return undefined;
  }
}
