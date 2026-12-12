/**
 * QUALIFICATION: Share German presentation labels for statuses, priorities, source providers and
 * evidence details.
 */

export const priorityNames = {
  high: "Hoch",
  medium: "Mittel",
  low: "Niedrig",
  review: "Zu prüfen",
};

export const signalNames = {
  ai: "KI",
  automation: "Automatisierung",
  erp: "ERP",
  digitalization: "Digitalisierung",
  process: "Prozessoptimierung",
  training: "Weiterbildung",
};

export const providerNames = {
  wikidata: "Wikidata",
  arbeitnow: "Arbeitnow",
  nomado24: "Nomado24",
  himalayas: "Himalayas",
  jobicy: "Jobicy",
  workingstudentjobs: "WorkingStudentJobs",
  remotive: "Remotive",
  demo: "Demodaten",
};
export const callLabels = {
  ready: "Anrufbereit",
  review: "Mensch prüft",
  excluded: "Aussortiert",
};

/**
 * SOURCE VALIDATION: Format the available date precision without filling in a day or month absent
 * from the source.
 */
export function formatObservationDate(value) {
  return value
    ? value.slice(0, 10).split("-").reverse().join(".")
    : "Undatiert";
}
