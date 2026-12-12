/**
 * DATABASE: Centralize SQLite transaction boundaries for imports, refresh and read snapshots.
 */

/**
 * DATABASE: Run the operation under the supplied begin statement. Commit on success unless this
 * is a preview, and roll back on failure.
 */
export function transaction(db, begin, operation, preview = false) {
  db.exec(begin);
  try {
    const result = operation();
    db.exec(preview ? "ROLLBACK" : "COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
