# Architecture

AI Training Lead Intelligence runs a local React client, an Express API and a SQLite data store. A discovery run uses public company or vacancy evidence to identify eligible training prospects and makes its qualification decisions available for inspection.

```mermaid
flowchart LR
    Client["React dashboard"] -->|REST and progress polling| API["Express"]
    API --> Run["Imports and refresh"]
    W["Companies, websites and vacancies"] --> Run
    P["Optional registry, Exa and Ollama"] --> Run
    Run --> E["Validation and identity resolution"]
    E --> D[("SQLite")]
    D --> Q["Score and call assessment"]
    Q --> API
    Client --> Csv["CSV"]
    API -->|Explicit sync| Close["Close test organization"]
```

## Application boundaries

| Area | Entry points |
| --- | --- |
| HTTP routing and input parsing | [Express app](../backend/app/api/app.js), [validators](../backend/app/api/validation.js), [OpenAPI definitions](../backend/app/api/openapi.js) |
| Candidate acquisition | [Combined discovery](../backend/app/services/discovery/lead-search.js), [company collectors](../backend/app/collectors/companies), [vacancy collectors](../backend/app/collectors/vacancies) |
| Verification and research | [Lead research](../backend/app/services/research/research-lead.js), [official website traversal](../backend/app/collectors/websites/public-website.js), [public citations](../backend/app/services/research/manual-evidence.js) |
| Persistence | [SQLite schema](../backend/app/storage/schema.sql), [collections](../backend/app/storage/database.js), [identity links](../backend/app/storage/company-links.js) |
| Assessment | [Scoring](../backend/app/services/qualification/scoring.js), [call status and opener](../backend/app/services/qualification/call-list.js), [run diagnostics](../backend/app/services/qualification/qualification-metrics.js) |
| User interface | [Dashboard](../frontend/src/features/dashboard/Dashboard.jsx), [company details](../frontend/src/features/companies/CompanyDetails.jsx), [CSV encoder](../frontend/src/lib/exportCsv.js) |
| Integration controls | [Runtime configuration](../backend/app/config/runtime.js), [Exa](../backend/app/integrations/ai/exa.js), [Ollama and Exa extraction](../backend/app/integrations/ai/contact-selection.js), [Close](../backend/app/integrations/close/sync.js) |

## Discovery and evidence

1. A startup request fixes the search terms, output limit and geographic criteria. Company-first research starts with Wikidata or the enabled registry; signal-first research starts with vacancies. Region aliases and municipality autocomplete use the local catalogue.
2. Candidates are normalized, ranked and prefiltered. The detailed research budget is independent of the requested number of saved profiles. A fresh query can return multiple source records for the same legal entity.
3. The researcher reads eligible official pages, structured data, careers and company announcements. Optional providers address specific gaps. Active undated vacancies require a verified active observation and receive no publication freshness bonus. Company operations and buying signals are evaluated independently.
4. Save reconciles strong matches while preserving sources. Verified IDs and legal identities can support linkage. A shared domain, phone number or similar name alone can leave a review item. Preview checks use rollback transactions to evaluate the same canonical company records a save would produce.
5. The frontend polls progress, reloads the affected list and presents scores, source links, measured qualification gaps and review actions.

## SQLite and cache

`companies`, `source_records` and `evidence` store normalized profiles and dated evidence. `job_postings` and `job_signal_context` retain posting timestamps and source context. `business_identities`, `website_contacts`, `web_headcounts` and `manual_evidence` retain sourced findings and reviewer citations. `company_links`, `company_distinct` and `company_dedup_reviews` preserve identity decisions. `pipeline_runs` records run results. The separate `demo_contacts` table isolates synthetic profiles from live research and CRM.

The SQLite research cache expires entries by scope and key. Its candidate pool bounds retention, tracks attempted sources, and can continue a promising candidate when new research is available. The Exa client has an in-process search cache and a shared cooldown. A cache miss or expiry may cause a new billable request if the provider is enabled.

## Scoring and call readiness

| Score component | Ceiling |
| --- | ---: |
| Supported company size | 15 |
| Digital, AI or process signal | 45 |
| Corroboration | 15 |
| Training signal | 15 |
| Publication freshness | 10 |

The [policy](../backend/app/config/lead-rules.js) uses 5–249 employees by default. Full size points apply through 100 and taper to five at 249. Profiles under 100 receive preference when scores tie. Eligible ranges are scored at the upper bound. Missing, stale, unconfirmed or conflicting size data produce a review reason. Source-backed exclusions precede call qualification.

A ready company has a confirmed German seat, eligible size, suitable core activity, evidence of office or knowledge work, a public business telephone and a usable current signal that supports a conversation starter. Unresolved material identity or group evidence requires review. Management is optional. Score priority, field coverage, technical status and contact permission have separate meanings.

## AI, security and cost controls

Deterministic extraction is preferred for structured facts. Exa search results are research candidates. Model output from Exa Answer or local Ollama is parsed, restricted to accepted fields and checked against public evidence. Unsupported statements and failed extraction leave gaps. Prompts can include business evidence, so operators must check provider data processing terms before enabling remote analysis.

The website reader checks public origins and redirects, blocks private address targets, applies request bounds and checks robots rules. Where the source terms restrict automated access, leave that adapter disabled. Manual verification checks the supplied citation against the official page. Public organization contact rules limit personal details. Credential-bearing calls remain on the server.

Provider calls use timeouts and handle rate limits or unavailable credentials. Exa imposes separate Search and Answer ceilings and reports a usage estimate. OpenRegister checks the provider balance before reserving credits against a per-run cap. The API returns structured errors and allows only one import or refresh at a time. Progress is in memory. Persisted records and run diagnostics survive restart.

The API runs on loopback without authentication. Deploying beyond local use requires access controls, protected data storage, secret management and appropriate retention. Close sync checks the confirmation, exact configured organization and active automation or webhook conditions before writing. It matches existing leads on a scoped source identifier and preserves unrelated CRM notes. Neither discovery nor refresh automatically writes to Close.

## REST contract

| Method and route | Use |
| --- | --- |
| `GET /health`, `GET /openapi.json`, `GET /docs/` | Health, specification and interactive API docs |
| `GET /api/companies`, `GET /api/locations?q=…` | Read profiles and municipality suggestions |
| `POST /api/imports/combined/runs`, `GET /api/imports/combined/runs/:id` | Start or resume by client UUID and poll discovery |
| `POST /api/companies/research/runs`, `GET /api/companies/research/runs/:id` | Start and poll refresh |
| `POST /api/imports/demo` | Idempotent installation of synthetic profiles |
| `POST /api/companies/:companyId/identity-review`, `PUT /api/companies/:companyId/evidence/:field` | Resolve identity and record a verified citation |
| `GET /api/close/connection`, `POST /api/close/sync` | Check and explicitly sync the selected scope |

## Verification

Run the backend and frontend test suites plus the Vite build from the [README](../README.md#tests-and-production-build). Backend tests use in-memory or disposable SQLite files and injected transports to exercise provider budgets, fallback, evidence, deduplication and sandbox safeguards. The local browser smoke test loads the real built dashboard and Express API against an in-memory synthetic dataset. [Release verification](release-review.md).
