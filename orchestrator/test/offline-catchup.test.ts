import assert from "node:assert/strict";
import { test } from "node:test";
import { isOfflineCatchupMessage } from "../src/infrastructure/baileys/offline-catchup.js";

const since = new Date("2026-11-06T12:00:00Z");
const seconds = (iso: string) => new Date(iso).getTime() / 1_000;
const base = { allowAlerts: false, fromMe: false, since };

test("a message received during the reconnection alerts", () => {
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: seconds("2026-11-06T12:05:00Z") }), true);
});

test("older history stays quiet", () => {
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: seconds("2026-11-06T11:59:00Z") }), false);
});

test("own messages, unknown times and never-connected chips don't alert", () => {
  const providerSeconds = seconds("2026-11-06T12:05:00Z");
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds, fromMe: true }), false);
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: 0 }), false);
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds, since: null }), false);
});

test("a live message isn't catch-up: it already alerts by itself", () => {
  assert.equal(isOfflineCatchupMessage({ ...base, providerSeconds: seconds("2026-11-06T12:05:00Z"), allowAlerts: true }), false);
});
