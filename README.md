# AI Training Lead Intelligence

AI Training Lead Intelligence is an independent full-stack B2B prototype for providers of AI training and professional education. It combines public business information, company research and evidence-backed buying signals into explainable, prioritized lead profiles.

Public sources each describe a different piece of a company. A company register may identify the legal entity, a website may explain what it does, and a vacancy may show a timely reason for a conversation. The dashboard brings those pieces together so a reviewer can see what supports the qualification and what remains open.

## What you can do

- Discover companies by region, municipality and keywords through company-first and vacancy-led research.
- Review matched business identities, sourced headcounts and contacts, and current signals. Confirm an ambiguous match or add a verified public citation.
- Follow research progress, inspect score breakdowns and gaps, refresh profiles, and filter and sort the directory.
- Export a call list or a live-profile Close CSV. Explicitly synchronize selected live profiles with an isolated Close test organization.
- Explore the pipeline with seven fictional profiles and no provider credentials.

## Screenshots

![Portfolio dashboard displaying synthetic companies and qualification statuses](docs/assets/dashboard-demo.png)

[Open the company details screenshot](docs/assets/company-demo.png). Both images use the local fictional dataset.

## Architecture and stack

```mermaid
flowchart LR
    UI["React dashboard"] --> API["Express REST API"]
    API --> R["Discovery and evidence research"]
    S["Public business sources"] --> R
    O["Optional providers and local AI"] --> R
    R --> Q["Identity, score and qualification"]
    Q --> D[("SQLite")]
    API --> D
    UI --> C["CSV"]
    API --> T["Close test organization"]
```

JavaScript across the stack, React and Vite with Tailwind and Lucide on the frontend, Express and Swagger on the backend, and Node's built-in SQLite engine for persistence. The application stores company facts and their provenance separately from the short-lived candidate research cache. See the [architecture guide](docs/architecture.md) and [German product presentation](docs/product-presentation.md).

## Data sources and AI

The default discovery source is Wikidata SPARQL. First-party sites, career pages, ATS postings, feeds and announcements supply additional evidence. Vacancy sources such as Arbeitnow and WorkingStudentJobs offer optional signal-first discovery. GLEIF can help corroborate corporate relationships and OpenRegister can supply registry details and reported headcount. The [source inventory](docs/third-party-notices.md#data-and-provider-terms) links provider terms and dataset attribution.

Exa Search finds leads to investigate. Exa Answer and local Ollama/Qwen can propose evidence-backed fields when deterministic extraction is inconclusive. The backend checks the company, source and supported excerpt before accepting a result. Optional providers have request budgets, and the pipeline can continue using available evidence if a provider is missing or fails.

## Score and qualification

The illustrative policy looks for German employers with 5–249 employees, a suitable core business and evidence of office or knowledge work. The default focus excludes software and IT vendors and verified group members, and handles closed entities and contradictory identity evidence. You can change size bands, weights, excluded industries and discovery bounds in [lead-rules.js](backend/app/config/lead-rules.js). [Dashboard settings](frontend/src/features/dashboard/dashboard-settings.js) hold search-size and page-size options.

Score uses five components totaling 100 points. Technical call readiness also needs a sourced business phone, a relevant current signal, a conversation starter and an identity without unresolved material conflicts. Optional management data can help a reviewer prepare. The [qualification implementation](backend/app/services/qualification/call-list.js) and [scoring implementation](backend/app/services/qualification/scoring.js) explain each decision.

## Data handling

The design focuses on public business information. Keep live research, exports and caches private, retain evidence with its source, and check each source's permitted use before enabling it. Technical readiness is separate from permission to contact an organization. The system prepares a conversation starter for review. It has no automated outreach. The API binds to loopback and has no user sign-in. [Publication and data handling review](docs/release-review.md).

## Run locally

Use Node.js 22.13+ in the 22.x line, or 23.9 or later, and npm. From the repository root, copy `.env.example` to `.env` if you want to configure providers or the database location. The demo needs no credentials.

In one terminal:

```sh
cd backend
npm ci --ignore-scripts
npm run dev
```

In another terminal:

```sh
cd frontend
npm ci --ignore-scripts
npm run dev
```

Open [the dashboard](http://127.0.0.1:5173), then click **Demofirmen laden**. [Swagger UI](http://127.0.0.1:8000/docs/) and [OpenAPI JSON](http://127.0.0.1:8000/openapi.json) are served by Express. Change both `PORT` and `LEAD_BACKEND_URL` when you move the API to another local port.

### Environment configuration

| Setting | Purpose |
| --- | --- |
| `LEAD_DB_PATH` | Fresh local SQLite file. The default is `data/lead-intelligence.sqlite3`. |
| `LEAD_DISCOVERY_SOURCES` | Comma-separated discovery sources. Opt in to permitted vacancy adapters, for example `wikidata,arbeitnow`. |
| `LEAD_DISCOVERY_CANDIDATES`, `LEAD_DISCOVERY_RESEARCH`, `LEAD_COMPANY_FIRST_PERCENT` | Vacancy candidate cap, detailed research budget and company-first share. |
| `LEAD_WIKIDATA_ENDPOINT`, `LEAD_WIKIDATA_USER_AGENT` | SPARQL endpoint and request identification. Configure a descriptive User-Agent with contact information before live requests. |
| `LEAD_OLLAMA_MODEL` | Set to `qwen3.5:4b` with that model installed and Ollama listening on loopback. An empty value disables local inference. |
| `EXA_API_KEY`, `LEAD_EXA_ENABLED`, `LEAD_EXA_MAX_SEARCHES`, `LEAD_EXA_MAX_ANSWERS` | Enable Exa and limit charges per run. Start with the small budgets in the sample. |
| `OPENREGISTER_API_KEY`, `LEAD_OPENREGISTER_ENABLED`, `LEAD_OPENREGISTER_MAX_CREDITS` | Enable company discovery and enrichment under a credit cap. |
| `CLOSE_API_KEY`, `CLOSE_TEST_ORGANIZATION_ID` | Optional sandbox connection. CRM sync requires explicit confirmation. |

Optional APIs are off in the sample. Real provider keys belong in the repository-root `.env` or process environment. A call-list CSV marks demo rows. Both Close export paths exclude them. From `backend/`, run `npm run cli -- --help` for direct imports and local reads.

### Tests and production build

```sh
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run build
```

The test suites use synthetic records and injected provider responses. A Vite build produces static frontend assets. It still needs an Express API on the same origin through a reverse proxy or equivalent local routing.

## Limitations and roadmap

Unknown or conflicting information remains open for review. Source availability and permissions vary, and regional coverage depends on the evidence returned. The prototype is operated locally. A next iteration could add authenticated deployment, scheduling with bounded budgets, and outcome metrics from reviewer-confirmed CRM updates. Demo outcomes establish repeatability for the fixture set.

## Third-party attribution

The municipality catalogue includes adapted Destatis open data. Dependencies, the icon attribution, data licenses and source terms are listed in [third-party notices](docs/third-party-notices.md). The [release review](docs/release-review.md) records verification and publication conditions.
