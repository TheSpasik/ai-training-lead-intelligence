/**
 * DEDUPLICATION: Link records of the same legal entity without deleting source rows, and persist
 * human decisions when identity is ambiguous.
 */

import { compareCompanyIdentity } from "../collectors/evidence/company-identity.js";
import { readCompany } from "./company-profiles.js";
import { transaction } from "./transaction.js";

// Keep provider rows intact. Links fold their evidence into one canonical profile and can be undone.
/**
 * DEDUPLICATION: Scan canonical profiles for confirmed matches, preserve reviewed distinct pairs
 * and update pending matches.
 */
export function reconcileCompanies(db) {
  const rows = db
    .prepare(
      `SELECT c.* FROM companies c WHERE
    NOT EXISTS (SELECT 1 FROM company_links WHERE employer_company_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM demo_contacts WHERE company_id = c.id) ORDER BY c.id`,
    )
    .all();
  const companies = rows.map((row) => readCompany(db, row));
  const pair = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const distinct = new Set(
    db
      .prepare("SELECT first_id, second_id FROM company_distinct")
      .all()
      .map(({ first_id, second_id }) => pair(first_id, second_id)),
  );
  const pending = new Map(
    companies.map((company) => [
      company.id,
      { company, matches: [], reviews: [] },
    ]),
  );
  const relationships = new Map();
  for (const [index, a] of companies.entries()) {
    for (const b of companies.slice(index + 1)) {
      if (distinct.has(pair(a.id, b.id))) continue;
      const comparison = compareCompanyIdentity(a, b);
      if (comparison === "distinct") continue;
      relationships.set(pair(a.id, b.id), comparison);
      pending.get(a.id)[comparison === "match" ? "matches" : "reviews"].push(b);
      pending.get(b.id)[comparison === "match" ? "matches" : "reviews"].push(a);
    }
  }
  const link = db.prepare(
    "INSERT INTO company_links (employer_company_id, wikidata_company_id, method) VALUES (?, ?, 'automatic')",
  );
  const moveChildren = db.prepare(
    "UPDATE company_links SET wikidata_company_id = ? WHERE wikidata_company_id = ?",
  );
  db.exec("DELETE FROM company_dedup_reviews");
  const record = db.prepare(
    "INSERT INTO company_dedup_reviews (company_id, candidates) VALUES (?, ?)",
  );
  let merged = 0;
  const parents = new Map();
  for (const item of pending.values()) {
    const { company, matches, reviews } = item;
    const group = [company, ...matches];
    const consistent = group.every(
      (a, index) =>
        pending.get(a.id)?.matches.length === group.length - 1 &&
        group
          .slice(index + 1)
          .every((b) => relationships.get(pair(a.id, b.id)) === "match"),
    );
    if (consistent) {
      for (const other of matches) {
        moveChildren.run(company.id, other.id);
        link.run(other.id, company.id);
        merged++;
        parents.set(other.id, company.id);
        reviews.push(...pending.get(other.id).reviews);
        pending.delete(other.id);
      }
    } else reviews.push(...matches);
  }
  for (const { company, reviews } of pending.values()) {
    const unresolved = new Map();
    for (const other of reviews) {
      const related = pending.get(parents.get(other.id) ?? other.id)?.company;
      if (
        related &&
        related.id !== company.id &&
        !distinct.has(pair(company.id, related.id))
      ) {
        unresolved.set(related.id, { id: related.id, name: related.name });
      }
    }
    if (unresolved.size)
      record.run(company.id, JSON.stringify([...unresolved.values()]));
  }
  return merged;
}

/**
 * DEDUPLICATION: Reconcile links in one transaction and return the surviving canonical IDs and
 * duplicate count.
 */
