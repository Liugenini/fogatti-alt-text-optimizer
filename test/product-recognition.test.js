import test from "node:test";
import assert from "node:assert/strict";
import { PRODUCT_FAMILIES } from "../app/lib/product-reference-catalog.js";

test("product reference catalog contains the five controlled families", () => {
  assert.deepEqual(Object.keys(PRODUCT_FAMILIES).sort(), [
    "rv_air_conditioner",
    "rv_furnace",
    "rv_range_hood",
    "rv_stove_oven",
    "rv_tankless_water_heater",
  ]);
});

test("furnace reference never claims an exact capacity model", () => {
  assert.equal(PRODUCT_FAMILIES.rv_furnace[0].exactModel, "");
  assert.match(PRODUCT_FAMILIES.rv_furnace[0].safeProductLabel, /RV furnace/);
});
