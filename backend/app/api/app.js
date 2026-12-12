/**
 * LIVE PROGRESS: Wire Express to discovery, refresh, evidence review and Close while keeping
 * request state outside the services.
 */

import express from "express";
import swaggerUi from "swagger-ui-express";
import {
  clearDatabase,
  deleteCompany,
  listCompanies,
  removeManualEvidence,
  saveManualEvidence,
} from "../storage/database.js";
import {
  linkEmployer,
  reviewCompanyPair,
  unlinkEmployer,
} from "../storage/company-links.js";
import { isQid } from "../collectors/companies/wikidata.js";
import {
  integer,
  importOptions,
  listOptions,
  RequestError,
} from "./validation.js";
import { openapi } from "./openapi.js";
import { createExaClient } from "../integrations/ai/exa.js";
import {
  closeScopeCounts,
  closeScopes,
  syncCloseCompanies,
} from "../integrations/close/sync.js";
import { inspectCloseConnection } from "../integrations/close/connection.js";
import { runImport } from "../services/imports/pipeline.js";
import { discoveryProgress } from "../services/imports/discovery-progress.js";
import { suggestMunicipalities } from "../collectors/companies/german-region.js";
import { assessCompany } from "../services/qualification/call-list.js";
import { refreshCompanyResearch } from "../services/research/company-refresh.js";
import { enrichWebsiteContacts } from "../services/research/website-enrichment.js";
import {
  manualFields,
  verifyManualEvidence,
} from "../services/research/manual-evidence.js";

/**
 * DATABASE: Return the public run result without internal processing IDs. Preserve new canonical
 * IDs used by the dashboard.
 */
function publicRun({ company_ids: _internalIds, ...result }) {
  return result;
}

/**
 * LIVE PROGRESS: Create the Express app for an open database and runtime config. Injectable
 * transport and website readers let tests exercise routes without live services.
 */
