/**
 * DATABASE: Persist collection and refresh evidence using stable provider keys and transactional
 * canonical writes.
 */

import { readCompany, websiteContact } from "./company-profiles.js";
import { reconcileCompanies } from "./company-links.js";
import { transaction } from "./transaction.js";

// Keep the same UTC format as the existing SQLite records so ordering stays compatible.
const utcNow = () => new Date().toISOString().replace("Z", "000+00:00");

/**
 * DATABASE: Create the durable import or refresh run row and return its ID and start timestamp.
 */
export function startRun(db, source, limit) {
  const startedAt = utcNow();
  const result = db
    .prepare(
      `
    INSERT INTO pipeline_runs (source, requested_limit, status, started_at, company_count)
    VALUES (?, ?, 'running', ?, 0)
  `,
    )
    .run(source, limit, startedAt);
  return { id: Number(result.lastInsertRowid), startedAt };
}

/**
 * ERROR HANDLING: Record the failed operation on its existing run row.
 */
export function failRun(db, run, error) {
  db.prepare(
    "UPDATE pipeline_runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ? AND started_at = ?",
  ).run(utcNow(), error, run.id, run.startedAt);
}

/**
 * DATABASE: Persist summary diagnostics with the run rather than the in-memory progress snapshot.
 */
export function recordRunDiagnostics(
  db,
  run,
  { companies, qualification, discovery },
) {
  db.prepare(
    `UPDATE pipeline_runs SET finished_at = coalesce(finished_at, ?), status = 'completed',
    company_count = ?, diagnostics = ? WHERE id = ? AND started_at = ? AND status IN ('running', 'completed')`,
  ).run(
    utcNow(),
    companies,
    JSON.stringify({ qualification, discovery }),
    run.id,
    run.startedAt,
  );
}

/**
 * DATABASE: Represent an invalidated run if local storage was cleared before its collection could
 * be saved.
 */
export class CollectionResetError extends Error {}

/**
 * DATABASE: Upsert provider rows, facts and jobs, then resolve canonical links. Return canonical
 * counts and IDs, or assessed rows for a rollback-only preview.
 */
export function saveCollection(
  db,
  run,
  source,
  entries,
  { preview = false } = {},
) {
  const fetchedAt = utcNow();
  return transaction(
    db,
    "BEGIN IMMEDIATE",
    () => {
      const active = db
        .prepare(
          "SELECT id FROM pipeline_runs WHERE id = ? AND started_at = ? AND status = 'running'",
        )
        .get(run.id, run.startedAt);
      if (!active)
        throw new CollectionResetError(
          "The collection was canceled when the database was cleared.",
        );
      const newIds = new Set();
      const existingIds = new Set();
      const companyIds = new Set();
      for (const {
        profile,
        jobs = [],
        contact,
        employer,
        additionalEmployers = [],
        webContact,
        webHeadcount,
        businessIdentity,
        source: provider = source,
      } of entries) {
        const { companyId, created } = saveCompany(
          db,
          provider,
          profile,
          fetchedAt,
        );
        (created ? newIds : existingIds).add(companyId);
        companyIds.add(companyId);
        let jobsCompanyId = companyId;
        if (employer) {
          const secondary = saveCompany(db, "arbeitnow", employer, fetchedAt);
          jobsCompanyId = secondary.companyId;
          (secondary.created ? newIds : existingIds).add(jobsCompanyId);
          companyIds.add(jobsCompanyId);
        }
        for (const job of jobs) saveJob(db, jobsCompanyId, job, fetchedAt);
        for (const related of additionalEmployers) {
          const secondary = saveCompany(
            db,
            related.source,
            related.profile,
            fetchedAt,
          );
          (secondary.created ? newIds : existingIds).add(secondary.companyId);
          companyIds.add(secondary.companyId);
          for (const job of related.jobs)
            saveJob(db, secondary.companyId, job, fetchedAt);
        }
        writeCompanyResearch(
          db,
          companyId,
          profile,
          { webContact, webHeadcount, businessIdentity },
          fetchedAt,
        );
        if (contact) {
          db.prepare(
            `
          INSERT INTO demo_contacts (company_id, name, email, phone) VALUES (?, ?, ?, ?)
          ON CONFLICT (company_id) DO UPDATE SET name = excluded.name, email = excluded.email, phone = excluded.phone
        `,
          ).run(companyId, contact.name, contact.email, contact.phone);
        }
      }
      const duplicates =
        source !== "demo" && companyIds.size ? reconcileCompanies(db) : 0;
      const canonical = (id) =>
        db
          .prepare(
            "SELECT wikidata_company_id FROM company_links WHERE employer_company_id = ?",
          )
          .get(id)?.wikidata_company_id ?? id;
      const canonicalIds = [...new Set([...companyIds].map(canonical))];
      if (preview) {
        const byId = db.prepare("SELECT * FROM companies WHERE id = ?");
        return canonicalIds.map((id) => readCompany(db, byId.get(id)));
      }
      const wasPresent = new Set([...existingIds].map(canonical));
      const newCompanyIds = [
        ...new Set(
          [...newIds]
            .map(canonical)
            .filter((id) => !wasPresent.has(id) && newIds.has(id)),
        ),
      ];
      db.prepare(
        `
      UPDATE pipeline_runs SET status = 'completed', finished_at = ?, company_count = ? WHERE id = ?
    `,
      ).run(utcNow(), canonicalIds.length, run.id);
      return {
        newCompanies: newCompanyIds.length,
        newCompanyIds,
        companyIds: canonicalIds,
        duplicates,
      };
    },
    preview,
  );
}

