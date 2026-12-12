/**
 * DATABASE: Open a SQLite database with foreign keys, schema initialization and compatible
 * additive migrations.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { reconcileCompanies } from "./company-links.js";
import { transaction } from "./transaction.js";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

/**
 * DATABASE: Open the requested path and prepare schema compatibility for older files before
 * returning the database handle.
 */
export function openDatabase(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    // DATABASE: Apply additive migrations so an existing database can open with its original company evidence intact.
    transaction(db, "BEGIN IMMEDIATE", () => {
      db.exec(schema);
      db.prepare("DELETE FROM research_cache WHERE expires_at <= ?").run(
        Date.now(),
      );
      const jobColumns = new Set(
        db
          .prepare("PRAGMA table_info(job_postings)")
          .all()
          .map(({ name }) => name),
      );
      for (const field of [
        "expires_at",
        "closed_at",
        "active_verified_at",
        "activity_source",
        "first_seen_at",
      ]) {
        if (!jobColumns.has(field))
          db.exec(`ALTER TABLE job_postings ADD COLUMN ${field} TEXT`);
      }
      if (
        !db
          .prepare("PRAGMA table_info(pipeline_runs)")
          .all()
          .some(({ name }) => name === "diagnostics")
      ) {
        db.exec("ALTER TABLE pipeline_runs ADD COLUMN diagnostics JSON");
      }
      if (
        !db
          .prepare("PRAGMA table_info(web_headcounts)")
          .all()
          .some(({ name }) => name === "checked_on")
      ) {
        db.exec("ALTER TABLE web_headcounts ADD COLUMN checked_on TEXT");
      }
      if (
        !db
          .prepare("PRAGMA table_info(company_links)")
          .all()
          .some(({ name }) => name === "method")
      ) {
        db.exec(
          "ALTER TABLE company_links ADD COLUMN method TEXT NOT NULL DEFAULT 'manual'",
        );
      }
      const contactColumns = new Set(
        db
          .prepare("PRAGMA table_info(website_contacts)")
          .all()
          .map(({ name }) => name),
      );
      for (const field of ["email", "phone"]) {
        const column = `${field}_checked_at`;
        if (!contactColumns.has(column)) {
          db.exec(`ALTER TABLE website_contacts ADD COLUMN ${column} TEXT;
            UPDATE website_contacts SET ${column} = checked_at WHERE ${field} IS NOT NULL;`);
        }
      }
      if (db.prepare("PRAGMA user_version").get().user_version < 1) {
        reconcileCompanies(db);
        db.exec("PRAGMA user_version = 1");
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
