import test from "node:test";
import assert from "node:assert/strict";
import { matchProductMedia, productFamilyFromShopify } from "../app/lib/product-context.server.js";

test("matches exact Shopify media IDs and does not guess from filenames", () => {
  const products = [{ id: "product-1", title: "Fogatti InstaCool Ultra RV Air Conditioner", handle: "instacool-ultra", productType: "Air Conditioner", tags: [], media: { nodes: [{ id: "media-1" }] } }];
  const images = [{ id: "media-1", filename: "unhelpful.jpg" }, { id: "media-2", filename: "instacool-ultra.jpg" }];
  const result = matchProductMedia(images, products);
  assert.equal(result[0].product.title, products[0].title);
  assert.equal(result[0].product.family, "rv_air_conditioner");
  assert.equal(result[1].product, null);
  assert.equal(result[1].productMatch, "none");
  assert.equal(matchProductMedia([images[1]], products, false)[0].productMatch, "unknown");
  assert.equal(productFamilyFromShopify(products[0]), "rv_air_conditioner");
});
