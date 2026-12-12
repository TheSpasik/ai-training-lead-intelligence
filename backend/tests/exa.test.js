/**
 * AI EXTRACTION: Exercise optional evidence selection when Exa and local Ollama have different
 * availability.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { selectOfficePhone } from "../app/integrations/ai/contact-selection.js";
import { createExaClient } from "../app/integrations/ai/exa.js";

// API COSTS: Simulate a blocked Exa response, then verify the local fallback can use the same
// validated candidate set.
test("contact selection uses Exa first and falls back to local Ollama during cooldown", async () => {
  const calls = [];
  let now = 1000;
  let limited = false;
  const fetchImpl = async (url, options) => {
    if (url === "https://api.exa.ai/answer") {
      calls.push("exa");
      assert.equal(options.headers["x-api-key"], "fixture-key");
      assert.deepEqual(JSON.parse(options.body).outputSchema.required, ["selected"]);
      if (limited) return Response.json({}, { status: 429, headers: { "Retry-After": "3" } });
      return Response.json({ answer: { selected: "candidate_1" } });
    }
    calls.push("ollama");
    assert.equal(url, "http://127.0.0.1:11434/api/chat");
    assert.equal(options.headers["x-api-key"], undefined);
    return Response.json({ message: { content: JSON.stringify({ selected: "candidate_2" }) } });
  };
  const exa = createExaClient({ exaApiKey: "fixture-key" }, fetchImpl, () => now);
  const select = () => selectOfficePhone("qwen3.5:4b", [
    { value: "+493023125001", context: "Zentrale" }, { value: "+493023125002", context: "Geschäftsstelle" },
  ], fetchImpl, exa);
  assert.equal(await select(), "+493023125001");
  limited = true;
  assert.equal(await select(), "+493023125002");
  assert.equal(await select(), "+493023125002");
  assert.deepEqual(calls, ["exa", "exa", "ollama", "ollama"]);
  limited = false;
  now += 3100;
  assert.equal(await select(), "+493023125001");
});
