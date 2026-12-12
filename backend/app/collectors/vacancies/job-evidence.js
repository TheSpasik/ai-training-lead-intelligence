/**
 * BUYING SIGNALS: Evaluate vacancy timing and office responsibilities using dated publications or
 * supported availability checks.
 */

import { scoring } from "../../config/lead-rules.js";

const dayMs = 86_400_000;
/**
 * BUYING SIGNALS: Only these providers and employer-controlled listings can establish verified
 * availability for an undated vacancy.
 */
const activeSources = new Set([
  "nomado24",
  "himalayas",
  "workingstudentjobs",
  "employer_listing",
  "personio",
  "greenhouse",
  "lever",
]);
/**
 * OFFICE WORK: Detect role and duty vocabulary. The separate exclusions remove incidental
 * references such as office software and home office.
 */
const officeWork =
  /sachbearbeit|büro(?:arbeit|management|organisation|fachkraft)|backoffice|buchhalt|controlling|finanz(?:buchhaltung|wesen|abteilung|controll)|(?:kaufmännische |öffentliche )verwaltung|personal(?:abteilung|entwicklung|wesen|referent|sachbearbeit)|(?:team|büro|projekt|geschäftsführungs)assistenz|kundenservice|customer support|support team|\boffice (?:manager|management|administrator|assistant)\b|\b(?:accounting|finance|analyst|operations manager)\b|business analyst|projektmanagement|project manag|marketing|einkauf|vertrieb|kaufmännisch|softwareentwick|\bdeveloper\b|data scientist|\berp\b|\bconsultant\b|(?:ki|ai)[- ](?:koordination|koordinator|entwickl|specialist|engineer)|(?:ki|ai)[- ]projektleitung/iu;
const irrelevantOffice =
  /\b(?:home[- ]?office|microsoft office|ms[- ]office|personal protective equipment|operations in the field|büroreinigung)\b/giu;
const closedVacancy =
  /(?:(?:stelle|position) (?:ist |wurde )(?:bereits |inzwischen )?besetzt|(?:stelle|position) bereits besetzt|position (?:has been filled|is no longer available)|keine bewerbungen mehr|bewerbungen (?:sind |sind hier )?nicht mehr möglich|applications (?:are closed|have closed)|bewerbungsfrist (?:ist )?abgelaufen|stellenanzeige (?:ist )?nicht mehr (?:verfügbar|online))/iu;

/**
 * BUYING SIGNALS: Recognize explicit closure language on a public posting page.
 */
export function vacancyClosed(text) {
  return closedVacancy.test(text);
}

function supportsOffice(text) {
  if (typeof text !== "string") return false;
  const duties = text.replace(irrelevantOffice, "");
  return (
    officeWork.test(duties) || /\bassistenz\b.{0,30}\bbüro\b/iu.test(duties)
  );
}

/**
 * OFFICE WORK: Check whether the vacancy contains a supported office-work role or responsibility.
 */
export function officeJob(job) {
  return Boolean(officeJobExcerpt(job));
}

/**
 * OFFICE WORK: Return the short job title or evidence phrase that supports the office-work check.
 */
export function officeJobExcerpt(job) {
  return [job.title, ...Object.values(job.signal_context ?? {})].find(
    supportsOffice,
  );
}

/**
 * BUYING SIGNALS: Record the source and time of a verified active listing separately from its
 * publication date.
 */
export function activeJobEvidence(source, now = new Date()) {
  return { activity_source: source, active_verified_at: now.toISOString() };
}

/**
 * BUYING SIGNALS: Classify a vacancy as recently published, currently active or long-open. Return
 * no timing evidence for closed, expired or unverified listings.
 */
export function jobTiming(job, today) {
  const now = today.getTime();
  if (job.closed_at || (job.expires_at && !(Date.parse(job.expires_at) > now)))
    return null;
  const day = job.published_at?.slice(0, 10);
  const ageDays =
    (Date.parse(today.toISOString().slice(0, 10)) - Date.parse(day)) / dayMs;
  if (
    day &&
    (!(ageDays >= 0) ||
      new Date(Date.parse(day)).toISOString().slice(0, 10) !== day)
  )
    return null;
  if (day && ageDays <= scoring.maxJobAgeDays)
    return { kind: "published", date: day, ageDays };
  const checked = Date.parse(job.active_verified_at);
  if (
    !activeSources.has(job.activity_source) ||
    !(checked <= now && now - checked <= scoring.maxActiveJobAgeDays * dayMs)
  )
    return null;
  // A verified listing can establish current availability. The observation never becomes a publication date.
  return {
    kind: day ? "long_open" : "active",
    date: day ?? null,
    verified_at: job.active_verified_at,
  };
}
