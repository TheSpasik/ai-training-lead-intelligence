/**
 * QUALIFICATION: Determine target-profile fit, technical call readiness, unresolved checks and the
 * evidence-backed opener.
 */

import {
  recentCompanyInitiative,
  recentJobs,
  recentTrainingBenefit,
  scoreCompany,
} from "./scoring.js";
import { jobTitleKey } from "../../collectors/vacancies/signals.js";
import {
  jobTiming,
  officeJob,
  officeJobExcerpt,
} from "../../collectors/vacancies/job-evidence.js";
import { explicitOfficeDuty } from "../../collectors/evidence/office-work.js";
import { industryCategory } from "../../collectors/evidence/industry.js";
import {
  germanMobile,
  organizationPhone,
} from "../../collectors/evidence/organization-contacts.js";
import {
  publicWebsiteUrl,
  sameWebsite,
} from "../../collectors/websites/public-website.js";
import { excludedIndustries, scoring } from "../../config/lead-rules.js";
import { withManualEvidence } from "../research/manual-evidence.js";

const publicLink = (value) =>
  typeof value === "string" && /^https?:\/\//i.test(value);
// OPENER HOOK: Match the question to the verified signal type and keep it about practical AI training.
const openings = {
  ai: "ob Ihr Team den praktischen Einsatz von KI im Arbeitsalltag vertiefen möchte",
  automation:
    "ob Ihr Team für die Automatisierung eigener Abläufe praktische KI-Kompetenz aufbauen möchte",
  digitalization:
    "ob Sie Ihre Mitarbeitenden bei der Digitalisierung auch im Umgang mit KI stärken möchten",
  process:
    "ob Ihr Team den Einsatz von KI für wiederkehrende Arbeitsschritte praktisch erproben möchte",
  erp: "ob Ihr Team zusätzlich KI für wiederkehrende Büroaufgaben erproben möchte",
  training:
    "ob praktische KI-Kompetenz zu Ihrer Personalentwicklung passt",
  training_benefit:
    "ob praktische KI-Kompetenz Ihr Angebot für Mitarbeitende ergänzen könnte",
  team_growth:
    "ob der praktische Einsatz von KI beim Einarbeiten neuer Mitarbeitender für Sie interessant ist",
  hiring:
    "ob beim Einarbeiten neuer Mitarbeitender auch der praktische Einsatz von KI ein Thema ist",
  long_open:
    "ob Ihr bestehendes Team bei wiederkehrenden Aufgaben entlastet werden könnte",
};

function vacancySignal(job, type, label, today) {
  const timing = jobTiming(job, today);
  return {
    type,
    label,
    url: job.source_url,
    title: job.title,
    observed_on: timing.date,
    freshness: timing.kind,
    verified_active_at: timing.verified_at ?? job.active_verified_at ?? null,
    ...(job.signal_context?.[type] && { excerpt: job.signal_context[type] }),
  };
}

/**
 * BUYING SIGNALS: Choose a supported current job, employer initiative, training disclosure or
 * hiring pattern from the company evidence. Return null if no signal qualifies.
 */
export function jobSignal(company, score, today = new Date()) {
  const jobs = recentJobs(company, today).filter(({ source_url }) =>
    publicLink(source_url),
  );
  const evidence = score.reasons.find(
    ({ code, status }) => code === "digital" && status === "matched",
  );
  const strongest = jobs.find(
    (job) =>
      job.source_url === evidence?.source_urls[0] &&
      job.signals.includes(evidence.signal_type),
  );
  if (strongest) {
    const type = evidence.signal_type;
    if (type)
      return vacancySignal(strongest, type, evidence.explanation, today);
  }
  const initiative = recentCompanyInitiative(company, today);
  if (evidence?.signal_type === "initiative" && initiative)
    return {
      type: "initiative",
      initiative_kind: initiative.kind,
      label: evidence.explanation,
      url: initiative.source_url,
      observed_on: initiative.observed_on,
      excerpt: initiative.status_excerpt ?? initiative.value,
      ...(initiative.status_confirmed_on && {
        freshness: "ongoing",
        verified_active_at: initiative.status_confirmed_on,
      }),
    };
  const trainingEvidence = score.reasons.find(
    ({ code, status }) => code === "training" && status === "matched",
  );
  const training = jobs.find(
    (job) =>
      trainingEvidence?.source_urls.includes(job.source_url) &&
      job.signals.includes("training"),
  );
  if (training)
    return vacancySignal(
      training,
      "training",
      trainingEvidence.explanation,
      today,
    );
  const benefit =
    trainingEvidence?.signal_type === "training_benefit" &&
    recentTrainingBenefit(company, today);
  if (benefit)
    return {
      type: "training_benefit",
      label: trainingEvidence.explanation,
      url: benefit.source_url,
      observed_on: null,
      freshness: "active",
      verified_active_at: benefit.checked_at,
      excerpt: benefit.value,
      basis: benefit.basis,
    };
  const longOpen = jobs.find(
    (job) => officeJob(job) && jobTiming(job, today)?.kind === "long_open",
  );
  if (longOpen)
    return vacancySignal(
      longOpen,
      "long_open",
      `Weiterhin offen: ${longOpen.title}`,
      today,
    );
  const distinct = new Map(jobs.map((job) => [jobTitleKey(job.title), job]));
  const first = [...distinct.values()].find(officeJob);
  if (distinct.size < 2 || !first) return null;
  const second = [...distinct.values()].find((job) => job !== first);
  return {
    ...vacancySignal(
      first,
      "hiring",
      `Zwei aktuelle Ausschreibungen · ${first.title} / ${second.title}`,
      today,
    ),
    additional_url: second.source_url,
  };
}

