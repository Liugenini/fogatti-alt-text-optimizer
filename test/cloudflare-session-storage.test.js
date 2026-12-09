import test from "node:test";
import assert from "node:assert/strict";
import { Session } from "@shopify/shopify-api";
import { CloudflareD1SessionStorage } from "../app/cloudflare-session-storage.server.js";

function createFakeD1() {
  const rows = new Map();

  return {
    prepare(sql) {
      let values = [];
      return {
        bind(...nextValues) {
          values = nextValues;
          return this;
        },
        async run() {
          if (sql.startsWith("INSERT")) {
            rows.set(values[0], {
              id: values[0],
              shop: values[1],
              data: values[2],
              expires_at: values[3],
            });
          } else if (sql.startsWith("DELETE")) {
            rows.delete(values[0]);
          }
          return { success: true };
        },
        async first() {
          return rows.get(values[0]);
        },
        async all() {
          return {
            results: [...rows.values()].filter((row) => row.shop === values[0]),
          };
        },
      };
    },
    async batch(statements) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
  };
}

test("stores, loads, finds, and deletes Shopify sessions in D1", async () => {
  const storage = new CloudflareD1SessionStorage(createFakeD1());
  const session = new Session({
    id: "offline_test-shop.myshopify.com",
    shop: "test-shop.myshopify.com",
    state: "state",
    isOnline: false,
    accessToken: "test-token",
    scope: "read_files,write_files",
  });

  assert.equal(await storage.storeSession(session), true);
  assert.equal((await storage.loadSession(session.id))?.accessToken, "test-token");
  assert.equal((await storage.findSessionsByShop(session.shop)).length, 1);
  assert.equal(await storage.deleteSessions([session.id]), true);
  assert.equal(await storage.loadSession(session.id), undefined);
});
