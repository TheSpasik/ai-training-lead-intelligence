/**
 * COMPANY REFRESH: Update existing live profiles, recheck earlier signals and recompute canonical
 * readiness without starting a new discovery search.
 */

import { createCompanyWebSearch } from "../../collectors/websites/web-search.js";
import { createOpenRegister } from "../../collectors/companies/openregister.js";
import { cacheWebsitePages } from "../../collectors/websites/public-website.js";
import { normalizeName } from "../../collectors/companies/wikidata.js";
import { approximateWikidataHeadcount } from "../../collectors/companies/wikidata-headcount.js";
import { hasNewerExactHeadcount } from "../../collectors/evidence/headcount.js";
import { scoring } from "../../config/lead-rules.js";
import {
  listCompanies,
  recordRunDiagnostics,
  startRun,
  updateCompanyResearch,
} from "../../storage/database.js";
import { repairCompanyLinks } from "../../storage/company-links.js";
import { assessCompany } from "../qualification/call-list.js";
import { researchLead } from "./research-lead.js";
import { qualificationMetrics } from "../qualification/qualification-metrics.js";
import { recheckKnownVacancies } from "../../collectors/vacancies/recheck-jobs.js";
import { researchCache } from "../../storage/research-cache.js";

/**
 * QUALIFICATION: Compare the prior and refreshed status using canonical IDs and linked employers.
 * A merge alone must not count as a newly ready company.
 */
export function refreshTransitions(before, after) {
  const statuses = new Map(before.map(({ id, call }) => [id, call.status]));
  const totals = {
    ready: 0,
    review: 0,
    excluded: 0,
    newly_ready: 0,
    still_ready: 0,
    downgraded: 0,
    newly_excluded: 0,
  };
  for (const { id, call, linked_employers = [] } of after) {
    const previous = [id, ...linked_employers.map(({ id }) => id)]
      .map((key) => statuses.get(key))
      .filter(Boolean);
    totals[call.status]++;
    if (call.status === "ready")
      totals[previous.includes("ready") ? "still_ready" : "newly_ready"]++;
    if (call.status === "review" && previous.includes("ready"))
      totals.downgraded++;
    if (
      call.status === "excluded" &&
      previous.length &&
      !previous.includes("excluded")
    )
      totals.newly_excluded++;
  }
  return totals;
}

/**
 * COMPANY REFRESH: Research one canonical live company or the full live directory, using injected
 * providers and optional progress callbacks. Persist verified changes and return transition
 * counts.
 */
