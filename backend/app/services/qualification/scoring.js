/**
 * SCORING: Compute weighted, sourced score reasons and a priority without deciding technical call
 * readiness.
 */

import { scoring } from "../../config/lead-rules.js";
import { jobTitleKey } from "../../collectors/vacancies/signals.js";
import {
  publicWebsiteUrl,
  sameWebsite,
} from "../../collectors/websites/public-website.js";
import {
  jobTiming,
  officeJob,
} from "../../collectors/vacancies/job-evidence.js";
import { initiativeEvidenceDate } from "../../collectors/websites/company-news.js";

const isoDay = (date) => date.toISOString().slice(0, 10);

/**
 * BUYING SIGNALS: Return a currently relevant initiative only when its source is on the official
 * company site and the evidence falls within the configured window.
 */
export function recentCompanyInitiative(company, today) {
  const initiative = company.business_identity?.digital_initiative;
  if (
    !initiative ||
    !scoring.signalPoints[initiative.kind] ||
    !initiative.value
  )
    return null;
  const official = publicWebsiteUrl(company.website);
  const source = publicWebsiteUrl(initiative.source_url);
  const ageDays =
    (Date.parse(isoDay(today)) -
      Date.parse(initiativeEvidenceDate(initiative))) /
    86_400_000;
  return official &&
    source &&
    sameWebsite(official, source) &&
    ageDays >= 0 &&
    ageDays <= scoring.maxJobAgeDays
    ? initiative
    : null;
}

/**
 * BUYING SIGNALS: Return a sourced first-party workforce-training benefit within the recent
 * activity window.
 */
export function recentTrainingBenefit(company, today) {
  const benefit = company.business_identity?.training_benefit;
  const official = publicWebsiteUrl(company.website);
  const source = publicWebsiteUrl(benefit?.source_url);
  const ageDays =
    (today.getTime() - Date.parse(benefit?.checked_at)) / 86_400_000;
  return benefit?.value &&
    official &&
    source &&
    sameWebsite(official, source) &&
    ageDays >= 0 &&
    ageDays <= scoring.maxActiveJobAgeDays
    ? benefit
    : null;
}

/**
 * BUYING SIGNALS: Filter stored jobs using the same publication, availability and closure rules
 * as call qualification.
 */
export function recentJobs(company, today = new Date()) {
  return company.jobs.filter((job) => jobTiming(job, today));
}

function reason(
  code,
  label,
  explanation,
  { points = 0, status = "unknown", urls = [], signalType } = {},
) {
  return {
    code,
    label,
    explanation,
    points,
    status,
    max_points: scoring.weights[code],
    source_urls: urls,
    ...(signalType ? { signal_type: signalType } : {}),
  };
}

/**
 * SCORING: Award full size points through the configured ceiling and taper to the minimum
 * at the upper eligibility bound. Keep the smaller-company tie preference separate.
 */
function scoredSize(explanation, count, status, urls) {
  const {
    fullSizePointsThrough,
    sizePointsAtMaximum,
    employeeRange,
    weights,
    preferredSizeBelow,
  } = scoring;
  const fraction =
    Math.max(0, count - fullSizePointsThrough) /
    Math.max(1, employeeRange[1] - fullSizePointsThrough);
  const points =
    status === "matched"
      ? Math.round(
          weights.size - fraction * (weights.size - sizePointsAtMaximum),
        )
      : 0;
  return {
    ...reason("size", "Mitarbeitende", explanation, {
      points,
      status,
      urls: [...new Set(urls.filter(Boolean))],
    }),
    preferred_size: status === "matched" && count < preferredSizeBelow,
  };
}

/**
 * HEADCOUNT: Explain eligible, unknown or out-of-range size from exact counts or supported
 * ranges. Expose ambiguous and stale figures as gaps.
 */