export function repairCompanyLinks(db, ids) {
  if (!ids.length) return { ids: [], duplicates: 0 };
  return transaction(db, "BEGIN IMMEDIATE", () => {
    const duplicates = reconcileCompanies(db);
    const parent = db.prepare(
      "SELECT wikidata_company_id FROM company_links WHERE employer_company_id = ?",
    );
    return {
      ids: [
        ...new Set(ids.map((id) => parent.get(id)?.wikidata_company_id ?? id)),
      ],
      duplicates,
    };
  });
}

/**
 * DEDUPLICATION: Record a same or distinct decision for a pending pair and return the applicable
 * company ID.
 */
export function reviewCompanyPair(db, companyId, otherId, same) {
  return transaction(db, "BEGIN IMMEDIATE", () => {
    const review = db
      .prepare(
        "SELECT candidates FROM company_dedup_reviews WHERE company_id = ?",
      )
      .get(companyId);
    if (
      !review ||
      !JSON.parse(review.candidates).some(({ id }) => id === otherId)
    )
      return null;
    if (
      db
        .prepare(
          "SELECT 1 FROM company_links WHERE employer_company_id IN (?, ?)",
        )
        .get(companyId, otherId)
    )
      return null;
    const first = Math.min(companyId, otherId);
    const second = Math.max(companyId, otherId);
    if (same) {
      db.prepare(
        "UPDATE company_links SET wikidata_company_id = ? WHERE wikidata_company_id = ?",
      ).run(first, second);
      db.prepare(
        "INSERT INTO company_links (employer_company_id, wikidata_company_id, method) VALUES (?, ?, 'manual')",
      ).run(second, first);
    } else {
      db.prepare("INSERT OR IGNORE INTO company_distinct VALUES (?, ?)").run(
        first,
        second,
      );
    }
    reconcileCompanies(db);
    return { company_id: same ? first : companyId };
  });
}

/**
 * DEDUPLICATION: Attach one employer profile to a confirmed Wikidata company without losing
 * underlying source data.
 */
export function linkEmployer(db, employerId, qid) {
  return transaction(db, "BEGIN IMMEDIATE", () => {
    const employer = db
      .prepare(
        "SELECT company_id FROM source_records WHERE source = 'arbeitnow' AND company_id = ?",
      )
      .get(employerId);
    const target = db
      .prepare(
        "SELECT company_id FROM source_records WHERE source = 'wikidata' AND external_id = ?",
      )
      .get(qid);
    if (!employer || !target) return null;
    const parent = db.prepare(
      "SELECT wikidata_company_id FROM company_links WHERE employer_company_id = ?",
    );
    const targetId =
      parent.get(target.company_id)?.wikidata_company_id ?? target.company_id;
    if (
      targetId === employerId ||
      db
        .prepare("SELECT 1 FROM company_links WHERE wikidata_company_id = ?")
        .get(employerId)
    )
      return null;
    db.prepare(
      `
      INSERT INTO company_links (employer_company_id, wikidata_company_id, method) VALUES (?, ?, 'manual')
      ON CONFLICT (employer_company_id) DO UPDATE SET wikidata_company_id = excluded.wikidata_company_id, method = 'manual'
    `,
    ).run(employerId, targetId);
    db.prepare(
      `DELETE FROM company_distinct WHERE first_id = min(?, ?) AND second_id = max(?, ?)`,
    ).run(employerId, targetId, employerId, targetId);
    reconcileCompanies(db);
    return targetId;
  });
}

/**
 * DEDUPLICATION: Remove a confirmed employer link so the original profile can be read separately.
 */
export function unlinkEmployer(db, employerId) {
  return transaction(db, "BEGIN IMMEDIATE", () => {
    const link = db
      .prepare(
        "DELETE FROM company_links WHERE employer_company_id = ? RETURNING wikidata_company_id",
      )
      .get(employerId);
    if (!link) return false;
    const target = link.wikidata_company_id;
    db.prepare(
      "INSERT OR IGNORE INTO company_distinct VALUES (min(?, ?), max(?, ?))",
    ).run(employerId, target, employerId, target);
    reconcileCompanies(db);
    return true;
  });
}
