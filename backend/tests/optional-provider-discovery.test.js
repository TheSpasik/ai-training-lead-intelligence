import assert from "node:assert/strict";
import { test } from "node:test";
import { assessCompany } from "../app/services/qualification/call-list.js";
import { runImport } from "../app/services/imports/pipeline.js";
import { openDatabase } from "../app/storage/connection.js";
import { listCompanies } from "../app/storage/database.js";
import { getMunicipality } from "../app/collectors/companies/german-region.js";

const published = new Date(Date.now() - 86_400_000).toISOString();
const [elbe, havel, spree] = [
  { name: "Elbe Logistik GmbH", website: "https://elbe-logistik.example.com/", qid: "Q10001", phone: "+493023125015" },
  { name: "Havel Maschinenbau GmbH", website: "https://havel-maschinenbau.example.com/", id: "DE-HRB-BERL-40001", phone: "+493023125016" },
  { name: "Spree Metall GmbH", website: "https://spree-metall.example.com/", id: "DE-HRB-BERL-40002", phone: "+493023125017" },
];
const companyPage = new URL("/kontakt", elbe.website);
const { phone } = elbe;

function wikidata(company) {
  const fields = {
    company: `https://www.wikidata.org/entity/${company.qid}`, companyLabel: company.name,
    website: company.website, germanSeat: "true", seatLabel: "Berlin",
    employees: company === elbe ? "32" : "28", employeeDate: published,
  };
  return Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, { value }]));
}

function registerCompany(company) {
  return {
    id: company.id, name: { name: company.name }, status: "active",
    address: { country: "DE", city: "Berlin" },
    industry_codes: { WZ2025: [{ code: "28.1", label_de: "Maschinenbau", primary: true }] },
    indicators: [{ employees: 28, date: published.slice(0, 10) }],
    contact: { website_url: company.website, phone: company.phone },
  };
}

const vacancy = {
  company_name: havel.name, title: "Kaufmännische Assistenz und ERP", location: "Berlin",
  url: "https://www.arbeitnow.com/jobs/companies/havel-maschinenbau/erp",
  created_at: Math.floor(Date.parse(published) / 1000),
  description: `<a href="${havel.website}">Official website</a>`,
};

