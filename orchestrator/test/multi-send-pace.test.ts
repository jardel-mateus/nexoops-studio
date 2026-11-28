import assert from "node:assert/strict";
import test from "node:test";
import { paceFactor, pacedDelayMs } from "../src/application/multi-region-campaign-service.js";

test("multi pace: normal chips keep the exact configured interval", () => {
  assert.equal(pacedDelayMs(5_000, 100), 5_000);
  assert.equal(pacedDelayMs(5_000, null), 5_000);
  assert.equal(pacedDelayMs(5_000, undefined), 5_000);
  assert.equal(paceFactor(100), 1);
});

test("multi pace: a slowed chip waits longer, with ±25% variation", () => {
  assert.equal(pacedDelayMs(5_000, 200, () => 0), 7_500);
  assert.equal(pacedDelayMs(5_000, 200, () => 0.5), 10_000);
  assert.equal(pacedDelayMs(5_000, 200, () => 1), 12_500);
  assert.equal(paceFactor(300), 3);
  assert.equal(paceFactor(9_999), 4);
});
