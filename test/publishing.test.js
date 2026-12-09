import test from "node:test";
import assert from "node:assert/strict";
import {
  assertPublishStoreAllowed,
  isPublishStoreAllowed,
} from "../app/lib/publishing.server.js";

test("allows only the explicitly configured store", () => {
  assert.equal(
    assertPublishStoreAllowed(
      "fogatti-alt-text-test.myshopify.com",
      "FOGATTI-ALT-TEXT-TEST.MYSHOPIFY.COM",
    ),
    "fogatti-alt-text-test.myshopify.com",
  );
});

test("blocks publishing when no store is configured", () => {
  assert.throws(
    () => assertPublishStoreAllowed("fogatti-alt-text-test.myshopify.com", ""),
    /发布功能已锁定/,
  );
});

test("blocks publishing to a different store", () => {
  assert.throws(
    () =>
      assertPublishStoreAllowed(
        "fogatti.myshopify.com",
        "fogatti-alt-text-test.myshopify.com",
      ),
    /不在允许发布的测试店名单中/,
  );
});

test("allows a store from a comma-separated publish allowlist", () => {
  assert.equal(
    assertPublishStoreAllowed(
      "fogattiliving.myshopify.com",
      "fogatti-alt-text-test.myshopify.com, fogattiliving.myshopify.com",
    ),
    "fogattiliving.myshopify.com",
  );
  assert.equal(
    isPublishStoreAllowed(
      "fogattiliving.myshopify.com",
      "fogatti-alt-text-test.myshopify.com,fogattiliving.myshopify.com",
    ),
    true,
  );
});