/**
 * ICP FILTERING: Return only confirmed size, seat, lifecycle, industry or group exclusions.
 * Ambiguous business classification goes to human review.
 */
export function exclusionReasons(company, score) {
  const facts = company.business_identity ?? {};
  const seat = observed(company, "seat_country");
  const size = score.reasons.find(({ code }) => code === "size");
  const industry = credibleIndustry(company);
  const country = seat?.value ?? company.country_code;
  return [
    size.status === "outside" &&
      `Unternehmensgröße außerhalb von ${scoring.employeeRange.join("–")} Mitarbeitenden`,
    excludedIndustries.has("IT und Software") &&
      (facts.it_core?.value === true ||
        (industry === "IT und Software" &&
          facts.industry?.basis !== "llm" &&
          facts.classification_confidence?.value !== "Mittel")) &&
      "IT oder Software als Kerngeschäft",
    industry &&
      industry !== "IT und Software" &&
      excludedIndustries.has(industry) &&
      facts.industry?.basis !== "llm" &&
      facts.classification_confidence?.value !== "Mittel" &&
      `Ausgeschlossene Branche · ${industry}`,
    (observed(company, "parent_company") || facts.controlled_company?.value) &&
      "Teil einer Unternehmensgruppe",
    observed(company, "closed") &&
      "Inaktive Rechtseinheit, Insolvenz oder Liquidation belegt",
    !facts.seat_conflict &&
      country &&
      country !== "ZZ" &&
      country !== "DE" &&
      "Unternehmenssitz außerhalb Deutschlands",
  ].filter(Boolean);
}

/**
 * SOURCE VALIDATION: Prefer consolidated legal facts and use provider observations only when
 * still present in the source snapshot.
 */
function observed(company, field) {
  return (
    company.business_identity?.[field] ??
    company.sources
      .map((source) => ({
        value: source.evidence?.find(
          (item) =>
            item.field === field &&
            (!item.last_seen_at || source.last_seen_at === item.last_seen_at),
        )?.value,
        source_url: source.source_url,
      }))
      .find(({ value }) => value)
  );
}

function credibleIndustry(company) {
  const facts = company.business_identity ?? {};
  if (facts.industry_conflict) return null;
  const categories = [
    ...new Set(
      (company.industries ?? []).map(industryCategory).filter(Boolean),
    ),
  ];
  return (
    industryCategory(facts.industry?.value) ??
    (categories.length === 1 ? categories[0] : null)
  );
}

/**
 * QUALIFICATION: Evaluate the profile, score reasons and assessment date. Return Anrufbereit,
 * Mensch prüft or Aussortiert with sources and blockers. Score alone cannot clear a requirement.
 */