/**
 * SOURCE VALIDATION: Write website-specific observations only to the matching profile and retain
 * their individual dates and sources.
 */
function writeCompanyResearch(
  db,
  companyId,
  profile,
  { webContact, webHeadcount, businessIdentity },
  fetchedAt,
) {
  const website = db
    .prepare("SELECT website FROM companies WHERE id = ?")
    .get(companyId).website;
  if (businessIdentity && website === profile.website) {
    const observed = Object.fromEntries(
      Object.entries(businessIdentity).map(([field, fact]) => [
        field,
        fact && typeof fact === "object"
          ? { ...fact, checked_at: fetchedAt }
          : fact,
      ]),
    );
    const facts = JSON.stringify(observed);
    db.prepare(
      `INSERT INTO business_identities (company_id, website, facts, checked_at) VALUES (?, ?, json_patch('{}', ?), ?)
      ON CONFLICT(company_id) DO UPDATE SET website = excluded.website,
        facts = CASE WHEN business_identities.website = excluded.website
          THEN json_patch(business_identities.facts, ?) ELSE excluded.facts END, checked_at = excluded.checked_at`,
    ).run(companyId, website ?? "", facts, fetchedAt, facts);
  }
  if (webContact && website && website === profile.website) {
    const previous = websiteContact(db, companyId, website);
    writeWebsiteContacts(db, [
      {
        ...previous,
        ...webContact,
        email_checked_at: webContact.email
          ? fetchedAt
          : previous?.email_checked_at,
        phone_checked_at: webContact.phone
          ? fetchedAt
          : previous?.phone_checked_at,
        id: companyId,
        website,
        checkedAt: fetchedAt,
        found: true,
      },
    ]);
  }
  if (webHeadcount) {
    db.prepare(
      `INSERT INTO web_headcounts (company_id, employee_count, observed_on, checked_on, source_url, approximate)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(company_id) DO UPDATE SET employee_count = excluded.employee_count,
        observed_on = excluded.observed_on, checked_on = excluded.checked_on, source_url = excluded.source_url, approximate = excluded.approximate
      WHERE coalesce(excluded.observed_on, excluded.checked_on, '') >= coalesce(web_headcounts.observed_on, web_headcounts.checked_on, '')
        AND (NOT excluded.approximate OR web_headcounts.approximate OR coalesce(web_headcounts.observed_on, web_headcounts.checked_on) IS NULL)`,
    ).run(
      companyId,
      webHeadcount.count,
      webHeadcount.observed_on ?? null,
      webHeadcount.checked_on ??
        (webHeadcount.observed_on ? fetchedAt.slice(0, 10) : null),
      webHeadcount.source_url,
      Number(Boolean(webHeadcount.approximate)),
    );
  }
}

