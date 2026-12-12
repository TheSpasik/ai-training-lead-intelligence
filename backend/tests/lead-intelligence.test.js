/**
 * DISCOVERY: Cover source import, API behavior, repeat discovery and local persistence with
 * deterministic fixtures.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { normalizeJobs } from "../app/collectors/vacancies/arbeitnow.js";
import { fetchWikidata, normalizeWikidata } from "../app/collectors/companies/wikidata.js";
import { findWebsiteContacts } from "../app/collectors/websites/website-contacts.js";
import { defaultModel } from "../app/config/runtime.js";
import { clearDatabase, listCompanies, saveCollection, startRun } from "../app/storage/database.js";
import { linkEmployer } from "../app/storage/company-links.js";
import { openDatabase } from "../app/storage/connection.js";
import { createApp } from "../app/api/app.js";
import { runImport } from "../app/services/imports/pipeline.js";
import { scoreCompany } from "../app/services/qualification/scoring.js";
import { importOptions } from "../app/api/validation.js";

const config = {
  wikidataEndpoint: "https://query-next.wikidata.org/sparql",
  wikidataUserAgent: "AITrainingLeadIntelligence/test",
  discoverySources: ["arbeitnow", "wikidata"],
  ollamaModel: defaultModel,
};
const response = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const bindings = (...rows) => ({ results: { bindings: rows } });

function row(qid, fields = {}) {
  return Object.fromEntries(Object.entries({
    company: `http://www.wikidata.org/entity/${qid}`, ...fields,
  }).map(([key, value]) => [key, { value }]));
}

function posting(slug, title, { days = 1, location = "Berlin" } = {}) {
  return {
    company_name: "Beispiel Logistik GmbH", title, location,
    url: `https://www.arbeitnow.com/jobs/companies/beispiel-logistik/${slug}`,
    description: "Private contact: private@example.invalid",
    created_at: Math.floor(Date.now() / 1000) - days * 86_400,
  };
}

function withDatabase(t) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  return db;
}

test("normalizes URLs, sparse companies and date precision", () => {
  const [company, sparse] = normalizeWikidata(bindings(
    row("Q99101", { companyLabel: "Übungsfirma  GmbH", website: "https://www.Example.invalid/de/", employees: "37.0",
      employeeDate: "2017-01-01T00:00:00Z", datePrecision: "9" }),
    row("Q99101", { employees: "42.0", employeeDate: "2024-05-01T00:00:00Z", datePrecision: "10" }),
    row("Q99102", { website: "javascript:alert(1)" }),
  ));
  assert.equal(company.domain, "example.invalid");
  assert.equal(company.normalized_name, "übungsfirma gmbh");
  assert.equal(company.employee_count, 42);
  assert.equal(company.employee_count_as_of, "2024-05");
  assert.equal(sparse.employee_count, null);
  assert.equal(sparse.website, null);
});

test("conflicting headcounts stay unknown until a preferred statement breaks the tie", () => {
  const date = "2024-05-01T00:00:00Z";
  const conflicting = row("Q99001", { employees: "42", employeeDate: date });
  const other = row("Q99001", { employees: "55", employeeDate: date });
  assert.equal(normalizeWikidata(bindings(conflicting, other))[0].employee_count, null);
  conflicting.employeeRank = { value: "http://wikiba.se/ontology#PreferredRank" };
  assert.equal(normalizeWikidata(bindings(conflicting, other))[0].employee_count, 42);
});

test("discovery follows the stored cursor and refresh rechecks the oldest known QID", async (t) => {
  const db = withDatabase(t);
  const mockFetch = async (url, options) => {
    const query = url.searchParams.get("query");
    assert.equal(options.headers.Accept, "application/sparql-results+json");
    if (query.includes("VALUES")) {
      assert.match(query, /wd:Q99101/);
      return response(bindings(row("Q99101", { companyLabel: "Updated" })));
    }
    if (query.includes("FILTER(STR")) {
      assert.match(query, /entity\/Q99101/);
      return response(bindings(row("Q99102", { companyLabel: "Second" })));
    }
    return response(bindings(row("Q99101", { companyLabel: "First" })));
  };
  const first = await runImport(db, config, { source: "wikidata", limit: 1 }, mockFetch);
  const second = await runImport(db, config, { source: "wikidata", limit: 1 }, mockFetch);
  const refresh = await runImport(db, config, { source: "wikidata", limit: 1, mode: "refresh" }, mockFetch);
  assert.deepEqual([first.new_companies, second.new_companies, refresh.new_companies], [1, 1, 0]);
  const [updated, recent] = listCompanies(db);
  assert.equal(updated.name, "Updated");
  assert.equal(recent.name, "Second");
  assert.deepEqual(updated.sources[0].evidence.filter((item) => item.field === "name").map((item) => item.value), ["First", "Updated"]);
});

test("refresh preserves the original observation key and does not create duplicates", async (t) => {
  const db = withDatabase(t);
  const profile = normalizeWikidata(bindings(row("Q99101", { companyLabel: "Müller" })))[0];
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{ profile }]);
  const name = db.prepare("SELECT * FROM evidence WHERE field = 'name'").get();
  assert.equal(name.content_key, '["name", "Müller", null]');
  await runImport(db, config, { source: "wikidata", limit: 1, mode: "refresh" },
    async () => response(bindings(row("Q99101", { companyLabel: "Müller" }))));
  const [saved] = listCompanies(db);
  assert.equal(saved.sources[0].evidence.length, 2);
  assert.equal(saved.sources[0].evidence[1].first_seen_at, name.first_seen_at);
});

test("respects long Retry-After and records the failed run", async (t) => {
  const db = withDatabase(t);
  let tries = 0;
  const result = await runImport(db, config, { source: "wikidata" }, async () => {
    tries++;
    return response({}, 429, { "Retry-After": "60" });
  });
  assert.equal(tries, 1);
  assert.equal(result.status, "failed");
  assert.match(result.error, /429/);
  assert.equal(db.prepare("SELECT status FROM pipeline_runs WHERE id = ?").get(result.run_id).status, "failed");
});

test("a transient source error retries once", async () => {
  let tries = 0;
  const result = await fetchWikidata(config, { limit: 1 }, async () => {
    tries++;
    return tries === 1 ? response({}, 503) : response(bindings());
  });
  assert.deepEqual(result, []);
  assert.equal(tries, 2);
});

test("Wikidata reports a timeout after a single retry", async () => {
  let tries = 0;
  await assert.rejects(fetchWikidata(config, { limit: 1 }, async (_url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    tries++;
    throw new DOMException("Fixture timeout", "TimeoutError");
  }), /TimeoutError/);
  assert.equal(tries, 2);
});

test("malformed or invalid source data fails instead of appearing as an empty successful import", async () => {
  await assert.rejects(fetchWikidata(config, { limit: 5 }, async () => response(bindings({}))), /invalid SPARQL/);
});

test("Arbeitnow drops descriptions, duplicate postings and outside locations", () => {
  const job = posting("ki", "Projektmanager KI und Prozessautomatisierung");
  const jobs = normalizeJobs({ data: [job, job, posting("foreign", "KI", { location: "Vienna" }),
    { ...job, url: "https://example.invalid/jobs/companies/employer/job" }] }, 25);
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].signals, ["ai", "automation"]);
  assert.ok(!JSON.stringify(jobs).includes("private@example.invalid"));
});

test("live company contacts use current organization-level evidence and stay separate from demo profiles", async (t) => {
  const db = withDatabase(t);
  const fields = { companyLabel: "Beispiel Logistik", website: "https://www.example.invalid" };
  await runImport(db, config, { source: "wikidata" }, async (url) => {
    assert.match(url.searchParams.get("query"), /wdt:P968/);
    assert.match(url.searchParams.get("query"), /wdt:P1329/);
    return response(bindings(
      row("Q99101", { ...fields, companyEmail: "mailto:kontakt@example.invalid", companyPhone: "+49 (0)30 23125017" }),
      row("Q99101", { ...fields, companyEmail: "mailto:someone@example.invalid" }),
      row("Q99101", { ...fields, companyEmail: "mailto:info@example.invalid.invalid" }),
    ));
  });
  const [original] = listCompanies(db);
  assert.equal(original.is_demo, false);
  assert.equal(original.contact.email, "kontakt@example.invalid");
  assert.equal(original.contact.phone, "+493023125017");
  assert.equal(original.contact.phone_source_url, original.sources[0].source_url);
  assert.equal(original.contact.phone_checked_at, original.sources[0].last_seen_at);
  assert.equal(original.sources[0].evidence.filter((item) => item.field.startsWith("contact_")).length, 2);

  // Move the first snapshot into the past so the test does not depend on millisecond timing.
  db.exec("UPDATE source_records SET last_seen_at = '2024-01-01'; UPDATE evidence SET last_seen_at = '2024-01-01';");
  await runImport(db, config, { source: "wikidata", mode: "refresh" }, async () => response(bindings(row("Q99101", fields))));
  assert.equal(listCompanies(db)[0].contact, null);
  assert.equal(listCompanies(db)[0].sources[0].evidence.filter((item) => item.field.startsWith("contact_")).length, 2);
});

test("Arbeitnow uses a declared website or a confirmed employer link for generic mailboxes", async (t) => {
  const db = withDatabase(t);
  const job = posting("ki", "KI Entwicklung");
  job.description = `<a href="https://example.invalid">Company website</a>
    <p>info@other.invalid, person@example.invalid, jobs@careers.example.invalid</p>
    <p>Zentrale: +49 30 23125018</p><p>Recruiter: <a href="tel:+493023125019">+493023125019</a></p>`;
  const collectJob = () => runImport(db, config, { source: "arbeitnow" }, async () => response({ data: [job] }));
  await collectJob();
  const [employer] = listCompanies(db);
  assert.equal(employer.website, "https://example.invalid");
  assert.equal(employer.contact.email, "jobs@careers.example.invalid");
  assert.equal(employer.contact.phone, "+493023125018");
  assert.equal(employer.contact.phone_source_url, employer.sources[0].source_url);
  assert.ok(!JSON.stringify(employer).match(/info@other|person@example|23125019|Company website/));

  await runImport(db, config, { source: "wikidata" }, async () => response(bindings(
    row("Q99101", { companyLabel: "Beispiel Logistik", website: "https://example.invalid" }),
  )));
  linkEmployer(db, employer.id, "Q99101");
  job.description = '<a href="mailto:office@example.invalid">Office</a>';
  db.exec("UPDATE source_records SET last_seen_at = '2024-01-01'; UPDATE evidence SET last_seen_at = '2024-01-01';");
  await collectJob();
  assert.equal(listCompanies(db)[0].contact.email, "office@example.invalid");
  assert.equal(listCompanies(db)[0].contact.phone, null);
});

// DATABASE: Put a bad row after a valid record to check that the import is atomic even after a
// partial write attempt.
test("failed batches roll back prior writes", (t) => {
  const db = withDatabase(t);
  const [a, b] = normalizeWikidata(bindings(row("Q99101"), row("Q99102")));
  const run = startRun(db, "wikidata", 2);
  assert.throws(() => saveCollection(db, run, "wikidata", [{ profile: a }, { profile: { ...b, name: null } }]));
  assert.deepEqual(listCompanies(db), []);
});

test("score uses distinct job evidence and ignores old postings", async (t) => {
  const db = withDatabase(t);
  await runImport(db, config, { source: "arbeitnow" }, async () => response({ data: [
    posting("ai", "KI und Automatisierung"), posting("duplicate", "KI und Automatisierung!"),
    posting("generic", "Sachbearbeitung"), posting("old", "Learning and Development", { days: 95 }),
  ] }));
  const [company] = listCompanies(db);
  assert.equal(company.country_code, null);
  const score = scoreCompany(company);
  assert.equal(score.total, 55);
  assert.equal(score.priority, "medium");
  assert.equal(score.needs_review, true);
  assert.equal(score.reasons.find((reason) => reason.code === "corroboration").status, "unknown");
  assert.equal(score.reasons.find((reason) => reason.code === "training").status, "unknown");
  await runImport(db, config, { source: "arbeitnow" }, async () => response({ data: [posting("rpa", "Projektleitung RPA")] }));
  const corroborated = scoreCompany(listCompanies(db)[0]);
  assert.equal(corroborated.total, 70);
  assert.equal(corroborated.priority, "high");
  const genericOnly = scoreCompany({ ...company, jobs: company.jobs.filter((job) => job.title === "Sachbearbeitung") });
  assert.equal(genericOnly.total, 0);
  assert.equal(genericOnly.priority, "low");
  assert.equal(genericOnly.needs_review, true);
  assert.equal(scoreCompany({ ...company, jobs: [] }).priority, "review");
});

test("website contact lookup follows company pages and accepts organizational channels only", async () => {
  const pages = new Map([
    ["https://www.beispiel-gmbh.example.com/", `<a href="https://unrelated.test/kontakt">Kontakt</a>
      <a href="http://127.0.0.1/">Kontakt</a><a href="/kontakt#hinweis">Ansprechpartner</a>`],
    ["https://www.beispiel-gmbh.example.com/kontakt", `<a href="mailto:anna@beispiel-gmbh.example.com">Anna</a>
      <a href="mailto:info@beispiel-gmbh.example.com.other.invalid">Other domain</a><p>kunden.service&#64;beispiel-gmbh.example.com</p>
      <p>Fax: <a href="tel:+493023125900">030 23125900</a></p><a href="tel:+491713920099">Mobil</a>
      <p>Telefon: +49 (0)30 23125001</p>`],
  ]);
  const visited = [];
  const lookup = (url) => {
    visited.push(url.href);
    return Promise.resolve(pages.has(url.href) ? { url, html: pages.get(url.href) } : null);
  };
  assert.deepEqual(await findWebsiteContacts("https://www.beispiel-gmbh.example.com/", lookup), {
    email: "kunden.service@beispiel-gmbh.example.com", phone: "+493023125001",
    email_source_url: "https://www.beispiel-gmbh.example.com/kontakt", phone_source_url: "https://www.beispiel-gmbh.example.com/kontakt",
  });
  assert.deepEqual(visited, ["https://www.beispiel-gmbh.example.com/", "https://www.beispiel-gmbh.example.com/kontakt", "https://www.beispiel-gmbh.example.com/impressum"]);
  assert.equal(await findWebsiteContacts("https://127.0.0.1/", lookup), null);

  pages.set("https://www.beispiel-gmbh.example.com/kontakt", '<a href="/kontakte/standorte">Standorte</a>');
  pages.set("https://www.beispiel-gmbh.example.com/kontakte/standorte", `<p>Zentrale: +49 30 23125001</p>
    <p>Telefon Vertrieb: <a href="tel:+493023125002">+49 30 23125002</a></p><p>Telefon: +49 30 23125002</p>`);
  const found = await findWebsiteContacts("https://www.beispiel-gmbh.example.com/", lookup, {
    deep: true, includeResearchEvidence: true,
  });
  assert.equal(found.phone, "+493023125001");
  assert.match(found.phone_source_url, /kontakt.*\/standorte$/);
});

// DEDUPLICATION: Repeat a search after a maximum-sized batch to check that saved identities do not
// take additional new slots.
test("combined search saves 100 canonical profiles, then saves only the remaining new candidates", async (t) => {
  const db = withDatabase(t);
  const jobs = Array.from({ length: 106 }, (_, index) => ({
    ...posting("role", "Prozessberatung"), company_name: `Fixture ${index} GmbH`,
    url: `https://www.arbeitnow.com/jobs/companies/fixture-${index}/role`,
    description: "<p>We develop AI tools for the support team.</p>" + (index === 0
      ? '<a href="https://fixture0.example.com">Official website</a>' : ""),
  }));
  const matches = bindings(row("Q99101", {
    companyLabel: "Fixture 0 GmbH", industryLabel: "Beratung", website: "https://fixture0.example.com",
  }));
  const broader = bindings(row("Q99150", {
    companyLabel: "Another Firm GmbH", industryLabel: "Logistik", website: "https://another.example.com",
  }));
  const fetchMock = async (url) => {
    const path = new URL(url);
    if (path.hostname.includes("wikidata")) return response(path.searchParams.get("query").includes("matchedLabel") ? matches : broader);
    if (path.pathname.endsWith("/api/job-board-api")) {
      const page = path.searchParams.get("page");
      return response({ data: page === "2" ? jobs.slice(0, 100) : page === "3" ? jobs.slice(100) : [] });
    }
    if (path.pathname.endsWith("/fixture-1")) return new Response('<a href="https://fixture1.example.com">fixture1.example.com ↗</a>',
      { headers: { "Content-Type": "text/html" } });
    return new Response("missing", { status: 404 });
  };
  // Standalone employer sites can be absent; Wikidata still supplies a positive matched lead and another prospect.
  const website = async (url) => ({ phone: "+493023125015", phone_source_url: `${url}/impressum`,
    email: "info@example.com", email_source_url: `${url}/impressum`,
    headcount: { count: 75, observed_on: "2025", source_url: `${url}/unternehmen` } });
  const app = createApp(db, config, fetchMock, website);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const run = async (limit) => {
    const result = await fetch("http://127.0.0.1:" + server.address().port + "/api/imports/combined", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit }),
    });
    assert.equal(result.status, 200);
    return result.json();
  };
  const first = await run(100);
  assert.equal(importOptions("combined", {}).limit, 10);
  assert.equal(first.status, "completed");
  assert.equal(first.new_companies, 100);
  assert.equal(first.companies, 100);
  assert.equal(first.positive, 100);
  const profiles = listCompanies(db, { limit: 100 });
  assert.equal(new Set(profiles.map(({ id }) => id)).size, 100);
  const joined = profiles.find((item) => item.sources.length === 2);
  assert.equal(joined.contact.phone_source_url, "https://fixture0.example.com/impressum");
  assert.equal(joined.contact.email, null);
  assert.equal(joined.employee_count, 75);
  assert.equal(joined.employee_count_source_url, "https://fixture0.example.com/unternehmen");
  assert.match(joined.jobs[0].signal_context.ai, /AI tools for the support team/u);
  assert.equal(scoreCompany(joined).priority, "medium");
  assert.equal((await run(10)).new_companies, 6);
  assert.equal((await run(10)).new_companies, 0);
});

test("normal discovery reports confirmed exclusions without researching or saving them as sales candidates", async (t) => {
  const db = withDatabase(t);
  const employeeDate = new Date().toISOString();
  const sample = [
    { employees: "250", employeeDate },
    { parent: "http://www.wikidata.org/entity/Q9000" },
    { dissolved: "2025-01-01T00:00:00Z" },
    { industryLabel: "IT-Dienstleister" },
    { industryLabel: "Softwareentwicklung" },
  ];
  const seed = bindings(...sample.map((fields, index) => row(`Q97${index + 10}`, {
    companyLabel: `Auditbeispiel ${index + 1} GmbH`, website: `https://auditbeispiel${index + 1}.example.com`,
    germanSeat: "true", ...fields,
  })));
  const result = await runImport(db, { ...config, discoverySources: ["wikidata"] }, { source: "combined" },
    async () => response(seed), async () => assert.fail("Confirmed exclusions should skip website research"));
  assert.equal(result.status, "completed");
  assert.equal(result.discovery.prefiltered, sample.length);
  assert.equal(result.discovery.researched, 0);
  assert.equal(result.discovery.excluded, sample.length);
  assert.equal(result.qualification.excluded, 0);
  assert.equal(result.ready, 0);
  assert.deepEqual(listCompanies(db), []);
});

test("API lists, imports and links profiles without auto-merging names", { timeout: 12_000 }, async (t) => {
  const db = withDatabase(t);
  let finishPending;
  const fetchMock = async (url) => {
    if (String(url).includes("arbeitnow")) return response({ data: [posting("ki", "KI Entwicklung"), posting("another", "Sachbearbeitung")] });
    if (String(url).includes("ollama") || String(url).includes(":11434")) return response({}, 404);
    if (url.searchParams.get("query").includes("FILTER(STR")) {
      return new Promise((resolve) => { finishPending = () => resolve(response({}, 429, { "Retry-After": "60" })); });
    }
    return response(bindings(row("Q99101", {
      companyLabel: "Beispiel Logistik GmbH", website: "https://example.invalid", industryLabel: "Logistics",
      employees: "42", employeeDate: `${new Date().getUTCFullYear()}-01-01T00:00:00Z`, datePrecision: "9",
    })));
  };
  const server = createApp(db, config, fetchMock, async (website) => ({
    phone: "+493023125017", phone_source_url: `${website}/kontakt`,
  })).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const request = (path, method = "GET", body) => fetch(url + path, {
    method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const profiles = async () => (await request("/api/companies")).json();
  const collect = (source, limit = 25) => request(`/api/imports/${source}`, "POST", { limit });

  assert.equal((await request("/health")).status, 200);
  assert.equal((await request("/docs/")).status, 200);
  assert.equal((await request("/openapi.json")).status, 200);
  assert.equal((await request("/api/companies?limit=0")).status, 422);
  assert.equal((await collect("wikidata", 51)).status, 422);
  assert.equal(importOptions("combined", { limit: 100 }).limit, 100);
  assert.equal((await collect("combined", 101)).status, 422);
  assert.equal((await request("/api/imports/combined", "POST", { criteria: [] })).status, 422);
  assert.equal((await request("/api/imports/combined", "POST", { criteria: ["invalid"] })).status, 422);
  assert.equal((await collect("wikidata")).status, 200);
  assert.equal((await collect("arbeitnow")).status, 200);
  assert.equal((await (await collect("arbeitnow")).json()).new_companies, 0);
  const before = await profiles();
  assert.equal(before.length, 2);
  const employer = before.find((item) => item.jobs.length === 2);
  const link = `/api/employers/${employer.id}/wikidata`;
  assert.equal((await request(link, "PUT", { qid: "Q99102" })).status, 404);
  assert.equal((await request(link, "PUT", { qid: "Q99101" })).status, 200);
  const after = await profiles();
  assert.equal(after.length, 1);
  assert.equal(after[0].first_seen_at, [before[0].first_seen_at, before[1].first_seen_at].sort()[0]);
  assert.equal(after[0].score.total, 70);
  assert.equal(after[0].call.status, "review");
  assert.match(after[0].call.hook, /KI Entwicklung/);
  assert.deepEqual(await (await request("/api/contacts/website", "POST")).json(), { checked: 1, with_contacts: 1 });
  assert.equal((await profiles())[0].contact.phone_source_url, "https://example.invalid/kontakt");
  assert.deepEqual(await (await request("/api/contacts/website", "POST")).json(), { checked: 0, with_contacts: 0 });
  assert.equal((await request(link, "DELETE")).status, 204);
  assert.equal((await profiles()).length, 2);
  const pending = collect("wikidata");
  while (!finishPending) await new Promise((resolve) => setTimeout(resolve, 5));
  try {
    assert.equal((await collect("arbeitnow")).status, 409);
    assert.equal((await request("/api/database/reset", "POST", { confirmation: "LÖSCHEN" })).status, 409);
  } finally {
    finishPending();
  }
  assert.equal((await pending).status, 502);
  assert.equal((await profiles()).length, 2);
});

test("demo profiles are isolated, repeatable and clear only after confirmation", async (t) => {
  const db = withDatabase(t);
  const profile = normalizeWikidata(bindings(row("Q99101", { companyLabel: "Codefalter Software GmbH" })))[0];
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{ profile }]);
  const server = createApp(db, config, () => assert.fail("Demo operations contacted an external service")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, payload = {}) => fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  assert.equal((await (await post("/api/imports/demo")).json()).new_companies, 7);
  assert.equal((await (await post("/api/imports/demo")).json()).new_companies, 0);
  const rows = await (await fetch(base + "/api/companies")).json();
  assert.equal(rows.length, 8);
  const demo = rows.filter((item) => item.is_demo);
  assert.equal(demo.length, 7);
  assert.ok(demo.some((item) => item.score.priority === "high"));
  assert.equal(rows.find((item) => !item.is_demo).contact, null);
  assert.equal(demo.find((item) => item.name === "Codefalter Software GmbH").call.status, "excluded");
  assert.deepEqual([...new Set(demo.map((item) => item.call.status))].sort(), ["excluded", "ready", "review"]);
  assert.ok(demo.every((item) => new URL(item.website).hostname.endsWith(".example.com") && item.contact.email.endsWith("@example.com") && /^\+4930231259\d{2}$/.test(item.contact.phone)));
  assert.equal(demo.find((item) => item.name === "Regalfunke Handel GmbH").employee_count, null);
  assert.ok(demo.find((item) => item.name === "Bürowelle Verwaltungsservice GmbH").business_identity.employee_conflict);
  assert.equal(demo.filter((item) => item.business_identity.dedup_review && item.call.status === "review").length, 2);
  assert.equal((await post("/api/database/reset", { confirmation: "DELETE" })).status, 422);
  assert.equal(listCompanies(db).length, 8);
  assert.equal((await post("/api/database/reset", { confirmation: "LÖSCHEN" })).status, 204);
  assert.deepEqual(listCompanies(db), []);
  for (const table of ["companies", "demo_contacts", "website_contacts", "web_headcounts", "source_records", "evidence", "job_postings", "pipeline_runs", "company_links"]) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, table);
  }
  assert.equal((await (await post("/api/imports/demo")).json()).new_companies, 7);
});

// DATABASE: Reset while a source request is outstanding and verify the stale result cannot
// repopulate deleted rows.
test("a pending import cannot restore entries after a database reset", async (t) => {
  const db = withDatabase(t);
  let finish;
  const running = runImport(db, config, { source: "wikidata" }, () => new Promise((resolve) => { finish = resolve; }));
  clearDatabase(db);
  finish(response(bindings(row("Q99101"))));
  assert.match((await running).error, /database was cleared/);
  assert.deepEqual(listCompanies(db), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM pipeline_runs").get().count, 0);
});
