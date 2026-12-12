/**
 * DISCOVERY: Expose standalone provider imports and local company reads without starting an HTTP
 * server.
 */

import { parseArgs } from "node:util";
import { importOptions, listOptions } from "./api/validation.js";
import { loadConfig } from "./config/runtime.js";
import { listCompanies } from "./storage/database.js";
import { openDatabase } from "./storage/connection.js";
import { runImport } from "./services/imports/pipeline.js";
import { scoreCompany } from "./services/qualification/scoring.js";

const usage = "Usage:\n" +
  "  npm run cli -- collect <wikidata|arbeitnow> [--limit 25] [--mode discover|refresh]\n" +
  "  npm run cli -- list-companies [--limit 50] [--offset 0]";

/**
 * DISCOVERY: Parse CLI flags with the API's validators, write JSON results, and close SQLite even
 * on failure.
 */
async function main() {
  const { positionals: [command, source, ...extra], values } = parseArgs({
    allowPositionals: true,
    options: { limit: { type: "string" }, offset: { type: "string" }, mode: { type: "string" }, help: { type: "boolean" } },
  });
  if (!command || values.help) {
    console.log(usage);
    return;
  }
  if (extra.length || !["list-companies", "collect"].includes(command) ||
      (command === "collect" && !["wikidata", "arbeitnow"].includes(source)) ||
      (command === "list-companies" && source !== undefined)) throw new Error(usage);

  const options = command === "collect" ? importOptions(source, values) : listOptions(values);
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  try {
    if (command === "list-companies") {
      const companies = listCompanies(db, options).map((company) => ({ ...company, score: scoreCompany(company) }));
      console.log(JSON.stringify(companies, null, 2));
      return;
    }
    const result = await runImport(db, config, options);
    if (result.status === "failed") {
      console.error(JSON.stringify(result));
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(result));
    }
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
