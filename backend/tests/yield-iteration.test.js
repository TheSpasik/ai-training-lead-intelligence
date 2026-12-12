/**
 * TARGETED RESEARCH: Protect resumable evidence research, verified model output and registry
 * allocation with provider fixtures.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesPlace, resolveGermanHeadquarters } from "../app/collectors/companies/german-region.js";
import { employeeCountCandidates, employeeRangeCandidates, liveCompanyHeadcount } from "../app/collectors/evidence/headcount.js";
import { fetchPublicJobs } from "../app/collectors/vacancies/public-jobs.js";
import { companyWebsiteJobs } from "../app/collectors/vacancies/structured-jobs.js";
import { activeJobEvidence, jobTiming, officeJob } from "../app/collectors/vacancies/job-evidence.js";
import { recheckKnownVacancies } from "../app/collectors/vacancies/recheck-jobs.js";
import { companyFactLinks } from "../app/collectors/websites/company-sitemap.js";
import { websitePageData } from "../app/collectors/websites/website-contacts.js";
import { createExaClient } from "../app/integrations/ai/exa.js";
import { resolveEvidence, selectOfficeWork } from "../app/integrations/ai/contact-selection.js";
import { createOpenRegister } from "../app/collectors/companies/openregister.js";
import { researchLegalEntity } from "../app/collectors/companies/gleif.js";
import { approximateWikidataHeadcount } from "../app/collectors/companies/wikidata-headcount.js";
import { allocateResearch, qualifyEntry } from "../app/services/discovery/ranking.js";
import { followupSources, recentCandidate, rememberCandidates, resumeCandidates } from "../app/services/discovery/research-pool.js";
import { officeWorkFact } from "../app/collectors/evidence/office-work.js";
import { companyNewsLinks, trainingBenefit } from "../app/collectors/websites/company-news.js";
import { runImport } from "../app/services/imports/pipeline.js";
import { classifyBusiness } from "../app/services/research/business-classification.js";
import { researchLead } from "../app/services/research/research-lead.js";
import { researchCompany } from "../app/services/research/company-research.js";
import { openDatabase } from "../app/storage/connection.js";
import { clearDatabase, listCompanies, saveCollection, startRun } from "../app/storage/database.js";
import { researchCache } from "../app/storage/research-cache.js";

const website = "https://beispiel-metall.example.com";
const name = "Beispiel Metall GmbH";
const jobUrl = new URL("/karriere/erp", website);
const publishedAt = new Date(Date.now() - 86_400_000).toISOString();
const posting = { title: "Kaufmännische Assistenz und ERP", hiringOrganization: { name },
  datePosted: publishedAt, jobLocation: { address: { addressLocality: "Augsburg", addressCountry: "DE" } } };
const job = { external_id: "website:fixture", title: posting.title, location: "Augsburg",
  source_url: jobUrl.href, published_at: publishedAt, signals: ["erp"] };

test("a recently published vacancy cannot override a closed observation or prior expiry", (t) => {
  const [disputed] = companyWebsiteJobs([
    { page: jobUrl, posting, single: true, closed: true },
    { page: jobUrl, posting, single: true, activeSource: "employer_listing" },
  ], name, website);
  assert.ok(disputed.closed_at);
  assert.equal(jobTiming(disputed, new Date()), null);

  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const save = (jobs) => saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{ jobs,
    profile: { external_id: "Q112233", name, normalized_name: name.toLowerCase(), country_code: "DE", website,
      domain: "beispiel-metall.example.com", industries: [], source_url: website, employee_count: null, employee_count_as_of: null, evidence: [] } }]);
  const expiry = new Date(Date.now() - 360_000).toISOString();
  save([{ ...job, expires_at: expiry }, { ...disputed }]);
  save([{ ...job, ...activeJobEvidence("employer_listing") }, { ...disputed, closed_at: null }]);
  const [row] = listCompanies(db);
  assert.equal(row.jobs.length, 0);
  assert.equal(db.prepare("SELECT expires_at FROM job_postings WHERE external_id = ?").get(job.external_id).expires_at, expiry);
  assert.equal(db.prepare("SELECT closed_at FROM job_postings WHERE external_id = ?").get(disputed.external_id).closed_at, disputed.closed_at);
});

test("a successful closure check supersedes publication, while a provider failure preserves the previous observation", async () => {
  const saved = { ...job, external_id: "workingstudentjobs:3f6c2a1e-8b4d-4e0a-9c7f-2d5e1b6a9f80",
    ...activeJobEvidence("workingstudentjobs") };
  const check = (status) => recheckKnownVacancies([saved], website, async () => new Response(null, { status }), async () => null);
  assert.deepEqual(await check(503), [saved]);
  const [closed] = await check(410);
  assert.equal(jobTiming(closed, new Date()), null);
  const [websiteClosed] = await recheckKnownVacancies([job], website, fetch, async (url) =>
    ({ url, html: "<main>Diese Stelle ist bereits <b>besetzt</b>.</main>" }));
  assert.ok(websiteClosed.closed_at);
  const [stillOpen] = await recheckKnownVacancies([job], website, fetch, async (url) =>
    ({ url, html: "<main>Bewerbungen nehmen wir an, bis die Stelle besetzt ist.</main>" }));
  assert.equal(stillOpen.closed_at, undefined);
});

test("office keywords and headcounts have to describe the actual role and legal entity", () => {
  assert.equal(officeJob({ title: "Reinigungskraft Büroreinigung und Microsoft Office", signal_context: {} }), false);
  assert.equal(officeJob({ title: "Produktionsmitarbeiter", signal_context: { automation: "Personal protective equipment in field operations" } }), false);
  assert.equal(officeJob({ title: "Kaufmännische Assistenz im Einkauf" }), true);
  assert.deepEqual(employeeCountCandidates("Unsere Muttergesellschaft beschäftigt 95 Mitarbeitende.", website), []);
  assert.deepEqual(employeeRangeCandidates("The parent company reports 50 to 90 employees.", website), []);
  const organizations = [{ "@type": "Organization", name, numberOfEmployees: 22 },
    { "@type": "Organization", name: "Metall Holding AG", numberOfEmployees: 800 }];
  const page = { url: new URL(website), html: `<script type="application/ld+json">${JSON.stringify(organizations)}</script>` };
  assert.deepEqual(websitePageData(page, page.url.hostname, { employer: name }).headcounts.map(({ count }) => count), [22]);
});

test("first-party vacancies preserve an explicit current employee total with its source", () => {
  const undated = { ...posting, datePosted: undefined, description: "<p>Wir beschäftigen aktuell 37 Mitarbeitende.</p>" };
  const [current] = companyWebsiteJobs([{ page: jobUrl, posting: undated, single: true, activeSource: "personio" }], name, website);
  assert.equal(current.headcounts[0].count, 37);
  assert.equal(current.headcounts[0].source_url, jobUrl.href);
  assert.equal(current.headcounts[0].observed_on, null);
  assert.ok(current.headcounts[0].checked_on);
  const [parent] = companyWebsiteJobs([{ page: jobUrl,
    posting: { ...undated, description: "Unsere Muttergesellschaft beschäftigt aktuell 37 Mitarbeitende." },
    single: true, activeSource: "personio" }], name, website);
  assert.equal(parent.headcounts, undefined);
});

test("regional lookup verifies a municipality and the jobs provider uses its own city catalog", async () => {
  const statement = (value) => ({ rank: "normal", mainsnak: { datavalue: { value } } });
  const fetchCity = async (target) => {
    const url = new URL(target);
    if (url.searchParams.get("action") === "wbsearchentities") return Response.json({ search: [{ id: "Q2749" }, { id: "Q1" }] });
    if (url.searchParams.get("action") === "wbgetentities") return Response.json({ entities: {
      Q2749: { labels: { de: { value: "Augsburg" } }, claims: { P17: [statement({ id: "Q183" })], P439: [statement("09761000")] } },
      Q1: { labels: { de: { value: "Augsburg" } }, claims: { P17: [statement({ id: "Q30" })] } },
    } });
    if (url.pathname.endsWith("/cities")) return Response.json({ data: [{ slug: "augsburg", name: "Augsburg", jobs: 5 }] });
    assert.equal(url.searchParams.get("city"), "augsburg");
    return Response.json({ data: [] });
  };
  assert.equal(await resolveGermanHeadquarters("Augsburg", {}, fetchCity), "Q2749");
  assert.equal(matchesPlace("Hybrid, Augsburg", "Augsburg"), true);
  assert.equal(matchesPlace("Augst", "Augsburg"), false);
  await fetchPublicJobs("workingstudentjobs", fetchCity, [], "Augsburg");
});

test("first-party sitemap follow-up only selects evidence URLs on the verified domain", async () => {
  const urls = await companyFactLinks(new URL(website), { headcount: true }, async (url) => ({ url,
    html: url.pathname === "/sitemap.xml"
      ? `<sitemapindex><loc>${website}/page-sitemap.xml</loc></sitemapindex>`
      : `<urlset><loc>${website}/kennzahlen/</loc><loc>${website}/kontakt/</loc><loc>https://andere.example.com/kennzahlen/</loc></urlset>` }));
  assert.deepEqual(urls.map(({ href }) => href), [website + "/kennzahlen/"]);
});

test("first-party department evidence requires an actual company role or an explicit organization", () => {
  const fact = (path, html) => {
    const page = { url: new URL(path, website), html };
    return officeWorkFact(page, websitePageData(page, page.url.hostname), name);
  };
  const contact = fact("/kontakt", "<h2>Ihre Ansprechpartner</h2><p>Beispiel Name</p>" +
    "<p>Zuständig für die Bereiche:</p><p>Einkauf, Buchhaltung und Kundenbetreuung.</p>");
  assert.equal(contact.source_url, website + "/kontakt");
  assert.match(contact.value, /Einkauf, Buchhaltung/);
  assert.doesNotMatch(contact.value, /Beispiel Name/);
  assert.match(fact("/", "<section><p>Unser Team</p><p>Leiter Buchhaltung</p></section>").value, /Leiter Buchhaltung/);
  assert.equal(fact("/leistungen", "<main><p>Wir bieten Buchhaltung für Kunden an.</p></main>"), null);
  const design = fact("/leistungen", "<main><p>Wir planen Gebäudeinstallationen und erstellen technische Zeichnungen für Kunden.</p></main>");
  assert.equal(design.basis, "internal_duty");
  assert.match(design.value, /technische Zeichnungen/u);
  assert.equal(fact("/leistungen", "<main><h2>Elektrotechnische Planung</h2><p>Unsere Ingenieure bearbeiten jedes Projekt.</p></main>").basis,
    "published_service");
  assert.equal(fact("/leistungen", "<main><h2>Elektrotechnische Planung</h2><p>Externe Dienstleister übernehmen die Planung.</p></main>"), null);
  assert.equal(fact("/leistungen", "<main><p>Unsere Kunden planen Gebäudeinstallationen.</p></main>"), null);
  assert.equal(fact("/team", "<nav><h2>Unser Team</h2><p>Buchhaltung</p></nav><h1>Produktion</h1>"), null);
  assert.equal(fact("/", "<blockquote><p>Unser Einkauf ist mit dem Angebot sehr zufrieden.</p></blockquote>"), null);
});

test("official employer benefits and dated news links have separate evidence and scope checks", () => {
  const site = new URL("/karriere", website);
  const own = trainingBenefit("Was wir bieten:\n\nEntwicklung: Betriebliche Weiterbildung und langfristige Perspektiven.", site);
  assert.match(own.value, /Betriebliche Weiterbildung/);
  assert.equal(own.source_url, site.href);
  assert.equal(trainingBenefit("Was wir bieten:\nDein Profil:\nAbgeschlossene Weiterbildung zur Fachkraft", site), null);
  const page = { url: new URL("/aktuelles", website), html: '<a href="/ein-neues-erp">Unser ERP-Projekt</a>' +
    '<a href="https://andere.example.com/aktuelles/erp">ERP</a><a href="/irrelevant">Sommerfest</a>' };
  assert.deepEqual(companyNewsLinks(page), [website + "/ein-neues-erp"]);
});

test("company site research can qualify a verified SME without any current vacancy", async () => {
  const pages = new Map([
    ["/", '<main><h1>Wir fertigen Metallteile</h1><a href="/team">Unser Team</a><a href="/karriere">Karriere</a></main>'],
    ["/team", "<main><h1>Unser Team</h1><p>Leiter Buchhaltung</p></main>"],
    ["/impressum", "<h1>Impressum</h1><p>Beispiel Metall GmbH</p><p>86150 Augsburg</p>" +
      "<p>Deutschland</p><p>Telefon: +49 821 23125001</p>"],
  ]);
  const fetchImpl = async () => new Response(null, { status: 404 });
  const config = { ollamaModel: "" };
  const readPage = async (url) => pages.has(url.pathname) ? { url, html: pages.get(url.pathname) } : null;
  const lead = () => ({ source: "wikidata", profile: { external_id: "Q42", name, website, industries: ["Metallverarbeitung"],
    source_url: "https://www.wikidata.org/wiki/Q42", employee_count: 28, employee_count_as_of: publishedAt,
    evidence: [{ field: "seat_country", value: "DE" }] } });
  const perform = async (entry) => {
    await researchLead(entry, config, { fetchImpl, readPage, exa: { configured: false }, webSearch: { search: async () => [] },
      register: { research: async () => ({}) }, acceptsJob: () => true });
    return qualifyEntry(entry).call;
  };
  const officeOnly = await perform(lead());
  assert.equal(officeOnly.office_evidence.source_url, website + "/team");
  assert.equal(officeOnly.signal, null);
  assert.equal(officeOnly.status, "review");

  pages.set("/karriere", "<main><h1>Karriere</h1><p>Was wir bieten:</p><p>Entwicklung: Betriebliche Weiterbildung.</p></main>");
  const trained = await perform(lead());
  assert.equal(trained.status, "ready");
  assert.equal(trained.signal.type, "training_benefit");
  assert.ok(Object.values(trained.qualification_checks).every(Boolean));
});

// CACHE: A resumed candidate may have the same blocker but different evidence opportunities.
// Already attempted sources should not be retried automatically.
test("only previously untried sources can resume a cached follow-up", () => {
  const tried = website + "/team";
  const untried = website + "/abteilungen";
  const entry = { reused: true, profile: { website }, researchTrail: {
    checked: [tried], pending: [tried], sitemapFields: ["office"], providers: { exa: ["office"] },
  } };
  const available = { website: true, exa: true, register: false, ollama: false };
  assert.deepEqual(followupSources(entry, { office: true }, available),
    { website: false, exa: false, register: false, ollama: false });
  entry.researchTrail.pending.push(untried);
  assert.equal(followupSources(entry, { office: true }, available).website, true);
  assert.equal(followupSources(entry, { headcount: true }, { ...available, register: true }).register, true);
});

test("a resumed candidate reads its untried official page without crawling the homepage again", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const cache = researchCache(db);
  const scope = "candidate:[]";
  const pending = website + "/abteilungen";
  const entry = {
    source: "wikidata", profile: { external_id: "Q42", name, website, industries: ["Metallverarbeitung"],
      employee_count: 28, employee_count_as_of: publishedAt, source_url: "https://www.wikidata.org/wiki/Q42",
      evidence: [{ field: "seat_country", value: "DE" }] },
    jobs: [{ ...job, title: "Automatisierung in der Fertigung", signals: ["automation"] }],
    businessIdentity: { seat_country: { value: "DE", source_url: website } },
    webContact: { phone: "+498210312345", phone_source_url: website + "/impressum" },
    researchTrail: { checked: [website + "/", website + "/team"], pending: [pending], news: [], sitemapFields: ["office"], providers: {} },
  };
  const initial = qualifyEntry(entry);
  assert.equal(initial.call.status, "review");
  assert.deepEqual(initial.call.reasons, ["Büro- oder Wissensarbeit nicht belegt"]);
  rememberCandidates(cache, scope, [initial], []);
  const [resumed] = resumeCandidates(cache.candidates(scope), new Map(), [], 1);
  const requested = [];
  await researchLead(resumed, { ollamaModel: "" }, {
    fetchImpl: async () => new Response(null, { status: 404 }),
    readPage: async (url) => {
      requested.push(url.href);
      return url.href === pending ? { url, html: "<h1>Unsere Abteilungen</h1><p>Buchhaltung</p>" } : null;
    },
    exa: { configured: false }, webSearch: { search: async () => [] },
    register: { research: async () => ({}) }, acceptsJob: () => true, followup: { office: true },
  });
  assert.deepEqual(requested, [pending]);
  assert.equal(qualifyEntry(resumed).call.status, "ready");
  assert.equal(followupSources(resumed, { office: true }, { website: true }).website, false);
});

test("headcount extraction recognizes an explicit company team total on a current homepage", () => {
  const url = new URL("/de-de/", website);
  const [candidate] = employeeCountCandidates("Wir sind ein 35-köpfiges Team.", url.href);
  assert.equal(candidate.count, 35);
  assert.equal(liveCompanyHeadcount(candidate, url).checked_on, new Date().toISOString().slice(0, 10));
  assert.equal(employeeCountCandidates("Wir beschäftigen 35 Mitarbeitende je Standort.", url.href).length, 0);
  assert.equal(liveCompanyHeadcount({ ...candidate, context: "Früher waren wir ein 35-köpfiges Team" }, url).checked_on, undefined);
});

test("a cited approximate headcount is surfaced even if Wikidata stores an exact quantity", async () => {
  const source = "https://fachpresse.example.com/unternehmensportraet";
  const fetchImpl = async () => Response.json({ entities: { Q42: { claims: { P1128: [{
    mainsnak: { datavalue: { value: { amount: "+30" } } },
    qualifiers: { P585: [{ datavalue: { value: { time: "+2025-01-01T00:00:00Z" } } }] },
    references: [{ snaks: { P854: [{ datavalue: { value: source } }] } }],
  }] } } } });
  const profile = { external_id: "Q42", name, employee_count: 30, employee_count_as_of: "2025" };
  const withHeadline = (heading, employeeStatement) => async (url) =>
    ({ url, html: `<h1>${heading}</h1><p>${employeeStatement}</p>` });
  const estimate = "Mitarbeiter: ca. 30";
  const caveat = await approximateWikidataHeadcount(profile, { fetchImpl, readPage: withHeadline(name, estimate) });
  assert.equal(caveat.source_url, source);
  assert.equal(caveat.kind, "approximate_reference");
  assert.match(caveat.excerpt, /Mitarbeiter: ca\. 30/u);
  assert.equal(caveat.observed_on, "2025");
  assert.equal(await approximateWikidataHeadcount(profile, { fetchImpl, readPage: withHeadline("Anderes Unternehmen", estimate) }), null);
  assert.equal(await approximateWikidataHeadcount(profile, { fetchImpl, readPage: withHeadline(name, "Mitarbeiter: 30") }), null);
});

// AI EXTRACTION: Test returned model values against the actual supplied excerpts to distinguish a
// rejected answer from valid evidence.
test("only model selections quoting grounded evidence are counted as accepted", async () => {
  const evidence = "Wir formen und verbinden Metallteile nach Vorgaben unserer Auftraggeber.";
  const model = { category: "Produktion und Industrie", evidence: "1", activity: "own_non_it", confidence: "high" };
  const classify = (quote) => {
    const answer = { ...model, quote };
    const fetchImpl = async () => Response.json({ message: { content: JSON.stringify(answer) } });
    const exa = createExaClient({}, fetchImpl);
    return classifyBusiness({ name }, [], [{ text: evidence, source_url: website, explicit: true }],
      { config: { ollamaModel: "fixture" }, fetchImpl, exa }).then((result) => ({ result, stats: exa.evidence.ollama.industry }));
  };
  const accepted = await classify("Wir formen und verbinden Metallteile");
  assert.equal(accepted.result.industry.source_url, website);
  assert.deepEqual(accepted.stats, { attempted: 1, accepted: 1 });
  const rejected = await classify("Wir beschäftigen 47 Mitarbeitende");
  assert.equal(rejected.result.industry, null);
  assert.deepEqual(rejected.stats, { attempted: 1, accepted: 0, rejected: { unsupported_quote: 1 } });
});

test("the office-work fallback accepts only an exact quote with the employer as the actor", async () => {
  const text = "Unsere Abteilung ist für die Koordination der Auftragsabwicklung verantwortlich.";
  const source_url = website + "/team";
  const select = (quote) => selectOfficeWork([{ text, source_url }], { ollamaModel: "fixture" },
    async () => Response.json({ message: { content: JSON.stringify({ selected: "1", quote }) } }));
  assert.deepEqual(await select(text), { value: text, source_url, basis: "llm_verified_quote" });
  assert.equal(await select("Wir koordinieren die Auftragsabwicklung."), null);
  assert.equal(await select("Koordination der Auftragsabwicklung"), null);
});

test("targeted office research passes official duties even when they are not core-business descriptions", async () => {
  const url = new URL("https://betrieb-test.example.com/unternehmen");
  const quote = "Für die Auftragsbearbeitung sind wir selbst zuständig.";
  const html = '<main><p>' + quote + '</p><p>Unsere Kunden sind für ihre Buchhaltung zuständig.</p></main>';
  const entry = {
    profile: { name: "Betrieb GmbH", website: url.href, evidence: [], industries: [] },
    researchTrail: { checked: [], pending: [], news: [], sitemapFields: ["office"], providers: {} },
  };
  const { facts } = await researchCompany(entry, { ollamaModel: "fixture" }, {
    readPage: async (target) => target.href === url.href ? { url, html } : null,
    fetchImpl: async (target, options) => {
      assert.equal(String(target), "http://127.0.0.1:11434/api/chat");
      const { messages } = JSON.parse(options.body);
      assert.deepEqual(JSON.parse(messages.at(-1).content), [{ id: "1", text: quote }]);
      return Response.json({ message: { content: JSON.stringify({ selected: "1", quote }) } });
    },
    followup: { office: true },
  });
  assert.deepEqual(facts.identity.office_work, { value: quote, source_url: url.href, basis: "llm_verified_quote" });
});

test("local evidence diagnostics distinguish truncation, invalid JSON and timeouts", async () => {
  const exa = createExaClient({});
  const responses = [
    () => Response.json({ done_reason: "length", message: { content: "{" } }),
    () => Response.json({ message: { content: "{" } }),
    () => { throw new DOMException("Test timeout", "TimeoutError"); },
  ];
  for (const response of responses) {
    const accepted = await resolveEvidence({ model: "fixture", input: [], task: "industry", exa, maxTokens: 300,
      fetchImpl: async (target, options) => {
        assert.equal(target, "http://127.0.0.1:11434/api/chat");
        assert.equal(JSON.parse(options.body).options.num_predict, 300);
        return response();
      }, validate: () => true });
    assert.equal(accepted, null);
  }
  assert.deepEqual(exa.evidence.ollama.industry,
    { attempted: 3, accepted: 0, rejected: { truncated: 1, invalid_json: 1, timeout: 1 } });
});

test("company-first allocations interleave the cohorts and backfill unused capacity", () => {
  const cohort = Array.from({ length: 20 }, (_, id) => ({ id }));
  for (const [percent, expected] of [[25, 5], [50, 10], [70, 14]]) {
    const batch = allocateResearch(cohort, cohort, 20, percent);
    assert.equal(batch.filter(({ researchPath }) => researchPath === "company").length, expected);
    assert.deepEqual(new Set(batch.slice(0, 4).map(({ researchPath }) => researchPath)), new Set(["company", "signal"]));
  }
  const partial = allocateResearch(cohort.slice(0, 1), cohort, 10, 70);
  assert.equal(partial.length, 10);
  assert.equal(partial.filter(({ researchPath }) => researchPath === "company").length, 1);
});

test("the internal research pool expires and does not reoffer known or saved leads", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let now = Date.now();
  const cache = researchCache(db, () => now);
  const candidate = (id, status, blockers = {}) => [`test:${id}`, { status, blockers, researchedAt: now,
    keys: [`test:${id}`], entry: { source: "test", profile: { external_id: id } } }];
  const scope = "candidate:[]";
  cache.remember(scope, [candidate("known", "ready"), candidate("review", "review", { headcount: true }), candidate("saved", "saved")]);
  const rows = cache.candidates(scope);
  const resuming = resumeCandidates(rows, new Map([["test:known", 1]]), [], 3, now);
  assert.deepEqual(resuming.map(({ profile }) => profile.external_id), ["review"]);
  const row = rows.find(({ status }) => status === "review");
  const aliases = new Map([["test:review", row]]);
  assert.equal(recentCandidate(aliases, row.entry, [], now), true);
  assert.equal(recentCandidate(aliases, row.entry, [{ external_id: "new vacancy" }], now), false);
  now += 31 * 86400_000;
  assert.deepEqual(cache.candidates(scope), []);
  cache.write("register:cursor", "de", { page: 1 }, 30);
  clearDatabase(db);
  assert.equal(cache.read("register:cursor", "de"), undefined);
});

test("OpenRegister checks the real budget and can reuse a verified detail with an empty allowance", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const id = "DE-HRB-AUGS-34567";
  let remaining = 20;
  const paths = [];
  const fetchMock = async (target) => {
    const url = new URL(target);
    paths.push(url.pathname);
    if (url.pathname === "/v1/credits") return Response.json({ remaining_credits: remaining });
    if (url.pathname === "/v1/autocomplete/company") return Response.json({ results: [{ company_id: id, name, country: "DE" }] });
    return Response.json({ id, status: "active", name: { name }, address: { country: "DE", city: "Augsburg" },
      indicators: [{ employees: 28, date: publishedAt.slice(0, 10) }],
      industry_codes: { WZ2025: [{ code: "28.1", label_de: "Antriebe", primary: true }] } });
  };
  const cache = researchCache(db);
  const first = createOpenRegister("fixture", fetchMock, { cache, maxCredits: 11 });
  assert.equal((await first.research({ name })).identity.industry.value, "Maschinenbau");
  assert.equal(first.summary().enrichment_credits, 11);
  remaining = 0;
  const second = createOpenRegister("fixture", fetchMock, { cache });
  assert.equal((await second.research({ name })).headcount.count, 28);
  assert.equal(second.summary().details_cache_hits, 1);
  assert.deepEqual(paths, ["/v1/credits", "/v1/autocomplete/company", `/v1/company/${id}`, "/v1/credits"]);
});

// ICP FILTERING: Keep the owning relationship unresolved until an active majority holding supports
// the corporate-group exclusion.
test("a registry spin-off needs review until an active majority holding confirms group membership", async () => {
  const holding = "DE-HRB-AUGS-34567";
  const subsidiary = "DE-HRB-AUGS-54321";
  const facts = async (credits) => {
    const fetchMock = async (target) => {
      const { pathname } = new URL(target);
      if (pathname === "/v1/credits") return Response.json({ remaining_credits: credits });
      if (pathname === "/v1/autocomplete/company") return Response.json({ results: [{ company_id: holding, name, country: "DE" }] });
      if (pathname.endsWith("/holdings")) return Response.json({ company_id: holding, holdings: [
        { company_id: subsidiary, relation_type: "shareholder", percentage_share: 100 },
      ] });
      return Response.json({ id: holding, name: { name }, address: { country: "DE" }, asset_spin_offs: [{ company_id: subsidiary }] });
    };
    const register = createOpenRegister("fixture", fetchMock);
    return (await register.research({ name })).identity;
  };
  const pending = await facts(11);
  assert.match(pending.group_unclear.value, /Ausgliederung/);
  assert.equal(pending.controlled_company, undefined);
  const verified = await facts(21);
  assert.equal(verified.group_unclear, null);
  assert.match(verified.controlled_company.value, /100 %/);
  assert.equal(verified.controlled_company.additional_sources[0], `https://openregister.de/company/${subsidiary}`);
});

test("GLEIF recognizes the long legal form and still requires the same brand, form and city", async () => {
  const child = "391200ABCDEF12345678";
  const parent = "984500ABCDEFG1234567";
  const searches = [];
  const fetchMock = async (target) => {
    const url = new URL(target);
    if (url.pathname.endsWith("/direct-parent-relationship")) return Response.json({ data: {
      attributes: { relationship: { status: "ACTIVE", type: "IS_DIRECTLY_CONSOLIDATED_BY",
        startNode: { id: child }, endNode: { id: parent } } },
    } });
    const legalName = url.searchParams.get("filter[entity.legalName]");
    searches.push(legalName);
    return Response.json({ data: legalName === "beispiel handel" ? [{ id: child, attributes: { entity: {
      legalName: { name: "Beispiel Handel Aktiengesellschaft" }, legalAddress: { country: "DE", city: "Berlin" }, status: "ACTIVE",
    } } }] : [] });
  };
  const facts = await researchLegalEntity({ name: "Beispiel Handel AG", city: "Berlin" }, fetchMock);
  assert.equal(facts.lei.value, child);
  assert.match(facts.parent_company.source_url, /direct-parent-relationship$/);
  assert.deepEqual(searches, ["Beispiel Handel AG", "beispiel handel"]);
  assert.deepEqual(await researchLegalEntity({ name: "Beispiel Handel GmbH", city: "Berlin" }, fetchMock), {});
  assert.deepEqual(await researchLegalEntity({ name: "Beispiel Handel AG", city: "München" }, fetchMock), {});
});

test("registry company-first discovery can qualify a lead from a separate published office signal", async (t) => {
  const id = "DE-HRB-AUGS-34567";
  const config = { wikidataEndpoint: "https://wiki.example/sparql", discoverySources: ["wikidata"], ollamaModel: "" };
  const fetchMock = async (target) => {
    const url = new URL(target);
    if (url.hostname !== "api.openregister.de") return Response.json({ results: { bindings: [] } });
    if (url.pathname === "/v1/credits") return Response.json({ remaining_credits: 21 });
    if (url.pathname === "/v1/search/company") return Response.json({ results: [
      { company_id: id, name, active: true, address: { country: "DE", city: "Augsburg" } },
    ] });
    return Response.json({ id, status: "active", name: { name }, address: { country: "DE", city: "Augsburg" },
      industries: [], industry_codes: { WZ2025: [{ primary: true, label_de: "Metallverarbeitung" }] },
      indicators: [{ employees: 28, date: publishedAt.slice(0, 10) }],
      contact: { website_url: website, phone: "+498210312345" } });
  };
  const lookup = async () => ({ postings: [{ page: jobUrl, posting, single: true }] });
  const run = (key) => {
    const db = openDatabase(":memory:");
    t.after(() => db.close());
    return runImport(db, { ...config, openRegisterApiKey: key }, { source: "combined", limit: 10, region: "Augsburg" }, fetchMock, lookup);
  };
  const publicRun = await run(null);
  const registerRun = await run("fixture");
  assert.equal(publicRun.companies, 0);
  assert.equal(registerRun.companies, 1);
  assert.equal(registerRun.ready, 1);
  assert.equal(registerRun.qualification.provider_attribution.openregister.ready, 1);
  assert.equal(registerRun.openregister.credits_reserved, 20);
});

// API COSTS: Constrain the included credits to a targeted lookup so the near-ready candidate gets
// the available research capacity.
test("the last headcount blocker gets the available registry credit before unrelated candidates", async (t) => {
  const id = "DE-HRB-BERL-34567";
  const calls = [];
  const valid = { company_name: name, title: posting.title, location: "Berlin",
    url: "https://www.arbeitnow.com/jobs/companies/beispiel-metall/erp",
    created_at: Math.floor(Date.parse(publishedAt) / 1000),
    description: `<a href="${website}">Official website</a>` };
  const severalBlockers = { ...valid, company_name: "Ungeprüfte Firma GmbH", description: "",
    url: "https://www.arbeitnow.com/jobs/companies/ungepruefte-firma/erp" };
  const fetchMock = async (target) => {
    const url = new URL(target);
    if (url.hostname === "www.arbeitnow.com" && url.pathname === "/api/job-board-api") {
      return Response.json({ data: url.searchParams.get("page") === "1" ? [severalBlockers, valid] : [] });
    }
    if (url.hostname !== "api.openregister.de") return new Response(null, { status: 404 });
    calls.push(url.pathname);
    if (url.pathname === "/v1/credits") return Response.json({ remaining_credits: 11 });
    if (url.pathname === "/v1/autocomplete/company") {
      assert.equal(url.searchParams.get("query"), name);
      return Response.json({ results: [{ company_id: id, name, address: { country: "DE", city: "Berlin" } }] });
    }
    return Response.json({ id, name: { name }, address: { country: "DE", city: "Berlin" },
      indicators: [{ employees: 28, date: publishedAt.slice(0, 10) }] });
  };
  const lookup = async () => ({ phone: "+493023125015", phone_source_url: website + "/impressum",
    identity: { seat_country: { value: "DE", source_url: website + "/impressum" },
      city: { value: "Berlin", source_url: website + "/impressum" },
      industry: { value: "Produktion und Industrie", source_url: website, basis: "published" } } });
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const result = await runImport(db, { discoverySources: ["arbeitnow"], ollamaModel: "", openRegisterApiKey: "fixture" },
    { source: "combined", limit: 10, region: "Berlin" }, fetchMock, lookup);
  assert.equal(result.ready, 1);
  assert.deepEqual(result.discovery.followup, { attempted: 1, improved: 1, ready: 1, resumed: 0,
    requested_fields: { headcount: 1 }, resolved_fields: { headcount: 1 } });
  assert.deepEqual(result.discovery.optional_providers.openregister.resolved_fields, { headcount: 1 });
  assert.deepEqual(calls, ["/v1/credits", "/v1/autocomplete/company", `/v1/company/${id}`]);
});
