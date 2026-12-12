/**
 * DATA ENRICHMENT: Support the standalone API workflow that updates public website contacts on
 * saved profiles.
 */

import { findWebsiteContacts } from "../../collectors/websites/website-contacts.js";
import {
  saveWebsiteContacts,
  websitesToCheck,
} from "../../storage/database.js";

const websiteBatchSize = 12;

/**
 * DATA ENRICHMENT: Read a bounded batch due for contact checks and persist the usable
 * observations. Return update statistics.
 */
export async function enrichWebsiteContacts(db, lookup = findWebsiteContacts) {
  const candidates = websitesToCheck(db, websiteBatchSize);
  const results = [];
  const checkedAt = new Date().toISOString();
  const concurrency = 4;
  for (let start = 0; start < candidates.length; start += concurrency) {
    const group = candidates.slice(start, start + concurrency);
    results.push(
      ...(await Promise.all(
        group.map(async ({ id, website, ...cached }) => {
          const contact = await lookup(website);
          return {
            id,
            website,
            checkedAt,
            ...(contact ?? cached),
            found: Boolean(contact?.email || contact?.phone),
          };
        }),
      )),
    );
  }
  return {
    checked: results.length,
    with_contacts: saveWebsiteContacts(db, results),
  };
}
