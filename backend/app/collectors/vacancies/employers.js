/**
 * SIGNAL-FIRST: Group vacancy rows into employer candidates while preserving each attributed job
 * and any associated evidence.
 */

import { normalizeName } from "../companies/wikidata.js";
import { websiteDomain } from "../evidence/organization-contacts.js";

/**
 * SIGNAL-FIRST: Return candidate companies grouped by source identity. Job geography remains
 * distinct from the legal seat.
 */
export function groupEmployers(jobs, source = "arbeitnow") {
  const groups = new Map();
  for (const job of jobs) {
    if (!groups.has(job.employer_id)) groups.set(job.employer_id, []);
    groups.get(job.employer_id).push(job);
  }
  return [...groups].map(([employerId, postings]) => {
    const latest = [...postings].sort(
      (a, b) =>
        (b.published_at ?? "").localeCompare(a.published_at ?? "") ||
        b.external_id.localeCompare(a.external_id),
    )[0];
    const contacts = new Map(
      postings
        .flatMap((job) => job.contact_evidence ?? [])
        .map((item) => [`${item.field}:${item.value}`, item]),
    );
    const websites = new Map(
      postings
        .filter((job) => job.company_website)
        .map((job) => [
          websiteDomain(job.company_website),
          job.company_website,
        ]),
    );
    const website = websites.size === 1 ? websites.values().next().value : null;
    return {
      source,
      profile: {
        external_id: employerId,
        source_url:
          latest.employer_url ??
          `https://www.arbeitnow.com/jobs/companies/${employerId}`,
        name: latest.employer,
        normalized_name: normalizeName(latest.employer),
        country_code: "ZZ", // An advertised job location does not establish the employer's seat.
        website,
        domain: website ? websiteDomain(website) : null,
        industries: [],
        employee_count: null,
        employee_count_as_of: null,
        evidence: [
          { field: "name", value: latest.employer },
          ...(website ? [{ field: "website", value: website }] : []),
          ...contacts.values(),
        ],
      },
      jobs: postings,
    };
  });
}
