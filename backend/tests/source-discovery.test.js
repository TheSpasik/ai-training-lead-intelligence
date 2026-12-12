/**
 * DISCOVERY: Exercise discovery with attributed public feeds, verified employer pages and
 * disposable SQLite fixtures.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../app/storage/connection.js";
import { listCompanies, saveCollection, startRun } from "../app/storage/database.js";
import { refreshCompanyResearch } from "../app/services/research/company-refresh.js";
import { companyWebsiteJobs } from "../app/collectors/vacancies/structured-jobs.js";
import { collectHostedPostings } from "../app/collectors/vacancies/hosted-careers.js";
import { findWebsiteContacts, websitePageData} from "../app/collectors/websites/website-contacts.js";
import { readPublicWebsitePage, robotsAllows } from "../app/collectors/websites/public-website.js";
import { companyFeedLinks, researchCompanyFeed } from "../app/collectors/websites/company-feeds.js";
import { fetchPublicJobs } from "../app/collectors/vacancies/public-jobs.js";
import { runImport } from "../app/services/imports/pipeline.js";
import { assessCall } from "../app/services/qualification/call-list.js";
import { scoreCompany } from "../app/services/qualification/scoring.js";
import { researchLead } from "../app/services/research/research-lead.js";
import { qualifyEntry } from "../app/services/discovery/ranking.js";

const config = { wikidataEndpoint: "https://query.example.com/sparql", ollamaModel: "",
  discoverySources: ["arbeitnow", "wikidata", "nomado24", "himalayas", "jobicy"] };
const slug = "beispiel-logistik";
const name = "Beispiel Logistik GmbH";
const lei = "529900LPAX2H9S4NKU05";
const official = "https://beispiel-logistik.example.com/";
const now = new Date();
const date = now.toISOString();
const nextMonth = new Date(now.getTime() + 30 * 86_400_000);

test("the new public feeds retain attribution and require German job geography", async () => {
  const student = { id: "3f6c2a1e-8b4d-4e0a-9c7f-2d5e1b6a9f80", title: "Werkstudent KI",
    url: "https://www.workingstudentjobs.de/jobs/beispiel-ki?ref=ai-training-lead-intelligence",
    company: { name, slug, url: `https://www.workingstudentjobs.de/jobs/at/${slug}`, website_domain: "beispiel-logistik.example.com" },
    location: { country_code: "DE", city: "Berlin" }, posted_at: date };
  const remote = { id: 33, url: "https://remotive.com/remote-jobs/product/beispiel-33", company_name: name,
    title: "Process Improvement", candidate_required_location: "Germany, France",
    publication_date: date.slice(0, 19) };
  const fetchImpl = async (url) => {
    if (url.hostname === "www.workingstudentjobs.de") {
      assert.equal(url.searchParams.get("ref"), "ai-training-lead-intelligence");
      assert.equal(url.searchParams.get("city"), "berlin");
      assert.ok(url.searchParams.get("field"));
      if (url.searchParams.has("cursor")) return Response.json({ data: [
        { ...student, id: "3f6c2a1e-8b4d-4e0a-9c7f-2d5e1b6a9f81", first_seen_at: date },
      ], links: { next: "https://a-fremde-firma.example.com/" } });
      const next = new URL(url);
      next.searchParams.set("cursor", "fixture");
      return Response.json({ data: [student, { ...student, location: { country_code: "AT" } },
        { ...student, expires_at: "2020-12-01T10:00:00Z" }], links: { next: next.href } });
    }
    assert.equal(url.hostname, "remotive.com");
    return Response.json({ jobs: [remote, { ...remote, id: 34, candidate_required_location: "Worldwide" }] });
  };
  const [students, remotes] = await Promise.all([
    fetchPublicJobs("workingstudentjobs", fetchImpl, [], "Berlin"), fetchPublicJobs("remotive", fetchImpl, []),
  ]);
  assert.equal(students.length, 2);
  assert.equal(students[0].source_url, student.url);
  assert.match(students[0].employer_url, /\?ref=ai-training-lead-intelligence$/);
  assert.equal(students[0].website_hint, official);
  assert.deepEqual(students[0].signals, ["ai"]);
  assert.equal(students[1].published_at, null);
  assert.equal(remotes.length, 1);
  assert.equal(remotes[0].source_url, remote.url);
  assert.equal(remotes[0].published_at, `${remote.publication_date}.000Z`);
});

test("first-party career subdomains must belong to the verified employer", async () => {
  const site = new URL(official);
  const career = new URL("https://karriere.beispiel-logistik.example.com/");
  const hostedJob = new URL("/stellen/ki", career);
  const posting = (url) => '<script type="application/ld+json">' + JSON.stringify({
    "@type": "JobPosting", hiringOrganization: { name }, title: "KI im Kundenservice", datePosted: date,
    jobLocation: { address: { addressCountry: "DE", addressLocality: "Berlin" } }, url: url.href,
  }) + "</script>";
  const visited = [];
  const readPage = async (url) => {
    visited.push(url.href);
    if (url.href === career.href) return { url, html: '<a href="/stellen/ki">KI im Kundenservice</a>' };
    return { url, html: posting(url) };
  };
  const external = "https://karriere.fremde-firma.example.com/stellen/ki";
  const postings = await collectHostedPostings([career.href, external], readPage, site);
  const verified = companyWebsiteJobs(postings, name, official);
  assert.deepEqual(verified.map(({ source_url }) => source_url), [hostedJob.href]);
  assert.ok(!visited.includes(external));
  assert.equal(await readPublicWebsitePage(new URL("https://www.linkedin.com/company/fixture")), null);
});

test("an official feed supplies a publication date while the article itself must substantiate the initiative", async () => {
  const site = new URL(official);
  const url = new URL("/feed", site);
  const onSite = new URL("/news/buchhaltung", site);
  const wrong = new URL("/news/partner", site);
  const today = new Date();
  const published = new Date(today.getTime() - 3 * 86_400_000);
  const feeds = companyFeedLinks({ url: site, html:
    '<link rel="alternate" href="/feed" type="application/rss+xml">' +
    '<link rel="alternate" href="https://a-fremde-firma.example.com/rss" type="application/rss+xml">' });
  assert.deepEqual(feeds, [url.href]);
  const visited = [];
  const feed = { url, html: `<rss><channel><item><title>Digitalisierung</title><link>${onSite.href}</link><pubDate>${published.toUTCString()}</pubDate></item>
    <item><link>${wrong.href}</link><pubDate>${published.toUTCString()}</pubDate><source>Third party</source></item></channel></rss>` };
  const readPage = async (article) => {
    visited.push(article.href);
    return { url: article, html: "<article><p>Wir haben die Buchhaltung digitalisiert.</p></article>" };
  };
  const evidence = await researchCompanyFeed(feeds, site, readPage, async () => feed, today);
  assert.equal(evidence.source_url, onSite.href);
  assert.equal(evidence.observed_on, published.toISOString().slice(0, 10));
  assert.deepEqual(visited, [onSite.href]);
  const updatedOnly = { url, html: `<feed><entry><link href="${onSite.href}"/><updated>${published.toISOString()}</updated></entry></feed>` };
  assert.equal(await researchCompanyFeed(feeds, site, readPage, async () => updatedOnly, today), null);
  assert.equal(await researchCompanyFeed(feeds, site,
    async (url) => ({ url, html: "<article>Wir haben für unsere Kunden einen Geschäftsprozess digitalisiert.</article>" }),
    async () => feed, today), null);
});

test("the optional targeted search verifies a missing signal on the company domain", async () => {
  const url = new URL("/karriere/ki", official);
  const entry = { source: "wikidata", profile: { name, website: official, country_code: "DE", evidence: [],
    source_url: "https://www.wikidata.org/wiki/Q1", employee_count: 38,
    employee_count_as_of: date.slice(0, 4), industries: ["Logistik"] } };
  const companyFact = (value) => ({ value, source_url: official + "impressum" });
  const visited = [];
  await researchLead(entry, config, {
    fetchImpl: async () => Response.json({}, { status: 404 }),
    register: { research: async () => assert.fail("Existing company evidence is sufficient") },
    exa: { configured: true },
    webSearch: { search: async (_name, query) => {
      assert.match(query, /Karriere.*site:beispiel-logistik\.example\.com/);
      return [new URL("https://fremde-firma.example.com/karriere"), url];
    } },
    websiteLookup: async () => ({ phone: "+493023125015", phone_source_url: official + "impressum",
      identity: { city: companyFact("Berlin"), seat_country: companyFact("DE") } }),
    readPage: async (target) => {
      visited.push(target.href);
      return { url: target, html: '<script type="application/ld+json">' + JSON.stringify({
        "@type": "JobPosting", hiringOrganization: { name }, title: "KI im Kundenservice", datePosted: date,
        jobLocation: { address: { addressCountry: "DE", addressLocality: "Berlin" } },
      }) + "</script>" };
    },
    acceptsJob: () => true,
  });
  assert.deepEqual(visited, [url.href]);
  const { call } = qualifyEntry(entry);
  assert.equal(call.status, "ready");
  assert.equal(call.management, null);
  assert.equal(call.signal.url, url.href);
});
test("first-party descriptions give a dated process signal, while Himalayas update dates remain undated", async () => {
  const url = new URL("/karriere/operations", official);
  const hiringOrganization = { name: "Beispiel Logistik" };
  const posting = { hiringOrganization, title: "Assistenz", datePosted: date,
    jobLocation: { address: { addressCountry: "DE" } },
    description: "<p>Ihre Aufgaben: Sie verantworten die Automatisierung von Geschäftsprozessen.</p>" };
  const [job] = companyWebsiteJobs([{ page: url, posting, single: true }], name, official);
  assert.equal(job.source_url, url.href);
  assert.equal(job.published_at, date);
  assert.ok(job.signals.includes("automation"));
  assert.ok(job.signal_context.automation);
  assert.equal(job.description, undefined);
  const fromHimalayas = await fetchPublicJobs("himalayas", async () => Response.json({
    jobs: [{ title: "Assistenz", companyName: name, companySlug: slug, locationRestrictions: ["Germany"],
      pubDate: Math.floor(now.getTime() / 1000), expiryDate: Math.floor(nextMonth.getTime() / 1000),
      guid: `https://himalayas.app/companies/${slug}/jobs/assistenz`, description: posting.description }],
  }), ["Operations"]);
  assert.deepEqual(fromHimalayas[0].signals, job.signals);
  assert.equal(fromHimalayas[0].published_at, null);
});

test("first-party structured jobs require a matching employer, location and valid publication", () => {
  const url = new URL("/karriere/ki", official);
  const posting = { "@type": "JobPosting", hiringOrganization: { name }, title: "KI-Koordinatorin", datePosted: date,
    jobLocation: { address: { addressCountry: "DE", addressLocality: "Berlin" } }, description: "Not retained." };
  const html = `<script type="application/ld+json">${JSON.stringify(posting)}</script>`;
  const parsed = websitePageData({ url, html }, url.hostname);
  const [job] = companyWebsiteJobs([{ page: url, posting: parsed.postings[0], single: true }], name, official);
  assert.equal(job.source_url, url.href);
  assert.equal(job.location, "Berlin");
  assert.deepEqual(job.signals, ["ai"]);
  assert.equal(job.description, undefined);
  assert.deepEqual(companyWebsiteJobs([
    { page: url, posting, single: false },
    { page: url, posting: { ...posting, url: "https://andere.example/job" }, single: true },
    { page: url, posting: { ...posting, hiringOrganization: { name: "Andere GmbH" } }, single: true },
  ], name, official), []);
  const [expired] = companyWebsiteJobs([{ page: url,
    posting: { ...posting, validThrough: "2020-12-01T10:00:00Z" }, single: true }], name, official);
  assert.equal(expired.expires_at, "2020-12-01T10:00:00.000Z");
});

// IDENTITY MATCHING: The fixture mixes an employer-linked tenant with a similarly hosted unrelated
// board. Only the linked board can support a vacancy.
test("linked hosted boards surface dated employer jobs and ignore other tenants and unrelated employers", async () => {
  const base = "https://job-boards.greenhouse.io/beispiel";
  const officialLinks = [base, "https://invalid.example/jobs/beispiel"];
  const jobHtml = (fields) => '<script type="application/ld+json">' + JSON.stringify({
    "@type": "JobPosting", hiringOrganization: { name }, title: "Prozessmanagement",
    datePosted: date, jobLocation: { address: { addressCountry: "DE", addressLocality: "Berlin" } }, ...fields,
  }) + "</script>";
  const pages = new Map([
    [base, '<a href="/beispiel/jobs/123">Prozessmanagement</a><a href="/beispiel/jobs/234">Team</a>' +
      '<a href="/beispiel/jobs/345">Büro</a><a href="/fremd/jobs/333">KI</a>'],
    [base + "/jobs/123", jobHtml()],
    [base + "/jobs/234", jobHtml({ hiringOrganization: { name: "Fremde IT GmbH" } })],
    [base + "/jobs/345", jobHtml({ datePosted: undefined })],
  ]);
  const read = [];
  const candidates = await collectHostedPostings(officialLinks, async (url) => {
    read.push(url.href);
    return { url, html: pages.get(url.href) ?? "" };
  });
  const jobs = companyWebsiteJobs(candidates, name, official);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].source_url, base + "/jobs/123");
  assert.equal(jobs[0].published_at, date);
  assert.deepEqual(jobs[0].signals, ["process"]);
  assert.ok(read.every((url) => url.startsWith(base)));
  assert.equal(companyWebsiteJobs(candidates.map(({ hostedBoard: _untrustedBoard, ...candidate }) => candidate), name, official).length, 0);
});

// DEDUPLICATION: Combine distinct providers in one run to verify one legal entity retains every
// attributed job without duplicate corroboration.
test("combined discovery retains sources, excludes confirmed group companies and avoids scoring reposts twice", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const fetched = [];
  const lookup = (website) => findWebsiteContacts(website, async (url) => {
    if (url.pathname === "/") return { url, html: '<a href="/impressum">Impressum</a>' };
    if (url.pathname !== "/impressum") return null;
    return { url, html: `<h1>Impressum</h1><p>Geschäftsführung: Dr. Erika Beispiel</p>
        <p>10115 Berlin</p><p>Handelsregister: HRB 123456</p><p>Telefon: +49 30 23125001</p>
        <p>42 Mitarbeitende (${now.getUTCFullYear()})</p>
        <script type="application/ld+json">{"@type":"Organization","industry":"Logistik"}</script>`
    };
  }, { deep: true, includeHeadcount: true, includeIdentity: true });

  const fetchImpl = async (input) => {
    const url = new URL(input);
    fetched.push(url);
    if (url.hostname === "www.arbeitnow.com") {
      return Response.json({ data: [{ company_name: name, location: "Berlin", title: "KI-Implementierung im Kundenservice",
        url: `https://www.arbeitnow.com/jobs/companies/${slug}/original`, created_at: Math.floor(now.getTime() / 1000),
        description: `<a href="${official}">Offizielle Website</a>` }] });
    }
    if (url.hostname === "api.nomado24.de") {
      return Response.json({ data: [
        { id: "copy", company: { id: slug, name }, title: "KI-Implementierung im Kundenservice (m/w/d)", status: "active",
          location: { raw: "Berlin", countryCode: "DE" }, publishedAt: date, expiresAt: nextMonth.toISOString(),
          canonicalUrl: "https://www.nomado24.de/de/remote-jobs/job/copy" },
        { id: "wrong-location", company: { id: "andere", name: "Andere GmbH" }, title: "KI Entwicklung",
          status: "active", location: { raw: "Hamburg", countryCode: "DE" }, publishedAt: date,
          canonicalUrl: "https://www.nomado24.de/de/remote-jobs/job/outside" },
      ] });
    }
    if (url.hostname === "api.gleif.org") {
      if (url.pathname.endsWith("/direct-parent-relationship")) return Response.json({ data: {
        attributes: { relationship: { status: "ACTIVE", type: "IS_DIRECTLY_CONSOLIDATED_BY",
          startNode: { id: lei }, endNode: { id: "529900NSTVDSQCTI3S35" } } },
      } });
      return Response.json({ data: [{ id: lei, attributes: { entity: {
        legalName: { name }, legalAddress: { country: "DE" }, status: "ACTIVE",
      } } }] });
    }
    if (url.hostname === "query.example.com") return Response.json({ results: { bindings: [] } });
    if (url.hostname === "himalayas.app") return Response.json({ jobs: [] });
    return Response.json({}, { status: 503 });
  };
  const collect = () => runImport(db, config, { source: "combined", region: "Berlin", terms: ["KI"], criteria: ["seat"] }, fetchImpl, lookup);
  const first = await collect();
  assert.equal(first.status, "completed");
  assert.equal(first.new_companies, 1);
  assert.ok(first.warnings.some((warning) => warning.includes("Jobicy")));
  const [company] = listCompanies(db);
  assert.deepEqual(company.sources.map((row) => row.source), ["arbeitnow", "nomado24"]);
  assert.equal(company.jobs.length, 2);
  assert.equal(company.business_identity.management.value, "Dr. Erika Beispiel");
  assert.equal(company.contact.phone, "+493023125001");
  const score = scoreCompany(company);
  assert.equal(score.reasons.find(({ code }) => code === "corroboration").points, 0);
  const call = assessCall(company, score);
  assert.equal(call.status, "excluded");
  assert.match(call.hook, /KI-Implementierung/);
  assert.match(company.business_identity.parent_company.source_url, /direct-parent-relationship$/);
  const { parent_company: _parent, ...independentFacts } = company.business_identity;
  const independent = { ...company, business_identity: independentFacts };
  assert.equal(assessCall(independent, scoreCompany(independent)).status, "ready");
  assert.equal(assessCall({ ...independent, employee_count: null }, scoreCompany({ ...independent, employee_count: null })).status, "review");
  assert.equal((await collect()).new_companies, 0);
  assert.equal(fetched.filter(({ hostname }) => hostname === "jobicy.com").length, 1);
});

test("website rules honor disallowed paths, allow exceptions and match the crawler's own group", () => {
  const common = "User-agent: *\nDisallow: /intern/\nDisallow: /*.pdf$\nAllow: /intern/kontakt\n";
  assert.equal(robotsAllows(common, "/intern/a"), false);
  assert.equal(robotsAllows(common, "/intern/kontakt"), true);
  assert.equal(robotsAllows(common, "/unterlagen/seite.pdf"), false);
  assert.equal(robotsAllows(common, "/unterlagen/seite.pdf.html"), true);
  assert.equal(robotsAllows(common + "User-agent: AITrainingLeadIntelligence\nDisallow: /\n", "/intern/kontakt"), false);
});

test("broad search uses a reserve candidate when the first company lacks evidence", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const jobs = ["Offen", "Bereit"].map((name) => ({
    company_name: `${name} GmbH`, location: "Berlin", title: "KI-Implementierung für Kundenservice",
    url: `https://www.arbeitnow.com/jobs/companies/${name.toLowerCase()}/job`,
    description: `<a href="https://${name.toLowerCase()}.example.com">Offizielle Website</a>`,
    created_at: Math.floor(now.getTime() / 1000),
  }));
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.hostname === "www.arbeitnow.com") return Response.json({ data: jobs });
    if (url.hostname === "query.example.com") return Response.json({ results: { bindings: [] } });
    return Response.json({}, { status: 404 });
  };
  const websiteLookup = async (website) => {
    if (!website.includes("bereit")) return {};
    const url = website + "/impressum";
    return { phone: "+493023125001", phone_source_url: url, headcount: { count: 40, observed_on: String(now.getUTCFullYear()), source_url: url },
      identity: { seat_country: { value: "DE", source_url: url }, industry: { value: "Logistik", source_url: url },
        management: { value: "Erika Beispiel", source_url: url } } };
  };
  const result = await runImport(db, config, { source: "combined", limit: 1 }, fetchImpl, websiteLookup);
  assert.equal(result.ready, 1);
  assert.deepEqual(listCompanies(db).map((company) => company.name), ["Bereit GmbH"]);
});

// ICP FILTERING: Search filters and the final call list serve different purposes. An explicit
// audit can return an excluded row for review.
test("custom discovery requires only the selected evidence, includes exclusions and respects the result limit", async () => {
  const rows = [
    { id: "Q1001", company: "Große Logistik GmbH", site: "https://gross-logistik.example.com/", size: 260, seat: true },
    { id: "Q1002", company: "Kleine Firma GmbH", site: "https://kleine-firma.example.com/", seat: true },
    { id: "Q1003", company: "Sitz Offen GmbH", site: "https://sitz-offen.example.com/", size: 32, seat: false },
    { id: "Q1004", company: "Büro Logistik GmbH", site: "https://buero-logistik.example.com/", size: 38, seat: true },
  ];
  const requests = [];
  const lookup = (site) => {
    if (site !== rows[3].site) return {};
    return {
      identity: { management: { value: "Erika Beispiel", source_url: site + "impressum" } },
      postings: [{ page: new URL("karriere/assistenz", site), single: true, posting: {
        "@type": "JobPosting", title: "Assistenz im Büro", datePosted: date, hiringOrganization: { name: rows[3].company },
        jobLocation: { address: { addressCountry: "DE" } },
      } }],
    };
  };
  const fetchImpl = async (target) => {
    const url = new URL(target);
    if (url.hostname !== "query.example.com") return Response.json({}, { status: 404 });
    const query = url.searchParams.get("query");
    requests.push(query);
    return Response.json({ results: { bindings: rows.map(({ id, company, site, size, seat }) => ({
      company: { value: "http://www.wikidata.org/entity/" + id }, companyLabel: { value: company },
      website: { value: site }, industryLabel: { value: "Logistik" },
      ...(seat && { germanSeat: { value: "true" } }),
      ...(size && { employees: { value: String(size) }, employeeDate: { value: date }, datePrecision: { value: "11" } }),
    })) } });
  };
  const verify = async (criteria, limit, expected) => {
    const db = openDatabase(":memory:");
    try {
      const options = { source: "combined", limit, criteria };
      const result = await runImport(db, { ...config, discoverySources: ["wikidata"] }, options, fetchImpl, lookup);
      assert.equal(result.status, "completed");
      assert.deepEqual(result.criteria, criteria);
      const companies = listCompanies(db).map((company) => ({ name: company.name, call: assessCall(company, scoreCompany(company)) }));
      assert.ok(companies.every(({ call }) => criteria.every((key) => call.search_criteria[key])));
      assert.equal(result.companies, companies.length);
      assert.ok(companies.length <= limit);
      assert.deepEqual(companies.map(({ name }) => name).sort(), expected.sort());
      return companies;
    } finally { db.close(); }
  };
  const seat = await verify(["seat"], 10, [rows[0].company, rows[1].company, rows[3].company]);
  assert.equal(seat.find(({ name }) => name === rows[0].company).call.status, "excluded");
  assert.equal(seat.find(({ name }) => name === rows[1].company).call.status, "review");
  assert.match(requests[0], /\?germanHeadquarters/u);
  assert.doesNotMatch(requests[0], /FILTER\(\?size >=/u);
  await verify(["size"], 10, [rows[2].company, rows[3].company]);
  assert.match(requests.at(-1), /FILTER\(\?size >= 5 && \?size <= 249\)/u);
  await verify(["seat", "size"], 10, [rows[3].company]);
  await verify(["office"], 10, [rows[3].company]);
  await verify(["management"], 10, [rows[3].company]);
  await verify(["seat", "size", "office", "management"], 1, [rows[3].company]);
  await verify(["seat"], 1, [rows[3].company]);
});

// DATABASE: Open a schema fixture without newer columns and verify existing rows remain available
// after migration.
test("additive job and run migrations retain existing profiles and postings", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "lead-discovery-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "leads.sqlite3");
  const original = openDatabase(path);
  try {
    await runImport(original, config, { source: "demo" });
    for (const field of ["expires_at", "closed_at", "active_verified_at", "activity_source", "first_seen_at"]) {
      original.exec(`ALTER TABLE job_postings DROP COLUMN ${field}`);
    }
    original.exec("ALTER TABLE pipeline_runs DROP COLUMN diagnostics");
    original.exec("ALTER TABLE web_headcounts DROP COLUMN checked_on");
  } finally { original.close(); }
  const reopened = openDatabase(path);
  try {
    assert.equal(listCompanies(reopened).length, 7);
    assert.equal(listCompanies(reopened).flatMap((company) => company.jobs).length, 8);
    assert.ok(reopened.prepare("PRAGMA table_info(job_postings)").all().some(({ name }) => name === "expires_at"));
    assert.ok(reopened.prepare("PRAGMA table_info(job_postings)").all().some(({ name }) => name === "active_verified_at"));
    assert.ok(reopened.prepare("PRAGMA table_info(pipeline_runs)").all().some(({ name }) => name === "diagnostics"));
    assert.ok(reopened.prepare("PRAGMA table_info(web_headcounts)").all().some(({ name }) => name === "checked_on"));
  } finally { reopened.close(); }
});

test("bulk company research covers every saved live profile, across more than one dashboard page", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const fixtures = Array.from({ length: 105 }, (_, index) => ({ profile: {
    name: `Beispiel ${index}`, normalized_name: `beispiel ${index}`, external_id: `test-${index}`,
    source_url: `https://beispiel-${index}.de/`, website: `https://beispiel-${index}.de/`, domain: `beispiel-${index}.de`,
    country_code: "DE", industries: [], employee_count: null, employee_count_as_of: null, evidence: [],
  } }));
  saveCollection(db, startRun(db, "wikidata", fixtures.length), "wikidata", fixtures);
  await runImport(db, config, { source: "demo" });
  const checked = [];
  const result = await refreshCompanyResearch(db, config, {
    fetchImpl: async () => Response.json({}, { status: 404 }),
    websiteLookup: async (website) => {
      checked.push(website);
      return { identity: { city: { value: "Berlin", source_url: website } } };
    },
  });
  assert.equal(result.companies, 105);
  assert.equal(result.failed, 0);
  assert.equal(new Set(checked).size, 105);
  assert.equal(listCompanies(db, { limit: null }).filter((company) => company.city === "Berlin").length, 105);
});