export function createApp(
  db,
  config,
  fetchImpl = fetch,
  websiteLookup,
  { readEvidencePage } = {},
) {
  const app = express();
  const exa = createExaClient(config, fetchImpl);
  const progress = discoveryProgress();
  let importing = false;
  // LIVE PROGRESS: One operation owns the write lock until it succeeds or fails. Polling remains available while it runs.
  async function withImportLock(response, action) {
    if (importing)
      return response
        .status(409)
        .json({ detail: "An import is already running." });
    importing = true;
    try {
      return await action();
    } finally {
      importing = false;
    }
  }

  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_request, response) => response.json({ status: "ok" }));
  app.get("/openapi.json", (_request, response) => response.json(openapi));
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openapi));
  app.get("/api/locations", (request, response) => {
    const query = request.query.q;
    if (typeof query !== "string" || query.length > 80)
      throw new RequestError("Invalid municipality search.");
    response.json(suggestMunicipalities(query));
  });
  // LIVE PROGRESS: The client supplies a run UUID so a retried start can reconnect to the same
  // operation.
  for (const [kind, path] of [
    ["discovery", "/api/imports/combined/runs"],
    ["refresh", "/api/companies/research/runs"],
  ]) {
    app.get(path + "/:id", (request, response) => {
      const run = progress.get(request.params.id);
      response.set("Cache-Control", "no-store");
      if (run?.kind !== kind)
        return response.status(404).json({ detail: "Run not found." });
      response.json(run);
    });
    app.post(path, (request, response) => {
      const options =
        kind === "discovery" ? importOptions("combined", request.body) : {};
      const id = request.body?.id;
      if (
        typeof id !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(id)
      ) {
        throw new RequestError("Expected a run UUID.");
      }
      const previous = progress.get(id);
      if (previous?.kind === kind) return response.status(202).json({ id });
      if (previous)
        return response
          .status(409)
          .json({
            detail: "This run ID already belongs to a different operation.",
          });
      return withImportLock(response, async () => {
        const { publish, finish } = progress.begin(id, options, kind);
        response.status(202).json({ id });
        try {
          if (kind === "discovery") {
            const result = publicRun(
              await runImport(
                db,
                config,
                { ...options, publish },
                fetchImpl,
                websiteLookup,
                exa.run(),
              ),
            );
            finish(
              result.status === "failed"
                ? {
                    status: "failed",
                    ...(result.discovery && { discovery: result.discovery }),
                  }
                : result,
            );
          } else {
            const result = publicRun(
              await refreshCompanyResearch(db, config, {
                fetchImpl,
                websiteLookup,
                exa: exa.run(),
                publish,
              }),
            );
            const { scheduled, updated } = result.refresh;
            finish({
              ...result,
              status: scheduled && !updated ? "failed" : "completed",
            });
          }
        } catch {
          finish({ status: "failed" });
        }
      });
    });
  }
  // QUALIFICATION: Assess canonical profiles at read time so evidence freshness can affect the
  // result.
  app.get(["/companies", "/api/companies"], (request, response) => {
    const companies = listCompanies(db, listOptions(request.query));
    response.json(companies.map(assessCompany));
  });
  app.post(
    ["/api/companies/research", "/api/companies/:companyId/research"],
    (request, response) => {
      const companyId =
        request.params.companyId === undefined
          ? undefined
          : integer(request.params.companyId, { name: "companyId", min: 1 });
      return withImportLock(response, async () => {
        const result = publicRun(
          await refreshCompanyResearch(db, config, {
            companyId,
            fetchImpl,
            websiteLookup,
            exa: exa.run(),
          }),
        );
        if (companyId && !result.company)
          return response.status(404).json({ detail: "Company not found." });
        response.json(result);
      });
    },
  );
  app.post("/api/contacts/website", (_request, response) =>
    withImportLock(response, async () => {
      response.json(await enrichWebsiteContacts(db, websiteLookup));
    }),
  );
  app.post("/api/companies/:companyId/identity-review", (request, response) => {
    if (importing)
      return response
        .status(409)
        .json({ detail: "An import is already running." });
    const companyId = integer(request.params.companyId, {
      name: "companyId",
      min: 1,
    });
    const otherId = integer(request.body?.other_id, {
      name: "other_id",
      min: 1,
    });
    if (typeof request.body?.same !== "boolean")
      throw new RequestError("The same decision must be a boolean.");
    const decision = reviewCompanyPair(
      db,
      companyId,
      otherId,
      request.body.same,
    );
    if (!decision)
      return response
        .status(404)
        .json({ detail: "The pending match was not found." });
    response.json(decision);
  });
  // SOURCE VALIDATION: Reread and validate the claimed evidence before saving a manually supplied
  // observation.
  app.put("/api/companies/:companyId/evidence/:field", (request, response) => {
    const companyId = integer(request.params.companyId, {
      name: "companyId",
      min: 1,
    });
    const { field } = request.params;
    if (!manualFields.includes(field))
      throw new RequestError("Unsupported evidence type.");
    return withImportLock(response, async () => {
      const [company] = listCompanies(db, { companyId, forResearch: true });
      if (!company)
        return response.status(404).json({ detail: "Company not found." });
      const evidence = await verifyManualEvidence(
        company,
        field,
        request.body,
        readEvidencePage,
      );
      if (!evidence)
        throw new RequestError("The published evidence could not be verified.");
      saveManualEvidence(db, companyId, field, evidence);
      response.json(assessCompany(listCompanies(db, { companyId })[0]));
    });
  });
  app.delete(
    "/api/companies/:companyId/evidence/:evidenceId",
    (request, response) => {
      const companyId = integer(request.params.companyId, {
        name: "companyId",
        min: 1,
      });
      const id = integer(request.params.evidenceId, {
        name: "evidenceId",
        min: 1,
      });
      if (importing)
        return response
          .status(409)
          .json({ detail: "An import is already running." });
      if (!listCompanies(db, { companyId, forResearch: true }).length)
        return response.status(404).json({ detail: "Company not found." });
      if (!removeManualEvidence(db, companyId, id))
        return response.status(404).json({ detail: "Evidence not found." });
      response.json(assessCompany(listCompanies(db, { companyId })[0]));
    },
  );
  app.put("/api/employers/:employerId/wikidata", (request, response) => {
    if (importing)
      return response
        .status(409)
        .json({ detail: "An import is already running." });
    const employerId = integer(request.params.employerId, {
      name: "employerId",
      min: 1,
    });
    const qid = request.body?.qid;
    if (!isQid(qid) || qid.length > 20)
      throw new RequestError("Expected a valid Wikidata QID.");
    const companyId = linkEmployer(db, employerId, qid);
    if (companyId === null) {
      return response
        .status(404)
        .json({
          detail: "The employer or an imported Wikidata QID was not found.",
        });
    }
    response.json({ company_id: companyId });
  });
  app.delete("/api/employers/:employerId/wikidata", (request, response) => {
    if (importing)
      return response
        .status(409)
        .json({ detail: "An import is already running." });
    const employerId = integer(request.params.employerId, {
      name: "employerId",
      min: 1,
    });
    if (!unlinkEmployer(db, employerId))
      return response.status(404).json({ detail: "The link was not found." });
    response.status(204).end();
  });
  for (const source of ["combined", "wikidata", "arbeitnow", "demo"]) {
    app.post(`/api/imports/${source}`, (request, response) => {
      const options =
        source === "demo" ? { source } : importOptions(source, request.body);
      return withImportLock(response, async () => {
        const result = publicRun(
          await runImport(
            db,
            config,
            options,
            fetchImpl,
            websiteLookup,
            exa.run(),
          ),
        );
        if (result.status === "failed")
          return response.status(502).json({ detail: result });
        response.json(result);
      });
    });
  }
  // CLOSE CRM: Use the full canonical live inventory for sync scopes, independent of dashboard
  // filters.
  const liveCompanies = () =>
    listCompanies(db, { forResearch: true, limit: null }).map(assessCompany);
  app.get("/api/close/connection", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    const connection = await inspectCloseConnection(
      config.closeApiKey,
      config.closeTestOrganization,
      fetchImpl,
    );
    const companies = liveCompanies();
    const scopes = closeScopeCounts(companies);
    response.json({
      ...connection,
      scopes,
      eligible: scopes.ready.eligible,
      live_companies: scopes.all.selected,
    });
  });
  app.post("/api/close/sync", (request, response) => {
    const scope = request.body?.scope;
    if (
      request.body?.confirmation !== "CLOSE-TEST" ||
      !closeScopes.includes(scope)
    ) {
      throw new RequestError(
        "Confirm CLOSE-TEST and select all, ready or review.",
      );
    }
    return withImportLock(response, async () => {
      const confirmedId = request.body.organization_id;
      if (
        confirmedId !== undefined &&
        (typeof confirmedId !== "string" ||
          !/^orga_[a-z0-9]+$/iu.test(confirmedId))
      ) {
        throw new RequestError("Expected a confirmed Close organization ID.");
      }
      response.json(
        await syncCloseCompanies(
          liveCompanies(),
          config.closeApiKey,
          fetchImpl,
          config.closeTestOrganization,
          confirmedId,
          scope,
        ),
      );
    });
  });
  app.delete("/api/companies/:companyId", (request, response) => {
    if (request.body?.confirmation !== "LÖSCHEN")
      throw new RequestError("Confirm deletion with LÖSCHEN.");
    if (importing)
      return response
        .status(409)
        .json({ detail: "An import is already running." });
    const companyId = integer(request.params.companyId, {
      name: "companyId",
      min: 1,
    });
    if (!deleteCompany(db, companyId))
      return response.status(404).json({ detail: "Company not found." });
    response.status(204).end();
  });
  // SECURITY: Require explicit confirmation to clear local records and refuse reset while an
  // operation owns the lock.
  app.post("/api/database/reset", (request, response) => {
    if (request.body?.confirmation !== "LÖSCHEN") {
      throw new RequestError(
        "Enter LÖSCHEN to confirm clearing the local database.",
      );
    }
    if (importing)
      return response
        .status(409)
        .json({ detail: "An import is already running." });
    clearDatabase(db);
    progress.clear();
    response.status(204).end();
  });

  app.use((_request, response) =>
    response.status(404).json({ detail: "Not found." }),
  );
  // ERROR HANDLING: Give clients validation details while keeping internal errors out of the
  // response.
  app.use((error, _request, response, _next) => {
    if (error instanceof RequestError)
      return response.status(422).json({ detail: error.message });
    if (error.type === "entity.parse.failed")
      return response.status(422).json({ detail: "Malformed JSON." });
    if (error.status === 413)
      return response
        .status(413)
        .json({ detail: "Request body is too large." });
    console.error(error);
    response.status(500).json({ detail: "Internal server error." });
  });
  return app;
}
