/**
 * LIVE PROGRESS: Describe the supported Express routes and payloads consumed by Swagger and
 * external clients.
 */

import { discovery, providerImports } from "../config/lead-rules.js";

const json = (schema) => ({ "application/json": { schema } });
const result = (description, schema) => ({
  description,
  ...(schema ? { content: json(schema) } : {}),
});
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const string = { type: "string" };
const integer = { type: "integer" };
const id = { ...integer, minimum: 1 };
const array = (items) => ({ type: "array", items });
const object = (properties) => ({ type: "object", properties });
const nullable = (type) => ({ type: [type, "null"] });
const pathId = (name) => ({ name, in: "path", required: true, schema: id });
const uuid = { ...string, format: "uuid" };
const closeScope = { ...string, enum: ["all", "ready", "review"] };
const closeScopeCount = object({
  selected: integer,
  eligible: integer,
  excluded: integer,
});
const wikidataFailure = object({
  category: string,
  http_status: integer,
  retry_after_ms: integer,
});
const error = (description) => result(description, object({ detail: string }));
const combinedOptions = {
  limit: {
    ...integer,
    minimum: 1,
    maximum: discovery.batchSize,
    default: discovery.defaultBatchSize,
  },
  region: {
    ...string,
    maxLength: 80,
    description: "Filter by advertised job location.",
  },
  municipality_id: {
    ...string,
    pattern: "^[0-9]{8}$",
    description: "Official German municipality code from /api/locations.",
  },
  terms: {
    ...array({ ...string, maxLength: 50 }),
    maxItems: 4,
    description: "Match any listed search term.",
  },
  criteria: {
    ...array({ ...string, enum: discovery.searchCriteria }),
    minItems: 1,
    maxItems: discovery.searchCriteria.length,
    description:
      "Require every selected criterion. Available only in research audit mode.",
  },
  audit: {
    type: "boolean",
    description:
      "Allow an explicit custom research audit outside the sales search.",
  },
};
const list = {
  summary: "List saved companies, sources, jobs and scores.",
  parameters: [
    {
      name: "limit",
      in: "query",
      schema: { ...integer, minimum: 1, maximum: 100, default: 50 },
    },
    {
      name: "offset",
      in: "query",
      schema: { ...integer, minimum: 0, default: 0 },
    },
  ],
  responses: {
    200: result("Company profiles", array(ref("Company"))),
    422: error("Invalid pagination"),
  },
};

/**
 * LIVE PROGRESS: Generate the synchronous provider-import contract and add refresh only for
 * Wikidata.
 */
function importer(summary, wikidata = false) {
  const properties = {
    limit: {
      ...integer,
      minimum: 1,
      maximum: providerImports.maxLimit,
      default: providerImports.defaultLimit,
    },
  };
  if (wikidata)
    properties.mode = {
      ...string,
      enum: ["discover", "refresh"],
      default: "discover",
    };
  return {
    summary,
    requestBody: { required: true, content: json(object(properties)) },
    responses: {
      200: result("Import completed", ref("Run")),
      409: error("An import is already running"),
      422: error("Invalid import options"),
      502: result("Source or import failed", object({ detail: ref("Run") })),
    },
  };
}

/**
 * LIVE PROGRESS: Describe both UUID-based progress and synchronous routes, including the
 * deprecated company-list alias.
 */