/**
 * COMPANY REFRESH: Persist a researched profile only if its prior website still matches the
 * database. Return whether the guarded update succeeded.
 */
export function updateCompanyResearch(db, companyId, previousWebsite, entry) {
  return transaction(db, "BEGIN IMMEDIATE", () => {
    const existing = db
      .prepare(
        `SELECT * FROM companies WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM demo_contacts WHERE company_id = ?)`,
      )
      .get(companyId, companyId);
    if (!existing || readCompany(db, existing).website !== previousWebsite)
      return false;
    if (!existing.website && entry.profile.website) {
      db.prepare(
        "UPDATE companies SET website = ?, domain = ? WHERE id = ?",
      ).run(entry.profile.website, entry.profile.domain, companyId);
    }
    const now = utcNow();
    writeCompanyResearch(db, companyId, entry.profile, entry, now);
    for (const job of entry.jobs ?? []) {
      if (
        job.external_id.startsWith("website:") ||
        job.external_id.startsWith("workingstudentjobs:")
      )
        saveJob(db, companyId, job, now);
    }
    return true;
  });
}

/**
 * DATABASE: Clear local company records, evidence, run history and research cache in one
 * transaction.
 */
export function clearDatabase(db) {
  return transaction(db, "BEGIN IMMEDIATE", () => {
    db.exec(`
      DELETE FROM company_links;
      DELETE FROM demo_contacts;
      DELETE FROM website_contacts;
      DELETE FROM job_postings;
      DELETE FROM evidence;
      DELETE FROM source_records;
      DELETE FROM companies;
      DELETE FROM pipeline_runs;
      DELETE FROM research_cache;
    `);
  });
}

/**
 * DATABASE: Delete the canonical profile with its linked records and observations. Remove related
 * research cache entries to avoid restoring a stale candidate.
 */
export function deleteCompany(db, id) {
  return transaction(db, "BEGIN IMMEDIATE", () => {
    if (
      !db
        .prepare(
          `SELECT id FROM companies WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM company_links WHERE employer_company_id = ?)`,
        )
        .get(id, id)
    )
      return false;
    const members = [
      id,
      ...db
        .prepare(
          "SELECT employer_company_id AS id FROM company_links WHERE wikidata_company_id = ?",
        )
        .all(id)
        .map((row) => row.id),
    ];
    const ids = members.map(() => "?").join(",");
    const aliases = db
      .prepare(
        `SELECT source, external_id FROM source_records WHERE company_id IN (${ids})`,
      )
      .all(...members);
    for (const { source, external_id } of aliases) {
      db.prepare(
        `DELETE FROM research_cache WHERE (scope LIKE 'candidate:%' AND
        (key = ? OR EXISTS (SELECT 1 FROM json_each(value, '$.keys') WHERE json_each.value = ?)))
        OR (scope IN ('register:detail', 'register:holding') AND key = ?)`,
      ).run(
        `${source}:${external_id}`,
        `${source}:${external_id}`,
        source === "openregister" ? external_id : "",
      );
    }
    db.prepare(
      `DELETE FROM company_links WHERE employer_company_id IN (${ids}) OR wikidata_company_id IN (${ids})`,
    ).run(...members, ...members);
    db.prepare(
      `DELETE FROM evidence WHERE source_record_id IN (SELECT id FROM source_records WHERE company_id IN (${ids}))`,
    ).run(...members);
    for (const table of [
      "job_postings",
      "source_records",
      "website_contacts",
      "demo_contacts",
      "web_headcounts",
      "business_identities",
    ]) {
      db.prepare(`DELETE FROM ${table} WHERE company_id IN (${ids})`).run(
        ...members,
      );
    }
    db.prepare(`DELETE FROM companies WHERE id IN (${ids})`).run(...members);
    reconcileCompanies(db);
    return true;
  });
}

