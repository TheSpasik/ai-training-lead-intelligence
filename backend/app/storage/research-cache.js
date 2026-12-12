/**
 * CACHE: Store expiring provider results and candidate research state independently of persistent
 * company evidence.
 */

import { transaction } from "./transaction.js";

// CACHE: Express provider and candidate cache lifetimes in elapsed days.
const day = 86_400_000;

/**
 * CACHE: Return scoped expiring reads and writes for the open SQLite database. Bound candidate
 * retention and keep TTL logic testable with an injected clock.
 */
export function researchCache(db, now = Date.now) {
  const get = db.prepare(
    "SELECT value FROM research_cache WHERE scope = ? AND key = ? AND expires_at > ?",
  );
  const set =
    db.prepare(`INSERT INTO research_cache (scope, key, value, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`);
  const read = (scope, key) => {
    const row = get.get(scope, key, now());
    return row && JSON.parse(row.value);
  };
  const write = (scope, key, value, days) =>
    set.run(scope, key, JSON.stringify(value), now() + days * day);
  // Expiry limits reusable research without deleting any evidence already saved on a company.
  db.prepare("DELETE FROM research_cache WHERE expires_at <= ?").run(now());
  return {
    read,
    write,
    // CACHE: Return reusable candidates by stored research priority, excluding expired records.
    candidates(scope, limit = 20) {
      return db
        .prepare(
          `SELECT value FROM research_cache
        WHERE scope = ? AND expires_at > ? ORDER BY json_extract(value, '$.priority') DESC, key LIMIT ?`,
        )
        .all(scope, now(), limit)
        .map(({ value }) => JSON.parse(value));
    },
    // CACHE: Keep up to 300 candidate records per scope with a rolling 30-day write expiry.
    remember(scope, rows) {
      transaction(db, "BEGIN IMMEDIATE", () => {
        for (const [key, value] of rows) write(scope, key, value, 30);
        db.prepare(
          `DELETE FROM research_cache WHERE scope = ? AND key NOT IN (SELECT key FROM research_cache
          WHERE scope = ? ORDER BY expires_at DESC, key LIMIT 300)`,
        ).run(scope, scope);
      });
    },
  };
}
