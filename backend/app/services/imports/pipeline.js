/**
 * DISCOVERY: Run standalone or combined imports and persist one canonical result with
 * diagnostics.
 */

import { fetchJobs } from "../../collectors/vacancies/arbeitnow.js";
import { groupEmployers } from "../../collectors/vacancies/employers.js";
import {
  fetchWikidata,
  SourceError,
} from "../../collectors/companies/wikidata.js";
import {
  CollectionResetError,
  failRun,
  lastWikidataQid,
  linkedEmployerDomains,
  listCompanies,
  oldestWikidataQids,
  recordRunDiagnostics,
  saveCollection,
  startRun,
} from "../../storage/database.js";
import { demoEntries } from "./demo-fixtures.js";
import { collectLeads } from "../discovery/lead-search.js";
import { createExaClient } from "../../integrations/ai/exa.js";
import { qualificationMetrics } from "../qualification/qualification-metrics.js";
import {
  assessCompany,
  matchesSearchCriteria,
} from "../qualification/call-list.js";
import { discovery, providerImports } from "../../config/lead-rules.js";

/**
 * DISCOVERY: Read the requested source and options, record the run, and commit its selected
 * company evidence. Return the resulting counts or a structured failure.
 */
export async function runImport(
  db,
  config,
  {
    source,
    limit = source === "combined"
      ? discovery.defaultBatchSize
      : providerImports.defaultLimit,
    mode = "discover",
    region,
    municipality,
    terms,
    criteria = [],
    publish,
    readPage,
  },
  fetchImpl = fetch,
  websiteLookup,
  exa,
) {
  const started = Date.now();
  limit = Math.min(
    limit,
    source === "combined" ? discovery.batchSize : providerImports.maxLimit,
  );
  const entriesForDemo = source === "demo" ? demoEntries() : null;
  const run = startRun(db, source, entriesForDemo?.length ?? limit);
  const result = {
    run_id: run.id,
    source,
    status: "completed",
    companies: 0,
    new_companies: 0,
    jobs: 0,
    mode: source === "wikidata" ? mode : null,
    error: null,
  };
  try {
    let entries;
    let jobCount = 0;
    let before;
    if (entriesForDemo) {
      entries = entriesForDemo;
      jobCount = entries.reduce((sum, item) => sum + item.jobs.length, 0);
    } else if (source === "combined") {
      before = callInventory(db);
      exa ??= createExaClient(config, fetchImpl);
      // DEDUPLICATION: Use rollback previews to evaluate the same canonical company records the eventual write will create.
      const preview = (candidates) => {
        const saved = saveCollection(db, run, source, candidates, {
          preview: true,
        });
        const assessed = saved.map(assessCompany);
        return {
          unique: saved.length,
          ready: assessed.filter(({ call }) => call.status === "ready").length,
          readyBySource: new Map(assessed.filter(({ call }) => call.status === "ready")
            .flatMap(({ id, sources }) => sources.map(({ source, external_id }) =>
              [`${source}:${external_id}`, id]))),
          metrics: qualificationMetrics(assessed),
          matchedKeys: new Set(
            criteria.length
              ? assessed
                  .filter(({ call }) => matchesSearchCriteria(call, criteria))
                  .flatMap(({ sources }) =>
                    sources.map(
                      ({ source, external_id }) => `${source}:${external_id}`,
                    ),
                  )
              : [],
          ),
        };
      };
      const { entries: selected, ...summary } = await collectLeads(
        db,
        config,
        limit,
        fetchImpl,
        websiteLookup,
        exa,
        { region, municipality, terms, criteria, preview, publish, readPage },
      );
      entries = selected;
      Object.assign(result, summary);
      if (criteria.length) result.criteria = criteria;
      jobCount = entries.reduce(
        (sum, entry) =>
          sum +
          (entry.jobs?.length ?? 0) +
          (entry.additionalEmployers ?? []).reduce(
            (count, item) => count + item.jobs.length,
            0,
          ),
        0,
      );
    } else if (source === "arbeitnow") {
      const jobs = await fetchJobs(limit, fetchImpl, linkedEmployerDomains(db));
      entries = groupEmployers(jobs);
      jobCount = entries.reduce((sum, entry) => sum + entry.jobs.length, 0);
    } else {
      const selection =
        mode === "refresh"
          ? { qids: oldestWikidataQids(db, limit) }
          : { after: lastWikidataQid(db) };
      const companies = await fetchWikidata(
        config,
        { limit, ...selection },
        fetchImpl,
      );
      entries = companies.map((profile) => ({ profile }));
    }
    const { newCompanies, newCompanyIds, companyIds, duplicates } =
      saveCollection(db, run, source, entries);
    result.new_companies = newCompanies;
    if (source === "combined") {
      result.new_company_ids = newCompanyIds;
      const saved = companyIds.flatMap((companyId) =>
        listCompanies(db, { companyId, limit: 1 }),
      );
      result.qualification = qualificationMetrics(saved, {
        found: result.discovery.found,
        duplicates,
        started,
        exa,
        openregister: result.openregister,
      });
      result.ready = result.qualification.ready;
      result.acquisition = readyAcquisition(before, callInventory(db));
    }
    result.companies = companyIds.length;
    result.company_ids = companyIds;
    result.jobs = jobCount;
    if (result.qualification) recordRunDiagnostics(db, run, result);
    publish?.("save", "completed", "Unternehmensdaten gespeichert.");
  } catch (error) {
    result.status = "failed";
    const expected =
      error instanceof SourceError || error instanceof CollectionResetError;
    result.error = expected
      ? error.message
      : "Could not save the collection in SQLite.";
    if (error.diagnostic?.wikidata_queries) result.discovery = error.diagnostic;
    if (!expected) console.error(error);
    failRun(db, run, result.error);
  }
  return result;
}

function callInventory(db) {
  return listCompanies(db, { forResearch: true, limit: null }).map(
    assessCompany,
  );
}

function sourceKeys(company) {
  return [
    "id:" + company.id,
    ...company.sources.map(
      ({ source, external_id }) => source + ":" + external_id,
    ),
  ];
}

/**
 * QUALIFICATION: Compare stable source keys before and after the run to distinguish new ready
 * firms from promoted reviews and already-known leads.
 */
function readyAcquisition(before, after) {
  const statuses = new Map(
    before.flatMap((company) =>
      sourceKeys(company).map((key) => [key, company.call.status]),
    ),
  );
  const counts = {
    ready_before: before.filter(({ call }) => call.status === "ready").length,
    ready_new: 0,
    ready_promoted: 0,
    ready_existing: 0,
    ready_total: 0,
    ready_manual: 0,
  };
  for (const company of after) {
    if (company.call.status !== "ready") continue;
    counts.ready_total++;
    if (company.call.manually_assisted) counts.ready_manual++;
    const previous = sourceKeys(company)
      .map((key) => statuses.get(key))
      .filter(Boolean);
    if (!previous.length) counts.ready_new++;
    else if (previous.includes("ready")) counts.ready_existing++;
    else if (previous.includes("review")) counts.ready_promoted++;
  }
  return counts;
}
