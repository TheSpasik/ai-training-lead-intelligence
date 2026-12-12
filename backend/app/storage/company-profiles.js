/**
 * DATABASE: Assemble canonical company reads with linked jobs, original provider facts and
 * evidence provenance.
 */

import {
  employeeRangeConflict,
  headcountConflict,
} from "../collectors/evidence/headcount.js";
import {
  resolvePublishedIndustry,
  structuredIndustries,
} from "../services/research/business-classification.js";

/**
 * SOURCE VALIDATION: Select contact values using website checks and attributed provider
 * observations while keeping the supporting URLs.
 */
function readOrganizationContact(sources, webContacts) {
  const current = sources.flatMap((source) =>
    source.evidence
      .filter((item) => item.last_seen_at === source.last_seen_at)
      .map((item) => ({ ...item, source_url: source.source_url })),
  );
  const contact = { name: "Unternehmenskontakt", email: null, phone: null };
  for (const field of ["email", "phone"]) {
    const own = webContacts
      .filter((entry) => entry[field] && entry[`${field}_source_url`])
      .sort((a, b) =>
        (b[`${field}_checked_at`] ?? "").localeCompare(
          a[`${field}_checked_at`] ?? "",
        ),
      )[0];
    const provider = current.find((item) => item.field === `contact_${field}`);
    const value = own?.[field] ?? provider?.value;
    if (value)
      Object.assign(contact, {
        [field]: value,
        [`${field}_source_url`]:
          own?.[`${field}_source_url`] ?? provider.source_url,
        [`${field}_checked_at`]:
          own?.[`${field}_checked_at`] ?? provider?.last_seen_at,
      });
  }
  return contact.email || contact.phone ? contact : null;
}

/**
 * DATABASE: Return website contact observations for the company and its matching current website.
 */
export function websiteContact(db, id, website) {
  return db
    .prepare(
      `
    SELECT email, email_source_url, phone, phone_source_url, checked_at, email_checked_at, phone_checked_at
    FROM website_contacts WHERE company_id = ? AND website = ?
  `,
    )
    .get(id, website);
}

/**
 * DATABASE: Expand a canonical row into the application profile with cross-source evidence,
 * conflicts, links and manual observations.
 */
