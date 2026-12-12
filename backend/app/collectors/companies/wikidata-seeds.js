/**
 * COMPANY-FIRST: Build bounded Wikidata sector cohorts for German company discovery.
 */

// Wikidata P452 identifiers. Kept in small groups to bound each public query.
const sectors = [
  ["Q187939", "Q101333", "Q13405640", "Q2151621"],
  ["Q177777", "Q2516512", "Q126793", "Q220695"],
  ["Q15067276", "Q1660132", "Q1495452", "Q25351891"],
];
/**
 * COMPANY-FIRST: Return the traditional-sector identifiers used to supplement a sparse regional
 * size-filtered result.
 */
export const regionalIndustryIds = [...new Set(sectors.flat())].slice(0, 12);

/**
 * COMPANY-FIRST: Rotate small sector queries and use dated employee observations where the query
 * shape supports them.
 */
export async function fetchIndustrySeeds(
  { employeeSince, ...options },
  cache,
  query,
) {
  const index = cache.read("wikidata:progress", "sector") ?? 0;
  const groups = [index % sectors.length, (index + 1) % sectors.length];
  const runs = await Promise.allSettled(
    groups.map(async (group) => {
      const dated = group === groups[0];
      const key = String(group) + (dated ? ":dated" : "");
      const cursor = cache.read("wikidata:industry", key);
      const selection = {
        ...options,
        limit: 16,
        industryIds: sectors[group],
        after: cursor ?? null,
      };
      const { profiles: rows, advance } = await query(
        dated ? "industry_dated" : "industry",
        { ...selection, ...(dated && { employeeSince }) },
        { cacheKey: `industry:${key}`, ...(dated && { fallback: selection }) },
      );
      const last = rows
        .map(({ external_id }) => external_id)
        .sort()
        .at(-1);
      if (advance) cache.write("wikidata:industry", key, last ?? null, 90);
      return {
        advance,
        rows: rows.filter(
          ({ employee_count_as_of, employee_count_approximate }) =>
            employee_count_as_of &&
            employee_count_as_of >= employeeSince &&
            !employee_count_approximate,
        ),
      };
    }),
  );
  if (runs.every(({ status }) => status === "rejected")) throw runs[0].reason;
  if (runs.every(({ value }) => value?.advance))
    cache.write("wikidata:progress", "sector", index + 2, 90);
  return [
    ...new Map(
      runs
        .flatMap(({ value }) => value?.rows ?? [])
        .map((row) => [row.external_id, row]),
    ).values(),
  ];
}