export async function refreshCompanyResearch(
  db,
  config,
  {
    companyId,
    fetchImpl,
    websiteLookup,
    exa,
    publish,
    readPage = cacheWebsitePages(),
  },
) {
  const started = Date.now();
  publish?.("load", "active", "Gespeicherte Unternehmen werden geladen.");
  const candidates = listCompanies(db, {
    companyId: companyId ?? null,
    forResearch: true,
    limit: companyId ? 1 : null,
  });
  const before = !companyId && candidates.map(assessCompany);
  const checksBefore =
    publish &&
    new Map(before.map(({ id, call }) => [id, call.qualification_checks]));
  const scheduled = candidates.length;
  publish?.("load", "completed", "Gespeicherte Live-Firmen geladen.", {
    scheduled,
    processed: 0,
    updated: 0,
    failed: 0,
    remaining: scheduled,
  });
  const run = candidates.length
    ? startRun(db, "research", candidates.length)
    : null;
  const enrichmentExa = exa ?? { configured: false };
  const webSearch = createCompanyWebSearch(enrichmentExa);
  const register = createOpenRegister(config.openRegisterApiKey, fetchImpl, {
    enabled: config.openRegisterEnabled,
    maxCredits: config.openRegisterMaxCredits,
    cache: researchCache(db),
  });
  let providerRechecks = 32;
  const allowProviderCheck = () =>
    providerRechecks > 0 && providerRechecks-- > 0;
  const updatedIds = [];
  const provisional = { ready: 0, review: 0, excluded: 0 };
  let newChecks = 0;
  let successful = 0;
  let failed = 0;
  let enrichmentFailures = 0;
  for (let offset = 0; offset < candidates.length; offset += 3) {
    publish?.(
      "verify",
      "active",
      "Bestehende Quellen und Stellenanzeigen der nächsten Firmen werden überprüft.",
    );
    publish?.(
      "signals",
      "active",
      "Gespeicherte Stellenanzeigen und aktuelle Kaufsignale werden erneut geprüft.",
    );
    let activeUpdate = false;
    let activeSave = false;
    const batch = await Promise.allSettled(
      candidates.slice(offset, offset + 3).map(async (company) => {
        const source = company.sources[0];
        if (!source) return null;
        const profile = {
          ...company,
          normalized_name: normalizeName(company.name),
          source_url: source.source_url,
          evidence: company.sources.flatMap((item) => item.evidence),
        };
        const jobs = await recheckKnownVacancies(
          company.jobs,
          company.website,
          fetchImpl,
          readPage,
          new Date(),
          allowProviderCheck,
        );
        const entry = { source: source.source, profile, jobs };
        if (!activeUpdate)
          publish?.(
            "update",
            "active",
            "Öffentliche Unternehmensdaten werden aktualisiert.",
          );
        activeUpdate = true;
        await researchLead(entry, config, {
          fetchImpl,
          websiteLookup,
          readPage,
          exa: enrichmentExa,
          webSearch,
          register,
          acceptsJob: () => true,
        });
        if (entry.enrichmentFailed) enrichmentFailures++;
        const {
          employee_count,
          employee_count_as_of,
          employee_count_source_url,
        } = company;
        const [min, max] = scoring.employeeRange;
        const wiki = company.sources.find(
          ({ source, source_url }) =>
            source === "wikidata" && source_url === employee_count_source_url,
        );
        const previous = company.business_identity.employee_conflict;
        // HEADCOUNT: Verify eligible Wikidata counts before refresh can promote a lead whose cited figure may be approximate.
        if (
          wiki &&
          employee_count >= min &&
          employee_count <= max &&
          !entry.businessIdentity?.employee_conflict &&
          !(
            previous?.kind === "approximate_reference" &&
            previous.count === employee_count &&
            previous.observed_on === employee_count_as_of
          ) &&
          !hasNewerExactHeadcount(entry.webHeadcount, employee_count_as_of)
        ) {
          const caveat = await approximateWikidataHeadcount(
            { ...company, external_id: wiki.external_id },
            { fetchImpl, readPage, userAgent: config.wikidataUserAgent },
          );
          if (caveat)
            entry.businessIdentity = {
              ...entry.businessIdentity,
              employee_conflict: caveat,
            };
        }
        if (!activeSave)
          publish?.(
            "save",
            "active",
            "Neue Rechercheergebnisse werden gespeichert.",
          );
        activeSave = true;
        if (!updateCompanyResearch(db, company.id, company.website, entry))
          return null;
        return { id: company.id, enrichmentFailed: entry.enrichmentFailed };
      }),
    );
    publish?.(
      "verify",
      "completed",
      "Quellenprüfung für diesen Durchgang beendet.",
    );
    publish?.(
      "signals",
      "completed",
      "Stellenanzeigen und Kaufsignale erneut geprüft.",
    );
    if (activeUpdate)
      publish?.(
        "update",
        "completed",
        "Recherche für diesen Durchgang beendet.",
      );
    if (activeSave)
      publish?.(
        "save",
        "completed",
        "Ergebnisse für diesen Durchgang gespeichert.",
      );
    publish?.(
      "score",
      "active",
      "Score und ICP für die bearbeiteten Firmen werden neu berechnet.",
    );
    for (const result of batch) {
      if (result.status !== "fulfilled" || !result.value) {
        failed++;
        continue;
      }
      const { id, enrichmentFailed } = result.value;
      updatedIds.push(id);
      // ERROR HANDLING: Preserve independently verified vacancy observations when the broader company refresh fails.
      if (enrichmentFailed) {
        failed++;
        continue;
      }
      successful++;
      if (!publish) continue;
      const previous = checksBefore.get(id);
      const [saved] = listCompanies(db, { companyId: id });
      if (!saved) continue;
      const { call } = assessCompany(saved);
      provisional[call.status]++;
      newChecks += Object.keys(call.qualification_checks).filter(
        (key) => call.qualification_checks[key] && !previous?.[key],
      ).length;
    }
    publish?.("score", "completed", "Zwischenergebnisse neu bewertet.");
    publish?.(
      "status",
      "active",
      "Vorläufiger Anrufstatus der aktualisierten Firmen berechnet.",
      {
        scheduled,
        processed: successful + failed,
        updated: successful,
        failed,
        remaining: scheduled - successful - failed,
        new_checks: newChecks,
        ...provisional,
      },
      failed ? "Einzelne Firmen konnten nicht aktualisiert werden." : undefined,
    );
  }
  if (updatedIds.length)
    publish?.(
      "save",
      "active",
      "Identitäten und Dubletten im Firmenbestand werden abgeglichen.",
    );
  const { ids: canonicalIds, duplicates } = repairCompanyLinks(db, updatedIds);
  const updated = canonicalIds
    .flatMap((id) => listCompanies(db, { companyId: id, limit: 1 }))
    .map(assessCompany);
  const after = companyId
    ? null
    : listCompanies(db, { forResearch: true, limit: null }).map(assessCompany);
  const openregister = register.summary();
  const result = {
    run_id: run?.id ?? null,
    companies: updated.length,
    company_ids: updated.map(({ id }) => id),
    failed,
    enrichment_failures: enrichmentFailures,
    openregister,
    qualification: qualificationMetrics(updated, {
      found: candidates.length,
      duplicates,
      started,
      exa: enrichmentExa,
      openregister,
    }),
    ready: updated.filter(({ call }) => call.status === "ready").length,
    with_headcounts: updated.filter(
      (item) =>
        item.employee_count != null || item.business_identity.employee_range,
    ).length,
    with_contacts: updated.filter(
      ({ contact }) => contact?.phone || contact?.email,
    ).length,
    ...(companyId ? { company: updated[0] ?? null } : {}),
    ...(after && {
      refresh: {
        scheduled,
        processed: successful + failed,
        updated: successful,
        failed,
        saved: after.length,
        duplicates,
        ...refreshTransitions(before, after),
      },
    }),
  };
  if (run) recordRunDiagnostics(db, run, result);
  if (updatedIds.length) {
    publish?.(
      "status",
      "completed",
      "Anrufstatus für den zusammengeführten Bestand berechnet.",
    );
    publish?.("save", "completed", "Aktualisierung und Laufdaten gespeichert.");
  }
  return result;
}
