/**
 * DATA ENRICHMENT: Verify deterministic evidence extraction, regional register discovery and
 * provider budget handling with controlled responses.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { currentHeadcountLowerBound, employeeCountCandidates, employeeRangeCandidates, employeeRangeConflict, liveCompanyHeadcount } from "../app/collectors/evidence/headcount.js";
import { createCompanyWebSearch } from "../app/collectors/websites/web-search.js";
import { researchCompany } from "../app/services/research/company-research.js";
import { findWebsiteContacts } from "../app/collectors/websites/website-contacts.js";
import { createOpenRegister } from "../app/collectors/companies/openregister.js";
import { researchHimalayas } from "../app/collectors/companies/himalayas-company.js";
import { createExaClient } from "../app/integrations/ai/exa.js";
import { scoreCompany } from "../app/services/qualification/scoring.js";
import { assessCall } from "../app/services/qualification/call-list.js";

test("employee estimates keep their qualifier and leave the size criterion unscored", () => {
  const url = "https://www.beispiel-logistik.example.com/unternehmen";
  const dates = employeeCountCandidates("Mitarbeiterzahl: ca. 1.250 (2024)", url);
  assert.deepEqual(dates.map(({ count, observed_on, approximate }) => ({ count, observed_on, approximate })),
    [{ count: 1250, observed_on: "2024", approximate: true }]);
  for (const text of ["Über 500 Mitarbeitende", "200–300 Mitarbeiter", "Mitarbeiterzahl: 200–300",
    "600 Beschäftigte an diesem Standort", "25 Mitarbeitende gesucht", "12 offene Stellen",
    "Die Unternehmensgruppe beschäftigt 700 Mitarbeitende.", "Group-wide 300 employees."]) {
    assert.deepEqual(employeeCountCandidates(text, url), []);
  }
  const score = scoreCompany({ jobs: [], sources: [], industries: [], employee_count: 120, employee_count_as_of: "2026",
    employee_count_approximate: true, employee_count_source_url: url });
  assert.equal(score.reasons.find(({ code }) => code === "size").points, 0);
});

// SCORING: Check inclusive qualification bounds separately from the point curve and the under-50
// tie preference.
test("the configured company-size curve and the eligibility boundaries use distinct decisions", () => {
  const url = "https://beispiel.example.com/unternehmen";
  const today = new Date("2026-12-01T10:00:00Z");
  for (const [count, points, status] of [[4, 0, "outside"], [5, 15, "matched"], [10, 15, "matched"],
    [50, 15, "matched"], [99, 15, "matched"], [100, 15, "matched"], [130, 13, "matched"], [160, 11, "matched"],
    [175, 10, "matched"], [190, 9, "matched"], [220, 7, "matched"], [249, 5, "matched"], [250, 0, "outside"]]) {
    const company = { jobs: [], sources: [], industries: [], employee_count: count, employee_count_as_of: "2026",
      employee_count_source_url: url };
    const score = scoreCompany(company, today);
    const size = score.reasons.find(({ code }) => code === "size");
    assert.equal(size.points, points);
    assert.equal(size.status, status);
    assert.equal(score.preferred_size, count >= 5 && count < 100);
    assert.equal(size.source_urls[0], url);
    if (status === "outside") assert.equal(assessCall(company, score, today).status, "excluded");
  }
  const company = { jobs: [], sources: [], industries: [], business_identity: {
    employee_range: { min: 20, max: 130, value: "20–130", source_url: url },
  } };
  const range = scoreCompany(company, today).reasons[0];
  assert.equal(range.status, "matched");
  assert.equal(range.points, 13);
});

test("explicit employer team totals and between-and ranges remain distinct observations", () => {
  const url = new URL("https://beispiel.example.com/ueber-uns");
  assert.equal(currentHeadcountLowerBound(url, "Wir beschäftigen mehr als 100 Mitarbeitende.").min, 101);
  assert.equal(currentHeadcountLowerBound(url, "Konzernweit beschäftigen wir mehr als 100 Mitarbeitende."), null);
  assert.equal(currentHeadcountLowerBound(url, "We employ over 1,000 staff members.").min, 1001);
  const [total] = employeeCountCandidates("We are a team of 34 people.", url.href);
  assert.equal(total.count, 34);
  assert.ok(liveCompanyHeadcount(total, url).checked_on);
  const band = "Wir beschäftigen zwischen 17 und 25 Mitarbeiter.";
  assert.deepEqual(employeeCountCandidates(band, url.href), []);
  assert.equal(employeeRangeCandidates(band, url.href)[0]?.value, "17–25");
  assert.deepEqual(employeeRangeCandidates("Konzernweit beschäftigen wir zwischen 17 und 25 Mitarbeiter.", url.href), []);
  const ranges = ["20 bis 50 Mitarbeitende", "35 bis 110 Mitarbeitende"].map((text, index) =>
    employeeRangeCandidates(text, url.href + "/" + index)[0]);
  const conflict = employeeRangeConflict(ranges);
  assert.equal(conflict.value, "20–50 / 35–110");
  const company = { jobs: [], sources: [], industries: [], business_identity: {
    employee_range: ranges[0], employee_conflict: conflict,
  } };
  assert.equal(scoreCompany(company).reasons[0].status, "unknown");
  assert.deepEqual(employeeCountCandidates("We are a team of 34 people at this location.", url.href), []);
});

test("internet search verifies the company on the actual page before using facts", async () => {
  const profile = { name: "Beispiel Logistik GmbH", website: null, employee_count: null, evidence: [] };
  const official = "https://www.beispiel-logistik.example.com/impressum";
  const queries = [];
  const fetchImpl = async (url, options) => {
    if (url !== "https://api.exa.ai/search") return Response.json({});
    assert.equal(options.headers["x-api-key"], "fixture-key");
    const body = JSON.parse(options.body);
    assert.equal(body.type, "lite");
    queries.push(body.query);
    return Response.json({ results: [{ url: "https://fremde-firma.example.com/kontakt", text: "900 Mitarbeiter" },
      { url: official, text: "50,000 employees" }] });
  };
  const examined = [];
  const readPage = async (url) => {
    examined.push(url.href);
    return url.href === official ? { url, html: "<title>Impressum | Beispiel Logistik GmbH</title><p>Telefon: +49 30 23125001</p>" +
      '<a href="mailto:info@beispiel-logistik.example.com">E-Mail</a><p>120 Beschäftigte (2024)</p>' } : null;
  };
  const { facts, website } = await researchCompany({ profile }, { exaApiKey: "fixture-key" }, { fetchImpl, readPage });
  assert.equal(queries.length, 1);
  assert.equal(queries[0], '"Beispiel Logistik GmbH" Offizielle Website Impressum Kontakt');
  assert.equal(website, "https://www.beispiel-logistik.example.com/");
  assert.equal(facts.email, "info@beispiel-logistik.example.com");
  assert.equal(facts.phone_source_url, official);
  assert.equal(facts.headcount.count, 120);
  assert.equal(facts.headcount.source_url, official);
  assert.ok(examined.includes(official));
  assert.ok(examined.every((url) => !url.includes("fremde-firma.example.com")));
});

test("out of credits stops concurrent web searches and starts the shared Exa cooldown", async () => {
  let requests = 0;
  const exa = createExaClient({ exaApiKey: "fixture-key" }, async () => {
    requests++;
    return Response.json({ error: "Insufficient credits" }, { status: 402 });
  });
  const provider = createCompanyWebSearch(exa);
  assert.deepEqual(await Promise.all([provider.search("Firma A", "Kontakt"), provider.search("Firma B", "Mitarbeiterzahl")]), [[], []]);
  assert.equal(requests, 1);
  assert.equal(provider.blockedStatus, 402);
  assert.equal((await exa.json({ input: "Describe the company" })).status, 402);
  assert.equal(requests, 1);
});

test("company pages confirm a whole-company count, industry, management, city and corporate contacts", async () => {
  const homepage = '<title>Beispiel Vermögensverwaltung</title><a href="/presse">Presse</a><a href="/impressum">Impressum</a>' +
    '<script type="application/ld+json">{"@type":"Organization","numberOfEmployees":45}</script>' +
    '<p>Zuletzt war er Geschäftsführer einer etablierten Kommunikationsagentur mit 70 Mitarbeitenden.</p>';
  const imprint = '<h1>Impressum</h1><p>Beispiel GmbH</p><p>10179 Berlin, Germany</p>' +
    '<h2>Kontakt</h2><p>+49 (0) 30 23125 819</p><p>info (at) beispiel (dot) example (dot) com</p>' +
    '<h2>Geschäftsführung</h2><p>Dr.-Ing. Erika Beispiel</p><p>Peter Muster (CEO)</p>' +
    '<h2>Handelsregister</h2><p>HRB 123456</p><h2>Aufsichtsbehörde</h2><p>60439 Frankfurt</p><p>Tel.: 069 90009 000</p>';
  const press = '<h1>Unternehmenskennzahlen</h1><div>50</div><div>Mitarbeitende weltweit</div>';
  const pages = new Map([["/", homepage], ["/impressum", imprint], ["/presse", press]]);
  const found = await findWebsiteContacts("https://beispiel.example.com/", async (url) =>
    pages.has(url.pathname) ? { url, html: pages.get(url.pathname) } : null,
  { deep: true, includeHeadcount: true, includeIdentity: true });
  assert.equal(found.headcount.count, 50);
  assert.equal(found.headcount.source_url, "https://beispiel.example.com/presse");
  assert.equal(found.headcount.observed_on, null);
  assert.match(found.headcount.checked_on, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(found.identity.industry.value, "Finanzdienstleistungen");
  assert.equal(found.identity.city.value, "Berlin");
  assert.equal(found.identity.management.value, "Dr.-Ing. Erika Beispiel, Peter Muster");
  assert.equal(found.phone, "+493023125819");
  assert.equal(found.email, "info@beispiel.example.com");
});

// HEADCOUNT: A range whose bounds straddle the ICP ceiling cannot confirm that the company is
// eligible.
test("only a fully covered employee range qualifies", () => {
  const company = { jobs: [], sources: [], industries: [], employee_count: null };
  const size = (min, max) => scoreCompany({ ...company, business_identity: { employee_range: {
    min, max, value: `${min}–${max}`, source_url: "https://example.invalid/size",
  } } }).reasons.find(({ code }) => code === "size").status;
  assert.equal(size(11, 50), "matched");
  assert.equal(size(1, 10), "unknown");
  assert.equal(size(51, 300), "unknown");
  assert.equal(size(250, 330), "outside");
});

test("a sourced employee estimate is preserved and qualifies only with compatible published bounds", async () => {
  const url = "https://beispiel.example.com/unternehmen";
  const website = new URL(url).origin;
  const pages = new Map([
    [website + "/", '<a href="/unternehmen">Unternehmen</a>'],
    [url, "<main><p>Unser Unternehmen beschäftigt aktuell rund 35 Mitarbeitende.</p>" +
      "<p>Wir beschäftigen zwischen 30 und 45 Mitarbeitende.</p></main>"],
  ]);
  const readPage = async (target) => pages.has(target.href) ? { url: target, html: pages.get(target.href) } : null;
  const result = await findWebsiteContacts(website, readPage, { deep: true, includeIdentity: true, includeHeadcount: true });
  const estimate = result.identity.employee_estimate;
  assert.match(estimate.value, /rund 35 Mitarbeitende/u);
  assert.equal(estimate.count, 35);
  assert.equal(estimate.source_url, url);
  assert.match(estimate.checked_on, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(result.headcount.approximate, true);
  const company = { name: "Beispiel", website, jobs: [], sources: [], industries: [], employee_count: 35, employee_count_approximate: true };
  const size = (fields) => scoreCompany({ ...company, business_identity: { employee_estimate: estimate, ...fields } }).reasons[0];
  assert.equal(size({}).status, "unknown");
  assert.equal(size({ employee_range: result.identity.employee_range }).status, "matched");
  assert.equal(size({ employee_range: { min: 30, max: 270, value: "30–270", source_url: url } }).status, "unknown");
  assert.equal(size({ employee_range: { min: 60, max: 90, value: "60–90", source_url: url } }).status, "unknown");
});

test("imprint management headings preserve the names on separate lines", async () => {
  const homepage = "https://beispiel.example.com/";
  const url = homepage + "impressum";
  const pages = new Map([
    [homepage, '<a href="/impressum">Impressum</a>'],
    [url, "<h1>Impressum</h1><p>Vertreten durch:</p><p>Geschäftsführender Gesellschafter</p>" +
      "<p>Dipl.-Ing.(FH) Max Muster</p><p>Geschäftsführende Gesellschafterin</p><p>Erika Beispiel</p>"],
  ]);
  const readPage = async (target) => pages.has(target.href) ? { url: target, html: pages.get(target.href) } : null;
  const result = await findWebsiteContacts(homepage, readPage, { deep: true, includeIdentity: true });
  assert.equal(result.identity.management.value, "Max Muster, Erika Beispiel");
});

// HEADCOUNT: The register fixture supplies estimated and published observations so only the
// appropriate one can support the stored headcount.
test("OpenRegister uses reported counts and current officers without using company estimates", async () => {
  const id = "DE-HRB-F1103-123456";
  const payload = {
    id, name: { name: "Beispiel GmbH" }, address: { country: "DE", city: "Berlin" },
    representation: [{ name: "Erika Beispiel", role: "DIRECTOR" },
      { name: "Altvorstand", role: "DIRECTOR", end_date: "2020-01-01" }],
    indicators: [{ date: "2024-12-31", employees: 42 }],
    estimates: { employees: { min: 50, max: 100 } },
    contact: { website_url: "https://beispiel.example.com", phone: "+493023125819", email: "info@beispiel.example.com" },
    industry_codes: { WZ2025: [{ primary: true, label_de: "Vermögensverwaltung" }] },
  };
  const register = createOpenRegister("fixture-key", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer fixture-key");
    if (url.pathname === "/v1/credits") return Response.json({ remaining_credits: 500 });
    return Response.json(url.pathname.endsWith("/autocomplete/company")
      ? { results: [{ company_id: id, name: "Beispiel GmbH", country: "DE" }] } : payload);
  });
  const result = await register.research({ name: "Beispiel GmbH" });
  assert.equal(result.headcount.count, 42);
  assert.equal(result.identity.management.value, "Erika Beispiel");
  assert.equal(result.identity.city.value, "Berlin");
  assert.equal(result.identity.employee_range, undefined);
  assert.equal(result.contact.phone, "+493023125819");
});

test("Himalayas company lookup uses the exact linked employer and a published range", async () => {
  const entry = { source: "himalayas", profile: { external_id: "beispiel-gmbh", name: "Beispiel GmbH" } };
  const result = await researchHimalayas(entry, async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body).params.arguments, { company_slug: "beispiel-gmbh" });
    const text = "# Beispiel GmbH\n\n**Size:** 11-50\n🌐 **Website:** https://beispiel.example.com/?source=himalayas";
    return new Response(`event: message\ndata: ${JSON.stringify({ result: { content: [{ type: "text", text }] } })}\n\n`);
  });
  assert.equal(result.website.href, "https://beispiel.example.com/");
  assert.equal(result.identity.employee_range.value, "11–50");
});

test("registry discovery uses reported headcount and regional filters and honors the credit limit", async () => {
  const calls = [];
  const register = createOpenRegister("fixture-key", async (url, options) => {
    calls.push(url.pathname);
    if (url.pathname === "/v1/credits") return Response.json({ remaining_credits: 21 });
    if (url.pathname.startsWith("/v1/company/")) return Response.json({ id: "DE-HRB-F1103-12345", status: "active",
      name: { name: "Beispiel GmbH" }, address: { country: "DE", city: "Berlin" },
      indicators: [{ date: new Date().toISOString().slice(0, 10), employees: 36 }] });
    assert.equal(url.pathname, "/v1/search/company");
    const body = JSON.parse(options.body);
    assert.deepEqual(body.filters[0], { field: "employees", min: "5", max: "99" });
    assert.ok(body.filters.some(({ field, value }) => field === "city" && value === "Berlin"));
    assert.ok(body.filters.some(({ field, values }) => field === "industry_codes" && values.includes("28") && !values.includes("62")));
    return Response.json({ results: [
      { company_id: "DE-HRB-F1103-12345", name: "Beispiel GmbH", active: true, address: { country: "DE", city: "Berlin" } },
      { company_id: "DE-HRB-H1103-12345", name: "IT Test GmbH", active: true, purpose: "Softwareentwicklung",
        address: { country: "DE", city: "Berlin" } },
    ] });
  });
  const profile = { name: "Beispiel GmbH" };
  const [entry] = await register.discover({ region: "Berlin" });
  assert.equal(entry.profile.employee_count, 36);
  assert.equal(entry.businessIdentity.seat_country.value, "DE");
  assert.deepEqual(calls, ["/v1/credits", "/v1/search/company", "/v1/company/DE-HRB-F1103-12345"]);
  assert.equal(register.summary().credits_reserved, 20);
  const lowBalance = createOpenRegister("fixture-key", async (url) => {
    assert.equal(url.pathname, "/v1/credits");
    return Response.json({ remaining_credits: 8 });
  });
  assert.deepEqual(await lowBalance.discover({ region: "Berlin" }), []);
  assert.deepEqual(await lowBalance.research(profile), {});
  assert.equal(lowBalance.summary().credits_reserved, 0);
});

test("conflicting current headcounts leave the size unscored and expose sources", async () => {
  const pages = new Map([
    ["/", '<a href="/unternehmen">Unternehmen</a><a href="/kennzahlen">Kennzahlen</a>'],
    ["/unternehmen", "<p>Wir beschäftigen heute 45 Mitarbeitende.</p>"],
    ["/kennzahlen", "<p>Wir beschäftigen aktuell 145 Mitarbeitende.</p>"],
  ]);
  const { identity } = await findWebsiteContacts("https://beispiel.example.com/", async (url) =>
    pages.has(url.pathname) ? { url, html: pages.get(url.pathname) } : null,
  { deep: true, includeHeadcount: true, includeIdentity: true });
  assert.equal(identity.employee_conflict.value, "45 / 145");
  const result = scoreCompany({ jobs: [], sources: [], industries: [], employee_count: 45, business_identity: identity });
  assert.equal(result.reasons[0].status, "unknown");
  assert.equal(result.reasons[0].source_urls.length, 2);
});

test("company profile pages disclose a named group even outside the imprint", async () => {
  const readPage = async (url) => {
    if (url.pathname === "/") return { url, html: '<a href="/unternehmen/unser-unternehmen/">Unser Unternehmen</a>' };
    if (url.pathname === "/unternehmen/unser-unternehmen/") return { url, html: "<h2>Ein Unternehmen der Beispiel &amp; Co. Gruppe</h2>" };
    return null;
  };
  const { identity } = await findWebsiteContacts("https://beispiel.example.com/", readPage, { deep: true, includeIdentity: true });
  assert.match(identity.parent_company.value, /Beispiel & Co\. Gruppe/);
  assert.match(identity.parent_company.source_url, /unser-unternehmen/);
  const blocked = await findWebsiteContacts("https://beispiel.example.com/", async () => null, { deep: true, includeIdentity: true });
  assert.equal(blocked.identity.website_unavailable.source_url, "https://beispiel.example.com/");
});

test("freshness bonus uses an evidenced dated signal and the configured windows", () => {
  const today = new Date("2026-12-01T10:00:00Z");
  const points = (age) => {
    const job = { title: "KI-Implementierung", source_url: "https://example.invalid/job", signals: ["ai"],
      published_at: new Date(today.getTime() - age * 86_400_000).toISOString() };
    return scoreCompany({ jobs: [job], sources: [], industries: [], employee_count: null }, today).reasons
      .find(({ code }) => code === "freshness").points;
  };
  assert.deepEqual([points(30), points(31), points(90), points(91)], [10, 5, 5, 0]);
});
