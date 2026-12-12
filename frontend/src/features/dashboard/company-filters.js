/**
 * SORTING: Apply directory search and maintain the same readiness-first ordering for the UI and
 * exports.
 */

const germanNames = new Intl.Collator("de-DE");
const readiness = { ready: 0, review: 1, excluded: 2 };

function firstSeen(company) {
  const value = company.first_seen_at;
  return typeof value === "number" ? value : Date.parse(value) || 0;
}

/**
 * SORTING: Sort equal-status profiles by score, then preferred company size, dated signal and a
 * stable name and ID fallback.
 */
export function compareCompanyScore(a, b) {
  return (
    b.score.total - a.score.total ||
    Number(Boolean(b.score.preferred_size)) -
      Number(Boolean(a.score.preferred_size)) ||
    (b.call.signal?.observed_on ?? "").localeCompare(
      a.call.signal?.observed_on ?? "",
    ) ||
    germanNames.compare(a.name, b.name) ||
    a.id - b.id
  );
}

// CSV EXPORT: Pass this filtered order through to the exports before any table pagination.
/**
 * SORTING: Apply the selected filters and group call-ready companies first. Within a status use
 * the chosen name, newest or score order.
 */
export function filterCompanies(
  companies,
  { search, priority, callStatus, order },
) {
  const query = search.trim().toLocaleLowerCase("de");
  return companies
    .filter(
      (company) =>
        (priority === "all" || company.score.priority === priority) &&
        (callStatus === "all" || company.call.status === callStatus) &&
        [
          company.name,
          company.city ?? "",
          company.domain ?? "",
          company.call.management?.value ?? "",
          company.call.signal?.label ?? "",
          ...company.industries,
          ...company.sources.map((item) => item.external_id),
          ...company.jobs.map((job) => job.title),
        ].some((value) => value.toLocaleLowerCase("de").includes(query)),
    )
    .sort((a, b) => {
      const byReadiness =
        (readiness[a.call.status] ?? 3) - (readiness[b.call.status] ?? 3);
      if (byReadiness) return byReadiness;
      if (order === "name")
        return germanNames.compare(a.name, b.name) || a.id - b.id;
      if (order === "name-desc")
        return germanNames.compare(b.name, a.name) || a.id - b.id;
      if (order === "newest") return firstSeen(b) - firstSeen(a) || b.id - a.id;
      return compareCompanyScore(a, b);
    });
}
