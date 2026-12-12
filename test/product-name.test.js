import test from "node:test";
import assert from "node:assert/strict";
import { addSafeProductNameToDraft, containsConflictingCategory, correctedPublicRecognition, normalizePublicRecognition, safeProductName, SAFE_PRODUCT_NAMES } from "../app/lib/product-name.js";

test("uses Shopify title first and safe category name for unlinked images", () => {
  const recognition = { productFamily: "rv_range_hood", exactModel: "Fogatti 13-inch RV Range Hood", needsReview: true };
  assert.equal(safeProductName({ title: "Fogatti RV Range Hood Black" }, recognition), "Fogatti RV Range Hood Black");
  assert.equal(safeProductName(null, recognition), "Fogatti RV range hood");
  assert.equal(safeProductName(null, { productFamily: "unknown" }), "");
});

test("adds safe product name without dropping the image-specific description", () => {
  assert.equal(
    addSafeProductNameToDraft("Black under-cabinet range hood mounted above a white subway tile backsplash", "Fogatti RV range hood", "rv_range_hood"),
    "Black under-cabinet Fogatti RV range hood mounted above a white subway tile backsplash",
  );
});

test("every supported public-image family receives a safe product name", () => {
  for (const [family, name] of Object.entries(SAFE_PRODUCT_NAMES)) {
    const recognition = normalizePublicRecognition(
      { family, confidence: "high", visibleEvidence: "visible product" },
      { exactModel: "Unverified Model 9000", confidence: "medium" },
    );
    assert.equal(safeProductName(null, recognition), name, family);
    assert.equal(recognition.safeProductLabel, name, family);
    assert.equal(recognition.needsReview, true, family);
    assert.equal(recognition.confidence, "medium", family);
    assert.ok(!name.includes("Unverified Model"), family);
  }
});

test("manual furnace correction uses the safe category and rejects water heater wording", () => {
  const corrected = correctedPublicRecognition("rv_furnace");
  assert.equal(corrected.safeProductLabel, "Fogatti RV furnace");
  assert.equal(corrected.source, "manual");
  assert.equal(correctedPublicRecognition("unknown"), null);
  assert.equal(containsConflictingCategory("Fogatti RV tankless water heater mounted in an RV", "rv_furnace"), true);
  assert.equal(containsConflictingCategory("Fogatti RV furnace mounted in an RV side compartment", "rv_furnace"), false);
});
