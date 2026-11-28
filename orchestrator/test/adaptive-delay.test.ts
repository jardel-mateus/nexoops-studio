import assert from "node:assert/strict";
import test from "node:test";
import { calculateAdaptiveDelay } from "../src/domain/adaptive-delay.js";

test("adaptive delay always stays inside the configured safety ceiling", () => {
  for (let iteration = 0; iteration < 50; iteration += 1) {
    const delay = calculateAdaptiveDelay({
      minDelayMs: 15_000,
      maxDelayMs: 45_000,
      maxAllowedDelayMs: 60_000,
      latencyEwmaMs: 18_000,
      consecutiveFailures: 10,
    });
    assert.ok(delay >= 15_000);
    assert.ok(delay <= 60_000);
  }
});

test("adaptive delay rejects inverted ranges", () => {
  assert.throws(
    () =>
      calculateAdaptiveDelay({
        minDelayMs: 10_000,
        maxDelayMs: 5_000,
        maxAllowedDelayMs: 30_000,
        latencyEwmaMs: null,
        consecutiveFailures: 0,
      }),
    /Faixa de delay inválida/,
  );
});