/**
 * DATABASE: Upsert one source record by provider and external ID and retain observation history.
 */
function saveCompany(db, source, profile, fetchedAt) {
  const existing = db
    .prepare(
      "SELECT * FROM source_records WHERE source = ? AND external_id = ?",
    )
    .get(source, profile.external_id);
  const values = [
    profile.name,
    profile.normalized_name,
    profile.country_code,
    profile.website,
    profile.domain,
    JSON.stringify(profile.industries),
    profile.employee_count,
    profile.employee_count_as_of,
  ];
  let companyId = existing?.company_id;
  let sourceId = existing?.id;
  if (!existing) {
    companyId ??= Number(
      db
        .prepare(
          `
      INSERT INTO companies (name, normalized_name, country_code, website, domain, industries,
        employee_count, employee_count_as_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
        )
        .run(...values).lastInsertRowid,
    );
    sourceId = Number(
      db
        .prepare(
          `
      INSERT INTO source_records (company_id, source, external_id, source_url, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
        )
        .run(
          companyId,
          source,
          profile.external_id,
          profile.source_url,
          fetchedAt,
          fetchedAt,
        ).lastInsertRowid,
    );
  } else {
    db.prepare(
      `
      UPDATE source_records SET first_seen_at = min(first_seen_at, ?),
        source_url = CASE WHEN ? >= last_seen_at THEN ? ELSE source_url END,
        last_seen_at = max(last_seen_at, ?) WHERE id = ?
    `,
    ).run(fetchedAt, fetchedAt, profile.source_url, fetchedAt, sourceId);
    const first = db
      .prepare("SELECT min(id) AS id FROM source_records WHERE company_id = ?")
      .get(companyId);
    if (sourceId === first.id && fetchedAt >= existing.last_seen_at) {
      db.prepare(
        `
        UPDATE companies SET name = ?, normalized_name = ?, country_code = ?, website = coalesce(?, website), domain = coalesce(?, domain),
          industries = ?, employee_count = ?, employee_count_as_of = ? WHERE id = ?
      `,
      ).run(...values, companyId);
    }
  }

  // DATABASE: Store each content key with first and last observation times so older source
  // findings remain traceable.
  const upsert = db.prepare(`
    INSERT INTO evidence (source_record_id, content_key, field, value, observed_on, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source_record_id, content_key) DO UPDATE SET
      first_seen_at = min(evidence.first_seen_at, excluded.first_seen_at),
      last_seen_at = max(evidence.last_seen_at, excluded.last_seen_at)
  `);
  for (const { field, value, observed_on = null } of profile.evidence) {
    // DATABASE: Preserve the existing content-key encoding so repeat observations update their original evidence row.
    const key = `[${[field, value, observed_on].map((part) => JSON.stringify(part)).join(", ")}]`;
    upsert.run(
      sourceId,
      key,
      field,
      JSON.stringify(value),
      observed_on,
      fetchedAt,
      fetchedAt,
    );
  }
  return { companyId, created: !existing };
}

/**
 * BUYING SIGNALS: Update a job by stable external ID while preserving its original first-seen
 * date and signal observations.
 */
function saveJob(db, companyId, job, fetchedAt) {
  const updated = db
    .prepare(
      `
    INSERT INTO job_postings (company_id, external_id, title, location, source_url,
      published_at, last_seen_at, signals, expires_at, closed_at, active_verified_at, activity_source, first_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (external_id) DO UPDATE SET title = excluded.title, location = excluded.location,
      source_url = excluded.source_url, published_at = coalesce(excluded.published_at, job_postings.published_at),
      last_seen_at = excluded.last_seen_at, signals = excluded.signals,
      expires_at = coalesce(excluded.expires_at, job_postings.expires_at),
      closed_at = coalesce(job_postings.closed_at, excluded.closed_at),
      active_verified_at = coalesce(excluded.active_verified_at, job_postings.active_verified_at),
      activity_source = coalesce(excluded.activity_source, job_postings.activity_source),
      first_seen_at = min(coalesce(job_postings.first_seen_at, substr(job_postings.last_seen_at, 1, 23) || 'Z'), excluded.first_seen_at)
    WHERE excluded.last_seen_at >= job_postings.last_seen_at
  `,
    )
    .run(
      companyId,
      job.external_id,
      job.title,
      job.location,
      job.source_url,
      job.published_at ?? null,
      fetchedAt,
      JSON.stringify(job.signals),
      job.expires_at ?? null,
      job.closed_at ?? null,
      job.active_verified_at ?? null,
      job.activity_source ?? null,
      job.first_seen_at ?? new Date(fetchedAt).toISOString(),
    );
  if (updated.changes) {
    db.prepare(
      `INSERT INTO job_signal_context (external_id, phrases) VALUES (?, ?)
      ON CONFLICT(external_id) DO UPDATE SET phrases = excluded.phrases`,
    ).run(job.external_id, JSON.stringify(job.signal_context ?? {}));
  }
}

/**
 * COMPANY-FIRST: Return the source cursor used for the next standalone Wikidata discovery
 * request.
 */
export function lastWikidataQid(db) {
  return db
    .prepare(
      "SELECT max(external_id) AS qid FROM source_records WHERE source = 'wikidata'",
    )
    .get().qid;
}

/**
 * COMPANY REFRESH: Return the least recently seen Wikidata IDs for a bounded standalone refresh.
 */
export function oldestWikidataQids(db, limit) {
  return db
    .prepare(
      `
    SELECT external_id FROM source_records WHERE source = 'wikidata'
    ORDER BY last_seen_at, external_id LIMIT ?
  `,
    )
    .all(limit)
    .map((row) => row.external_id);
}

/**
 * DATABASE: Return a consistent page, one company or the full research inventory. Canonical views
 * hide linked child rows.
 */
export function listCompanies(
  db,
  { limit = 50, offset = 0, companyId = null, forResearch = false } = {},
) {
  return transaction(db, "BEGIN", () => {
    const rows = db
      .prepare(
        `
      SELECT c.id, c.name, c.country_code, c.website, c.domain, c.industries, c.employee_count,
        c.employee_count_as_of FROM companies c
      WHERE (? IS NULL OR c.id = ?)
        AND NOT EXISTS (SELECT 1 FROM company_links WHERE employer_company_id = c.id)
      AND (? = 0 OR NOT EXISTS (SELECT 1 FROM demo_contacts WHERE company_id = c.id))
      ORDER BY CASE WHEN ? = 1 THEN (SELECT checked_at FROM business_identities WHERE company_id = c.id) END, c.id
      LIMIT ? OFFSET ?
    `,
      )
      .all(
        companyId,
        companyId,
        Number(forResearch),
        Number(forResearch),
        limit ?? -1,
        offset,
      );
    return rows.map((row) => readCompany(db, row));
  });
}

/**
 * SOURCE VALIDATION: Upsert a backend-verified manual observation for one field of a company.
 */
export function saveManualEvidence(db, companyId, field, evidence) {
  db.prepare(
    `INSERT INTO manual_evidence (company_id, field, evidence) VALUES (?, ?, ?)
    ON CONFLICT(company_id, field) DO UPDATE SET evidence = excluded.evidence`,
  ).run(companyId, field, JSON.stringify(evidence));
}

/**
 * DATABASE: Delete a manual observation only from the company or its linked source records.
 */
export function removeManualEvidence(db, companyId, id) {
  return (
    db
      .prepare(
        `DELETE FROM manual_evidence WHERE id = ? AND (company_id = ? OR company_id IN
    (SELECT employer_company_id FROM company_links WHERE wikidata_company_id = ?))`,
      )
      .run(id, companyId, companyId).changes > 0
  );
}

/**
 * IDENTITY MATCHING: Expose canonical website domains for confidently linked job-provider
 * employers.
 */
export function linkedEmployerDomains(db) {
  return new Map(
    db
      .prepare(
        `
    SELECT sr.external_id, c.domain FROM company_links l
    JOIN source_records sr ON sr.company_id = l.employer_company_id AND sr.source = 'arbeitnow'
    JOIN companies c ON c.id = l.wikidata_company_id AND c.domain IS NOT NULL
  `,
      )
      .all()
      .map(({ external_id, domain }) => [external_id, domain]),
  );
}

/**
 * DEDUPLICATION: Return known sources, saved jobs and confirmed links for repeated-search and
 * novelty checks.
 */
export function knownLeadIdentities(db) {
  const identities = new Map(
    db
      .prepare(
        "SELECT source, external_id FROM source_records WHERE source <> 'demo'",
      )
      .all()
      .map(({ source, external_id }) => [`${source}:${external_id}`, true]),
  );
  const jobs = new Map(
    db
      .prepare(
        "SELECT external_id, signals, active_verified_at, expires_at, closed_at FROM job_postings",
      )
      .all()
      .map(({ external_id, signals, ...timing }) => [
        external_id,
        { signals: JSON.parse(signals), ...timing },
      ]),
  );
  return {
    identities,
    jobs,
    linkedQids: new Map(
      db
        .prepare(
          `
    SELECT employer.external_id AS slug, target.external_id AS qid FROM company_links l
    JOIN source_records employer ON employer.company_id = l.employer_company_id AND employer.source = 'arbeitnow'
    JOIN source_records target ON target.company_id = l.wikidata_company_id AND target.source = 'wikidata'
  `,
        )
        .all()
        .map(({ slug, qid }) => [slug, qid]),
    ),
  };
}

/**
 * DATA ENRICHMENT: Return a bounded batch of saved websites that are due for contact research.
 */
export function websitesToCheck(db, limit) {
  const cutoff = new Date(Date.now() - 86_400_000).toISOString();
  return db
    .prepare(
      `
    SELECT c.id, c.website, w.email, w.email_source_url, w.phone, w.phone_source_url, w.email_checked_at, w.phone_checked_at FROM companies c
    LEFT JOIN website_contacts w ON w.company_id = c.id AND w.website = c.website
    WHERE c.website IS NOT NULL AND (w.checked_at IS NULL OR w.checked_at < ?)
      AND NOT EXISTS (SELECT 1 FROM demo_contacts d WHERE d.company_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM company_links l WHERE l.employer_company_id = c.id)
    ORDER BY w.checked_at IS NOT NULL, w.checked_at, c.id LIMIT ?
  `,
    )
    .all(cutoff, limit);
}

/**
 * DATABASE: Write the contact batch transactionally so a profile retains evidence attached to its
 * website.
 */
export function saveWebsiteContacts(db, results) {
  return transaction(db, "BEGIN IMMEDIATE", () =>
    writeWebsiteContacts(db, results),
  );
}

function writeWebsiteContacts(db, results) {
  const save = db.prepare(`
    INSERT INTO website_contacts (company_id, website, checked_at, email, email_source_url, phone, phone_source_url,
      email_checked_at, phone_checked_at)
    SELECT id, website, ?, ?, ?, ?, ?, ?, ? FROM companies WHERE id = ? AND website = ?
    ON CONFLICT(company_id) DO UPDATE SET
      website = excluded.website, checked_at = excluded.checked_at,
      email = excluded.email, email_source_url = excluded.email_source_url,
      phone = excluded.phone, phone_source_url = excluded.phone_source_url,
      email_checked_at = excluded.email_checked_at, phone_checked_at = excluded.phone_checked_at
    WHERE excluded.checked_at >= website_contacts.checked_at
  `);
  return results.reduce((count, result) => {
    const {
      id,
      website,
      checkedAt,
      found,
      email = null,
      phone = null,
      email_source_url = null,
      phone_source_url = null,
    } = result;
    const saved =
      save.run(
        checkedAt,
        email,
        email_source_url,
        phone,
        phone_source_url,
        email ? (result.email_checked_at ?? checkedAt) : null,
        phone ? (result.phone_checked_at ?? checkedAt) : null,
        id,
        website,
      ).changes > 0;
    return count + Number(saved && found);
  }, 0);
}