// Keep the same public observations in every run. Only the optional source availability varies.
async function fixture(t, options = {}) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const requests = [];
  const fetchMock = async (target, init) => {
    const url = new URL(target);
    if (url.hostname === "wdqs.example") return Response.json({ results: { bindings: [
      wikidata(elbe), ...(options.wikidataDuplicate ? [wikidata({ ...havel, qid: "Q10002" })] : []),
    ] } });
    if (url.hostname === "www.arbeitnow.com" && url.pathname === "/api/job-board-api")
      return Response.json({ data: url.searchParams.get("page") === "1" ? [vacancy] : [] });
    if (url.hostname === "api.exa.ai") {
      requests.push({ provider: "exa", path: url.pathname, body: JSON.parse(init.body) });
      if (options.exaError) return new Response(null, { status: options.exaError });
      if (url.pathname === "/search")
        return Response.json({ results: [{ url: options.foreign ? "https://fremde-firma.example.com/kontakt" : companyPage.href }] });
      return Response.json({ answer: options.answer ?? {} });
    }
    if (url.hostname === "api.openregister.de") {
      requests.push({ provider: "openregister", path: url.pathname, body: init?.body && JSON.parse(init.body) });
      if (url.pathname === "/v1/credits") return Response.json({ remaining_credits: options.credits ?? 39 });
      if (options.registerError) return new Response(null, { status: options.registerError });
      if (url.pathname === "/v1/search/company")
        return Response.json({ results: [havel, spree].map(({ id, name }) => ({
          company_id: id, name, active: true, address: { country: "DE", city: "Berlin" },
        })) });
      if (url.pathname === "/v1/autocomplete/company" && url.searchParams.get("query") === havel.name)
        return Response.json({ results: [{ company_id: havel.id, name: havel.name, address: { country: "DE", city: "Berlin" } }] });
      const company = [havel, spree].find(({ id }) => url.pathname === `/v1/company/${id}`);
      if (company) return Response.json(registerCompany(company));
    }
    return new Response(null, { status: 404 });
  };
  const lookup = async (website) => {
    const company = [elbe, havel, spree].find((item) => item.website === website);
    if (!company) return null;
    const fact = (value) => ({ value, source_url: company.website });
    const identity = { legal_name: fact(company.name), seat_country: fact("DE"), city: fact("Berlin") };
    if (company === elbe || company === spree) {
      identity.training_benefit = { ...fact("Wir schulen unsere Mitarbeitenden regelmäßig für die technische Planung."),
        basis: "published_training", checked_at: published };
    }
    if (company === spree) identity.office_work = fact("Unsere Buchhaltung bearbeitet Rechnungen.");
    if (company === havel) identity.industry = { ...fact("Maschinenbau"), basis: "published" };
    const phoneChoices = [];
    if (company === elbe && options.answer) {
      identity.office_work = fact("Unsere Buchhaltung bearbeitet Rechnungen.");
      identity.industry = { ...fact("Logistik und Transport"), basis: "published" };
      phoneChoices.push({ value: elbe.phone, source_url: elbe.website, context: "Telefonzentrale" });
    }
    return { identity, phoneChoices, ...(company === havel && {
      phone: options.sharedPhone ? elbe.phone : company.phone,
      phone_source_url: company.website,
    }) };
  };
  const readPage = async (url) => {
    if (url.href !== companyPage.href) return null;
    const org = { "@context": "https://schema.org", "@type": "Organization", name: elbe.name,
      legalName: elbe.name, telephone: phone, industry: "Logistik und Transport" };
    return { url, html: `<script type="application/ld+json">${JSON.stringify(org)}</script>
      <main><h1>${elbe.name}</h1><p>Wir betreiben einen Fuhrpark für Gütertransporte.</p>
        <p>Unsere Buchhaltung bearbeitet Rechnungen und prüft Zahlungseingänge.</p>
        <p>Telefonzentrale: <a href="tel:${phone}">${phone}</a></p></main>` };
  };
  const result = await runImport(db, {
    discoverySources: ["wikidata", "arbeitnow"], wikidataEndpoint: "https://wdqs.example/sparql",
    ollamaModel: "", exaApiKey: options.exa ? "fixture" : null, exaEnabled: options.exaEnabled,
    exaMaxSearches: options.maxSearches ?? 12, exaMaxAnswers: options.maxAnswers ?? 4,
    openRegisterApiKey: options.register ? "fixture" : null, openRegisterEnabled: options.registerEnabled,
    openRegisterMaxCredits: options.maxCredits ?? 180,
  }, { source: "combined", limit: 10, readPage,
    ...(options.city && { region: "Berlin", municipality: getMunicipality("11000000") }),
  }, fetchMock, lookup);
  assert.equal(result.status, "completed");
  return { result, requests, profiles: listCompanies(db).map(assessCompany) };
}

test("normal nationwide discovery activates either optional provider or both within the same fixture", async (t) => {
  const modes = [
    ["public", {}, 0],
    ["exa", { exa: true }, 1],
    ["register", { register: true }, 2],
    ["combined", { exa: true, register: true }, 3],
  ];
  for (const [mode, options, expectedReady] of modes) {
    const { result, profiles, requests } = await fixture(t, options);
    const providers = result.discovery.optional_providers;
    assert.equal(result.ready, expectedReady, JSON.stringify({ mode, providers, profiles: profiles.map(({ name, call }) => [name, call.reasons]) }));
    assert.equal(profiles.filter(({ name }) => name === havel.name).length, 1);
    if (options.register) {
      const company = profiles.find(({ name }) => name === havel.name);
      assert.deepEqual(new Set(company.sources.map(({ source }) => source)), new Set(["openregister", "arbeitnow"]));
      assert.equal(company.jobs.length, 1);
      assert.equal(providers.openregister.discovered, 2);
      assert.equal(providers.openregister.credits_reserved, 30);
      assert.equal(providers.openregister.data_requests, 3);
    } else assert.equal(providers.openregister.reason, "missing_key");
    if (options.exa) {
      assert.ok(requests.some(({ provider, path, body }) =>
        provider === "exa" && path === "/search" && body.query.includes("Bürotätigkeiten")));
      assert.equal(providers.exa.enriched, 1);
      assert.equal(providers.exa.promoted, 1);
      assert.deepEqual(providers.exa.resolved_fields, { core_activity: 1, phone: 1, office: 1 });
    } else assert.equal(providers.exa.reason, "missing_key");
    t.diagnostic(JSON.stringify({ mode, researched: result.discovery.researched, saved: result.companies,
      ready: result.ready, followup_resolved: result.discovery.followup.resolved_fields,
      exa_requests: providers.exa.requests, registry_requests: providers.openregister.data_requests,
      registry_credits: providers.openregister.credits_reserved, exa_usd: providers.exa.estimated_usd,
      ms: result.qualification.duration_ms }));
  }
});