function sizeReason(company, urls, today) {
  const conflict = company.business_identity?.employee_conflict;
  if (conflict)
    return reason(
      "size",
      "Mitarbeitende",
      conflict.kind === "approximate_reference"
        ? conflict.value
        : "Die Quellen nennen widersprüchliche Mitarbeiterzahlen.",
      {
        urls: [
          conflict.source_url,
          ...(conflict.additional_sources ?? []),
        ].filter(Boolean),
      },
    );
  const sourceUrls = company.employee_count_source_url
    ? [company.employee_count_source_url]
    : urls;
  const date =
    company.employee_count_as_of ?? company.employee_count_checked_on;
  const count = company.employee_count;
  const year = Number(date?.slice(0, 4));
  const currentYear = today.getUTCFullYear();
  const [min, max] = scoring.employeeRange;
  const lowerBound = company.business_identity?.employee_lower_bound;
  if (lowerBound?.min > max) {
    const conflicting =
      count != null &&
      !company.employee_count_approximate &&
      count <= max &&
      year <= currentYear &&
      year >= currentYear - scoring.maxHeadcountAgeYears;
    return reason(
      "size",
      "Mitarbeitende",
      conflicting
        ? "Die aktuelle Unternehmensangabe widerspricht der erfassten Größenklasse."
        : `Das Unternehmen nennt mehr als ${max} Mitarbeitende.`,
      {
        status: conflicting ? "unknown" : "outside",
        urls: [lowerBound.source_url, ...sourceUrls],
      },
    );
  }
  if (
    Number.isSafeInteger(count) &&
    count >= 0 &&
    !company.employee_count_approximate &&
    year <= currentYear &&
    year >= currentYear - scoring.maxHeadcountAgeYears
  ) {
    const fits = count >= min && count <= max;
    const detail = company.employee_count_as_of
      ? `Stand ${date}`
      : `offizielle Website geprüft am ${date}`;
    return scoredSize(
      `${count} Mitarbeitende · ${detail}.`,
      count,
      fits ? "matched" : "outside",
      sourceUrls,
    );
  }
  // HEADCOUNT: Consider explicit bounds when an exact current count is unavailable. An estimate
  // remains separate.
  const range = company.business_identity?.employee_range;
  const estimate = company.business_identity?.employee_estimate;
  if (range) {
    if (
      estimate &&
      (estimate.count < range.min || estimate.count > range.max)
    ) {
      return reason(
        "size",
        "Mitarbeitende",
        "Die veröffentlichte Schätzung und die Mitarbeiterspanne müssen abgeglichen werden.",
        { urls: [estimate.source_url, range.source_url].filter(Boolean) },
      );
    }
    const fits = range.min >= min && range.max <= max;
    const outside = range.max < min || range.min > max;
    return scoredSize(
      `Veröffentlichte Spanne: ${range.value} Mitarbeitende · Bewertung anhand der Obergrenze.`,
      range.max,
      fits ? "matched" : outside ? "outside" : "unknown",
      [range.source_url],
    );
  }
  if (estimate)
    return reason(
      "size",
      "Mitarbeitende",
      "Veröffentlichte Schätzung ohne belegte Größenklasse.",
      { urls: [estimate.source_url] },
    );
  if (count == null)
    return reason(
      "size",
      "Mitarbeitende",
      "Zur Unternehmensgröße liegen keine Angaben vor.",
    );
  if (company.employee_count_approximate)
    return reason(
      "size",
      "Mitarbeitende",
      `Die Quelle nennt ungefähr ${count} Mitarbeitende.`,
      { urls: sourceUrls },
    );
  return reason(
    "size",
    "Mitarbeitende",
    `Die Angabe ist undatiert oder älter als ${scoring.maxHeadcountAgeYears} Kalenderjahre.`,
    { urls: sourceUrls },
  );
}

/**
 * SCORING: Rank usable signals, award corroboration and training separately, and give freshness
 * points only for eligible dated evidence.
 */
