/**
 * CSV EXPORT: Check actual encoded values and shared directory ordering using fixture profiles.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { callCsv, closeCsv } from "../src/lib/exportCsv.js";
import { filterCompanies } from "../src/features/dashboard/company-filters.js";
import { DEFAULT_FILTERS } from "../src/features/dashboard/dashboard-settings.js";

const score = { total: 45, coverage: 45, priority: "medium", version: "icp-v2" };

test("Close CSV excludes demo rows and exports live profiles, public contacts, blank unknowns and source IDs", () => {
  const companies = [
    {
      id: 1, name: "Beispiel GmbH", website: "https://example.invalid/", is_demo: false,
      contact: { name: "Unternehmenskontakt", phone: "+493023125050", email: "info@example.invalid" },
      industries: ["Industrie"], employee_count: null, employee_count_as_of: null, country_code: "DE", score,
      jobs: [{ source_url: "https://example.invalid/vacancy" }],
      sources: [{ source: "arbeitnow", external_id: "beispiel", source_url: "https://example.invalid/vacancy" }],
    },
    {
      id: 2, name: "Taktfarn Fertigung GmbH", website: "https://taktfarn.example.com/", is_demo: true,
      contact: { name: "Demo-Geschäftsleitung 01", phone: "+493023125901", email: "demo.taktfarn@example.com" },
      industries: ["Industrie"], employee_count: 240, employee_count_as_of: "2026-01-01", country_code: "DE", score,
      jobs: [{ source_url: "https://example.invalid/demo-job" }], sources: [{ source: "demo", external_id: "taktfarn", source_url: "https://taktfarn.example.com/" }],
    },
    { id: 3, name: "Ohne Kontakt", industries: [], score, sources: [], jobs: [],
      business_identity: { employee_range: { value: "11–50", source_url: "https://example.invalid/employer" } } },
  ];
  const csv = closeCsv(companies);
  const [header, live, empty, extra] = csv.split("\r\n");
  assert.ok(header.startsWith('\uFEFF"Company Name"'));
  assert.match(header, /"Contact Name","Contact Email","Contact Phone"/);
  assert.match(live, /"Beispiel GmbH","https:\/\/example.invalid\/","Unternehmenskontakt","","\+493023125050"/);
  assert.match(header, /"custom\.Lead Intelligence Headcount Range"$/);
  assert.match(live, /"arbeitnow:beispiel","DE","icp-v2",""$/);
  assert.equal(live.match(/https:\/\/example.invalid\/vacancy/g).length, 1);
  assert.equal(extra, undefined);
  assert.doesNotMatch(csv, /Taktfarn|demo-job|demo:taktfarn|demo.taktfarn/);
  assert.equal(closeCsv([companies[1]]), header);
  assert.match(empty, /^"Ohne Kontakt","","","","",/);
  assert.match(empty, /Veröffentlichte Mitarbeiterspanne: 11–50/u);
  assert.match(empty, /"lead:3","","icp-v2","11–50"$/u);
});

// SECURITY: Exercise text that could execute as a spreadsheet formula while preserving valid
// international phone values.
test("Close CSV quotes cells and neutralizes spreadsheet formulas", () => {
  const csv = closeCsv([{
    id: 1, name: '  =HYPERLINK("example")', industries: ['Beratung, "Digital"'], score, jobs: [], sources: [],
    contact: { phone: "+1+2" },
  }]);
  assert.ok(csv.includes(`"'  =HYPERLINK(""example"")"`));
  assert.ok(csv.includes('"Beratung, ""Digital"""'));
  assert.ok(csv.includes(`"'+1+2"`));
});

test("call CSV uses the requested columns, real signal sources and the sourced management name", () => {
  const ready = {
    id: 1, name: "Beispiel GmbH", website: "https://example.invalid/", contact: { phone: "+493023125050" }, score,
    call: { status: "ready", management: { value: "Erika Beispiel" },
      signal: { label: "Zwei Stellen", url: "https://example.invalid/erste", additional_url: "https://example.invalid/zweite" },
      hook: "Ich rufe wegen Ihrer Ausschreibungen an." },
  };
  const csv = callCsv([ready, { ...ready }, { ...ready, id: 2, call: { ...ready.call, status: "excluded" } }]);
  const [header, row, duplicate] = csv.split("\r\n");
  assert.equal(header, '\uFEFF"Firma","Website","Telefon","Geschäftsführung","Signal","Quelle","Bewertung","Opener-Hook"');
  assert.match(row, /"\+493023125050","Erika Beispiel","Zwei Stellen"/);
  assert.match(row, /https:\/\/example.invalid\/erste https:\/\/example.invalid\/zweite/);
  assert.match(row, /Kontaktfreigabe nicht geprüft/);
  assert.equal(duplicate, undefined);
  const withoutManagement = callCsv([{ ...ready, call: { ...ready.call, management: null } }]).split("\r\n")[1];
  assert.match(withoutManagement, /"\+493023125050","","Zwei Stellen"/);
});

test("call CSV ranks eligible smaller companies first when scores match", () => {
  const call = { status: "ready", signal: {}, hook: "Ein belegter Anlass." };
  const rows = [
    { id: 1, name: "Alpha", call, score },
    { id: 2, name: "Beta", call, score: { ...score, preferred_size: true } },
    { id: 3, name: "Gamma", call: { ...call, status: "review" }, score: { ...score, total: 99 } },
  ];
  const [, first, second, third] = callCsv(rows).split("\r\n");
  assert.match(first, /^"Beta"/);
  assert.match(second, /^"Alpha"/);
  assert.equal(third, undefined);
});

// SORTING: Separate the canonical creation date from newer provider updates and check the same
// filtered order reaches both exports.
test("canonical first-seen date drives directory order and both filtered exports", () => {
  const company = (id, name, first_seen_at, status = "ready") => ({
    id, name, first_seen_at, score, call: { status }, sources: [], jobs: [], industries: [],
  });
  const companies = [
    company(80, "Alfa", "2026-03-10T00:00:00.000000+00:00"),
    company(10, "Zeta", "2026-03-12T00:00:00.000000+00:00"),
    company(20, "Beta", "2026-03-11T00:00:00.000000+00:00", "excluded"),
  ];
  const newest = filterCompanies(companies, { ...DEFAULT_FILTERS, order: "newest" });
  assert.deepEqual(newest.map(({ name }) => name), ["Zeta", "Alfa", "Beta"]);
  const names = (csv) => csv.split("\r\n").slice(1).map((line) => line.split('"')[1]);
  assert.deepEqual(names(closeCsv(newest)), ["Zeta", "Alfa", "Beta"]);
  assert.deepEqual(names(callCsv(newest, { preserveOrder: true })), ["Zeta", "Alfa"]);
  assert.deepEqual(filterCompanies(companies, { ...DEFAULT_FILTERS, order: "name-desc" }).map(({ name }) => name),
    ["Zeta", "Alfa", "Beta"]);
});

test("readiness takes precedence in all sorts, pages and exports while explicit filters still apply", () => {
  const company = (id, name, status, total, priority = "low") => ({
    id, name, first_seen_at: id, score: { ...score, total, priority }, call: { status }, sources: [], jobs: [], industries: [],
  });
  const rows = [company(1, "Bravo", "ready", 40), company(2, "Delta", "ready", 20),
    company(3, "Charlie", "review", 90, "high"), company(4, "Alfa", "review", 91), company(5, "Zeta", "excluded", 99)];
  const expected = {
    score: [1, 2, 4, 3, 5], name: [1, 2, 4, 3, 5], "name-desc": [2, 1, 3, 4, 5], newest: [2, 1, 4, 3, 5],
  };
  for (const [order, ids] of Object.entries(expected)) {
    const matches = filterCompanies(rows, { ...DEFAULT_FILTERS, order });
    assert.deepEqual(matches.map(({ id }) => id), ids);
    assert.deepEqual(matches.slice(0, 2).map(({ id }) => id), ids.slice(0, 2));
    assert.deepEqual(matches.slice(2, 4).map(({ id }) => id), ids.slice(2, 4));
    const names = (csv) => csv.split("\r\n").slice(1).map((line) => line.split('"')[1]);
    assert.deepEqual(names(closeCsv(matches)), matches.map(({ name }) => name));
    assert.deepEqual(names(callCsv(matches, { preserveOrder: true })), matches.slice(0, 2).map(({ name }) => name));
    assert.deepEqual(filterCompanies(rows, { ...DEFAULT_FILTERS, order, callStatus: "review", priority: "high", search: "char" })
      .map(({ id }) => id), [3]);
  }
});
