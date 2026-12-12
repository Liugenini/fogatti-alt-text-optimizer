import test from "node:test";
import assert from "node:assert/strict";
import { collectPublishableDrafts } from "../app/lib/batch-publishing.js";

const images = [{ id: "auto", status: "READY" }, { id: "review", status: "READY" }];
const results = new Map([
  ["auto", { altText: "Fogatti RV range hood above a white kitchen backsplash", review: { tier: "auto" } }],
  ["review", { altText: "Fogatti RV furnace fitted beneath a cabinet in an RV", review: { tier: "review" } }],
]);

test("batch publishing keeps auto drafts and requires approval for review drafts", () => {
  const initial = collectPublishableDrafts({ images, results, overrides: new Map(), approvedIds: new Set() });
  assert.deepEqual(initial.map((entry) => entry.imageId), ["auto"]);
  const approved = collectPublishableDrafts({ images, results, overrides: new Map(), approvedIds: new Set(["review"]) });
  assert.deepEqual(approved.map((entry) => entry.imageId), ["auto", "review"]);
});

test("batch publishing uses an edited draft only after renewed approval", () => {
  const revised = "Fogatti RV range hood installed above a white tile backsplash";
  const overrides = new Map([["auto", revised]]);
  assert.equal(collectPublishableDrafts({ images, results, overrides, approvedIds: new Set() }).length, 0);
  const approved = collectPublishableDrafts({ images, results, overrides, approvedIds: new Set(["auto"]) });
  assert.equal(approved[0].altText, revised);
});