function scoreJobs(jobs, today) {
  const ranked = jobs
    .map((job) => ({
      job,
      titleKey: jobTitleKey(job.title),
      best: job.signals
        .map((signal) => ({
          type: signal,
          phrase: job.signal_context?.[signal],
          points:
            (scoring.signalPoints[signal] ?? 0) -
            (job.signal_context?.[signal] ? scoring.descriptionPenalty : 0),
        }))
        .sort((a, b) => b.points - a.points)[0],
    }))
    .sort(
      (a, b) =>
        (b.best?.points ?? 0) - (a.best?.points ?? 0) ||
        (b.job.published_at ?? "").localeCompare(a.job.published_at ?? ""),
    );
  const strongest = ranked.find(({ best }) => best?.points > 0);
  const training = ranked.find(
    ({ job, titleKey }) =>
      titleKey !== strongest?.titleKey && job.signals.includes("training"),
  );
  // DEDUPLICATION: Treat matching role titles as one signal so syndication cannot add corroboration points.
  const corroboration = ranked.find(
    ({ titleKey, best }) =>
      best?.points > 0 &&
      titleKey !== strongest?.titleKey &&
      titleKey !== training?.titleKey,
  );
  const distinct = new Map(jobs.map((job) => [jobTitleKey(job.title), job]));
  const office = [...distinct.values()].find(officeJob);
  const longOpen = [...distinct.values()].find(
    (job) => officeJob(job) && jobTiming(job, today)?.kind === "long_open",
  );
  const datedSignal = [strongest, corroboration, training]
    .filter(Boolean)
    .map(({ job }) => job)
    .filter((job) => jobTiming(job, today)?.kind === "published")
    .sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
  const ageDays =
    datedSignal &&
    (Date.parse(isoDay(today)) -
      Date.parse(datedSignal.published_at.slice(0, 10))) /
      86_400_000;

  return [
    strongest
      ? reason(
          "digital",
          "KI und Digitalisierung",
          strongest.best.phrase
            ? `Hinweis in Aufgaben oder Anforderungen: „${strongest.best.phrase}“ · ${strongest.job.title}`
            : `Signal im Stellentitel: ${strongest.job.title}`,
          {
            points: strongest.best.points,
            status: "matched",
            urls: [strongest.job.source_url],
            signalType: strongest.best.type,
          },
        )
      : jobs.length
        ? reason(
            "digital",
            "KI und Digitalisierung",
            "In den erfassten aktuellen Ausschreibungen findet sich kein passendes Signal.",
            {
              status: "outside",
              urls: jobs.slice(0, 3).map((job) => job.source_url),
            },
          )
        : reason(
            "digital",
            "KI und Digitalisierung",
            "Keine aktuelle Ausschreibung erfasst.",
          ),
    corroboration
      ? reason(
          "corroboration",
          "Weiteres passendes Stellsignal",
          `Zusätzlicher Hinweis: ${corroboration.job.title}`,
          {
            points: scoring.weights.corroboration,
            status: "matched",
            urls: [corroboration.job.source_url],
          },
        )
      : !strongest && (longOpen || (office && distinct.size >= 2))
        ? reason(
            "corroboration",
            "Einstellungsbedarf",
            longOpen
              ? `Weiterhin offen: ${longOpen.title}`
              : "Mehrere passende Ausschreibungen.",
            {
              points: scoring.weights.corroboration,
              status: "matched",
              urls: [longOpen?.source_url ?? office.source_url],
            },
          )
        : reason(
            "corroboration",
            "Weiteres passendes Stellsignal",
            "Kein zweiter passender Stellentitel erfasst.",
          ),
    training
      ? reason(
          "training",
          "Weiterbildung",
          training.job.signal_context?.training
            ? `Weiterbildung in Aufgaben oder Anforderungen: „${training.job.signal_context.training}“ · ${training.job.title}`
            : `Stellentitel mit Bezug zur Personalentwicklung: ${training.job.title}`,
          {
            points: scoring.weights.training,
            status: "matched",
            urls: [training.job.source_url],
          },
        )
      : reason(
          "training",
          "Weiterbildung",
          "Kein eigenständiger Hinweis auf Personalentwicklung erfasst.",
        ),
    datedSignal
      ? reason(
          "freshness",
          "Aktualität",
          `Letzter passender Stellenhinweis vor ${ageDays} Tagen.`,
          {
            points:
              ageDays <= scoring.fullFreshnessDays
                ? scoring.weights.freshness
                : scoring.reducedFreshnessPoints,
            status: "matched",
            urls: [datedSignal.source_url],
          },
        )
      : reason(
          "freshness",
          "Aktualität",
          "Kein datierter passender Stellenhinweis.",
        ),
  ];
}

