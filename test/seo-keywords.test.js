import test from "node:test";
import assert from "node:assert/strict";
import {
  getRecommendedSeoKeyword,
  selectSeoKeyword,
} from "../app/lib/seo-keywords.js";

test("recommends a controlled SEO keyword for each product family", () => {
  assert.equal(
    getRecommendedSeoKeyword("rv_air_conditioner"),
    "Fogatti RV air conditioner",
  );
  assert.equal(
    getRecommendedSeoKeyword("rv_tankless_water_heater"),
    "Fogatti RV tankless water heater",
  );
  assert.equal(
    getRecommendedSeoKeyword("rv_stove_oven"),
    "Fogatti RV stove and oven",
  );
  assert.equal(getRecommendedSeoKeyword("rv_range_hood"), "Fogatti RV range hood");
  assert.equal(getRecommendedSeoKeyword("rv_furnace"), "Fogatti RV furnace");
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
