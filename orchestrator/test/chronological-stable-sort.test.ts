import assert from "node:assert/strict";
import test from "node:test";
import { chronologicalStableSort } from "../src/application/chronological-stable-sort.js";

test("multi-message forwarding order is chronological and stable for equal timestamps", () => {
  const receivedInSelectionOrder = [
    { id: "later", at: new Date("2026-10-10T10:02:00.000Z") },
    { id: "same-a", at: new Date("2026-10-10T10:01:00.000Z") },
    { id: "same-b", at: new Date("2026-10-10T10:01:00.000Z") },
    { id: "earlier", at: new Date("2026-10-10T10:00:00.000Z") },
  ];

  assert.deepEqual(
    chronologicalStableSort(receivedInSelectionOrder, (item) => item.at).map((item) => item.id),
    ["earlier", "same-a", "same-b", "later"],
  );
});
