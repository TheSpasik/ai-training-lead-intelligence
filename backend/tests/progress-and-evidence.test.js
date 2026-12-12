/**
 * LIVE PROGRESS: Test API run snapshots, refresh transitions and manually verified evidence
 * against disposable SQLite databases.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../app/api/app.js";
import { importOptions } from "../app/api/validation.js";
import { getMunicipality, matchesPlace, suggestMunicipalities } from "../app/collectors/companies/german-region.js";
import { websitePageData } from "../app/collectors/websites/website-contacts.js";
import { assessCompany } from "../app/services/qualification/call-list.js";
import { openDatabase } from "../app/storage/connection.js";
import { listCompanies, saveCollection, startRun } from "../app/storage/database.js";
import { refreshTransitions } from "../app/services/research/company-refresh.js";

async function serve(t, db, config, fetchImpl, websiteLookup, options) {
  const server = createApp(db, config, fetchImpl, websiteLookup, options).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return (path, method, body) => fetch("http://127.0.0.1:" + server.address().port + path,
    { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
}

test("municipalities resolve German aliases to official IDs and leave manual or empty text intact", () => {
  for (const q of ["München", "Muenchen", "Munich", "Munchen"]) assert.equal(suggestMunicipalities(q)[0].id, "09162000");
  for (const q of ["Köln", "Koeln", "Cologne"]) assert.equal(suggestMunicipalities(q)[0].id, "05315000");
  assert.equal(suggestMunicipalities("Kirchhundem")[0].name, "Kirchhundem");
  assert.deepEqual(suggestMunicipalities("K"), []);
  const glashutte = suggestMunicipalities("Glashütte").find((city) => city.state === "Sachsen");
  assert.equal(matchesPlace("Hybrid, Glashütte, Sachsen", glashutte.name, getMunicipality(glashutte.id)), true);
  assert.equal(importOptions("combined", { region: "Manuell" }).region, "Manuell");
  assert.equal(importOptions("combined", {}).region, "");
  assert.equal(importOptions("combined", { municipality_id: "09162000", region: "Munich" }).region, "München");
  assert.throws(() => importOptions("combined", { municipality_id: "99999999" }));
});

// LIVE PROGRESS: Replay a start UUID and attempt a competing write to verify one operation owns
// the write lock until it reports the canonical result.
test("discovery polling is idempotent, locks conflicting writes and reconciles canonical counters", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const fetchImpl = async (target) => {
    if (String(target).includes("nomado24")) return new Response(null, { status: 503 });
    await hold;
    return Response.json({ results: { bindings: [] } });
  };
  const request = await serve(t, db, { discoverySources: ["nomado24", "wikidata"],
    wikidataEndpoint: "https://query-next.wikidata.org/sparql", ollamaModel: "" }, fetchImpl, async () => ({}));
  const path = "/api/imports/combined/runs";
  const id = randomUUID();
  try {
    assert.equal((await request(path, "POST", { id, limit: 100, municipality_id: "08111000",
      terms: [" Prozessoptimierung ", "ERP", "erp"] })).status, 202);
    const activeResponse = await request(path + "/" + id);
    assert.equal(activeResponse.headers.get("cache-control"), "no-store");
    const active = await activeResponse.json();
    assert.equal(active.status, "running");
    assert.equal(active.activities.sources, "active");
    assert.equal(active.limit, 100);
    assert.equal(active.municipality_id, "08111000");
    assert.deepEqual(active.terms, ["Prozessoptimierung", "ERP"]);
    assert.equal((await request(path, "POST", { id, limit: 100 })).status, 202);
    assert.equal((await request(path, "POST", { id: randomUUID(), limit: 10 })).status, 409);
    assert.equal((await request(path + "/" + randomUUID())).status, 404);
  } finally { release(); }
  const final = await completed(request, path + "/" + id);
  assert.equal(final.status, "completed");
  assert.equal(final.partial, true);
  assert.deepEqual(final.terms, ["Prozessoptimierung", "ERP"]);
  assert.match(final.warnings.join(" "), /Nomado24/);
  assert.equal(final.activities.save, "completed");
  assert.equal(final.final.saved, final.result.qualification.unique);
  assert.equal(final.final.ready, final.result.qualification.ready);
  assert.deepEqual(final.result.acquisition,
    { ready_before: 0, ready_new: 0, ready_promoted: 0, ready_existing: 0, ready_total: 0, ready_manual: 0 });
});

test("failed discovery reports a safe terminal state and releases the import lock", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const request = await serve(t, db, { discoverySources: ["nomado24"] }, async () => { throw Error("not for clients"); });
  const path = "/api/imports/combined/runs";
  const id = randomUUID();
  assert.equal((await request(path, "POST", { id })).status, 202);
  const failed = await completed(request, path + "/" + id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.activities.sources, "failed");
  assert.equal(failed.final, undefined);
  assert.doesNotMatch(JSON.stringify(failed), /not for clients/);
  assert.equal((await request("/api/imports/demo", "POST", {})).status, 200);
});

async function completed(request, path) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const run = await (await request(path)).json();
    if (run.status !== "running") return run;
    await delay(20);
  }
  assert.fail("Run did not finish");
}

test("refresh polling handles an empty database, is isolated by operation and survives start retries", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const request = await serve(t, db, {}, async () => assert.fail("Empty refresh must not contact a provider"));
  const path = "/api/companies/research/runs";
  const id = randomUUID();
  assert.equal((await request(path, "POST", { id })).status, 202);
  const result = await completed(request, path + "/" + id);
  assert.equal(result.kind, "refresh");
  assert.equal(result.status, "completed");
  assert.equal(result.final.scheduled, 0);
  assert.equal(result.final.saved, 0);
  assert.equal((await request(path, "POST", { id })).status, 202);
  assert.equal((await request("/api/imports/combined/runs/" + id)).status, 404);
  assert.equal((await request("/api/imports/combined/runs", "POST", { id })).status, 409);
  assert.equal((await request("/api/database/reset", "POST", { confirmation: "LÖSCHEN" })).status, 204);
  assert.equal((await request(path + "/" + id)).status, 404);
});

test("refresh counts failed attempts and does not create duplicates across repeated runs", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const entries = Array.from({ length: 4 }, (_, n) => ({
    profile: { name: "Firma " + n, normalized_name: "firma " + n, external_id: "fixture-" + n,
      source_url: "https://firma" + n + ".invalid/", website: "https://firma" + n + ".invalid/",
      domain: "firma" + n + ".invalid", country_code: "DE", industries: [], evidence: [],
      employee_count: null, employee_count_as_of: null },
  }));
  saveCollection(db, startRun(db, "wikidata", entries.length), "wikidata", entries);
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  let allFail = false;
  const request = await serve(t, db, {}, async () => new Response(null, { status: 404 }), async (website) => {
    await hold;
    if (allFail || website.includes("firma1.")) throw Error("not for clients");
    return { identity: { city: { value: "Berlin", source_url: website } } };
  });
  const path = "/api/companies/research/runs";
  const id = randomUUID();
  try {
    assert.equal((await request(path, "POST", { id })).status, 202);
    const active = await (await request(path + "/" + id)).json();
    assert.equal(active.kind, "refresh");
    assert.equal(active.counters.scheduled, 4);
    assert.equal(active.counters.processed, 0);
    assert.equal((await request(path, "POST", { id })).status, 202);
    assert.equal((await request("/api/imports/demo", "POST", {})).status, 409);
  } finally { release(); }
  const partial = await completed(request, path + "/" + id);
  assert.equal(partial.status, "completed");
  assert.equal(partial.final.processed, 4);
  assert.equal(partial.final.updated, 3);
  assert.equal(partial.final.failed, 1);
  assert.equal(partial.final.saved, 4);
  assert.equal(partial.counters.remaining, 0);
  assert.equal(partial.activities.save, "completed");
  assert.equal(partial.warnings.length, 1);
  allFail = true;
  const next = randomUUID();
  assert.equal((await request(path, "POST", { id: next })).status, 202);
  const failure = await completed(request, path + "/" + next);
  assert.equal(failure.status, "failed");
  assert.equal(failure.final.failed, 4);
  assert.equal(failure.final.updated, 0);
  assert.equal(failure.final.saved, 4);
  assert.equal(failure.final.duplicates, 0);
  assert.doesNotMatch(JSON.stringify(failure), /not for clients/u);
  assert.equal((await request("/api/imports/demo", "POST", {})).status, 200);
});

test("refresh transitions count prior status across canonical merges", () => {
  const state = (id, status, linked = []) => ({ id, call: { status }, linked_employers: linked.map((id) => ({ id })) });
  const before = [state(1, "review"), state(2, "ready"), state(3, "ready"), state(4, "review"), state(5, "review")];
  const after = [state(1, "ready", [2]), state(3, "review"), state(4, "ready"), state(5, "excluded")];
  assert.deepEqual(refreshTransitions(before, after), { ready: 2, review: 1, excluded: 1,
    newly_ready: 1, still_ready: 1, downgraded: 1, newly_excluded: 1 });
});

// SOURCE VALIDATION: A syntactically valid mobile must be attributed to an explicit switchboard on
// the official company site.
test("only a centrally published mobile on the verified company domain can qualify", () => {
  const url = new URL("https://beispiel.example.com/kontakt");
  const parsed = websitePageData({ url, html: "<p>Geschäftstelefon: +49 171 39200 01</p><p>Mobil: +49 171 39200 02</p>" }, url.hostname);
  assert.equal(parsed.phone, "+491713920001");
  assert.equal(parsed.businessPhone.basis, "explicit_switchboard");
  const company = { name: "Beispiel GmbH", website: url.origin, sources: [], jobs: [], industries: [],
    contact: { phone: parsed.phone, phone_source_url: url.href } };
  assert.equal(assessCompany(company).call.qualification_checks.phone, false);
  assert.equal(assessCompany({ ...company, business_identity: { business_phone: parsed.businessPhone } }).call.qualification_checks.phone, true);
  assert.equal(assessCompany({ ...company, website: "https://andere.example.com",
    business_identity: { business_phone: parsed.businessPhone } }).call.qualification_checks.phone, false);
  const team = new URL("/team", url);
  assert.equal(websitePageData({ url: team, html: "<h2>Max Muster</h2><p>Telefon: +49 221 4710 003</p>" }, team.hostname).phone, null);
});

// SOURCE VALIDATION: Reject a quote that the official page does not support, then confirm a stored
// verified observation can be removed.
test("manual citations require a matching public quote and can be corrected or removed", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const website = "https://beispiel.example.com";
  const source = website + "/team";
  const quote = "Wir bearbeiten Kundenanfragen und Bestellungen.";
  const today = new Date().toISOString();
  const facts = { seat_country: { value: "DE", source_url: source }, core_activity: { value: "Metallverarbeitung", source_url: source },
    training_benefit: { value: "Fachliche Weiterbildung für unsere Mitarbeitenden", source_url: source, checked_at: today } };
  saveCollection(db, startRun(db, "wikidata", 1), "wikidata", [{
    profile: { external_id: "Q42", name: "Beispiel GmbH", normalized_name: "beispiel gmbh", website, domain: "beispiel.example.com",
      source_url: "https://www.wikidata.org/wiki/Q42", country_code: "DE", industries: ["Produktion und Industrie"],
      employee_count: 35, employee_count_as_of: today.slice(0, 10), evidence: [] },
    businessIdentity: facts, webContact: { phone: "+492721012300", phone_source_url: source },
  }]);
  const [company] = listCompanies(db);
  assert.equal(assessCompany(company).call.status, "review");
  const request = await serve(t, db, {}, undefined, undefined, { readEvidencePage: async (url) =>
    ({ url, html: "<p>" + quote + "</p><p>Wir koordinieren Reparaturaufträge.</p>" }) });
  const path = "/api/companies/" + company.id + "/evidence/";
  const evidence = { value: "Kundenanfragen", quote, source_url: source, observed_on: today.slice(0, 10) };
  assert.equal((await request(path + "office", "PUT", { ...evidence, quote: "Wir bearbeiten Bestellungen." })).status, 422);
  assert.equal((await request(path + "office", "PUT", { ...evidence, source_url: "https://andere.example.com/team" })).status, 422);
  const response = await request(path + "office", "PUT", evidence);
  assert.equal(response.status, 200);
  const ready = await response.json();
  assert.equal(ready.call.status, "ready");
  assert.equal(ready.call.manually_assisted, true);
  assert.equal(ready.call.contact_review, "not_reviewed");
  assert.equal(ready.manual_evidence[0].provenance, "manual_public_source");
  const amended = await (await request(path + "office", "PUT", { ...evidence, value: "Reparaturaufträge",
    quote: "Wir koordinieren Reparaturaufträge." })).json();
  assert.equal(amended.manual_evidence.length, 1);
  assert.equal(amended.manual_evidence[0].value, "Reparaturaufträge");
  const restored = await (await request(path + amended.manual_evidence[0].id, "DELETE")).json();
  assert.equal(restored.call.status, "review");
  assert.deepEqual(restored.manual_evidence, []);
});
