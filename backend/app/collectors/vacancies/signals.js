/**
 * BUYING SIGNALS: Recognize sales-relevant activity in titles, duties and benefits while
 * excluding unrelated mentions.
 */

/**
 * BUYING SIGNALS: Map supported themes such as AI, process work, ERP and training to their
 * evidence tags.
 */
const signalPatterns = {
  ai: words(
    "ki|ai|llms?|genai|künstliche intelligenz|artificial intelligence|machine learning|generative ai|chatgpt|copilot",
  ),
  automation: words(
    "[a-zäöü]*automatisierung|[a-zäöü]*automation|rpa|n8n|workflow automation",
  ),
  erp: words("erp|sap s/4hana|business central"),
  digitalization: words(
    "digitalisierung|digitalization|digitisation|digitization|digitale transformation|digital transformation|digital(?:e[nsrm]?) (?:akten|dokumentenverarbeitung|rechnungsfreigabe|aktenführung|auftragsabwicklung|workflows?|geschäftsprozesse?)|digital (?:document processing|invoice approvals?|records management)",
  ),
  process: words(
    "prozessoptimierung|prozessverbesserung|process improvement|process optimization|prozessmanagement",
  ),
  training: words(
    "weiterbildung|upskilling|personalentwicklung|learning (?:and|&) development",
  ),
};

/**
 * BUYING SIGNALS: Build a Unicode-aware term pattern used by the vacancy and office-work
 * extractors.
 */
export function words(pattern) {
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`,
    "iu",
  );
}

/**
 * BUYING SIGNALS: Read a bounded string field from a provider record for safe normalization.
 */
export function text(row, field, limit) {
  return typeof row[field] === "string"
    ? row[field].trim().replace(/\s+/gu, " ").slice(0, limit)
    : "";
}

/**
 * BUYING SIGNALS: Return signal tags directly supported by the published role title.
 */
export function titleSignals(title) {
  return Object.entries(signalPatterns)
    .filter(([, pattern]) => pattern.test(title))
    .map(([signal]) => signal);
}

/**
 * DEDUPLICATION: Normalize equivalent titles so syndicated copies cannot count as independent
 * hiring corroboration.
 */
export function jobTitleKey(title) {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /\(\s*(?:m\s*\/\s*w\s*\/\s*d|w\s*\/\s*m\s*\/\s*d|all genders)\s*\)/giu,
      "",
    )
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * BUYING SIGNALS: Strip job-page markup and non-content blocks before looking for public
 * evidence.
 */
export function visibleJobText(description) {
  return description
    .slice(0, 50_000)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\/?(?:address|br|div|li|p|tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ");
}

const benefit =
  /weiterbildungsbudget|weiterbildungsangebote|weiterbildungsmöglichkeit|fortbildungsmöglichkeit|fachliche weiterbildung|lern(?:budget|plattform)|learning budget|training allowance|professional development|training opportunities|fort- und weiterbildung|weiterbildung durch/iu;
const negated =
  /\b(?:keine?n?|ohne|nicht erforderlich|not required|no experience|without|optional)\b/iu;
const thirdParty =
  /kundenprojekt|bei (?:unseren|einem) kunden|für (?:unsere|externe) kunden|for our (?:customers|clients)|on behalf of/iu;
const duties =
  /\b(?:entwickel\w*|implementier\w*|automatisier\w*|integrier\w*|gestalt\w*|schul\w*|optimier\w*|nutzen|einsetzen|einführ\w*|migration|migrier\w*|standardisier\w*|umstell\w*|bearbeit\w*|betreu\w*|build|develop\w*|implement\w*|automat\w*|integrat\w*|deploy\w*|use|using|design\w*|rollout|roll out|migrat\w*)\b/iu;
const applicantOnly =
  /^(?:dein(?:e)? profil|ihr profil|your profile|anforderungen|qualifikationen)\b|\b(?:erfahrung(?:en)?|kenntnisse|praxis|experience|proficien\w*)\b/iu;

/**
 * BUYING SIGNALS: Return an excerpt per supported signal. Reject negated, applicant-only and
 * third-party uses of matching terms.
 */
export function descriptionSignals(description, titleTags, benefits = []) {
  const found = {};
  const benefitText = (Array.isArray(benefits) ? benefits : []).find(
    (item) =>
      typeof item === "string" && !negated.test(item) && benefit.test(item),
  );
  if (benefitText) found.training = benefitText.trim().slice(0, 180);
  if (typeof description !== "string") return found;
  for (const sentence of visibleJobText(description)
    .split(/[.!?\n]+/)
    .map((item) => item.trim())) {
    if (
      sentence.length > 400 ||
      negated.test(sentence) ||
      thirdParty.test(sentence)
    )
      continue;
    if (!found.training && benefit.test(sentence))
      found.training = sentence.replace(/\s+/gu, " ").slice(0, 240);
    if (!duties.test(sentence) || applicantOnly.test(sentence)) continue;
    for (const [signal, pattern] of Object.entries(signalPatterns)) {
      if (found[signal] || titleTags.includes(signal)) continue;
      const match = sentence.match(pattern);
      if (match) {
        const start = Math.max(0, (match.index ?? 0) - 70);
        found[signal] = sentence
          .slice(start, start + 240)
          .trim()
          .replace(/\s+/gu, " ");
      }
    }
  }
  return found;
}