test("a municipality selected in a city-state can use OpenRegister with the city filter", async (t) => {
  const { requests } = await fixture(t, { register: true, city: true });
  const { body } = requests.find(({ path }) => path === "/v1/search/company");
  assert.ok(body.filters.some(({ field, value }) => field === "city" && value === "Berlin"));
});

test("company-first seeds and their vacancy resolve to the same legal entity before optional research", async (t) => {
  const { result, profiles } = await fixture(t, { register: true, wikidataDuplicate: true });
  const companies = profiles.filter(({ name }) => name === havel.name);
  assert.equal(companies.length, 1);
  assert.equal(result.discovery.researched, 3);
  assert.deepEqual(new Set(companies[0].sources.map(({ source }) => source)),
    new Set(["openregister", "wikidata", "arbeitnow"]));
  assert.equal(companies[0].call.status, "ready");
});

test("registry enrichment runs first and Exa does not repeat the resolved company lookup", async (t) => {
  const { result, requests } = await fixture(t, { exa: true, register: true, credits: 11 });
  assert.equal(result.ready, 2);
  assert.deepEqual(result.discovery.optional_providers.openregister.resolved_fields, { headcount: 1 });
  assert.equal(result.discovery.optional_providers.openregister.promoted, 1);
  assert.equal(result.openregister.credits_reserved, 11);
  assert.ok(requests.some(({ path, body }) => path === "/search" && body.query.includes(elbe.name)));
  assert.ok(!requests.some(({ provider, body }) => provider === "exa" && body?.query.includes(havel.name)));
});

test("answer-only Exa configuration may select sourced evidence but cannot invent a phone", async (t) => {
  for (const [selected, expected] of [["candidate_1", "ready"], ["invented", "review"]]) {
    const { result, requests, profiles } = await fixture(t, {
      exa: true, maxSearches: 0, maxAnswers: 1, answer: { selected },
    });
    assert.deepEqual(requests.map(({ path }) => path), ["/answer"]);
    assert.equal(profiles.find(({ name }) => name === elbe.name).call.status, expected);
    assert.equal(result.discovery.optional_providers.exa.enriched, expected === "ready" ? 1 : 0);
  }
});

test("explicit opt-outs, zero budgets and eight included credits suppress paid-capable calls", async (t) => {
  for (const [options, expectedExa, expectedRegister] of [
    [{ exaEnabled: false, registerEnabled: false }, "disabled", "disabled"],
    [{ maxSearches: 0, maxAnswers: 0, maxCredits: 0 }, "zero_budget", "zero_budget"],
    [{ maxSearches: 0, maxAnswers: 0, credits: 8 }, "zero_budget", "insufficient_credits"],
  ]) {
    const { result, requests } = await fixture(t, { exa: true, register: true, ...options });
    assert.equal(result.companies, 2);
    assert.deepEqual(requests.map(({ path }) => path), options.credits ? ["/v1/credits"] : []);
    assert.equal(result.discovery.optional_providers.exa.reason, expectedExa);
    assert.equal(result.discovery.optional_providers.openregister.reason, expectedRegister);
  }
});

test("Exa stops at the search budget and off-domain results cannot establish eligibility", async (t) => {
  const { result, profiles, requests } = await fixture(t, { exa: true, maxSearches: 1, maxAnswers: 0, foreign: true });
  assert.equal(requests.filter(({ path }) => path === "/search").length, 1);
  assert.equal(result.discovery.optional_providers.exa.reason, "budget_exhausted");
  assert.equal(result.discovery.optional_providers.exa.enriched, 0);
  assert.equal(profiles.find(({ name }) => name === elbe.name).call.status, "review");
});

test("a provisional Exa promotion does not survive a material canonical identity conflict", async (t) => {
  const { result } = await fixture(t, { exa: true, sharedPhone: true });
  assert.equal(result.discovery.optional_providers.exa.enriched, 1);
  assert.equal(result.discovery.optional_providers.exa.promoted, 0);
  assert.equal(result.ready, 0);
});

test("provider failures are diagnosed and preserve public results", async (t) => {
  const { result, requests } = await fixture(t, { exa: true, exaError: 429, register: true, registerError: 503 });
  assert.equal(result.companies, 2);
  assert.equal(result.ready, 0);
  assert.equal(result.discovery.optional_providers.exa.reason, "rate_limit");
  assert.equal(result.discovery.optional_providers.openregister.issue, "HTTP 503");
  assert.equal(requests.filter(({ provider }) => provider === "exa").length, 1);
  assert.equal(result.discovery.optional_providers.openregister.credits_for_successful_requests, 0);
});
