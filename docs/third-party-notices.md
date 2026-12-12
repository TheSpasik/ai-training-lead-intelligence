# Third-party notices

## Included data and assets

**Source attribution** — Statistisches Bundesamt (Destatis), Gemeindeverzeichnis GV100AD, Gebietsstand 30 November 2026. The project extracts municipality identifiers, names, states and districts into a compact JSON catalogue for autocomplete. This adaptation uses the **Datenlizenz Deutschland – Namensnennung – Version 2.0**. Keep the provider, dataset link, licence and adaptation attribution with any redistribution of the catalogue. [Source dataset](https://www.destatis.de/DE/Themen/Laender-Regionen/Regionales/Gemeindeverzeichnis/Administrativ/Archiv/GV100ADQ/GV100AD3011.html) · [Destatis usage notice](https://www.destatis.de/DE/Service/Impressum/_inhalt.html) · [Licence](https://www.govdata.de/dl-de/by-2-0).

The dashboard uses Lucide icons. The upstream notice credits Lucide Contributors and Cole Bemis for portions from Feather. Retain the [Lucide licence notice](licenses/lucide-react-ISC.txt) with derived visuals and relevant distributions. The two screenshots were generated locally with synthetic records. The project includes no separate font file or commercial logo asset.

Demo addresses use IANA-reserved example domains. The sample telephone numbers use the Bundesnetzagentur Berlin range for media production. The fixtures include invented businesses, roles and scenarios. [IANA example domains](https://www.iana.org/help/example-domains) · [Bundesnetzagentur drama numbers](https://bundesnetzagentur.de/DE/Fachthemen/Telekommunikation/Nummerierung/DramaNumbers/artikel.html).

## Dependencies

The source handoff contains the npm manifests and lockfiles. Installed packages and built bundles are generated locally. The license declarations below come from the pinned packages. Platform-specific optional packages contribute to the frontend totals.

| Scope | Locked package entries by declared licence |
| --- | --- |
| Backend | 61 MIT, 4 ISC, 2 Apache-2.0, 1 BSD-3-Clause |
| Frontend | 132 MIT, 12 MPL-2.0, 6 ISC, 2 Apache-2.0, 1 BSD-3-Clause, 1 0BSD, 1 BlueOak-1.0.0, 1 CC-BY-4.0 |

Express, swagger-ui-express, React, React DOM, Vite, Tailwind and the Vite plugins declare MIT. Lucide React ships its ISC notice and credits Feather. Swagger UI Dist declares Apache-2.0. Lightning CSS and its native packages declare MPL-2.0. Caniuse Lite declares CC-BY-4.0 for its browser data. Windows installation and the production frontend build were checked with the pinned lockfiles.

When redistributing a bundled build, dependency files or a container image, include the required copyright, licence and notice files for the exact artifacts. Assess source availability obligations for any MPL-covered binaries and carry forward the applicable data attribution. Published software licensing for the project itself requires a separate rights decision.

## Data and provider terms

| Integration | Operation and reuse |
| --- | --- |
| Wikidata Query Service | Structured Wikidata data is CC0. Observe the request identification and query service rules. Other Wikimedia materials may use different licences. [Wikidata licensing](https://www.wikidata.org/wiki/Wikidata:Licensing) · [Wikimedia User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy) |
| GLEIF | The LEI data terms apply to public LEI data. Keep provenance when using records as company relationship evidence. [GLEIF LEI data terms](https://www.gleif.org/en/meta/lei-data-terms-of-use/) |
| First-party websites and public ATS pages | Check the site's permission, terms and robots rules. Do not redistribute page text or create a dataset of private contacts. Save only the evidence needed for the review. |
| Arbeitnow and WorkingStudentJobs | Enabling vacancy feeds requires permitted use and their required links or attribution. The integration keeps source links and the WorkingStudentJobs referral parameter. [Arbeitnow terms](https://www.arbeitnow.com/terms/) · [WorkingStudentJobs API](https://www.workingstudentjobs.de/developers) |
| Nomado24, Himalayas, Jobicy and Remotive | Additional adapters are opt-in. Confirm that your use, display and retention fit the provider terms before enabling an adapter. Keep required attribution and direct links. [Nomado24 API](https://www.nomado24.de/en/developers) · [Himalayas API](https://himalayas.app/api) · [Jobicy fair-use rules](https://jobicy.com/jobs-rss-feed) · [Remotive API](https://remotive.com/remote-jobs/api) |
| OpenRegister | Registry API access and retention depend on the account terms and source rights. Integrate with an authorized account and an explicit budget. The project ships no account responses. [OpenRegister API docs](https://docs.openregister.de/introduction) |
| Exa | Search and Answer follow the provider account terms and may include evidence from third-party pages. Apply the relevant source terms to any downstream use. [Exa terms](https://exa.ai/terms) |
| Ollama and Qwen | The application can call a separately installed local model. Review the model licence before redistribution. The portfolio includes no model weights. [Qwen model in Ollama](https://ollama.com/library/qwen3.5:4b) |
| Close | Configure a disposable organization and confirm access, data handling and permissions with the account owner. A successful connection only establishes the configured technical checks. [Close terms](https://close.com/tos) |

Public availability and attribution do not establish redistribution permission. The portfolio ships only the attributed municipality catalogue, synthetic demo fixtures and screenshots. Refer to the [release review](release-review.md) for what still needs clearance.
