import test from "node:test";
import assert from "node:assert/strict";
import { ignoreImage, listIgnoredImages, restoreIgnoredImage } from "../app/lib/ignored-images.server.js";

function fakeDatabase() {
  const rows = new Map();
  return {
    prepare(sql) {
      let values = [];
      return {
        bind(...nextValues) { values = nextValues; return this; },
        async run() {
          const key = `${values[0]}:${values[1]}`;
          if (sql.startsWith("INSERT")) rows.set(key, { image_id: values[1], filename: values[2], created_at: "2026-12-12" });
          if (sql.startsWith("DELETE")) rows.delete(key);
        },
        async all() {
          return { results: [...rows.entries()].filter(([key]) => key.startsWith(`${values[0]}:`)).map(([, row]) => row) };
        },
      };
    },
  };
}

test("ignoring an image is shop-scoped and reversible", async () => {
  const context = { cloudflare: { env: { DB: fakeDatabase() } } };
  await ignoreImage(context, "shop-a.myshopify.com", "gid://shopify/MediaImage/1", "picture.jpg");
  assert.equal((await listIgnoredImages(context, "shop-a.myshopify.com")).length, 1);
  assert.equal((await listIgnoredImages(context, "shop-b.myshopify.com")).length, 0);
  await restoreIgnoredImage(context, "shop-a.myshopify.com", "gid://shopify/MediaImage/1");
  assert.equal((await listIgnoredImages(context, "shop-a.myshopify.com")).length, 0);
});