export function assessCall(company, score, today = new Date()) {
  const facts = company.business_identity ?? {};
  const seat = observed(company, "seat_country");
  const management =
    facts.management ??
    (company.is_demo && company.contact?.name
      ? { value: company.contact.name }
      : null);
  const size = score.reasons[0];
  const industry = credibleIndustry(company);
  const excluded = exclusionReasons(company, score);
  const signal = jobSignal(company, score, today);
  const supportedSector =
    industry &&
    industry !== "Dienstleistungen" &&
    facts.industry?.basis !== "llm" &&
    !(
      excludedIndustries.has(industry) &&
      facts.classification_confidence?.value === "Mittel"
    );
  const core =
    !facts.industry_conflict &&
    Boolean(
      (facts.core_activity?.value &&
        publicLink(facts.core_activity.source_url)) ||
      supportedSector,
    );
  const phone = company.contact?.phone;
  const phoneFact = facts.business_phone;
  const phoneWebsite = publicWebsiteUrl(company.website);
  const phoneSource = publicWebsiteUrl(phoneFact?.source_url);
  // SOURCE VALIDATION: Use a mobile number only when the official site explicitly publishes it as
  // the company switchboard.
  const centralMobile =
    phoneFact?.basis === "explicit_switchboard" &&
    phoneFact?.value === phone &&
    phoneWebsite &&
    phoneSource &&
    sameWebsite(phoneWebsite, phoneSource);
  const sourcedPhone =
    phone &&
    organizationPhone(phone) &&
    (!germanMobile.test(phone) || centralMobile) &&
    (company.is_demo ||
      publicLink(company.contact.phone_source_url) ||
      company.sources.some(
        (source) =>
          publicLink(source.source_url) &&
          source.evidence?.some(
            (fact) =>
              fact.field === "contact_phone" &&
              fact.value === phone &&
              (!fact.last_seen_at || fact.last_seen_at === source.last_seen_at),
          ),
      ));
  const sourcedManagement =
    management?.value && (company.is_demo || publicLink(management.source_url));
  // OFFICE WORK: Current role duties or direct first-party responsibilities can establish office
  // work independently of the buying signal.
  const officeJobSource = recentJobs(company, today).find(
    (job) => publicLink(job.source_url) && officeJob(job),
  );
  const officeInitiative = recentCompanyInitiative(company, today);
  const websiteOffice = [
    facts.office_work,
    facts.core_activity,
    facts.business_description,
  ].find(
    (fact) =>
      publicLink(fact?.source_url) &&
      (fact === facts.office_work || explicitOfficeDuty(fact.value)),
  );
  const officeEvidence =
    websiteOffice ??
    (officeJobSource && {
      value: officeJobExcerpt(officeJobSource),
      source_url: officeJobSource.source_url,
      basis: "vacancy",
    }) ??
    (officeInitiative && {
      value: officeInitiative.value,
      source_url: officeInitiative.source_url,
      basis: "initiative",
    });
  const office = Boolean(company.is_demo || officeEvidence);
  const germanSeat = seat?.value === "DE" && !facts.seat_conflict;
  const suitableCore =
    (core &&
      !excludedIndustries.has(industry) &&
      facts.it_core?.value !== true) ||
    Boolean(company.is_demo);
  // IDENTITY MATCHING: An unresolved group, duplicate or website-identity conflict blocks call
  // readiness.
  const integrity =
    !excluded.length &&
    !facts.group_unclear &&
    !facts.dedup_review &&
    !facts.site_identity_conflict;
  // QUALIFICATION: Keep the missing target-company checks separate from the additional phone and
  // signal requirements.
  const icpMissing = [
    !company.is_demo &&
      !germanSeat &&
      "Unternehmenssitz in Deutschland nicht eindeutig belegt",
    size.status === "unknown" &&
      (facts.employee_conflict?.kind === "approximate_reference"
        ? facts.employee_conflict.value
        : facts.employee_conflict || facts.employee_lower_bound
          ? "Widersprüchliche Mitarbeiterzahlen – bitte Quellen prüfen"
          : "Mitarbeiterzahl oder geeignete Spanne nicht belegt"),
    facts.industry_conflict && "Widersprüchliche Branchenangaben",
    !suitableCore && "Kerngeschäft nicht eindeutig belegt",
    !office && "Büro- oder Wissensarbeit nicht belegt",
    facts.group_unclear && "Konzernzugehörigkeit unklar – bitte prüfen",
    facts.dedup_review && "Unternehmensidentität oder Dublette nicht eindeutig",
    facts.site_identity_conflict && "Website nennt ein anderes Rechtssubjekt",
  ].filter(Boolean);
  const missing = [
    ...icpMissing,
    !sourcedPhone && "Geschäftstelefon nicht belegt",
    !signal && "Kein aktuelles Signal belegt",
  ].filter(Boolean);
  const title = signal?.title
    ?.replace(/^\[DEMO\]\s*/u, "")
    .replace(/["„“]+/gu, "")
    .replace(/\s+/gu, " ")
    .slice(0, 160);
  const day = signal?.observed_on?.slice(0, 10).split("-").reverse().join(".");
  const context =
    signal?.freshness === "ongoing"
      ? "wegen Ihres aktuellen Zwischenstands zur Digitalisierung interner Abläufe"
      : signal?.type === "initiative"
        ? `wegen Ihrer Meldung ${
            signal.initiative_kind === "team_growth"
              ? "zum Ausbau Ihres Teams"
              : "zur Digitalisierung interner Abläufe"
          } vom ${day}`
        : signal?.type === "training_benefit"
          ? signal.basis === "published_training"
            ? "wegen der auf Ihrer Website beschriebenen Mitarbeiterschulungen"
            : "wegen Ihres Weiterbildungsangebots für Mitarbeitende auf Ihrer Karriereseite"
          : signal?.type === "hiring"
            ? "wegen Ihrer aktuellen Ausschreibungen"
            : signal?.freshness === "long_open"
              ? `wegen Ihrer seit Längerem offenen Stelle „${title}“`
              : title && day
                ? `wegen Ihrer Ausschreibung „${title}“ vom ${day}`
                : title
                  ? `wegen Ihrer aktuell ausgeschriebenen Stelle „${title}“`
                  : "wegen Ihrer aktuellen Ausschreibungen";
  // OPENER HOOK: Generate a single German opener from the selected evidence and neutral AI training
  // templates. It makes no funding promise.
  const hook = signal
    ? `Ich rufe ${context} an und wollte mit Blick auf eine praxisnahe KI-Weiterbildung fragen, ${openings[signal.initiative_kind ?? signal.type]}.`
    : null;
  const evidenceFields = {
    name: Boolean(company.name),
    website: Boolean(company.website && !facts.website_unavailable),
    industry: Boolean(industry),
    description: Boolean(facts.business_description?.value),
    core_activity: core,
    headcount: Boolean(
      size.status !== "unknown" ||
      (!facts.employee_conflict && facts.employee_estimate?.source_url),
    ),
    office,
    seat: Boolean(seat?.value && !facts.seat_conflict),
    phone: Boolean(sourcedPhone),
    management: Boolean(sourcedManagement),
    signal: Boolean(signal),
    hook: Boolean(hook),
  };
  const total = Object.values(evidenceFields).length;
  const known = Object.values(evidenceFields).filter(Boolean).length;
  return {
    status: excluded.length ? "excluded" : missing.length ? "review" : "ready",
    group_review: Boolean(facts.group_unclear),
    // QUALIFICATION: Technical call readiness does not grant contact authorization.
    contact_review: "not_reviewed",
    reasons: excluded.length ? excluded : missing,
    notes: [
      !sourcedManagement && "Geschäftsführung nicht ermittelt",
      !company.website && "Unternehmenswebsite fehlt",
      facts.website_unavailable && "Firmenwebsite derzeit nicht erreichbar",
      !industry && "Branche nicht normiert",
    ].filter(Boolean),
    target_role: "Geschäftsführung oder Inhaber",
    search_criteria: {
      seat: germanSeat,
      size: size.status === "matched",
      office,
      management: Boolean(sourcedManagement),
    },
    office_evidence: officeEvidence ?? null,
    qualification_checks: {
      seat: germanSeat || Boolean(company.is_demo),
      size: size.status === "matched",
      core_activity: suitableCore,
      office,
      signal: Boolean(signal),
      phone: Boolean(sourcedPhone),
      integrity,
    },
    icp_fit: {
      status: excluded.length
        ? "excluded"
        : icpMissing.length
          ? "review"
          : "matched",
      reasons: excluded.length ? excluded : icpMissing,
    },
    data_completeness: {
      known,
      total,
      percent: Math.round((100 * known) / total),
      fields: evidenceFields,
    },
    management: sourcedManagement ? management : null,
    signal,
    hook,
  };
}

/**
 * ICP FILTERING: Apply explicitly requested research filters without changing the technical
 * call-readiness rules.
 */
export function matchesSearchCriteria(call, criteria) {
  return criteria.every((key) => call.search_criteria[key] === true);
}

/**
 * QUALIFICATION: Score and assess a canonical profile. If it needs review, try verified manual
 * evidence for missing checks and reassess with the same rules.
 */
export function assessCompany(company) {
  const today = new Date();
  const score = scoreCompany(company, today);
  const call = assessCall(company, score, today);
  if (call.status !== "review" || !company.manual_evidence?.length)
    return { ...company, score, call };
  const { company: supplemented, applied } = withManualEvidence(company, call);
  const updatedScore = scoreCompany(supplemented, today);
  const updated = assessCall(supplemented, updatedScore, today);
  return {
    ...supplemented,
    score: updatedScore,
    call: {
      ...updated,
      manually_assisted: applied.length > 0,
      manual_fields: applied,
    },
  };
}