/**
 * SCORING: Return the versioned total, priority, weighted coverage and per-rule explanations for
 * the company at the assessment date.
 */
export function scoreCompany(company, today = new Date()) {
  const urls = company.sources.map((source) => source.source_url);
  let [digital, corroboration, training, freshness] = scoreJobs(
    recentJobs(company, today),
    today,
  );
  const initiative = !digital.points && recentCompanyInitiative(company, today);
  const benefit = !training.points && recentTrainingBenefit(company, today);
  if (benefit) {
    const label =
      benefit.basis === "published_training"
        ? "Mitarbeiterschulung auf der Unternehmenswebsite"
        : "Weiterbildungsangebot auf der Karriereseite";
    training = reason(
      "training",
      "Weiterbildung",
      `${label}: „${benefit.value}“`,
      {
        points: scoring.weights.training,
        status: "matched",
        urls: [benefit.source_url],
        signalType: "training_benefit",
      },
    );
  }
  if (initiative) {
    const points =
      scoring.signalPoints[initiative.kind] - scoring.descriptionPenalty;
    digital = reason(
      "digital",
      initiative.kind === "team_growth"
        ? "Ausbau eines Büroteams"
        : "KI und Digitalisierung",
      `Eigene Unternehmensmeldung: „${initiative.value}“`,
      {
        points,
        status: "matched",
        urls: [initiative.source_url],
        signalType: "initiative",
      },
    );
    const ageDays =
      (Date.parse(isoDay(today)) -
        Date.parse(initiativeEvidenceDate(initiative))) /
      86_400_000;
    const freshnessPoints =
      ageDays <= scoring.fullFreshnessDays
        ? scoring.weights.freshness
        : scoring.reducedFreshnessPoints;
    if (freshness.points < freshnessPoints)
      freshness = reason(
        "freshness",
        "Aktualität",
        `${initiative.status_confirmed_on ? "Bestätigter Projektstand" : "Unternehmensmeldung"} vor ${ageDays} Tagen.`,
        {
          points: freshnessPoints,
          status: "matched",
          urls: [initiative.source_url],
        },
      );
  }
  const reasons = [
    sizeReason(company, urls, today),
    digital,
    corroboration,
    training,
    freshness,
  ];
  const total = reasons.reduce((sum, item) => sum + item.points, 0);
  // SCORING: Weighted coverage counts dimensions with an observed outcome, including observed
  // non-matches.
  const knownWeight = reasons.reduce(
    (sum, item) => sum + (item.status === "unknown" ? 0 : item.max_points),
    0,
  );
  const totalWeight = Object.values(scoring.weights).reduce(
    (sum, weight) => sum + weight,
    0,
  );
  const coverage = Math.round((100 * knownWeight) / totalWeight);
  const needsReview = coverage < scoring.minCoverage;
  const observedWithoutMatch =
    digital.status === "outside" && training.status !== "matched";
  // SCORING: Require evidence strength as well as a point total before selecting high or medium
  // priority.
  let priority = needsReview && !observedWithoutMatch ? "review" : "low";
  if (
    total >= scoring.highScore &&
    digital.points >= scoring.highJobSignal &&
    (corroboration.points || training.points)
  ) {
    priority = "high";
  } else if (
    (total >= scoring.mediumScore &&
      digital.points >= scoring.mediumJobSignal) ||
    (total >= scoring.mediumTrainingScore && training.points)
  ) {
    priority = "medium";
  }
  return {
    version: scoring.version,
    total,
    coverage,
    priority,
    needs_review: needsReview,
    preferred_size: Boolean(reasons[0].preferred_size),
    reasons,
  };
}
