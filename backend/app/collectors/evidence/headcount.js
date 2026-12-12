/**
 * HEADCOUNT: Extract and reconcile company-level employee counts, published bounds and estimates
 * with their timestamps and sources.
 */

const employees =
  "(?:mitarbeitende(?:n)?|mitarbeiter(?:\\s*[:*·/]\\s*innen|innen)?|beschäftigte(?:n)?|angestellte(?:n)?|employees|staff members)";
const amount = "[1-9]\\d{0,2}(?:[.,'’ \\u00a0]\\d{3})+|[1-9]\\d{0,7}";
/**
 * HEADCOUNT: Recognize explicit workforce totals in German and English, including statements
 * describing the whole team.
 */
const expressions = [
  new RegExp(
    `(?<![\\d.,])(${amount})[ \\t\\n]{1,14}${employees}(?![\\p{L}])`,
    "giu",
  ),
  new RegExp(
    `(?:mitarbeiterzahl|anzahl der mitarbeitenden|number of employees|${employees}[ \\t]*(?:[:\\n]))[\\s:]*(?:(?:rund|circa|ca\\.|etwa|approximately|about|around|roughly)\\s+)?(${amount})(?![\\d.,])`,
    "giu",
  ),
  new RegExp(
    `(?:wir sind|we are)\\s+(?:(?:heute|derzeit|aktuell|mittlerweile|currently|now)\\s+)?(?:ein team (?:von|aus)|a team of)\\s+(?:(?:rund|circa|ca\\.|etwa|approximately|about|around|roughly)\\s+)?(${amount})\\s+(?:personen|menschen|people|staff)(?![\\p{L}])`,
    "giu",
  ),
  new RegExp(
    `(?:unser team (?:besteht aus|zählt|umfasst)|our team (?:consists of|has))\\s+(?:(?:rund|circa|ca\\.|etwa|approximately|about|around|roughly)\\s+)?(${amount})\\s+(?:personen|menschen|köpfe|people|staff|${employees})(?![\\p{L}])`,
    "giu",
  ),
  new RegExp(
    `(?:wir sind ein|unser)\\s+(${amount})[- ]köpfig(?:es|e[ns])? team\\b`,
    "giu",
  ),
];
const bounds = [
  new RegExp(
    `(?<![\\d.,])(${amount})\\s*(?:–|—|-|bis|to)\\s*(${amount})\\s+${employees}(?![\\p{L}])`,
    "giu",
  ),
  new RegExp(
    `(?:zwischen|between)\\s+(${amount})\\s+(?:und|and)\\s+(${amount})\\s+${employees}(?![\\p{L}])`,
    "giu",
  ),
];
const misleading =
  /(?:teilnehmer|offene stellen|bewerber|in diesem team|to hire|new hires|an diesem standort|am standort|(?:pro|je) standort|in dieser niederlassung|at this site|at this location|per (?:site|branch)|gesucht|einzustellen|needed|anforderungen ihrer kunden)/iu;
const thirdParty =
  /(?:\b(?:zuletzt|ehemals) war|\bmost recently\b|(?:bei|einer|einem) (?:etablierten |anderen )?(?:kommunikationsagentur|arbeitgeber|dienstleister)|ihre(?:n|r)? kunden|their customers|referenzkunde|customer case|fallstudie|kundengeschichte)/iu;
/**
 * HEADCOUNT: Reject surrounding text about a group total. The qualification range applies to the
 * matched legal entity.
 */
const groupScope =
  /\b(?:unternehmensgruppe|firmengruppe|konzernweit|gruppenweit|gesamte[rn]? (?:gruppe|konzern)|group[- ]wide|company group|across the group|muttergesellschaft|mutterkonzern|dachgesellschaft|parent company|parent group|holding company|group of companies)\b/iu;
const partialScope =
  /(?:\b(?:am|in unserem|an unserem|je|pro) standort\b|\b(?:in|für) (?:unserer|unsere) (?:abteilung|niederlassung|filiale)\b|\b(?:personal|team) (?:im|in der) (?:vertrieb|verwaltung|produktion)\b|\b(?:in this|at our|per) (?:office|branch)\b)/iu;
const approximation =
  /(?:\brund|\bcirca|\bca\.|\betwa|\bapprox(?:imately)?\.?|\babout|\baround|\broughly|[~≈])\s*$/iu;

/**
 * HEADCOUNT: Validate explicit lower and upper bounds and retain the original source for size
 * assessment.
 */
