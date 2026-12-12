/**
 * QUALIFICATION: Exercise business fit, signal evidence and canonical persistence through the
 * same score and readiness evaluation used by the API.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { compareCompanyIdentity, registerKey } from "../app/collectors/evidence/company-identity.js";
import { findWebsiteContacts, websitePageData } from "../app/collectors/websites/website-contacts.js";
import { businessText, industryFact } from "../app/collectors/evidence/industry.js";
import { listCompanies, saveCollection, startRun, updateCompanyResearch } from "../app/storage/database.js";
import { openDatabase } from "../app/storage/connection.js";
import { reviewCompanyPair, unlinkEmployer } from "../app/storage/company-links.js";
import { classifyBusiness } from "../app/services/research/business-classification.js";
import { assessCall } from "../app/services/qualification/call-list.js";
import { createExaClient } from "../app/integrations/ai/exa.js";
import { qualificationMetrics } from "../app/services/qualification/qualification-metrics.js";
import { scoreCompany, recentCompanyInitiative } from "../app/services/qualification/scoring.js";
import { readCompanyInitiative, publishedTraining } from "../app/collectors/websites/company-news.js";
import { descriptionSignals } from "../app/collectors/vacancies/signals.js";

const website = "https://beispiellogistik.example.com";
const source_url = website + "/impressum";
const year = String(new Date().getUTCFullYear());
const fact = (value) => ({ value, source_url });
const name = "Beispiel Logistik GmbH";
const profile = (external_id, extra = {}) => ({ external_id, name, normalized_name: name.toLowerCase(), source_url,
  country_code: "DE", website, domain: "beispiellogistik.example.com", industries: [], employee_count: null,
  employee_count_as_of: null, evidence: [], ...extra });
const vacancy = (external_id, title = "KI-Entwickler") => ({ external_id, title, source_url: website + "/jobs/" + external_id,
  location: "Berlin", published_at: new Date().toISOString(), signals: ["ai"] });
const management = fact("Erika Beispiel");
const seat_country = fact("DE");
const phone = "+493023125015";

test("one current office vacancy can supply an actionable digital workflow signal", () => {
  const action = "Sie betreuen die digitale Rechnungsfreigabe und bearbeiten Bestellungen";
  assert.equal(descriptionSignals(action, []).digitalization, action);
  assert.deepEqual(descriptionSignals("Erfahrung in der Digitalisierung von Buchhaltungsprozessen.", []), {});
  assert.deepEqual(descriptionSignals("Wir implementieren ERP für unsere Kunden.", []), {});
  const company = { ...profile("single", { employee_count: 38, employee_count_as_of: year }), sources: [],
    jobs: [{ ...vacancy("office", "Sachbearbeitung Einkauf"), signals: ["digitalization"],
      signal_context: { digitalization: action } }], contact: { phone, phone_source_url: source_url },
    business_identity: { seat_country, industry: fact("Logistik und Transport") } };
  const call = assessCall(company, scoreCompany(company));
  assert.equal(call.status, "ready");
  assert.equal(call.signal.excerpt, action);
  assert.match(call.hook, /Sachbearbeitung Einkauf/u);
});

// BUYING SIGNALS: A new status note can support older work only when it is dated separately and
// still describes that same company initiative.
test("an older project needs a distinct dated ongoing status and matching process", () => {
  const url = new URL("/aktuelles/digitalisierung", website);
  const today = new Date("2026-12-06T14:00:00Z");
  const datePublished = "2026-04-04";
  const statusDate = "2026-11-25";
  const page = (status) => ({ url,
    html: "<article><p>Wir haben die Buchhaltung digitalisiert.</p>" + status +
      '</article><meta property="article:published_time" content="' + datePublished + '">' });
  const update = (operation) => '<p>Projektstand <time datetime="' + statusDate + '">25.11.2026</time>: ' + operation + '</p>';
  const valid = readCompanyInitiative(page(update("Wir digitalisieren derzeit die Buchhaltung.")), { today });
  const invalid = readCompanyInitiative(page(update("Wir digitalisieren derzeit den Einkauf.")), { today });
  const metadataOnly = readCompanyInitiative(page('<meta itemprop="dateModified" content="' + statusDate + '">'), { today });
  const recent = (digital_initiative) => recentCompanyInitiative({ website, business_identity: { digital_initiative } }, today);
  assert.equal(valid.observed_on, datePublished);
  assert.equal(valid.status_confirmed_on, statusDate);
  assert.match(valid.status_excerpt, /derzeit die Buchhaltung/);
  assert.equal(recent(valid), valid);
  assert.equal(recent(invalid), null);
  assert.equal(recent(metadataOnly), null);
});

test("recurring employee training on an official company page is independent evidence", () => {
  const url = new URL("/unternehmen", website);
  const sentence = "Für die technische Planung schulen wir unsere Mitarbeitenden regelmäßig.";
  assert.equal(publishedTraining(sentence, url).basis, "published_training");
  assert.equal(publishedTraining("Erfahrung ist nicht alles: " + sentence, url).basis, "published_training");
  assert.equal(publishedTraining("Wir schulen unsere Mitarbeitenden nicht regelmäßig für die technische Planung.", url), null);
  assert.equal(publishedTraining("Wir schulen unsere Mitarbeitenden.", url), null);
  assert.equal(publishedTraining("Früher schulen wir unsere Mitarbeitenden regelmäßig für die technische Planung.", url), null);
  assert.equal(publishedTraining(sentence, new URL("/unternehmen/referenzen", website)), null);
});

test("a guaranteed hiring service is classified as staffing while recruiting for an in-house team stays neutral", () => {
  const classify = (text) => {
    const page = { url: new URL("/ueber-uns", website), html: "<main><h1>" + text + "</h1></main>" };
    return industryFact(page, websitePageData(page, page.url.hostname));
  };
  assert.equal(classify("Garantierte Fachkräftegewinnung für den Mittelstand").value, "Personaldienstleistungen");
  assert.equal(classify("Wir besetzen Stellen für unsere Kunden im Handwerk").value, "Personaldienstleistungen");
  assert.equal(classify("Wir besetzen Stellen für unser Produktionsteam"), null);
});

// OPENER HOOK: Follow first-party initiative evidence through assessment to the German opener.
test("a dated official initiative qualifies as a signal and keeps the original German source in the opener flow", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const url = new URL("/aktuelles/digitalisierung", website);
  const today = new Date();
  const entryDate = new Date(today.getTime() - 3 * 86_400_000).toISOString().slice(0, 10);
  const page = (description, datePublished = entryDate) => ({ url,
    html: `<script type="application/ld+json">${JSON.stringify({ "@type": "NewsArticle", description, datePublished })}</script>` });
  const description = "Wir haben die Buchhaltung digitalisiert und führen dafür ein ERP-System ein.";
  const signal = readCompanyInitiative(page(description));
  assert.equal(signal.source_url, url.href);
  assert.equal(signal.observed_on, entryDate);
  assert.equal(readCompanyInitiative(page("Wir haben für unsere Kunden einen Geschäftsprozess digitalisiert.")), null);
  assert.equal(readCompanyInitiative(page(description, "")), null);
  const lead = { profile: profile("initiative", { employee_count: 38, employee_count_as_of: year }),
    businessIdentity: { seat_country, management, industry: fact("Logistik und Transport"), digital_initiative: signal },
    webContact: { phone, phone_source_url: source_url } };
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [lead]);
  const [saved] = listCompanies(db);
  const score = scoreCompany(saved, today);
  const call = assessCall(saved, score, today);
  assert.equal(call.status, "ready");
  assert.equal(call.signal.type, "initiative");
  assert.equal(call.signal.url, url.href);
  assert.match(call.hook, /Ihrer Meldung.*KI-Weiterbildung/u);
  const growth = readCompanyInitiative(page("Wir haben unser Team in der Buchhaltung um drei Mitarbeitende erweitert."));
  assert.equal(growth.kind, "team_growth");
  assert.equal(readCompanyInitiative(page("Wir haben unser Team in der Buchhaltung nicht erweitert.")), null);
  assert.equal(readCompanyInitiative(page("Wir haben unser Team in der Produktion erweitert.")), null);
  const growing = { ...saved, business_identity: { ...saved.business_identity, digital_initiative: growth } };
  const growthCall = assessCall(growing, scoreCompany(growing, today), today);
  assert.equal(growthCall.status, "ready");
  assert.match(growthCall.hook, /Meldung zum Ausbau Ihres Teams/u);
  assert.equal(score.reasons.find(({ code }) => code === "corroboration").points, 0);
  const later = new Date(today.getTime() + 100 * 86_400_000);
  assert.equal(assessCall(saved, scoreCompany(saved, later), later).status, "review");
});

test("the company's own logistics offer beats IT keywords in its jobs, and a conflicting sector stays open", async () => {
  const pages = {
    "/": '<a href="/leistungen">Leistungen</a><a href="/impressum">Impressum</a><a href="/karriere">Karriere</a>',
    "/leistungen": "<h1>Leistungen</h1><p>Wir bieten Transportlogistik und Fracht für mittelständische Unternehmen.</p>",
    "/karriere": "<p>Wir entwickeln Software für die nächste Generation der Lagerverwaltung.</p>",
    "/impressum": "<h1>Impressum</h1><p>Beispiel Logistik GmbH</p><p>Musterstr. 15</p><p>10115 Berlin</p>" +
      "<p>Registergericht: Amtsgericht Charlottenburg</p><p>HRB 123456</p><p>Inhaberin: Erika Beispiel</p>" +
      "<h2>Kontakt</h2><p>+49 30 23125015</p><h2>Datenschutzbeauftragte</h2><p>Telefon: 030 123456</p>",
  };
  const found = await findWebsiteContacts(website, async (url) => pages[url.pathname] && { url, html: pages[url.pathname] },
    { deep: true, includeIdentity: true });
  const facts = await classifyBusiness(profile("foo"), found.industry_candidates, found.business_text);
  assert.equal(facts.industry.value, "Logistik und Transport");
  assert.equal(facts.it_core.value, false);
  assert.equal(facts.core_activity.source_url, website + "/leistungen");
  assert.equal(found.phone, phone);
  assert.equal(found.identity.management.value, management.value);
  assert.equal(found.identity.register_identity.value, "charlottenburg:HRB123456");
  const company = { ...profile("foo", { employee_count: 50, employee_count_as_of: year }),
    contact: { phone, phone_source_url: source_url }, sources: [], jobs: [vacancy("1")],
    business_identity: { ...found.identity, ...facts } };
  const call = assessCall(company, scoreCompany(company));
  assert.equal(call.status, "ready");
  assert.equal(call.icp_fit.status, "matched");
  assert.match(call.hook, /KI-Entwickler.*KI-Weiterbildung/);
  const { management: _optional, ...evidenceWithoutManagement } = company.business_identity;
  const noManagement = { ...company, business_identity: evidenceWithoutManagement };
  const qualified = assessCall(noManagement, scoreCompany(noManagement));
  assert.equal(qualified.status, "ready");
  assert.deepEqual(qualified.reasons, []);
  assert.equal(qualified.management, null);
  assert.equal(qualified.data_completeness.fields.management, false);
  const conflict = await classifyBusiness(profile("foo", { industries: ["Softwareentwicklung"] }),
    found.industry_candidates, found.business_text);
  const disputed = { ...company, business_identity: { ...found.identity, ...conflict } };
  assert.equal(conflict.industry, null);
  assert.equal(assessCall(disputed, scoreCompany(disputed)).status, "review");

  const it = { ...company, business_identity: { seat_country, management, industry: fact("Managed Service Provider") },
    jobs: [vacancy("1"), vacancy("2", "KI Projektleitung")] };
  assert.equal(scoreCompany(it).priority, "high");
  assert.equal(assessCall(it, scoreCompany(it)).status, "excluded");
  const unknown = { ...company, employee_count: null };
  assert.equal(assessCall(unknown, scoreCompany(unknown)).status, "review");
  const unverified = { ...company, contact: { phone } };
  assert.equal(assessCall(unverified, scoreCompany(unverified)).status, "review");
  for (const proof of [
    { parent_company: fact("Tochter einer Unternehmensgruppe") }, { closed: fact("Laufendes Insolvenzverfahren") },
    { closed: fact("Liquidation") }, { seat_country: fact("AT") },
  ]) {
    const excluded = { ...company, business_identity: { ...company.business_identity, ...proof } };
    assert.equal(assessCall(excluded, scoreCompany(excluded)).status, "excluded", JSON.stringify(proof));
  }
});

test("a vendor's software product takes precedence over the sector served", async () => {
  const url = new URL(website);
  const inspect = async (html) => {
    const page = { url, html };
    const parsed = websitePageData(page, url.hostname);
    return classifyBusiness(profile("foo", { industries: ["Gesundheitswesen"] }), [industryFact(page, parsed)].filter(Boolean),
      businessText(page, parsed));
  };
  const vendor = await inspect("<title>KI-Sprachassistent für Pflegedokumentation</title><p>Wir sind Healthcare-Experten.</p>");
  assert.equal(vendor.industry.value, "IT und Software");
  assert.equal(vendor.it_core.value, true);
  assert.equal(vendor.industry.source_url, url.href);
  const care = await inspect("<title>Beispiel Pflegedienst</title><p>Wir setzen einen KI-Sprachassistenten für die Dokumentation ein.</p>");
  assert.equal(care.industry.value, "Gesundheitswesen");
  assert.equal(care.it_core.value, false);
});

test("company product pages distinguish software and training providers from their customer industries", async () => {
  const classify = async (path, html) => {
    const page = { url: new URL(path, website), html };
    const parsed = websitePageData(page, page.url.hostname);
    return classifyBusiness(profile("product"), [industryFact(page, parsed)].filter(Boolean), businessText(page, parsed));
  };
  const training = await classify("/ueber-uns", "<p>Wir sind ein deutsches Weiterbildungs-Institut für den modernen Handel.</p>" +
    "<h1>Seminare für den E-Commerce</h1>");
  assert.equal(training.industry.value, "Bildung und Weiterbildung");
  const product = await classify("/products/twin", "<h1>AI &amp; Advanced Analytics for Equipment Management enabling Digital Twins.</h1>" +
    "<h2>Cutting-edge Decision Support for Real Estate Investors</h2>");
  assert.equal(product.industry.value, "IT und Software");
  const user = await classify("/unternehmen", "<p>Wir produzieren Bauteile in Lohnfertigung.</p>" +
    "<p>Wir verwenden AI &amp; Advanced Analytics for Equipment Management im eigenen Betrieb.</p>");
  assert.equal(user.industry.value, "Produktion und Industrie");
  assert.equal(user.it_core.value, false);
});

test("an explicit site offering supersedes a generic label and survives canonical SQLite reload", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const url = new URL("/leistungen", website);
  const page = { url, html: "<h1>Leistungen</h1><p>Wir bieten Paketversand für mittelständische Unternehmen an.</p>" +
    "<p>Wir nutzen ERP-Software für unsere eigenen Abläufe.</p>" };
  const parsed = websitePageData(page, url.hostname);
  const imported = profile("Q317", { industries: ["Marketing und Kommunikation"], employee_count: 45,
    employee_count_as_of: year, evidence: [{ field: "industry", value: "Marketing und Kommunikation" }] });
  const facts = await classifyBusiness(imported, [industryFact(page, parsed)], businessText(page, parsed));
  assert.equal(facts.industry.value, "Logistik und Transport");
  assert.equal(facts.core_activity.source_url, url.href);
  assert.equal(facts.industry_rationale.competing[0].value, "Marketing und Kommunikation");
  const lead = { profile: imported, jobs: [vacancy("1")], businessIdentity: { ...facts, seat_country, management },
    webContact: { phone, phone_source_url: source_url } };
  const run = startRun(db, "combined", 2);
  const candidates = [
    { ...lead, source: "wikidata" },
    { ...lead, source: "arbeitnow", profile: { ...imported, external_id: "logistik" }, jobs: [vacancy("2", "KI-Projektleitung")] },
  ];
  const preview = saveCollection(db, run, "combined", candidates, { preview: true });
  assert.equal(preview.length, 1);
  assert.equal(qualificationMetrics(preview).ready, 1);
  assert.equal(listCompanies(db).length, 0);
  assert.equal(db.prepare("SELECT status FROM pipeline_runs WHERE id = ?").get(run.id).status, "running");
  saveCollection(db, run, "combined", candidates);
  const [saved] = listCompanies(db);
  assert.deepEqual(saved.industries, ["Logistik und Transport"]);
  assert.equal(saved.business_identity.industry_rationale.competing[0].source_url, source_url);
  assert.equal(saved.contact.email, null);
  assert.equal(saved.jobs.length, 2);
  assert.equal(qualificationMetrics([saved]).ready, 1);
});

// DEDUPLICATION: Match on the register identity and check the canonical view retains its separate
// history, vacancies and call evidence.
test("cross-provider register match preserves identity, each vacancy, history and the current call export fields", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const register_identity = fact(registerKey("HRB 123456", "Amtsgericht Charlottenburg"));
  const wiki = { profile: profile("Q101", { employee_count: 75, employee_count_as_of: year,
    evidence: [{ field: "industry", value: "Logistik" }, { field: "seat_country", value: "DE" }] }),
  businessIdentity: { register_identity, seat_country } };
  const job = { profile: profile("logistik", { name: "Beispiel Logistik Gesellschaft mit beschränkter Haftung" }),
    jobs: [vacancy("job1"), vacancy("job2", "Leitung KI-Projekte")], businessIdentity: { register_identity } };
  const first = saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [wiki]);
  const createdAt = listCompanies(db)[0].first_seen_at;
  assert.deepEqual(first.newCompanyIds, first.companyIds);
  const second = saveCollection(db, startRun(db, "arbeitnow", 1), "arbeitnow", [job]);
  assert.equal(second.newCompanies, 0);
  assert.deepEqual(second.newCompanyIds, []);
  const [unified] = listCompanies(db);
  assert.equal(listCompanies(db).length, 1);
  assert.deepEqual(unified.sources.map(({ source }) => source), ["wikidata", "arbeitnow"]);
  assert.equal(unified.jobs.length, 2);
  assert.equal(scoreCompany(unified).reasons[0].points, 15);
  assert.equal(assessCall(unified, scoreCompany(unified)).status, "review");

  updateCompanyResearch(db, unified.id, website, { profile: unified, jobs: [vacancy("website:new", "Digitalisierung")],
    businessIdentity: { management }, webContact: { phone, phone_source_url: source_url },
    webHeadcount: { count: 50, observed_on: new Date().toISOString().slice(0, 10), source_url } });
  const [updated] = listCompanies(db);
  assert.equal(updated.first_seen_at, createdAt);
  assert.equal(scoreCompany(updated).reasons[0].points, 15);
  assert.equal(updated.jobs.length, 3);
  assert.equal(qualificationMetrics([updated]).ready, 1);
  assert.ok(updated.business_identity.management.checked_at);
  assert.ok(updated.contact.phone_checked_at);
  assert.equal(saveCollection(db, startRun(db, "arbeitnow", 1), "arbeitnow", [job]).newCompanies, 0);
  assert.equal(listCompanies(db).length, 1);
  assert.ok(unlinkEmployer(db, unified.linked_employers[0].id));
  saveCollection(db, startRun(db, "arbeitnow", 1), "arbeitnow", [job]);
  assert.equal(listCompanies(db).length, 2);
});

// IDENTITY MATCHING: A shared telephone and website can arise for separate legal entities. Record
// an ambiguity rather than merging their data.
test("shared domains and switchboards alone only flag a possible duplicate", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const a = profile("one");
  const b = profile("two", { name: "Zweite Logistik GmbH" });
  saveCollection(db, startRun(db, "arbeitnow", 2), "arbeitnow", [{ profile: a }, { profile: b }]);
  const rows = listCompanies(db);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].business_identity.dedup_review.candidates, [{ id: rows[1].id, name: b.name }]);
  const registered_address = fact("Musterstraße 5, 10115 Berlin");
  assert.equal(compareCompanyIdentity({ ...a, business_identity: { registered_address } },
    { ...a, name: "Beispiel Logistk GmbH", business_identity: { registered_address } }), "match");
  assert.equal(compareCompanyIdentity({ ...a, business_identity: { register_identity: fact("berlin:HRB12") } },
    { ...a, business_identity: { register_identity: fact("berlin:HRB123") } }), "distinct");
  assert.ok(reviewCompanyPair(db, rows[0].id, rows[1].id, false));
  assert.equal(listCompanies(db)[0].business_identity.dedup_review, undefined);
  assert.equal(listCompanies(db).length, 2);
});

test("Exa budgets are scoped per run and successful searches are cached across runs", async () => {
  let requests = 0;
  const client = createExaClient({ exaApiKey: "test", exaMaxSearches: 1, exaMaxAnswers: 0 }, async () => {
    requests++;
    return Response.json({ results: [{ url: source_url }] });
  });
  const first = client.run();
  await first.search("Impressum");
  await first.search("Kontakt");
  assert.equal(requests, 1);
  assert.equal(first.summary().estimated_usd, 0.004);
  const second = client.run();
  assert.equal((await second.search("impressum")).results.length, 1);
  assert.equal(second.summary().estimated_usd, 0);
  await second.search("Kontakt");
  assert.equal(requests, 2);
});
