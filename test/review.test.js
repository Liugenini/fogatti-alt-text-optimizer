import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDraft, flagDuplicateDrafts } from "../app/lib/review.js";

const image = { productMatch: "exact", product: { title: "Fogatti InstaCool Ultra RV Air Conditioner", variantTitle: "", sku: "" } };

test("routes clean Shopify-linked drafts past review", () => {
  assert.equal(evaluateDraft({ image, draft: { altText: "Fogatti InstaCool Ultra RV Air Conditioner on a white RV roof", imageType: "product_main", confidence: "high" } }).tier, "auto");
});

test("flags conflicts, unlinked media, and duplicate alt text", () => {
  assert.equal(evaluateDraft({ image, draft: { altText: "Fogatti InstaCool Max RV Air Conditioner on a roof", visualConflict: true } }).tier, "review");
  assert.equal(evaluateDraft({ image: { productMatch: "none", product: null }, draft: { altText: "RV air conditioner on a roof" } }).tier, "review");
  const duplicates = flagDuplicateDrafts([{ imageId: "a", altText: "Same alt text" }, { imageId: "b", altText: "same  alt text" }]);
  assert.equal(duplicates[1].duplicate, true);
});
