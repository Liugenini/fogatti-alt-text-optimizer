import test from "node:test";
import assert from "node:assert/strict";
import {
  getRecommendedSeoKeyword,
  keywordCandidates,
  selectSeoKeyword,
} from "../app/lib/seo-keywords.js";

test("ranks imported keywords and avoids unsupported product specifics", () => {
  assert.equal(getRecommendedSeoKeyword("rv_air_conditioner"), "rv ac unit");
  const product = { family: "rv_air_conditioner", handle: "fogatti-rv-windows-air-conditioner", title: "Fogatti RV Windows Air Conditioner" };
  const candidates = keywordCandidates({ product });
  assert.equal(candidates[0].keyword, "rv window ac");
  assert.ok(candidates.every((entry) => !/rooftop|roof ac/.test(entry.keyword)));
  assert.equal(keywordCandidates({ product, imageType: "promo" }).length, 0);
});

test("does not invent a keyword for an unknown product family", () => {
  assert.equal(getRecommendedSeoKeyword("unknown"), "");
  assert.equal(getRecommendedSeoKeyword(""), "");
});

test("uses a custom keyword first and falls back to the recommendation", () => {
  assert.equal(
    selectSeoKeyword("custom rv cooling", "Fogatti RV air conditioner"),
    "custom rv cooling",
  );
  assert.equal(
    selectSeoKeyword("   ", "Fogatti RV air conditioner"),
    "Fogatti RV air conditioner",
  );
});
