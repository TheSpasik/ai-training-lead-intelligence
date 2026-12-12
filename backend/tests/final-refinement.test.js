/**
 * QUALIFICATION: Protect first-party evidence, live vacancy semantics, qualification and
 * persistence edge cases.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { readAtsBoard } from "../app/collectors/vacancies/ats-postings.js";
import { collectEmployerPostings } from "../app/collectors/vacancies/company-careers.js";
import { collectHostedPostings } from "../app/collectors/vacancies/hosted-careers.js";
import { companyWebsiteJobs } from "../app/collectors/vacancies/structured-jobs.js";
import { descriptionSignals } from "../app/collectors/vacancies/signals.js";
import { industryFact, businessText } from "../app/collectors/evidence/industry.js";
import { findWebsiteContacts, websitePageData } from "../app/collectors/websites/website-contacts.js";
import { businessIdentity } from "../app/collectors/evidence/business-identity.js";
import { classifyBusiness } from "../app/services/research/business-classification.js";
import { refreshCompanyResearch } from "../app/services/research/company-refresh.js";
import { assessCall, assessCompany } from "../app/services/qualification/call-list.js";
import { scoreCompany } from "../app/services/qualification/scoring.js";
import { openDatabase } from "../app/storage/connection.js";
import { deleteCompany, listCompanies, saveCollection, startRun } from "../app/storage/database.js";

const website = "https://beispiel-betrieb.example.com";
const name = "Beispiel Logistik GmbH";
const now = new Date();
const date = now.toISOString();
const fact = (value) => ({ value, source_url: website + "/impressum" });
const profile = {
  name, website, industries: ["Logistik und Transport"], employee_count: 38, employee_count_as_of: date.slice(0, 4),
  employee_count_source_url: website + "/unternehmen", sources: [{ source: "fixture", source_url: website, evidence: [] }],
  contact: { phone: "+493023125015", phone_source_url: website + "/impressum" },
  business_identity: { seat_country: fact("DE"), core_activity: { value: "Wir transportieren Lebensmittel", source_url: website + "/unternehmen" } },
};
const vacancy = (overrides = {}) => ({ external_id: "website:fixture", title: "KI für den Kundenservice", location: "Berlin",
  published_at: date, source_url: website + "/karriere/ki", signals: ["ai"], ...overrides });
const assess = (overrides, checkedAt = now) => {
  const row = { ...profile, ...overrides };
  const score = scoreCompany(row, checkedAt);
  return { score, call: assessCall(row, score, checkedAt) };
};

// BUYING SIGNALS: Use the same availability evidence across date cases to ensure active status
// never becomes a publication freshness bonus.
test("active observations support undated and long-open roles without adding publication freshness", () => {
  const active = { active_verified_at: date, activity_source: "workingstudentjobs" };
  const job = vacancy({ ...active, published_at: null });
  const { call, score } = assess({ jobs: [job] });
  assert.equal(call.status, "ready");
  assert.equal(call.signal.observed_on, null);
  assert.equal(call.signal.verified_active_at, date);
  assert.match(call.hook, /aktuell ausgeschriebenen Stelle/u);
  assert.doesNotMatch(call.hook, /vom|seit Kurzem/u);
  assert.equal(score.reasons.find(({ code }) => code === "freshness").points, 0);

  assert.equal(assess({ jobs: [{ ...job, active_verified_at: null, last_seen_at: date }] }).call.status, "review");
  assert.equal(assess({ jobs: [{ ...job, expires_at: "2020-01-01" }] }).call.status, "review");
  assert.equal(assess({ jobs: [{ ...job, active_verified_at: "2020-01-01" }] }).call.status, "review");
  const longOpen = vacancy({ ...active, published_at: "2020-01-01", title: "Assistenz für das Büro", signals: [] });
  assert.equal(assess({ jobs: [{ ...longOpen, active_verified_at: null }] }).call.status, "review");
  assert.match(assess({ jobs: [longOpen] }).call.hook, /seit Längerem offenen Stelle/u);
});

test("only material ICP and call evidence can block readiness", () => {
  const job = vacancy();
  const lostSite = { ...profile.business_identity, website_unavailable: fact(true) };
  const coreWithoutLabel = assess({ industries: [], website: null, business_identity: lostSite, jobs: [job] }).call;
  assert.equal(coreWithoutLabel.status, "ready");
  assert.ok(coreWithoutLabel.notes.includes("Geschäftsführung nicht ermittelt"));
  assert.equal(coreWithoutLabel.contact_review, "not_reviewed");
  const robots = assess({ jobs: [vacancy({ title: "KI-gestützte Steuerung von Schweißrobotern" })] }).call;
  assert.equal(robots.status, "review");
  assert.equal(robots.search_criteria.office, false);
  assert.equal(assess({ employee_count: 250, jobs: [job], website: null }).call.status, "excluded");
  assert.equal(assess({ employee_count: null, jobs: [job] }).call.status, "review");
});

test("training benefits need evidence and syndicated copies do not supply corroboration", () => {
  assert.deepEqual(descriptionSignals("Keine Erfahrung mit KI erforderlich. Wir realisieren Kundenprojekte für unsere Kunden mit ERP.", []), {});
  const training = descriptionSignals("<p>Wir bieten ein jährliches Weiterbildungsbudget für Mitarbeitende.</p>", []);
  assert.match(training.training, /Weiterbildungsbudget/u);
  const role = vacancy({ title: "Assistenz im Büro", signals: [] });
  const duplicated = assess({ jobs: [role, { ...role, external_id: "copy", title: "Assistenz im Büro (m/w/d)" }] });
  assert.equal(duplicated.call.signal, null);
  const benefit = assess({ jobs: [role], business_identity: { ...profile.business_identity,
    training_benefit: { value: training.training, source_url: website + "/karriere", checked_at: date } } }).call;
  assert.equal(benefit.status, "ready");
  assert.equal(benefit.signal.type, "training_benefit");
  assert.equal(benefit.signal.observed_on, null);
});

test("Personio confirms live tenant postings without using creation dates or sibling companies", async () => {
  const base = "https://beispiel.jobs.personio.de/";
  const feed = `<workzag-jobs>
    <position><id>42</id><subcompany>${name}</subcompany><office>Berlin</office><name>ERP Sachbearbeitung</name><createdAt>2020-01-01</createdAt></position>
    <position><id>43</id><subcompany>Andere GmbH</subcompany><office>Berlin</office><name>ERP Sachbearbeitung</name></position>
    <position><id>44</id><subcompany>${name}</subcompany><office>Paris</office><name>ERP Sachbearbeitung</name></position>
  </workzag-jobs>`;
  const postings = await collectHostedPostings([base], async () => null, new URL(website), {
    employer: name,
    readBoard: (url, board, employer) => readAtsBoard(url, board, employer, { readXml: async (target) => {
      assert.equal(target.href, base + "xml");
      return { html: feed };
    } }),
  });
  const jobs = companyWebsiteJobs(postings, name, website);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].published_at, null);
  assert.equal(jobs[0].activity_source, "personio");
  assert.equal(jobs[0].source_url, base + "job/42");
});

test("a branded careers index and directly linked vacancy are both researched within the first-party scope", async () => {
  const index = website + "/ueber-uns/karriere-bei-beispiel";
  const detail = website + "/jobs/erp-sachbearbeitung";
  const linked = website + "/jobs/assistenz-einkauf";
  const html = (heading) => '<main><h1>' + heading + '</h1><p>Arbeitsort: Berlin</p><p>Jetzt bewerben</p></main>';
  const pages = new Map([
    [website + "/", '<a href="' + index + '">Für Bewerber</a><a href="' + detail + '">ERP Sachbearbeitung</a>'],
    [index, '<main><h1>Karriere</h1><a href="' + linked + '">Assistenz Einkauf</a></main>'],
    [detail, html("ERP Sachbearbeitung")],
    [linked, html("Assistenz Einkauf")],
  ]);
  const visited = [];
  const read = async (url) => {
    visited.push(url.href);
    return pages.has(url.href) ? { url, html: pages.get(url.href) } : null;
  };
  const facts = await findWebsiteContacts(website, read, { deep: true, includeIdentity: true, includePostings: true, employer: name });
  assert.ok(visited.includes(detail));
  assert.ok(visited.includes(index));
  assert.ok(facts.officialCareerLinks.includes(detail));
  const posts = await collectEmployerPostings([index, detail, "https://unrelated.example/jobs/erp"], new URL(website), name, read, true, "Berlin");
  assert.deepEqual(new Set(posts.postings.map(({ page }) => page.href)), new Set([detail, linked]));
  assert.ok(visited.every((href) => href.startsWith(website)));
});

test("company pages can correct headcount without scheduling a new headcount crawl", async () => {
  const homepage = website + "/";
  const visited = [];
  const found = await findWebsiteContacts(website, async (url) => {
    visited.push(url.href);
    return url.href === homepage ? { url, html: "<main><p>Unser Unternehmen beschäftigt 135 Mitarbeitende.</p></main>" } : null;
  }, { deep: true, includeIdentity: true, includeHeadcount: false, employer: name });
  assert.equal(found.headcount.count, 135);
  assert.equal(found.headcount.source_url, homepage);
  assert.ok(visited.length <= 8);
});

test("an official careers index plus a live application confirms an undated HTML vacancy", async () => {
  const index = website + "/karriere";
  const detail = index + "/kaufmaennische-assistenz";
  const closed = index + "/vertrieb";
  const pages = new Map([
    [index, '<main><h1>Unsere offenen Stellen</h1><a href="/karriere/kaufmaennische-assistenz">Kaufmännische Assistenz</a><a href="/karriere/vertrieb">Vertrieb</a></main>'],
    [detail, '<main><h1>Kaufmännische Assistenz</h1><p>Arbeitsort: Berlin</p><p>Wir implementieren ERP im Kundenservice.</p><a href="/bewerben">Jetzt bewerben</a></main>'],
    [closed, '<main><h1>Vertrieb</h1><p>Arbeitsort: Berlin</p><p>Die Stelle ist bereits besetzt.</p><a href="/bewerben">Jetzt bewerben</a></main>'],
  ]);
  const read = async (url) => pages.has(url.href) ? { url, html: pages.get(url.href) } : null;
  const result = await collectEmployerPostings([index], new URL(website), name, read, true, "Berlin");
  const jobs = companyWebsiteJobs(result.postings, name, website);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].published_at, null);
  assert.match(jobs[0].signal_context.erp, /ERP im Kundenservice/u);
  assert.equal(assess({ jobs }, new Date()).call.status, "ready");
});

// INDUSTRY: Separate a company selling software from an employer describing use of that technology
// in its own work.
test("official offer headings distinguish software sales from using software internally", async () => {
  async function classify(html) {
    const page = { url: new URL(website), html };
    const parsed = websitePageData(page, page.url.hostname);
    return classifyBusiness({ name }, [industryFact(page, parsed)].filter(Boolean), businessText(page, parsed));
  }
  assert.equal((await classify("<h2>SAP Beratung für Ihre Intralogistik</h2>")).industry.value, "IT und Software");
  assert.equal((await classify("<h1>Managed PHP cloud hosting</h1>")).it_core.value, true);
  const industrial = await classify("<main><h1>Technische Kunststoffe</h1><p>Wir setzen SAP-Software für unsere eigenen Abläufe ein.</p></main>");
  assert.equal(industrial.industry.value, "Produktion und Industrie");
  assert.equal(industrial.it_core.value, false);
});

test("official pages establish a seat only for the same legal entity", () => {
  const homepage = { url: new URL(website), html: "<p>Der Firmensitz der Beispiel Logistik GmbH ist in Deutschland.</p>" };
  const parsed = websitePageData(homepage, homepage.url.hostname);
  assert.equal(businessIdentity(homepage, parsed, name).seat_country.value, "DE");
  assert.equal(businessIdentity(homepage, parsed, "Beispiel Logistik AG").seat_country, undefined);
  const imprint = { url: new URL("/impressum", website), html:
    "<h1>Impressum</h1><p>Beispiel Logistik GmbH</p><p>10557 Berlin</p><p>Registergericht</p><p>Amtsgericht Charlottenburg</p><p>HRB 123456 B</p>" };
  const identity = businessIdentity(imprint, websitePageData(imprint, imprint.url.hostname));
  assert.equal(identity.register_identity.value, "charlottenburg:HRB123456B");
  assert.equal(identity.city.value, "Berlin");
});

test("inconclusive research preserves a verified core activity without a normalized industry", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const entry = { ...profile, industries: [], external_id: "Q45203", normalized_name: name.toLowerCase(), domain: "beispiel-betrieb.example.com",
    source_url: website, country_code: "DE", evidence: [] };
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{ profile: entry, jobs: [vacancy()],
    webContact: profile.contact, businessIdentity: profile.business_identity }]);
  const refreshed = await refreshCompanyResearch(db, {}, {
    companyId: listCompanies(db)[0].id, fetchImpl: async () => new Response(null, { status: 503 }),
    websiteLookup: async () => ({ identity: { website_unavailable: fact(true) } }),
  });
  assert.equal(refreshed.company.call.status, "ready");
  assert.equal(refreshed.company.business_identity.core_activity.value, "Wir transportieren Lebensmittel");
});

// HEADCOUNT: The structured provider stores a numeric quantity while the cited publication says it
// is approximate. Refresh must preserve the caveat.
test("refresh cannot promote a Wikidata lead whose cited headcount is approximate", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const qid = "Q45203";
  const source = "https://fachpresse.example.com/unternehmensportraet";
  const reference = { entities: { [qid]: { claims: { P1128: [{
    mainsnak: { datavalue: { value: { amount: "+38" } } },
    qualifiers: { P585: [{ datavalue: { value: { time: "+" + date } } }] },
    references: [{ snaks: { P854: [{ datavalue: { value: source } }] } }],
  }] } } } };
  const seed = { ...profile, external_id: qid, normalized_name: name.toLowerCase(), domain: "beispiel-betrieb.example.com",
    source_url: "https://www.wikidata.org/wiki/" + qid, country_code: "DE", evidence: [] };
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{ profile: seed, jobs: [vacancy()],
    webContact: profile.contact, businessIdentity: { seat_country: fact("DE") } }]);
  assert.equal(assessCompany(listCompanies(db)[0]).call.status, "review");

  const result = await refreshCompanyResearch(db, {}, {
    fetchImpl: async (target) => target.hostname === "www.wikidata.org" ? Response.json(reference) : new Response(null, { status: 404 }),
    websiteLookup: async () => ({ identity: profile.business_identity }),
    readPage: async (url) => url.href === source ? { url, html: "<h1>" + name + "</h1><p>Mitarbeiter: ca. 38</p>" } : null,
  });
  const [stored] = listCompanies(db).map(assessCompany);
  assert.equal(stored.call.status, "review");
  assert.equal(stored.call.qualification_checks.size, false);
  assert.equal(stored.business_identity.employee_conflict.kind, "approximate_reference");
  assert.equal(stored.business_identity.employee_conflict.source_url, source);
  assert.equal(result.refresh.newly_ready, 0);
});

test("active dates survive SQLite and canonical deletion removes evidence from both sources", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const seeded = { ...profile, external_id: "Q45203", normalized_name: name.toLowerCase(), domain: "beispiel-betrieb.example.com",
    source_url: website, country_code: "DE", evidence: [{ field: "seat_country", value: "DE" }] };
  const job = vacancy({ published_at: null, active_verified_at: date, activity_source: "employer_listing" });
  const businessIdentity = { register_identity: fact("berlin:HRB123ABC") };
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{ profile: seeded, jobs: [job], businessIdentity }]);
  const secondary = { ...seeded, external_id: "beispiel-logistik", source_url: website + "/jobs" };
  saveCollection(db, startRun(db, "arbeitnow", 1), "arbeitnow", [{
    profile: secondary, jobs: [{ ...job, external_id: "arbeitnow:fixture", source_url: website + "/jobs" }], businessIdentity,
  }]);
  const [stored] = listCompanies(db);
  assert.equal(listCompanies(db).length, 1);
  assert.equal(stored.sources.length, 2);
  assert.equal(stored.jobs[0].active_verified_at, date);
  assert.equal(stored.jobs[0].published_at, null);
  assert.ok(stored.jobs[0].first_seen_at);
  assert.ok(scoreCompany(stored, now));
  assert.ok(assessCall(stored, scoreCompany(stored, now), now));
  assert.equal(deleteCompany(db, stored.id), true);
  assert.equal(deleteCompany(db, stored.id), false);
  for (const table of ["companies", "source_records", "job_postings", "job_signal_context", "evidence"]) {
    assert.equal(db.prepare(`SELECT count(*) AS total FROM ${table}`).get().total, 0);
  }
});
