import assert from "node:assert/strict";
import test from "node:test";
import { isSessionEventOwnedByCurrent } from "../src/infrastructure/baileys/session-event-ownership.js";

const current = {
  sessionIsCurrent: true,
  eventGeneration: 8,
  currentGeneration: 8,
  eventAccountIdentity: "5554111111111@s.whatsapp.net",
  currentAccountIdentity: "5554111111111@s.whatsapp.net",
  socketAccountIdentity: "5554111111111@s.whatsapp.net",
  isStopping: false,
};

test("current generation and account identity own a session event", () => {
  assert.equal(isSessionEventOwnedByCurrent(current), true);
});

test("a delayed callback from the previous generation is rejected", () => {
  assert.equal(isSessionEventOwnedByCurrent({ ...current, eventGeneration: 7 }), false);
});

test("an event from the previous account is rejected even when slot is unchanged", () => {
  assert.equal(isSessionEventOwnedByCurrent({
    ...current,
    eventAccountIdentity: "5554222222222@s.whatsapp.net",
  }), false);
});

test("disposed or no-longer-current session callbacks are rejected", () => {
  assert.equal(isSessionEventOwnedByCurrent({ ...current, sessionIsCurrent: false }), false);
  assert.equal(isSessionEventOwnedByCurrent({ ...current, isStopping: true }), false);
});
