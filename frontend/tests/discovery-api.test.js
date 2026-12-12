/**
 * LIVE PROGRESS: Mock fetch to exercise accepted input snapshots, reconnecting and abortable
 * polling.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { followDiscovery, followRefresh } from "../src/lib/api.js";
import { collectSearchTerms } from "../src/features/dashboard/search-terms.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("accepted search snapshots keep the original location, limit and terms after reset", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let form = { region: "Stuttgart", municipality_id: "08111000", tags: ["ERP"], draft: "Prozessoptimierung", limit: 50 };
  const options = Object.freeze({ region: form.region, municipality_id: form.municipality_id,
    terms: Object.freeze(collectSearchTerms(form.tags, form.draft)), limit: form.limit });
  const id = "accepted-run";
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    if (init.method === "POST") {
      assert.deepEqual(JSON.parse(init.body), { ...options, id });
      assert.deepEqual(form.tags, ["ERP"]);
      return Response.json({ id }, { status: 202 });
    }
    return Response.json({ id, kind: "discovery", ...options, status: "completed", result: { new_companies: 1 } });
  });
  const reports = [];
  const final = followDiscovery(id, options, (run) => reports.push(run), new AbortController().signal,
    () => { form = { region: "", tags: [], draft: "", limit: form.limit }; });
  await settle();
  t.mock.timers.tick(0);
  assert.deepEqual(await final, { new_companies: 1 });
  assert.deepEqual(form, { region: "", tags: [], draft: "", limit: 50 });
  assert.equal(reports[0].region, "Stuttgart");
  assert.deepEqual(reports[0].terms, ["ERP", "Prozessoptimierung"]);
});

test("failed discovery start leaves user input available and never polls", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 409 }));
  const options = { region: "Stuttgart", terms: ["ERP"], limit: 50 };
  await assert.rejects(followDiscovery("rejected-run", options, () => assert.fail(), new AbortController().signal,
    () => assert.fail("Unaccepted run reset the controls.")), /läuft bereits/u);
  assert.deepEqual(options, { region: "Stuttgart", terms: ["ERP"], limit: 50 });
  assert.equal(request.mock.callCount(), 1);
});

// LIVE PROGRESS: The fixture combines a different run ID and a transport failure. The client
// should reconnect without displaying unrelated progress.
test("discovery polling ignores stale snapshots and recovers after an interrupted request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  let polls = 0;
  const id = "run-one";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body), { limit: 100, id });
      return Response.json({ id }, { status: 202 });
    }
    assert.match(url, /run-one$/u);
    if (++polls === 1) return Response.json({ id: "run-old", status: "completed", result: { ready: 99 } });
    if (polls === 2) throw new TypeError("Connection interrupted");
    if (polls === 3) return Response.json({ id, status: "running", counters: { researched: 10 } });
    return Response.json({ id, status: "completed", result: { ready: 1 } });
  });
  const final = followDiscovery(id, { limit: 100 }, (event) => events.push(event), new AbortController().signal);
  for (const ms of [0, 4000, 4000, 1200]) {
    await settle();
    t.mock.timers.tick(ms);
  }
  assert.deepEqual(await final, { ready: 1 });
  assert.deepEqual(events.map(({ id, reconnecting }) => [id, reconnecting]),
    [[id, true], [id, true], [id, false], [id, false]]);
});

test("unmount cancellation interrupts delayed polling immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const request = t.mock.method(globalThis, "fetch", async (_url, init) => init.method === "POST"
    ? Response.json({ id: "run-two" }, { status: 202 }) : Response.json({ id: "run-two", status: "running" }));
  const final = followDiscovery("run-two", { limit: 10 }, () => {}, controller.signal);
  await settle();
  t.mock.timers.tick(0);
  await settle();
  const canceled = assert.rejects(final, { name: "AbortError" });
  controller.abort();
  await canceled;
  t.mock.timers.tick(60_000);
  assert.equal(request.mock.callCount(), 2);
});

test("refresh polling rejects a missing run after backend restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method === "POST") {
      assert.equal(url, "/api/companies/research/runs");
      assert.deepEqual(JSON.parse(init.body), { id: "refresh-id" });
      return Response.json({ id: "refresh-id" }, { status: 202 });
    }
    assert.equal(url, "/api/companies/research/runs/refresh-id");
    return new Response(null, { status: 404 });
  });
  const final = assert.rejects(followRefresh("refresh-id", () => {}, new AbortController().signal), /nicht mehr verfügbar/u);
  await settle();
  t.mock.timers.tick(0);
  await final;
});