export function readCompany(db, row) {
  const demoContact =
    db
      .prepare(
        "SELECT name, email, phone FROM demo_contacts WHERE company_id = ?",
      )
      .get(row.id) ?? null;
  const members = [
    row,
    ...db
      .prepare(
        `
    SELECT c.* FROM company_links l JOIN companies c ON c.id = l.employer_company_id
    WHERE l.wikidata_company_id = ? ORDER BY c.id
  `,
      )
      .all(row.id),
  ];
  const siteOwner = members.find(({ website }) => website);
  const webContacts = members
    .map(({ id, website }) => website && websiteContact(db, id, website))
    .filter(Boolean)
    .sort((a, b) => b.checked_at.localeCompare(a.checked_at));
  const readIdentity = db.prepare(
    "SELECT facts, checked_at FROM business_identities WHERE company_id = ? AND website = ?",
  );
  const records = members
    .map(({ id, website }) => readIdentity.get(id, website ?? ""))
    .filter(Boolean)
    .sort((a, b) => b.checked_at.localeCompare(a.checked_at));
  const interpreted = records.map(({ facts, checked_at }) =>
    Object.fromEntries(
      Object.entries(JSON.parse(facts)).map(([field, fact]) => [
        field,
        { ...fact, checked_at: fact.checked_at ?? checked_at },
      ]),
    ),
  );
  const facts = Object.assign({}, ...interpreted.slice().reverse());
  const seatFacts = interpreted
    .map(({ seat_country }) => seat_country)
    .filter(Boolean);
  if (new Set(seatFacts.map(({ value }) => value)).size > 1)
    facts.seat_conflict = {
      value: "Widersprüchliche Sitzangaben",
      source_url: seatFacts[0].source_url,
      additional_sources: seatFacts
        .slice(1)
        .map(({ source_url }) => source_url),
    };
  const review = db
    .prepare(
      "SELECT candidates FROM company_dedup_reviews WHERE company_id = ?",
    )
    .get(row.id);
  if (review)
    facts.dedup_review = {
      value: "Mögliche Dublette",
      candidates: JSON.parse(review.candidates),
    };
  const linkedEmployers = db
    .prepare(
      `
    SELECT c.id, c.name, l.method, (SELECT source FROM source_records WHERE company_id = c.id ORDER BY id LIMIT 1) AS source
    FROM company_links l JOIN companies c ON c.id = l.employer_company_id
    WHERE l.wikidata_company_id = ? ORDER BY c.id
  `,
    )
    .all(row.id);
  const manual = db.prepare(
    "SELECT id, field, evidence FROM manual_evidence WHERE company_id = ?",
  );
  const manualEvidence = members
    .flatMap(({ id }) => manual.all(id))
    .map(({ id, field, evidence }) => ({ id, field, ...JSON.parse(evidence) }));
  const sourceRows = db
    .prepare(
      `
    SELECT id, company_id, source, external_id, source_url, first_seen_at, last_seen_at FROM source_records
    WHERE company_id = ? OR company_id IN (
      SELECT employer_company_id FROM company_links WHERE wikidata_company_id = ?
    ) ORDER BY (company_id <> ?), id
  `,
    )
    .all(row.id, row.id, row.id);
  const observations = db.prepare(`
    SELECT field, value, observed_on, first_seen_at, last_seen_at FROM evidence WHERE source_record_id = ? ORDER BY id
  `);
  const sources = sourceRows.map(({ id, company_id: _ownerId, ...source }) => ({
    ...source,
    evidence: observations
      .all(id)
      .map((item) => ({ ...item, value: JSON.parse(item.value) })),
  }));
  const headcountByMember = db.prepare(
    "SELECT employee_count, observed_on, checked_on, source_url, approximate FROM web_headcounts WHERE company_id = ?",
  );
  const counts = members.flatMap((member) => {
    const provider = sourceRows.find(
      ({ company_id }) => company_id === member.id,
    );
    const web = headcountByMember.get(member.id);
    return [
      member.employee_count == null
        ? null
        : {
            count: member.employee_count,
            observed_on: member.employee_count_as_of,
            source_url: provider?.source_url,
            approximate: false,
          },
      web ? { ...web, count: web.employee_count } : null,
    ].filter(Boolean);
  });
  const headcount = counts.sort(
    (a, b) =>
      Number(Boolean(a.approximate)) - Number(Boolean(b.approximate)) ||
      (b.observed_on ?? b.checked_on ?? "").localeCompare(
        a.observed_on ?? a.checked_on ?? "",
      ),
  )[0];
  const countConflict =
    headcountConflict(counts) ??
    employeeRangeConflict(
      interpreted.map(({ employee_range }) => employee_range),
    );
  if (!facts.employee_conflict && countConflict)
    facts.employee_conflict = countConflict;
  const sector =
    !demoContact &&
    resolvePublishedIndustry([
      ...structuredIndustries({ sources }),
      ...interpreted.map(({ industry }) => industry).filter(Boolean),
    ]);
  if (sector?.conflict) facts.industry_conflict = sector.conflict;
  if (sector?.industry && !facts.industry_conflict) {
    facts.industry = {
      ...sector.industry,
      checked_at:
        sector.industry.checked_at ??
        sources.find(
          ({ source_url }) => source_url === sector.industry.source_url,
        )?.last_seen_at,
    };
    if (sector.rationale && !facts.industry_rationale)
      facts.industry_rationale = sector.rationale;
  }
  if (facts.industry_conflict) {
    delete facts.industry;
    delete facts.it_core;
    delete facts.core_activity;
  }
  const city =
    facts.city ??
    sources
      .map((source) => ({
        value: source.evidence.find(({ field }) => field === "city")?.value,
        source_url: source.source_url,
      }))
      .find(({ value }) => value);
  const jobs = db
    .prepare(
      `
    SELECT j.external_id, j.title, j.location, j.source_url, j.published_at, j.last_seen_at, j.signals,
      j.expires_at, j.closed_at, j.first_seen_at, j.active_verified_at, j.activity_source,
      coalesce(ctx.phrases, '{}') AS signal_context FROM job_postings j
    LEFT JOIN job_signal_context ctx ON ctx.external_id = j.external_id
    WHERE (company_id = ? OR company_id IN (
      SELECT employer_company_id FROM company_links WHERE wikidata_company_id = ?
    )) AND j.closed_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY published_at DESC, j.external_id DESC
  `,
    )
    .all(row.id, row.id, new Date().toISOString());
  return {
    ...row,
    website: siteOwner?.website ?? null,
    domain: siteOwner?.domain ?? null,
    first_seen_at: sources.reduce(
      (first, source) =>
        first === null || source.first_seen_at < first
          ? source.first_seen_at
          : first,
      null,
    ),
    ...(headcount
      ? {
          employee_count: headcount.count,
          employee_count_as_of: headcount.observed_on,
          employee_count_checked_on: headcount.checked_on,
          employee_count_source_url: headcount.source_url,
          employee_count_approximate: Boolean(headcount.approximate),
        }
      : {}),
    is_demo: demoContact !== null,
    contact: demoContact ?? readOrganizationContact(sources, webContacts),
    country_code:
      facts.seat_country?.value ??
      (row.country_code === "ZZ" ? null : row.country_code),
    city: city?.value ?? null,
    city_source_url: city?.source_url ?? null,
    business_identity: facts,
    manual_evidence: manualEvidence,
    industries: demoContact
      ? JSON.parse(row.industries)
      : facts.industry
        ? [facts.industry.value]
        : [],
    sources,
    jobs: jobs.map((job) => ({
      ...job,
      signals: JSON.parse(job.signals),
      signal_context: JSON.parse(job.signal_context),
    })),
    linked_employers: linkedEmployers,
  };
}
