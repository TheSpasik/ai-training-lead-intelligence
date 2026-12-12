/**
 * KEYWORD MATCHING: Match search terms against sourced titles and short public passages for
 * scoped lead discovery.
 */

import { visibleJobText } from "./signals.js";

/**
 * KEYWORD MATCHING: Expand common German search concepts through explicit synonym groups instead
 * of assuming a fuzzy match is relevant.
 */
const groups = [
  ["ki", "ai", "künstliche intelligenz", "artificial intelligence"],
  [
    "prozessautomatisierung",
    "process automation",
    "prozess automation",
    "workflow automation",
  ],
  ["automatisierung", "automation"],
  [
    "prozessoptimierung",
    "process improvement",
    "process optimization",
    "prozessmanagement",
    "process management",
  ],
  [
    "digitalisierung",
    "digitalization",
    "digitisation",
    "digitalisation",
    "digital transformation",
    "digitale transformation",
  ],
  [
    "operations",
    "betriebsablauf",
    "betriebsorganisation",
    "operative prozesse",
  ],
  [
    "weiterbildung",
    "personalentwicklung",
    "training",
    "upskilling",
    "mitarbeiterschulung",
    "staff development",
  ],
  ["erp", "warenwirtschaft", "sap", "enterprise resource planning"],
  ["maschinenbau", "mechanical engineering", "maschinenhersteller"],
  [
    "produktion",
    "fertigung",
    "manufacturing",
    "industrielle herstellung",
    "produktion und industrie",
  ],
  ["automobilzulieferer", "automotive supplier", "automotive suppliers"],
  ["logistik", "spedition", "logistics", "freight forwarding"],
  ["großhandel", "wholesale"],
  ["einzelhandel", "retail"],
  ["handwerk", "skilled trades", "handwerksbetrieb"],
  ["bauwesen", "construction", "hochbau", "tiefbau"],
  ["immobilienverwaltung", "hausverwaltung", "property management"],
  ["auftragsbearbeitung", "auftragsabwicklung", "order processing"],
  ["einkauf", "purchasing", "procurement"],
];
const fold = (text) =>
  text
    .toLocaleLowerCase("de")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("ß", "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const synonyms = groups.map((group) => group.map(fold));

/**
 * KEYWORD MATCHING: Build an OR matcher and normalized cache scope from the requested terms. Job
 * matches retain their title or supporting excerpt with the source URL.
 */
export function keywordMatcher(terms) {
  const wanted = terms.map((term) => {
    const key = fold(term);
    return {
      term,
      keys: synonyms.find((group) => group.includes(key)) ?? [key],
    };
  });
  const match = (value) => {
    if (typeof value !== "string" || !value) return null;
    const text = fold(value);
    return wanted.find(({ keys }) =>
      keys.some((key) =>
        key.length > 3
          ? text.includes(key)
          : key && ` ${text} `.includes(` ${key} `),
      ),
    )?.term;
  };
  return {
    match,
    scope: [...new Set(wanted.map(({ keys }) => keys[0]))].sort(),
    job(job) {
      for (const excerpt of [
        job.title,
        ...Object.values(job.signal_context ?? {}),
        ...(job.search_excerpts ?? []),
      ]) {
        const term = match(excerpt);
        if (term)
          return {
            term,
            excerpt,
            source_url: job.source_url,
            basis: "vacancy",
          };
      }
      return null;
    },
  };
}

/**
 * KEYWORD MATCHING: Return a bounded list of public phrases for matching during this run. Exclude
 * contact details and retain only the selected evidence in the cache.
 */
export function vacancySearchExcerpts(description) {
  if (typeof description !== "string") return [];
  return visibleJobText(description.slice(0, 24_000))
    .split(/\n|(?<=[.!?;])\s+/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(
      (line) =>
        line.length >= 8 &&
        line.length <= 300 &&
        !/https?:\/\/|@|(?:\+\d|\b0\d{2,})[\d ()/-]{5,}/u.test(line),
    )
    .slice(0, 60);
}
