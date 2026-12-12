# Portfolio release review

## Local handoff

The source copy is an independent portfolio workspace for AI Training Lead Intelligence. It contains the generic Node/Express and React application, a clean SQLite schema, the attribution-bearing municipality catalogue, synthetic fixtures, two synthetic screenshots and new documentation. The sample environment contains empty credential slots.

The copy excludes the historical Git directory, live databases and caches, credentials, CRM records, private datasets, previous screenshots, branded materials, recruitment documents and earlier benchmark results. Source-code review preserved generic vacancy and marketing terms where they help identify evidence from customer stories or detect the state of a real vacancy.

### Intentional defaults

- The example qualification policy uses **5–249 employees**, full size points through 100 and a tie preference below 100. The example excluded-industry list covers software and IT core businesses. Existing seat, closed-entity, corporate-group and evidence checks remain active.
- Wikidata is the default discovery source. External vacancy adapters, Exa and OpenRegister remain available under explicit configuration and source permissions.
- Environment settings use `LEAD_*`. Close uses `Lead Intelligence` custom fields and stages. Use a disposable test organization and map the new field names for CSV imports. This copy has no historic CRM mappings.
- Synthetic records are identified by their demo source and contacts. They display in the demo view and in the labeled call-list CSV. The Close CSV encoder and API selector exclude them.

## Verification

| Check | Result |
| --- | --- |
| Backend | 122 passing tests, covering mock integration responses, evidence and fallback, deduplication, scoring, and Close preflight and write safeguards |
| Frontend | 13 passing tests, including filtering, pagination order, and Close CSV exclusion of synthetic rows |
| Production frontend build | Passed with the pinned Vite toolchain |
| Local API and Swagger | Health, OpenAPI title and routes, Swagger assets, municipality lookup and demo endpoints passed against in-memory SQLite |
| Synthetic smoke test | 7 profiles, 8 fictional vacancies, 2 Anrufbereit, 4 Mensch prüft, 1 Aussortiert. Repeated import added zero profiles. The Call CSV included 2 demo-labeled rows. Close CSV had only headers and the dashboard disabled Close actions. |
| Documentation | Six Mermaid diagrams rendered in light and dark themes. 44 repository-relative links and anchors checked. Public terms and licence links reviewed. |
| Package advisory scan | npm audit returned zero reported advisories across both pinned dependency graphs at validation |
| Release directory | 119 files checked for legacy branding, credential patterns, private paths and excluded artifacts. Two screenshots reviewed visually. Git whitespace check passed. |
| Usage during validation | Zero billable provider calls and zero real CRM writes. Qualification numbers are fixture results. |

## Publication conditions

1. **Confirm source ownership and redistribution permission.** Renaming the application and starting with clean history do not establish ownership. Release the adapted source only after confirming the necessary rights. Keep the original repository private. A project licence has yet to be selected by the owner.
2. **Preserve third-party notices.** Retain the [data attribution and licence inventory](third-party-notices.md) and required dependency notices if distributing a bundle, dependencies or an image.
3. **Keep live data and account material out of public artifacts.** A demo environment should use synthetic data and separate storage. Review provider permissions before enabling discovery, enrichment or CRM sync on live data.
4. **Review deployment and retention for shared operation.** The current Express server uses loopback without authentication. Shared operation needs access controls, protected secrets, storage and retention rules. Confirm that an explicitly configured CRM organization is disposable.