export function companyEmployeeRange(min, max, source_url) {
  if (
    !Number.isSafeInteger(min) ||
    !Number.isSafeInteger(max) ||
    min < 1 ||
    min > max ||
    max > 20_000_000
  )
    return null;
  return { min, max, value: `${min}–${max}`, source_url };
}

/**
 * HEADCOUNT: Extract bounded ranges from company text and structured organization data. Exclude
 * scoped, approximate or third-party ranges in text.
 */
export function employeeRangeCandidates(plain, sourceUrl, organizations = []) {
  const fromText = bounds
    .flatMap((pattern) => [...plain.matchAll(pattern)])
    .map((match) => {
      const before = plain
        .slice(Math.max(0, match.index - 90), match.index)
        .split(/\n|[.!?]/)
        .at(-1);
      const after = plain
        .slice(
          match.index + match[0].length,
          match.index + match[0].length + 45,
        )
        .split(/\n|[.!?]/)[0];
      if (
        misleading.test(before + after) ||
        thirdParty.test(before + after) ||
        groupScope.test(before + after) ||
        partialScope.test(before + after) ||
        approximation.test(before)
      )
        return null;
      const range = companyEmployeeRange(
        ...match
          .slice(1)
          .map((value) => Number(value.replace(/[.,'’\s]/gu, ""))),
        sourceUrl,
      );
      return range && { ...range, context: (before + match[0] + after).trim() };
    });
  const fromSchema = organizations.map(({ numberOfEmployees }) =>
    companyEmployeeRange(
      Number(numberOfEmployees?.minValue),
      Number(numberOfEmployees?.maxValue),
      sourceUrl,
    ),
  );
  return [...fromSchema, ...fromText].filter(Boolean);
}

/**
 * HEADCOUNT: Extract candidate size observations from public text or metadata. Retain the source,
 * context, date and estimate flag.
 */
export function employeeCountCandidates(plain, sourceUrl, organizations = []) {
  const candidates = [];
  for (const pattern of expressions) {
    for (const match of plain.matchAll(pattern)) {
      const number = Number(match[1].replace(/[.,'’\s]/gu, ""));
      const before =
        plain
          .slice(Math.max(0, match.index - 90), match.index)
          .split(/\n\s*\n|[!?]/)
          .at(-1) ?? "";
      const after = plain
        .slice(
          match.index + match[0].length,
          match.index + match[0].length + 80,
        )
        .split(/\n\s*\n|[!?]/)[0];
      const precedingNumber = `${before}${match[0].slice(0, match[0].indexOf(match[1]))}`;
      const approximate = approximation.test(precedingNumber);
      if (
        /(?:[-–—+]|\b(?:zwischen|between)\s+\d[\d.,'’\s]*\s+(?:und|and)|(?:^|[^\p{L}])(?:more than|mehr als|over|über|knapp|unter|mindestens|bis zu|up to|at least|bis))\s*$/iu.test(
          precedingNumber,
        ) ||
        /^\s*(?:\+|[-–]\s*\d|bis\s*\d|(?:an diesem standort|am standort|in dieser niederlassung|at this site|at this location|gesucht|einzustellen|to hire|needed)\b)/iu.test(
          after,
        )
      )
        continue;
      const context = `${before}${match[0]}${after}`
        .replace(/\s+/gu, " ")
        .trim();
      if (
        misleading.test(after) ||
        thirdParty.test(context) ||
        groupScope.test(context) ||
        partialScope.test(context)
      )
        continue;
      const time =
        context.match(
          /\b(?:stand\s*:?|as of|zum jahresende|at year.end|im geschäftsjahr|in the financial year)\s*(?:\d{1,2}\.\s*\d{1,2}\.\s*)?((?:19|20)\d{2})\b/iu,
        )?.[1] ??
        after.match(/^\s*\(\s*((?:19|20)\d{2})\s*\)/)?.[1] ??
        null;
      if (
        number > 0 &&
        number <= 20_000_000 &&
        (!time || Number(time) <= new Date().getUTCFullYear())
      ) {
        candidates.push({
          count: number,
          observed_on: time,
          source_url: sourceUrl,
          context,
          approximate,
          basis: "text",
        });
      }
      if (candidates.length >= 12) break;
    }
  }
  for (const organization of organizations) {
    const value = organization.numberOfEmployees;
    const number = typeof value === "object" && value ? value.value : value;
    if (
      (typeof number === "number" || /^\d+$/.test(number ?? "")) &&
      Number.isSafeInteger(Number(number)) &&
      Number(number) > 0 &&
      Number(number) <= 20_000_000
    ) {
      candidates.push({
        count: Number(number),
        observed_on: null,
        source_url: sourceUrl,
        context: `numberOfEmployees: ${number}`,
        approximate: false,
        basis: "structured",
      });
    }
  }
  return candidates;
}

/**
 * HEADCOUNT: Use a live check date for eligible current first-party statements. Historical
 * articles, vacancies and planned headcounts keep their original dating.
 */
export function liveCompanyHeadcount(candidate, pageUrl) {
  if (
    candidate.observed_on ||
    /(?:karriere|career|\/jobs?\b|\/[12]\d{3}\/|\/blog\b|\/news\/|\/presse\/[^/])/iu.test(
      pageUrl.pathname,
    ) ||
    /ehemals|ursprünglich|damals|früher|gründung|geplant|voraussichtlich|künftig|\bziel\b|\bin\s+(?:19|20)\d{2}\b|\b(?:19|20)\d{2}\s+(?:waren|hatte)/iu.test(
      candidate.context,
    )
  )
    return candidate;
  const homepage = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/iu.test(
    pageUrl.pathname,
  );
  const companyTotal =
    /\b(?:wir (?:sind ein team (?:von|aus)|beschäftigen)|we (?:are a team of|employ)|unser team (?:besteht aus|zählt|umfasst)|our team (?:consists of|has)|(?:wir sind ein|unser) \d[\d.,'’]*[- ]köpfig(?:es|e[ns])?)\b/iu;
  if (
    /numberOfEmployees:|\b(?:heute|derzeit|aktuell|inzwischen|today|currently|mittlerweile|weltweit|worldwide)\b/iu.test(
      candidate.context,
    ) ||
    /(?:zahlen|fakten|kennzahlen|\/(?:presse|press|firmenprofil|unternehmensprofil|groundingpage|unternehmen|about(?:-us)?|ueber-uns|über-uns|team)\/?$)/iu.test(
      pageUrl.pathname,
    ) ||
    (homepage && companyTotal.test(candidate.context))
  ) {
    return { ...candidate, checked_on: new Date().toISOString().slice(0, 10) };
  }
  return candidate;
}

/**
 * HEADCOUNT: Return an unambiguous dated estimate with its original wording. The estimate alone
 * supplies no verified size range.
 */
export function publishedEmployeeEstimate(candidates) {
  const [estimate, alternative] = headcountChoices(
    candidates.filter(
      ({ approximate, observed_on, checked_on }) =>
        approximate && (observed_on || checked_on),
    ),
  );
  if (!estimate || alternative) return null;
  return {
    value: estimate.context,
    count: estimate.count,
    basis: "published_estimate",
    source_url: estimate.source_url,
    observed_on: estimate.observed_on,
    checked_on: estimate.checked_on,
  };
}

/**
 * HEADCOUNT: Check whether a non-approximate observation has a later observation or check date
 * than the comparison date.
 */
export function hasNewerExactHeadcount(observation, comparedDate) {
  const date = observation?.observed_on ?? observation?.checked_on;
  return Boolean(
    !observation?.approximate && date && date > (comparedDate ?? ""),
  );
}

/**
 * HEADCOUNT: Select the most current credible observations, preferring dated exact counts and
 * preserving disagreements.
 */
export function headcountChoices(candidates) {
  const preferredCandidates = candidates.filter(
    ({ approximate, observed_on, checked_on }) =>
      !approximate && (observed_on || checked_on),
  );
  const available = preferredCandidates.length
    ? preferredCandidates
    : candidates;
  const latest = available
    .map((item) => item.observed_on ?? item.checked_on ?? "")
    .sort()
    .at(-1);
  const current = available.filter(
    (item) => (item.observed_on ?? item.checked_on ?? "") === latest,
  );
  const exact = current.filter((item) => !item.approximate);
  const pool = exact.length ? exact : current;
  const publishedTotal = pool.filter(
    (item) =>
      item.basis === "text" &&
      item.checked_on &&
      /\b(?:weltweit|worldwide|unternehmenweit|company-wide)\b/iu.test(
        item.context,
      ),
  );
  const preferred =
    publishedTotal.length &&
    pool.every(
      (item) => item.basis === "structured" || publishedTotal.includes(item),
    )
      ? publishedTotal
      : pool;
  return [
    ...new Map(preferred.map((item) => [item.count, item])).values(),
  ].slice(0, 8);
}

/**
 * HEADCOUNT: Return a sourced conflict if current exact candidates disagree.
 */
export function headcountConflict(candidates) {
  const confirmed = candidates.filter(
    (item) => !item.approximate && (item.observed_on || item.checked_on),
  );
  const alternatives = headcountChoices(confirmed);
  if (alternatives.length < 2) return null;
  const sources = [
    ...new Set(alternatives.map(({ source_url }) => source_url)),
  ];
  return {
    value: alternatives
      .map(({ count }) => count)
      .sort((a, b) => a - b)
      .join(" / "),
    source_url: sources[0],
    additional_sources: sources.slice(1),
  };
}

/**
 * HEADCOUNT: Use a vacancy only for a company-wide statement supported by publication or a
 * current live check. Return count and range candidates separately.
 */
export function employerHeadcountFromVacancy(
  text,
  brand,
  sourceUrl,
  publishedAt,
  verifiedActiveAt,
) {
  const normalize = (value) =>
    value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  const name = normalize(brand);
  const companyStatement =
    /\b(?:wir sind|wir beschäftigen|unser (?:unternehmen|gesamtes team)|insgesamt|we employ|we are a team|our (?:company|whole team))\b/iu;
  const belongs = (context) =>
    companyStatement.test(context) ||
    (name.length >= 5 &&
      normalize(context).includes(name) &&
      /\b(?:umfasst|beschäftigt|besteht aus|with|employs|consists of)\b/iu.test(
        context,
      ));
  const currentClaim =
    /\b(?:heute|derzeit|aktuell|mittlerweile|today|currently|now)\b/iu;
  const qualifies = (context) =>
    belongs(context) &&
    Boolean(publishedAt || (verifiedActiveAt && currentClaim.test(context)));
  const headcounts = employeeCountCandidates(text, sourceUrl)
    .filter(({ context }) => qualifies(context))
    .map((item) =>
      item.observed_on
        ? item
        : publishedAt
          ? { ...item, observed_on: publishedAt.slice(0, 10) }
          : { ...item, checked_on: verifiedActiveAt.slice(0, 10) },
    );
  const employeeRanges = employeeRangeCandidates(text, sourceUrl).filter(
    ({ context }) => typeof context === "string" && qualifies(context),
  );
  return { headcounts, employeeRanges };
}

/**
 * HEADCOUNT: Expose differing published ranges rather than selecting whichever meets the desired
 * size.
 */
export function employeeRangeConflict(ranges) {
  const distinct = [
    ...new Map(
      ranges.filter(Boolean).map((range) => [range.value, range]),
    ).values(),
  ];
  if (distinct.length < 2) return null;
  const sources = [
    ...new Set(distinct.map(({ source_url }) => source_url).filter(Boolean)),
  ];
  return {
    value: distinct.map(({ value }) => value).join(" / "),
    source_url: sources[0],
    additional_sources: sources.slice(1),
  };
}

/**
 * HEADCOUNT: Recognize an explicit current minimum on an official company page. It can disprove
 * eligibility without establishing an exact count.
 */
export function currentHeadcountLowerBound(pageUrl, plain) {
  if (
    !/^\/(?:[a-z]{2}\/)?(?:$|unternehmen|ueber-uns|über-uns|company|about|team|kennzahlen)/iu.test(
      pageUrl.pathname,
    )
  )
    return null;
  const brand = pageUrl.hostname.replace(/^www\./, "").split(".")[0];
  const demonym = /^[a-z\d]{4,24}$/.test(brand)
    ? `|${brand}(?:ians|ans|er)`
    : "";
  const bound = new RegExp(
    `(?:sind wir|wir sind|wir beschäftigen|we are|we employ)\\s+(?:(?:heute|derzeit|aktuell|mittlerweile|now|currently)\\s+)?(?:ein team (?:von|aus)\\s+)?(?:über|mehr als|more than|over)\\s+(${amount})\\s+(?:${employees}${demonym})(?![\\p{L}])`,
    "iu",
  );
  const match = plain
    .split(/[\n!?]|(?<!\d)\.(?!\d)/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(
      (line) =>
        !groupScope.test(line) &&
        !misleading.test(line) &&
        !thirdParty.test(line) &&
        !/\b(?:ehemals|früher|damals|geplant|zukünftig|ziel|formerly|will employ)\b/iu.test(
          line,
        ),
    )
    .map((line) => line.match(bound))
    .find(Boolean);
  if (!match) return null;
  const count = Number(match[1].replace(/[.,'’\s]/gu, ""));
  return count <= 20_000_000
    ? {
        min: count + 1,
        value: match[0].slice(0, 140),
        source_url: pageUrl.href,
      }
    : null;
}
