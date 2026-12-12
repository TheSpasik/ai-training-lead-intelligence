/**
 * CLOSE CRM: Use a simulated Close API to test explicit scopes, lead identity and communication
 * safeguards without live writes.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createApp } from "../app/api/app.js";
import { closeScopeCounts, syncCloseCompanies } from "../app/integrations/close/sync.js";
import { inspectCloseConnection } from "../app/integrations/close/connection.js";
import { openDatabase } from "../app/storage/connection.js";
import { listCompanies } from "../app/storage/database.js";

const key = "fixture-key";
const org = "orga_test";
const sourceField = "custom.cf_source";
const statusField = "custom.cf_status";
const source = { source: "wikidata", external_id: "Q901", source_url: "https://www.wikidata.org/wiki/Q901" };
const company = {
  id: 1, name: "Beispiel Logistik GmbH", website: "https://beispiel-logistik.example.com/", industries: ["Logistik und Transport"],
  country_code: "DE", city: "Berlin", employee_count: 38, sources: [source], jobs: [], business_identity: {},
  contact: { phone: "+493023125015", phone_source_url: "https://beispiel-logistik.example.com/impressum", email: "private@example.invalid" },
  score: { total: 70, priority: "high", coverage: 80, version: "fixture" },
  call: { status: "ready", reasons: [], data_completeness: { fields: { phone: true } }, management: null,
    hook: "Ich rufe wegen Ihrer Ausschreibung an.", signal: { label: "Prozessmanagement",
      url: "https://beispiel-logistik.example.com/karriere/prozessmanagement" } },
};

function mockClose({ organization = org, activeWorkflow = false, webhookStatus, organizations,
  authenticationStatus = 200 } = {}) {
  const leads = new Map();
  const calls = [];
  const stages = [];
  const fields = [{ id: "cf_status", name: "Lead Intelligence Call Status", type: "text" }];
  const contactWithId = (contact) => ({ id: "cont_1", ...contact });
  const fetchImpl = async (target, options) => {
    assert.equal(target.origin, "https://api.close.com");
    assert.equal(options.headers.Authorization, "Basic " + Buffer.from(key + ":").toString("base64"));
    const path = target.pathname.replace(/^\/api\/v1\//u, "");
    const { method } = options;
    const body = options.body && JSON.parse(options.body);
    calls.push({ method, path, body });
    if (path === "me/") {
      return Response.json({ organizations: organizations ?? [{ id: organization, name: "Demo Sandbox" }],
        email: "private@example.invalid" }, { status: authenticationStatus });
    }
    if (path === "sequence/") return Response.json({ data: activeWorkflow ? [{ status: "active" }] : [], has_more: false });
    if (path === "webhook/") return Response.json({ data: webhookStatus ? [{ status: webhookStatus }] : [], has_more: false });
    if (path === "status/lead/") {
      if (method === "GET") return Response.json({ data: stages, has_more: false });
      const stage = { ...body, id: "stat_" + (stages.length + 1), organization_id: organization };
      stages.push(stage);
      return Response.json(stage);
    }
    if (path === "custom_field/lead/") {
      if (method === "GET") return Response.json({ data: fields, has_more: false });
      assert.deepEqual(body, { name: "Lead Intelligence Source ID", type: "text" });
      const field = { ...body, id: "cf_source" };
      fields.push(field);
      return Response.json(field);
    }
    if (path === "data/search/") {
      const [type, conditions] = body.query.queries;
      assert.deepEqual(type, { type: "object_type", object_type: "lead" });
      assert.equal(conditions.type, "or");
      for (const { field, condition } of conditions.queries) {
        assert.equal(condition.mode, "full_words");
        if (field.type === "custom_field") assert.equal(field.custom_field_id, "cf_source");
      }
      const hits = [...leads.values()].filter((row) => conditions.queries.some(({ field, condition }) =>
        (field.type === "custom_field" ? row[sourceField] : row.name) === condition.value));
      return Response.json({ data: hits, cursor: null });
    }
    if (path === "lead/" && method === "POST") {
      const id = "lead_" + (leads.size + 1);
      const lead = { ...body, id, contacts: (body.contacts ?? []).map(contactWithId) };
      leads.set(id, lead);
      return Response.json({ ...lead, status_label: stages.find(({ id }) => id === lead.status_id)?.label });
    }
    const match = /^lead\/(lead_\w+)\/$/u.exec(path);
    if (match) {
      const lead = leads.get(match[1]);
      if (method === "PUT") Object.assign(lead, body);
      return Response.json({ ...lead, status_label: stages.find(({ id }) => id === lead.status_id)?.label });
    }
    if (path === "contact/" && method === "GET") {
      return Response.json({ data: leads.get(target.searchParams.get("lead_id")).contacts, has_more: false });
    }
    if (path === "contact/" && method === "POST") {
      leads.get(body.lead_id).contacts.push(contactWithId(body));
      return Response.json(contactWithId(body));
    }
    if (path === "contact/cont_1/" && method === "PUT") {
      const contact = [...leads.values()][0].contacts.find(({ id }) => id === "cont_1");
      Object.assign(contact, body);
      return Response.json(contact);
    }
    assert.fail("Unexpected Close request " + method + " " + path);
  };
  return { leads, calls, stages, fetchImpl };
}

test("Close creates live leads once and updates sourced fields without touching sales notes or emails", async () => {
  const { leads, calls, fetchImpl } = mockClose();
  const sync = (rows, scope) => syncCloseCompanies(rows, key, fetchImpl, org, org, scope);
  const demo = { ...company, is_demo: true };
  const excluded = { ...company, name: "Andere Firma", sources: [{ ...source, external_id: "Q902" }],
    call: { ...company.call, status: "excluded" } };
  const review = { ...excluded, name: "Review GmbH", sources: [{ ...source, external_id: "Q903" }],
    call: { ...company.call, status: "review" } };
  assert.deepEqual(await sync([company, demo, excluded, review]), {
    configured: true, scope: "ready", selected: 1, created: 1, updated: 0, unchanged: 0, skipped: 0, ambiguous: 0, failed: 0, issue: null,
  });
  const lead = leads.get("lead_1");
  assert.equal(lead[sourceField], "wikidata:Q901");
  assert.equal(lead[statusField], "Anrufbereit");
  assert.equal(lead.contacts[0].name, "Geschäftszentrale");
  assert.match(lead.description, /Opener:.*Ausschreibung/u);
  assert.ok(calls.every(({ body }) => !JSON.stringify(body ?? {}).includes("private@example.invalid")));
  lead.description = "Manuelle Notiz\n\n" + lead.description;
  lead.contacts.push({ id: "cont_other", name: "Existing contact", phones: [{ phone: "+493023125021", type: "office" }] });

  const changed = { ...company, sources: [{ ...source, external_id: "Q904" }, source],
    contact: { ...company.contact, phone: "030 23125019" },
    call: { ...company.call, status: "review", reasons: ["Kein aktuelles Signal belegt"] } };
  assert.equal((await sync([changed])).selected, 0);
  assert.equal(lead[statusField], "Anrufbereit");
  assert.equal((await sync([changed], "review")).updated, 1);
  assert.equal((await sync([changed], "review")).unchanged, 1);
  assert.equal(lead[sourceField], "wikidata:Q901");
  assert.equal(lead[statusField], "Mensch prüft");
  assert.match(lead.description, /^Manuelle Notiz/u);
  assert.doesNotMatch(lead.description, /Opener:/u);
  assert.equal(lead.contacts.find(({ id }) => id === "cont_other").phones[0].phone, "+493023125021");
  assert.equal(lead.contacts.find(({ id }) => id === "cont_1").phones[0].phone, "+493023125015");
  assert.equal(leads.size, 1);

  assert.equal((await sync([{ ...company, call: { ...company.call, status: "excluded" } }], "all")).updated, 1);
  assert.equal(lead[statusField], "Aussortiert");
});

// CLOSE CRM: Mix ready, review, excluded and demo rows so scope selection also guards updates and
// contact creation.
test("all Close scopes count and sync only selected live rows with safe statuses", async () => {
  const as = (status, qid, name, extra = {}) => ({ ...company, name, ...extra, sources: [{ ...source, external_id: qid }],
    call: { ...company.call, status, reasons: status === "ready" ? [] : ["Prüfgrund"] } });
  const rows = [company, as("review", "Q902", "Review GmbH"), as("excluded", "Q903", "Excluded AG"),
    as("review", "Q904", "Unclear AG", { business_identity: { dedup_review: {} } }),
    as("ready", "Q905", "Demo AG", { is_demo: true })];
  assert.deepEqual(closeScopeCounts(rows), {
    all: { selected: 4, eligible: 3, excluded: 1 }, ready: { selected: 1, eligible: 1, excluded: 0 },
    review: { selected: 2, eligible: 1, excluded: 0 },
  });
  for (const [scope, selected, created, skipped] of [["ready", 1, 1, 0], ["review", 2, 1, 1], ["all", 4, 3, 1]]) {
    const mock = mockClose();
    const sync = () => syncCloseCompanies(rows, key, mock.fetchImpl, org, org, scope);
    assert.deepEqual(await sync(), { configured: true, scope, selected, created, skipped,
      updated: 0, unchanged: 0, ambiguous: 0, failed: 0, issue: null });
    const count = mock.calls.filter(({ path, method }) => path === "status/lead/" && method === "POST").length;
    assert.equal((await sync()).unchanged, created);
    assert.equal(mock.calls.filter(({ path, method }) => path === "status/lead/" && method === "POST").length, count);
    for (const lead of mock.leads.values()) {
      if (lead[statusField] === "Anrufbereit") continue;
      assert.equal(mock.stages.find(({ id }) => id === lead.status_id).label, "Lead Intelligence · " + lead[statusField]);
      assert.match(lead.description, /Prüfgrund/u);
      assert.doesNotMatch(lead.description, /Opener:/u);
      assert.deepEqual(lead.contacts, []);
    }
    assert.ok([...mock.leads.values()].every(({ name }) => !["Unclear AG", "Demo AG"].includes(name)));
  }
});

test("Close can link an earlier CSV lead and skips an ambiguous name without creating another lead", async () => {
  const { leads, fetchImpl } = mockClose();
  const lead = { id: "lead_csv", name: company.name, url: "www.beispiel-logistik.example.com", description: "Manual CSV",
    contacts: [{ name: "Existing contact", phones: [{ phone: company.contact.phone }] }] };
  leads.set(lead.id, lead);
  assert.equal((await syncCloseCompanies([company], key, fetchImpl, org)).updated, 1);
  assert.equal(lead[sourceField], "wikidata:Q901");
  assert.equal(lead.contacts.length, 1);
  leads.set("lead_other", { id: "lead_other", name: company.name, url: "andere-firma.de" });
  const result = await syncCloseCompanies([company], key, fetchImpl, org);
  assert.equal(result.ambiguous, 1);
  assert.equal(leads.size, 2);
});

// SECURITY: A key for the wrong organization or active automation must fail preflight before any
// write is recorded.
test("Close refuses another organization or active workflows before writes", async () => {
  const other = mockClose({ organization: "orga_production" });
  assert.equal((await syncCloseCompanies([company], key, other.fetchImpl, org)).issue, "test_organization");
  assert.deepEqual(other.calls.map(({ path }) => path), ["me/"]);
  const busy = mockClose({ activeWorkflow: true });
  assert.equal((await syncCloseCompanies([company], key, busy.fetchImpl, org)).issue, "active_workflows");
  assert.deepEqual(busy.calls.map(({ path }) => path), ["me/", "sequence/"]);
  for (const webhookStatus of ["active", "unknown"]) {
    const hooked = mockClose({ webhookStatus });
    assert.equal((await syncCloseCompanies([company], key, hooked.fetchImpl, org)).issue, "active_webhooks");
    assert.deepEqual(hooked.calls.map(({ path }) => path), ["me/", "sequence/", "webhook/"]);
  }
  const changed = mockClose();
  assert.equal((await syncCloseCompanies([company], key, changed.fetchImpl, org, "orga_other")).issue, "test_organization");
  assert.equal(changed.calls.length, 0);
});

test("Close connection distinguishes configuration, auth and ambiguous organizations, without writes", async () => {
  const cases = [
    { key: null, target: org, issue: "missing_key" },
    { key, target: null, issue: "missing_organization" },
    { key, target: "wrong", issue: "invalid_organization" },
    { key, target: org, authenticationStatus: 401, issue: "authorization" },
    { key, target: org, organizations: [{ id: org, name: "Sandbox" }, { id: "orga_other", name: "Other" }], issue: "multiple_organizations" },
    { key, target: org, organizations: [{ id: org }], issue: "invalid_response" },
    { key, target: org, webhookStatus: "paused", issue: null },
  ];
  for (const fixture of cases) {
    const mock = mockClose(fixture);
    const status = await inspectCloseConnection(fixture.key, fixture.target, mock.fetchImpl);
    assert.equal(status.issue, fixture.issue);
    assert.equal(status.available, fixture.issue === null);
    if (fixture.issue === "missing_organization" || fixture.issue === null) {
      assert.deepEqual(status.organization, { id: org, name: "Demo Sandbox" });
    }
    assert.doesNotMatch(JSON.stringify(status), /private@example|fixture-key/u);
    assert.ok(mock.calls.every(({ method }) => method === "GET"));
  }
});

// SECURITY: Supply otherwise valid integration settings and a historical sync option to prove
// research itself cannot trigger CRM writes.
test("discovery and research stay local even with a Close key and an old sync parameter", async (t) => {
  const db = openDatabase(":memory:");
  const crm = mockClose();
  let outage = false;
  const fetchImpl = async (url, options) => {
    if (url.hostname === "api.close.com") {
      return outage ? Response.json({}, { status: 503 }) : crm.fetchImpl(url, options);
    }
    if (url.hostname === "wikidata.example") {
      const query = url.searchParams.get("query");
      if (query.includes("Q901") || !query.includes("FILTER(STR")) return Response.json({ results: { bindings: [{
        company: { value: "http://www.wikidata.org/entity/Q901" },
        companyLabel: { value: company.name }, website: { value: "https://logistik.invalid/" },
        employees: { value: "38" }, employeeDate: { value: new Date().toISOString() },
        datePrecision: { value: "11" }, industryLabel: { value: "Logistik" },
      }] } });
      return Response.json({ results: { bindings: [] } });
    }
    return Response.json({}, { status: 404 });
  };
  const config = { closeApiKey: key, closeTestOrganization: org, wikidataEndpoint: "https://wikidata.example/sparql",
    discoverySources: ["wikidata"], ollamaModel: "" };
  const server = createApp(db, config, fetchImpl, async () => null).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  const post = (path, body = {}) => fetch("http://127.0.0.1:" + server.address().port + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const optIn = { sync_close: true };

  const imported = await (await post("/api/imports/combined", { limit: 1, ...optIn })).json();
  assert.equal(imported.companies, 1);
  assert.equal(imported.close, undefined);
  const callsAfterImport = crm.calls.length;
  const local = await (await post("/api/imports/wikidata", { limit: 1 })).json();
  assert.equal(local.companies, 1);
  assert.equal(local.close, undefined);
  assert.equal(crm.calls.length, callsAfterImport);
  const refreshed = await (await post("/api/companies/research", optIn)).json();
  assert.equal(refreshed.companies, 1);
  assert.equal(refreshed.close, undefined);
  const single = await (await post("/api/companies/" + listCompanies(db)[0].id + "/research", optIn)).json();
  assert.equal(single.close, undefined);
  const demo = await (await post("/api/imports/demo", optIn)).json();
  assert.equal(demo.close, undefined);
  assert.equal(crm.calls.length, 0);
  const preflight = await (await fetch("http://127.0.0.1:" + server.address().port + "/api/close/connection")).json();
  assert.equal(preflight.available, true);
  assert.equal(preflight.live_companies, 1);
  assert.equal(preflight.eligible, 0);
  assert.equal(preflight.scopes.review.selected, 1);
  assert.ok(crm.calls.every(({ method }) => method === "GET"));
  assert.equal(crm.leads.size, 0);
  assert.equal((await post("/api/close/sync", optIn)).status, 422);
  assert.equal((await post("/api/close/sync", { confirmation: "CLOSE-TEST", scope: "invalid" })).status, 422);
  const confirmed = { confirmation: "CLOSE-TEST", scope: "review", organization_id: org };
  const manual = await (await post("/api/close/sync", confirmed)).json();
  assert.equal(manual.selected, 1);
  assert.equal(manual.created, 1);
  assert.equal(crm.leads.size, 1);
  outage = true;
  const response = await post("/api/close/sync", confirmed);
  assert.equal(response.status, 200);
  const failed = await response.json();
  assert.equal(failed.issue, "unavailable");
  assert.equal(failed.failed, 1);
  assert.equal(listCompanies(db).length, 8);
});
