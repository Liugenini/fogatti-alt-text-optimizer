import test from "node:test";
import assert from "node:assert/strict";
import {
  includesConfirmedProductName,
  isAltTextLengthValid,
  validateShopifyImageUrl,
} from "../app/lib/deepseek.server.js";

test("accepts Shopify CDN HTTPS images", () => {
  assert.equal(
    validateShopifyImageUrl("https://cdn.shopify.com/s/files/1/example.jpg?v=1"),
    "https://cdn.shopify.com/s/files/1/example.jpg?v=1",
  );
});

test("rejects non-Shopify image hosts", () => {
  assert.throws(
    () => validateShopifyImageUrl("https://example.com/image.jpg"),
    /只允许分析/,
  );
});

test("rejects insecure Shopify CDN URLs", () => {
  assert.throws(
    () => validateShopifyImageUrl("http://cdn.shopify.com/image.jpg"),
    /只允许分析/,
  );
});

test("accepts alt text between 40 and 125 characters", () => {
  assert.equal(isAltTextLengthValid("a".repeat(40)), true);
  assert.equal(isAltTextLengthValid("a".repeat(125)), true);
});

test("rejects alt text outside the 40 to 125 character range", () => {
  assert.equal(isAltTextLengthValid("a".repeat(39)), false);
  assert.equal(isAltTextLengthValid("a".repeat(126)), false);
});

test("requires the confirmed product name in generated alt text", () => {
  assert.equal(
    includesConfirmedProductName(
      "Fogatti InstaCool Ultra RV Air Conditioner mounted on a white RV roof",
      "Fogatti InstaCool Ultra RV Air Conditioner",
    ),
    true,
  );
  assert.equal(
    includesConfirmedProductName(
      "White Fogatti rooftop unit mounted on an RV roof",
      "Fogatti InstaCool Ultra RV Air Conditioner",
    ),
    false,
  );
});

test("allows a draft without a confirmed product name", () => {
  assert.equal(includesConfirmedProductName("Generic RV rooftop unit", ""), true);
});