export const openapi = {
  openapi: "3.1.0",
  info: { title: "AI Training Lead Intelligence", version: "0.1.0" },
  paths: {
    "/health": {
      get: {
        summary: "Check API availability.",
        responses: {
          200: result("API is running", object({ status: string })),
        },
      },
    },
    "/api/companies": { get: list },
    "/companies": { get: { ...list, deprecated: true } },
    "/api/locations": {
      get: {
        summary:
          "Suggest German municipalities from the local official catalogue.",
        parameters: [
          {
            name: "q",
            in: "query",
            required: true,
            schema: { ...string, maxLength: 80 },
          },
        ],
        responses: {
          200: result(
            "Prefix-ranked municipalities",
            array(
              object({
                id: string,
                name: string,
                state: string,
                district: string,
              }),
            ),
          ),
          422: error("Invalid municipality search"),
        },
      },
    },
    "/api/imports/combined/runs": {
      post: {
        summary: "Start a combined discovery run and return its polling ID.",
        requestBody: {
          required: true,
          content: json({
            ...object({ id: uuid, ...combinedOptions }),
            required: ["id"],
          }),
        },
        responses: {
          202: result("Run accepted", object({ id: uuid })),
          409: error("An import is already running"),
          422: error("Invalid search options"),
        },
      },
    },
    "/api/imports/combined/runs/{id}": {
      get: {
        summary:
          "Read live discovery counters, recent activities and the canonical final result.",
        parameters: [{ name: "id", in: "path", required: true, schema: uuid }],
        responses: {
          200: result("Discovery progress", ref("DiscoveryProgress")),
          404: error("Run not found or expired"),
        },
      },
    },
    "/api/companies/research/runs": {
      post: {
        summary: "Start an asynchronous refresh of all saved live companies.",
        requestBody: {
          required: true,
          content: json({ ...object({ id: uuid }), required: ["id"] }),
        },
        responses: {
          202: result("Run accepted", object({ id: uuid })),
          409: error("An import is already running"),
          422: error("Invalid run ID"),
        },
      },
    },
    "/api/companies/research/runs/{id}": {
      get: {
        summary:
          "Read refresh attempts, qualification transitions and final canonical totals.",
        parameters: [{ name: "id", in: "path", required: true, schema: uuid }],
        responses: {
          200: result("Refresh progress", ref("DiscoveryProgress")),
          404: error("Run not found or expired"),
        },
      },
    },
    "/api/imports/wikidata": {
      post: importer("Discover or refresh Wikidata profiles.", true),
    },
    "/api/imports/arbeitnow": {
      post: importer("Collect recent job metadata from Arbeitnow."),
    },
    "/api/imports/demo": {
      post: {
        summary:
          "Load local demo profiles with entirely fictional company, contact and signal data.",
        responses: {
          200: result("Demo profiles loaded", ref("Run")),
          409: error("An import is already running"),
          502: result("Demo import failed", object({ detail: ref("Run") })),
        },
      },
    },
    "/api/database/reset": {
      post: {
        summary: "Clear all local dashboard data and import history.",
        requestBody: {
          required: true,
          content: json({
            ...object({ confirmation: { const: "LÖSCHEN" } }),
            required: ["confirmation"],
          }),
        },
        responses: {
          204: result("Local database cleared"),
          409: error("An import is already running"),
          422: error("Missing confirmation"),
        },
      },
    },
    "/api/imports/combined": {
      post: {
        summary: `Discover up to ${discovery.batchSize} leads and research public business contacts and headcount before saving.`,
        requestBody: { required: true, content: json(object(combinedOptions)) },
        responses: {
          200: result("Company search completed", ref("Run")),
          409: error("An import is already running"),
          422: error("Invalid search limit"),
          502: error("Sources unavailable"),
        },
      },
    },
    "/api/contacts/website": {
      post: {
        summary:
          "Look up public contact details on up to 12 known company websites.",
        responses: {
          200: result(
            "Website contact lookup completed",
            object({ checked: integer, with_contacts: integer }),
          ),
          409: error("An import is already running"),
        },
      },
    },
    "/api/companies/research": {
      post: {
        summary: "Research public facts again for all saved live companies.",
        responses: {
          200: result("Research completed", ref("Research")),
          409: error("An import is already running"),
        },
      },
    },
    "/api/companies/{companyId}/research": {
      post: {
        summary:
          "Refresh the public facts and call status for a saved live company.",
        parameters: [pathId("companyId")],
        responses: {
          200: result("Research completed", ref("Research")),
          404: error("Company not found"),
          409: error("An import is already running"),
        },
      },
    },
    "/api/close/connection": {
      get: {
        summary:
          "Verify Close authentication, test organization and automation status without writing to Close.",
        responses: {
          200: result(
            "Sanitized connection check and local sync scope",
            ref("CloseConnection"),
          ),
        },
      },
    },
    "/api/close/sync": {
      post: {
        summary:
          "Sync all, ready or review live companies to the verified Close test organization. The selected scope is the only one written.",
        requestBody: {
          required: true,
          content: json({
            ...object({
              confirmation: { const: "CLOSE-TEST" },
              scope: closeScope,
              organization_id: {
                ...string,
                pattern: "^orga_[a-zA-Z0-9]+$",
                description: "Organization verified and shown to the user.",
              },
            }),
            required: ["confirmation", "scope"],
          }),
        },
        responses: {
          200: result("Close sync outcome", ref("CloseSync")),
          422: error("Missing sync request"),
          409: error("An import is already running"),
        },
      },
    },
    "/api/companies/{companyId}": {
      delete: {
        summary: "Delete a canonical profile and its linked local evidence.",
        parameters: [pathId("companyId")],
        requestBody: {
          required: true,
          content: json({
            ...object({ confirmation: { const: "LÖSCHEN" } }),
            required: ["confirmation"],
          }),
        },
        responses: {
          204: result("Local profile deleted"),
          404: error("Company not found"),
          409: error("An import is already running"),
          422: error("Missing confirmation"),
        },
      },
    },
    "/api/employers/{employerId}/wikidata": {
      put: {
        summary: "Confirm the job employer's Wikidata profile.",
        parameters: [pathId("employerId")],
        requestBody: {
          required: true,
          content: json({
            ...object({ qid: { ...string, pattern: "^Q[1-9][0-9]*$" } }),
            required: ["qid"],
          }),
        },
        responses: {
          200: result("Link saved", object({ company_id: id })),
          404: error("Employer or QID not found"),
          422: error("Invalid link request"),
        },
      },
      delete: {
        summary: "Remove a confirmed association.",
        parameters: [pathId("employerId")],
        responses: {
          204: result("Link removed"),
          404: error("Link not found"),
          422: error("Invalid employer ID"),
        },
      },
    },
    "/api/companies/{companyId}/identity-review": {
      post: {
        summary: "Confirm or reject a pending duplicate match.",
        parameters: [pathId("companyId")],
        requestBody: {
          required: true,
          content: json({
            ...object({ other_id: id, same: { type: "boolean" } }),
            required: ["other_id", "same"],
          }),
        },
        responses: {
          200: result("Decision saved", object({ company_id: id })),
          404: error("Match not found"),
          409: error("An import is already running"),
          422: error("Invalid decision"),
        },
      },
    },
    "/api/companies/{companyId}/evidence/{field}": {
      put: {
        summary: "Verify and save a manual public evidence citation.",
        parameters: [
          pathId("companyId"),
          {
            name: "field",
            in: "path",
            required: true,
            schema: {
              enum: [
                "seat",
                "headcount",
                "core_activity",
                "office",
                "phone",
                "signal",
              ],
            },
          },
        ],
        requestBody: {
          required: true,
          content: json({
            ...object({
              value: string,
              quote: string,
              source_url: string,
              observed_on: string,
            }),
            required: ["value", "quote", "source_url", "observed_on"],
          }),
        },
        responses: {
          200: result("Requalified company", ref("Company")),
          404: error("Company not found"),
          409: error("An import is already running"),
          422: error("Evidence could not be verified"),
        },
      },
    },
    "/api/companies/{companyId}/evidence/{evidenceId}": {
      delete: {
        summary:
          "Remove a manually recorded citation and requalify the company.",
        parameters: [pathId("companyId"), pathId("evidenceId")],
        responses: {
          200: result("Requalified company", ref("Company")),
          404: error("Evidence not found"),
          409: error("An import is already running"),
        },
      },
    },
  },
  components: {
    schemas: {
      Company: object({
        id,
        name: string,
        first_seen_at: nullable("string"),
        country_code: nullable("string"),
        website: nullable("string"),
        domain: nullable("string"),
        industries: array(string),
        employee_count: nullable("integer"),
        employee_count_as_of: nullable("string"),
        employee_count_checked_on: nullable("string"),
        employee_count_source_url: string,
        city: nullable("string"),
        city_source_url: nullable("string"),
        employee_count_approximate: { type: "boolean" },
        sources: array(ref("Source")),
        jobs: array(ref("Job")),
        linked_employers: array(
          object({ id, name: string, method: string, source: string }),
        ),
        score: ref("Score"),
        call: ref("Call"),
        business_identity: { type: "object", additionalProperties: true },
        manual_evidence: array(
          object({
            id,
            field: string,
            value: string,
            quote: string,
            source_url: string,
            observed_on: string,
            verified_at: string,
            provenance: { const: "manual_public_source" },
          }),
        ),
        is_demo: { type: "boolean" },
        contact: {
          anyOf: [
            object({
              name: string,
              email: nullable("string"),
              phone: nullable("string"),
              email_source_url: string,
              phone_source_url: string,
              phone_checked_at: string,
              email_checked_at: string,
            }),
            { type: "null" },
          ],
        },
      }),
      Source: object({
        source: string,
        external_id: string,
        source_url: string,
        first_seen_at: string,
        last_seen_at: string,
        evidence: array(
          object({
            field: string,
            value: { type: ["string", "integer"] },
            observed_on: nullable("string"),
            first_seen_at: string,
            last_seen_at: string,
          }),
        ),
      }),
      Job: object({
        external_id: string,
        title: string,
        location: string,
        source_url: string,
        published_at: nullable("string"),
        expires_at: nullable("string"),
        active_verified_at: nullable("string"),
        activity_source: nullable("string"),
        first_seen_at: nullable("string"),
        last_seen_at: string,
        signals: array(string),
        signal_context: { type: "object", additionalProperties: string },
      }),
      Score: object({
        version: string,
        total: integer,
        coverage: integer,
        priority: string,
        needs_review: { type: "boolean" },
        preferred_size: { type: "boolean" },
        reasons: array(
          object({
            code: string,
            label: string,
            explanation: string,
            points: integer,
            max_points: integer,
            status: string,
            source_urls: array(string),
            signal_type: string,
          }),
        ),
      }),
      Call: object({
        status: { type: "string", enum: ["ready", "review", "excluded"] },
        contact_review: { const: "not_reviewed" },
        manually_assisted: { type: "boolean" },
        manual_fields: array(string),
        group_review: { type: "boolean" },
        office_evidence: {
          anyOf: [
            object({ value: string, source_url: string, basis: string }),
            { type: "null" },
          ],
        },
        qualification_checks: {
          type: "object",
          additionalProperties: { type: "boolean" },
        },
        search_criteria: object(
          Object.fromEntries(
            discovery.searchCriteria.map((key) => [key, { type: "boolean" }]),
          ),
        ),
        reasons: array(string),
        notes: array(string),
        target_role: string,
        hook: nullable("string"),
        icp_fit: object({
          status: { type: "string", enum: ["matched", "review", "excluded"] },
          reasons: array(string),
        }),
        data_completeness: object({
          known: integer,
          total: integer,
          percent: integer,
          fields: { type: "object", additionalProperties: { type: "boolean" } },
        }),
        management: {
          anyOf: [
            object({ value: string, source_url: string }),
            { type: "null" },
          ],
        },
        signal: {
          anyOf: [
            object({
              type: string,
              label: string,
              url: string,
              additional_url: string,
              title: string,
              initiative_kind: string,
              observed_on: nullable("string"),
              freshness: string,
              verified_active_at: nullable("string"),
              excerpt: string,
              basis: string,
            }),
            { type: "null" },
          ],
        },
      }),
      Run: object({
        run_id: id,
        source: string,
        status: string,
        companies: integer,
        new_companies: integer,
        new_company_ids: array(id),
        jobs: integer,
        mode: nullable("string"),
        error: nullable("string"),
        positive: integer,
        ready: integer,
        websites: integer,
        with_contacts: integer,
        with_headcounts: integer,
        warnings: array(string),
        openregister: ref("RegisterUsage"),
        qualification: ref("QualificationMetrics"),
        discovery: ref("DiscoveryMetrics"),
        criteria: array({ ...string, enum: discovery.searchCriteria }),
        acquisition: object({
          ready_before: integer,
          ready_new: integer,
          ready_promoted: integer,
          ready_existing: integer,
          ready_total: integer,
          ready_manual: integer,
        }),
      }),
      DiscoveryProgress: object({
        id: uuid,
        kind: { enum: ["discovery", "refresh"] },
        status: { enum: ["running", "completed", "failed"] },
        started_at: string,
        finished_at: string,
        region: string,
        limit: integer,
        terms: array(string),
        municipality_id: nullable("string"),
        partial: { type: "boolean" },
        operation: string,
        warnings: array(string),
        activities: {
          type: "object",
          additionalProperties: {
            enum: ["pending", "active", "completed", "failed"],
          },
        },
        counters: { type: "object", additionalProperties: integer },
        events: array(
          object({ at: string, activity: string, message: string }),
        ),
        final: {
          anyOf: [
            object({
              saved: integer,
              ready: integer,
              review: integer,
              excluded: integer,
              duplicates: integer,
            }),
            ref("RefreshSummary"),
          ],
        },
        result: { anyOf: [ref("Run"), ref("Research")] },
      }),
      RefreshSummary: object({
        scheduled: integer,
        processed: integer,
        updated: integer,
        failed: integer,
        saved: integer,
        duplicates: integer,
        ready: integer,
        review: integer,
        excluded: integer,
        newly_ready: integer,
        still_ready: integer,
        downgraded: integer,
        newly_excluded: integer,
      }),
      Research: object({
        run_id: nullable("integer"),
        companies: integer,
        ready: integer,
        failed: integer,
        with_headcounts: integer,
        with_contacts: integer,
        company: ref("Company"),
        openregister: ref("RegisterUsage"),
        qualification: ref("QualificationMetrics"),
        enrichment_failures: integer,
        refresh: ref("RefreshSummary"),
      }),
      CloseConnection: object({
        key_configured: { type: "boolean" },
        organization_configuration: {
          enum: ["missing", "invalid", "configured"],
        },
        authentication: { enum: ["unchecked", "verified", "rejected"] },
        organization: {
          anyOf: [object({ id: string, name: string }), { type: "null" }],
        },
        automations: { enum: ["unchecked", "clear", "blocked"] },
        available: { type: "boolean" },
        issue: nullable("string"),
        eligible: integer,
        live_companies: integer,
        scopes: object({
          all: closeScopeCount,
          ready: closeScopeCount,
          review: closeScopeCount,
        }),
      }),
      CloseSync: object({
        configured: { type: "boolean" },
        scope: closeScope,
        selected: integer,
        created: integer,
        updated: integer,
        unchanged: integer,
        skipped: integer,
        ambiguous: integer,
        failed: integer,
        issue: nullable("string"),
      }),
      RegisterUsage: object({
        configured: { type: "boolean" },
        enabled: { type: "boolean" },
        available: nullable("boolean"),
        included_credits: nullable("integer"),
        requests: integer,
        credit_requests: integer,
        data_requests: integer,
        credits_reserved: integer,
        credits_for_successful_requests: integer,
        reason: nullable("string"),
        discovery_reason: nullable("string"),
        issue: nullable("string"),
        discovery_credits: integer,
        enrichment_credits: integer,
        screened: integer,
        details_checked: integer,
        details_cache_hits: integer,
        discovery_rejections: { type: "object", additionalProperties: integer },
      }),
      ProviderResearchImpact: object({
        configured: { type: "boolean" },
        enabled: { type: "boolean" },
        available: nullable("boolean"),
        requests: integer,
        reason: nullable("string"),
        discovered: integer,
        selected: integer,
        enriched: integer,
        promoted: integer,
        resolved_fields: { type: "object", additionalProperties: integer },
      }),
      EvidenceIntersection: object({
        cumulative: { type: "object", additionalProperties: integer },
        verified_sme_with_phone: integer,
        verified_sme_missing_signal: integer,
        verified_sme_missing_office: integer,
        published_office: integer,
        missing: { type: "object", additionalProperties: integer },
        nearby_combinations: { type: "object", additionalProperties: integer },
      }),
      QualificationMetrics: object({
        found: integer,
        unique: integer,
        duplicates: integer,
        excluded: integer,
        review: integer,
        ready: integer,
        manually_assisted_ready: integer,
        ready_percent: integer,
        industry_percent: integer,
        phone_percent: integer,
        below_medium_score: integer,
        non_it: integer,
        confirmed_it: integer,
        management_percent: integer,
        headcount_percent: integer,
        duration_ms: nullable("integer"),
        eligible_size: integer,
        known_core: integer,
        verified_office: integer,
        verified_signal: integer,
        verified_phone: integer,
        size_signal_core_phone: integer,
        evidence_intersection: ref("EvidenceIntersection"),
        coverage_counts: { type: "object", additionalProperties: integer },
        all_mandatory: integer,
        ai_evidence: {
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: object({
              attempted: integer,
              accepted: integer,
              rejected: { type: "object", additionalProperties: integer },
            }),
          },
        },
        sector_yield: {
          type: "object",
          additionalProperties: object({ companies: integer, ready: integer }),
        },
        provider_attribution: {
          type: "object",
          additionalProperties: object({
            saved: integer,
            ready: integer,
            size_and_signal: integer,
          }),
        },
        industry_diagnostics: { type: "object", additionalProperties: integer },
        excluded_reasons: { type: "object", additionalProperties: integer },
        review_reasons: { type: "object", additionalProperties: integer },
        api_cost: object({
          search_requests: integer,
          answer_requests: integer,
          estimated_usd: { type: "number" },
          openregister_credits_reserved: integer,
          exa_usd_per_ready: nullable("number"),
          openregister_credits_reserved_per_ready: nullable("number"),
        }),
      }),
      DiscoveryMetrics: object({
        found: integer,
        source_grouped: integer,
        prefiltered: integer,
        screened: integer,
        keyword_matches: nullable("integer"),
        wikidata_queries: array(
          object({
            query: string,
            status: string,
            attempts: integer,
            profiles: integer,
            cached_profiles: integer,
            retry_succeeded: { type: "boolean" },
            fallback_succeeded: { type: "boolean" },
            failure: wikidataFailure,
            outcomes: array(wikidataFailure),
          }),
        ),
        researched: integer,
        researched_ready: integer,
        researched_unique: integer,
        freshly_researched: integer,
        reused: integer,
        skipped_recent: integer,
        allocation: {
          type: "object",
          additionalProperties: object({ researched: integer, ready: integer }),
        },
        researched_funnel: {
          type: ["object", "null"],
          properties: {
            eligible_size: integer,
            verified_signal: integer,
            known_core: integer,
            non_it: integer,
            verified_phone: integer,
            verified_office: integer,
            industry_percent: integer,
            management_percent: integer,
            all_mandatory: integer,
            evidence_intersection: ref("EvidenceIntersection"),
            sector_yield: {
              type: "object",
              additionalProperties: object({
                companies: integer,
                ready: integer,
              }),
            },
            provider_attribution: {
              type: "object",
              additionalProperties: object({
                saved: integer,
                ready: integer,
                size_and_signal: integer,
              }),
            },
          },
        },
        followup: object({
          attempted: integer,
          improved: integer,
          ready: integer,
          resumed: integer,
          requested_fields: { type: "object", additionalProperties: integer },
          resolved_fields: { type: "object", additionalProperties: integer },
        }),
        optional_providers: object({
          exa: { allOf: [ref("ProviderResearchImpact"), object({
            cache_hits: integer, search_requests: integer, answer_requests: integer,
            estimated_usd: { type: "number" }, issue: nullable("string"),
          })] },
          openregister: { allOf: [ref("ProviderResearchImpact"), ref("RegisterUsage")] },
        }),
        excluded: integer,
        enrichment_failures: integer,
        providers: {
          type: "object",
          additionalProperties: object({
            batches: integer,
            failed_batches: integer,
            returned: integer,
            candidates: integer,
            grouped: integer,
            researched: integer,
            excluded: integer,
            acquisition_ms: integer,
            research_ms: integer,
            eligible_size: integer,
            eligible_core: integer,
            verified_office: integer,
            verified_signals: integer,
            verified_size_and_signal: integer,
            ready: integer,
            websites: integer,
            blockers: { type: "object", additionalProperties: integer },
          }),
        },
        excluded_reasons: { type: "object", additionalProperties: integer },
        review_reasons: { type: "object", additionalProperties: integer },
      }),
    },
  },
};
