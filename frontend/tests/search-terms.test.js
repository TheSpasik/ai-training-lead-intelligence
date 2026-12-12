/**
 * KEYWORD MATCHING: Verify normalized German suggestions, pasted terms and the inclusion of
 * pending search input.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { collectSearchTerms, suggestSearchTerms } from "../src/features/dashboard/search-terms.js";

test("local keyword suggestions rank prefixes and accept German accents and case", () => {
  assert.deepEqual(suggestSearchTerms("k", []), []);
  assert.equal(suggestSearchTerms("AUTOM", [])[0], "Automatisierung");
  assert.equal(suggestSearchTerms("buro", [])[0], "Büroorganisation");
  assert.equal(suggestSearchTerms("KÜN", [])[0], "Künstliche Intelligenz");
  assert.equal(suggestSearchTerms("gross", [])[0], "Großhandel");
  assert.ok(!suggestSearchTerms("erp", ["erp"]).includes("ERP"));
});

test("manual and pasted terms are deduplicated and the unsaved draft is included", () => {
  assert.deepEqual(collectSearchTerms([], " , "), []);
  assert.deepEqual(collectSearchTerms(["KI"], "ki, ERP , Büroorganisation, BUROORGANISATION, Eigener Begriff"),
    ["KI", "ERP", "Büroorganisation", "Eigener Begriff"]);
  assert.throws(() => collectSearchTerms(["KI", "ERP"], "A, B, C"), /vier/u);
  assert.throws(() => collectSearchTerms([], "x".repeat(51)), /50/u);
  assert.deepEqual(collectSearchTerms([], "x".repeat(50)), ["x".repeat(50)]);
});
