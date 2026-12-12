/**
 * KEYWORD MATCHING: Normalize dashboard keyword selections and rank German autocomplete
 * suggestions.
 */

const catalogue = [
  "KI",
  "Künstliche Intelligenz",
  "Digitalisierung",
  "Digitale Transformation",
  "Automatisierung",
  "Prozessautomatisierung",
  "Prozessoptimierung",
  "Prozessmanagement",
  "ERP",
  "ERP-Einführung",
  "SAP",
  "Warenwirtschaft",
  "Dokumentenmanagement",
  "Weiterbildung",
  "Personalentwicklung",
  "Mitarbeiterschulung",
  "Change Management",
  "Fachkräftemangel",
  "Auftragsbearbeitung",
  "Büroorganisation",
  "Buchhaltung",
  "Einkauf",
  "Kundenservice",
  "Projektmanagement",
  "Logistik",
  "Maschinenbau",
  "Produktion",
  "Großhandel",
  "Einzelhandel",
  "Bauwesen",
  "Handwerk",
  "Immobilienverwaltung",
  "Gesundheitswesen",
  "Energie",
];
/**
 * KEYWORD MATCHING: Match the maximum term count enforced by the backend request validator.
 */
export const maxSearchTerms = 4;
const maxTermLength = 50;

const fold = (text) =>
  text
    .toLocaleLowerCase("de")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("ß", "ss");
const key = (text) => fold(text.trim().replace(/\s+/gu, " "));

/**
 * KEYWORD MATCHING: Combine selected chips with pending text and avoid duplicate normalized
 * terms.
 */
export function collectSearchTerms(selected, pending) {
  const terms = new Map(selected.map((term) => [key(term), term]));
  for (const raw of pending.split(",")) {
    const term = raw.trim().replace(/\s+/gu, " ").normalize("NFC");
    if (!term) continue;
    if (term.length > maxTermLength)
      throw new Error("Ein Suchbegriff darf höchstens 50 Zeichen haben.");
    if (!terms.has(key(term))) terms.set(key(term), term);
    if (terms.size > maxSearchTerms)
      throw new Error(
        "Bis zu vier Suchbegriffe sind möglich. Entferne zuerst einen Begriff.",
      );
  }
  return [...terms.values()];
}

/**
 * KEYWORD MATCHING: Rank local suggestions against the current draft and omit already chosen
 * terms.
 */
export function suggestSearchTerms(pending, selected) {
  const query = key(pending);
  if (query.length < 2 || selected.length >= maxSearchTerms) return [];
  const existing = new Set(selected.map(key));
  const matches = catalogue.filter(
    (term) => !existing.has(key(term)) && key(term).includes(query),
  );
  return matches
    .sort(
      (a, b) =>
        Number(key(b).startsWith(query)) - Number(key(a).startsWith(query)),
    )
    .slice(0, 7);
}
