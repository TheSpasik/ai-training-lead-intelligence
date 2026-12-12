/**
 * DISCOVERY: Protect bounded source fallback, retry state and regional keyword semantics during
 * unstable provider runs.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { wikidataQueries } from "../app/collectors/companies/wikidata-queries.js";
import { fetchIndustrySeeds } from "../app/collectors/companies/wikidata-seeds.js";
import { getMunicipality, matchesPlace, resolveGermanHeadquarters } from "../app/collectors/companies/german-region.js";
import { keywordMatcher } from "../app/collectors/vacancies/search-keywords.js";
import { runImport } from "../app/services/imports/pipeline.js";
import { openDatabase } from "../app/storage/connection.js";
import { listCompanies } from "../app/storage/database.js";
import { researchCache } from "../app/storage/research-cache.js";

const config = { wikidataEndpoint: "https://query.example.com/sparql", discoverySources: ["wikidata", "arbeitnow"], ollamaModel: "" };
const now = new Date();
const empty = () => Response.json({ results: { bindings: [] } });
const rows = (items) => Response.json({ results: { bindings: items.map(({ id, name, industry }) => ({
  company: { value: "http://www.wikidata.org/entity/" + id }, companyLabel: { value: name },
  website: { value: "https://" + id.toLowerCase() + ".example.com/" }, industryLabel: { value: industry },
  employees: { value: "40" }, employeeDate: { value: now.toISOString() }, datePrecision: { value: "11" },
  germanSeat: { value: "true" }, seatLabel: { value: "Stuttgart" },
})) } });

// ERROR HANDLING: Force a transport failure before the smaller query responds. A fallback must
// leave the primary pagination position intact.
test("Wikidata timed-out dated search uses one smaller fallback without advancing a cursor", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const wiki = wikidataQueries(config, researchCache(db), async (url) => {
    const query = url.searchParams.get("query");
    if (query.includes("?sizeStatement")) throw new DOMException("private trace", "TimeoutError");
    assert.match(query, /LIMIT 8/u);
    return rows([{ id: "Q101", name: "Test Logistik GmbH", industry: "Logistik" }]);
  });
  const options = { limit: 20, employeeRange: [3, 100], employeeSince: "2020-01-01" };
  const result = await wiki.query("dated", options, { cacheKey: "dated", fallback: { limit: 8, employeeRange: [3, 100] } });
  assert.equal(result.profiles.length, 1);
  assert.equal(result.advance, false);
  const [diagnostic] = wiki.diagnostics;
  assert.equal(diagnostic.failure.category, "timeout");
  assert.equal(diagnostic.attempts, 2);
  assert.equal(diagnostic.fallback_succeeded, true);
  assert.equal(diagnostic.profiles, 1);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private trace/u);
  assert.equal(researchCache(db).read("wikidata:seeds", "dated"), undefined);
});

// CACHE: Run again under the same provider cooldown to verify the cached cohort remains usable
// without repeated failing requests.
test("provider cooldown spans runs, restores cached seeds and leaves failed sector cursors intact", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const cache = researchCache(db);
  cache.write("wikidata:industry", "0:dated", "Q5", 1);
  cache.write("wikidata:progress", "sector", 0, 1);
  cache.write("wikidata:seeds", "general", [{ external_id: "Q9" }], 1);
  let requests = 0;
  const fetchImpl = async () => {
    if (++requests === 1) return rows([{ id: "Q10", name: "Logistik GmbH", industry: "Logistik" }]);
    return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
  };
  const wiki = wikidataQueries(config, cache, fetchImpl);
  const found = await fetchIndustrySeeds({ limit: 12, employeeSince: "2020-01-01" }, cache, wiki.query);
  assert.deepEqual(found.map(({ external_id }) => external_id), ["Q10"]);
  assert.equal(wiki.diagnostics[1].failure.http_status, 429);
  assert.equal(wiki.diagnostics[1].failure.retry_after_ms, 120_000);
  assert.equal(cache.read("wikidata:progress", "sector"), 0);
  assert.equal(cache.read("wikidata:industry", "1"), undefined);
  const next = wikidataQueries(config, cache, fetchImpl);
  const result = await next.query("general", { limit: 1 }, { cacheKey: "general" });
  assert.equal(result.advance, false);
  assert.equal(requests, 2);
  assert.deepEqual(result.profiles, [{ external_id: "Q9" }]);
  assert.equal(next.diagnostics[0].failure.category, "deferred");
});

test("keyword OR matching uses sourced company facts and vacancy duties in the selected region", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const municipality = getMunicipality("08111000");
  assert.equal(await resolveGermanHeadquarters("Stuttgart", config, () => assert.fail(), municipality), "Q1022");
  assert.equal(await resolveGermanHeadquarters("Baden-Württemberg", config, () => assert.fail()), "Q985");
  assert.equal(matchesPlace("Waiblingen, Deutschland", "Stuttgart", municipality), false);
  assert.equal(matchesPlace("Großraum Stuttgart", "Stuttgart", municipality), false);
  assert.equal(matchesPlace("Waiblingen, Deutschland", "Baden-Württemberg"), true);
  assert.equal(matchesPlace("München, Deutschland", "Baden-Württemberg"), false);
  assert.equal(keywordMatcher(["KI"]).match("Technik"), undefined);
  assert.equal(keywordMatcher(["ERP"]).match("Warenwirtschaft einführen"), "ERP");
  const dated = Math.floor(now.getTime() / 1000);
  const job = (slug, place, description) => ({ company_name: slug + " GmbH", title: "Assistenz für Einkauf",
    location: place, created_at: dated, description, url: `https://www.arbeitnow.com/jobs/companies/${slug}/job` });
  const fetchImpl = async (target) => {
    const url = new URL(target);
    if (url.hostname === "www.arbeitnow.com") return Response.json({ data: [
      job("passend", "Stuttgart", "<p>You coordinate process improvement across our finance team.</p>"),
      job("fern", "Waiblingen, Deutschland", "<p>Einführung der Warenwirtschaft.</p>"),
      job("beliebig", "Stuttgart", "<p>Kundenanfragen beantworten.</p>"),
    ] });
    if (url.hostname !== "query.example.com") return new Response(null, { status: 404 });
    const query = url.searchParams.get("query");
    if (query.includes("?matchedLabel") || query.includes("?sector")) return empty();
    assert.match(query, /wd:Q1022/u);
    return rows([{ id: "Q20", name: "Verpackung GmbH", industry: "Produktion und Industrie" },
      { id: "Q21", name: "Werk GmbH", industry: "Produktion und Industrie" }]);
  };
  const websiteLookup = async (website) => ({ identity: { seat_country: { value: "DE", source_url: website },
    business_description: { value: website.includes("q20") ? "Wir führen ein ERP für den Einkauf ein." : "Wir produzieren Verpackungen.", source_url: website } } });
  const result = await runImport(db, config, { source: "combined", limit: 10, region: "Stuttgart", municipality,
    terms: ["Prozessoptimierung", "ERP"] }, fetchImpl, websiteLookup);
  assert.equal(result.status, "completed");
  assert.deepEqual(listCompanies(db).map(({ name }) => name).sort(), ["Verpackung GmbH", "passend GmbH"]);
  assert.equal(result.discovery.keyword_matches, 2);
  assert.equal(result.new_company_ids.length, 2);
  assert.equal(result.ready, 0);
  const [, vacancy] = listCompanies(db).sort((a, b) => a.name > b.name ? 1 : -1);
  assert.equal(vacancy.business_identity.keyword_match.value, "Prozessoptimierung");
});
