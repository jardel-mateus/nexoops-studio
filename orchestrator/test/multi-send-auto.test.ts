import assert from "node:assert/strict";
import { test } from "node:test";
import { audienceSkipReason, autoCampaignShare, autoDailyLimit, autoPacePercent, isOptOutReply } from "../src/application/multi-send-auto.js";

const healthy = { sent: 400, replied: 12, sendingDays: 20, strikes: 0 };

test("the daily limit follows what happened to the chip", () => {
  assert.equal(autoDailyLimit(healthy), 80);
  assert.equal(autoCampaignShare(autoDailyLimit(healthy)), 40);
  assert.equal(autoDailyLimit({ ...healthy, replied: 40 }), 100);
  assert.equal(autoDailyLimit({ ...healthy, replied: 1 }), 40);
  assert.equal(autoDailyLimit({ ...healthy, strikes: 1 }), 20);
  assert.equal(autoDailyLimit({ ...healthy, strikes: 2 }), 10);
});

test("a chip that wasn't sending starts small and grows", () => {
  assert.equal(autoDailyLimit({ sent: 0, replied: 0, sendingDays: 0, strikes: 0 }), 15);
  assert.equal(autoDailyLimit({ sent: 30, replied: 0, sendingDays: 3, strikes: 0 }), 30);
  assert.equal(autoDailyLimit({ sent: 90, replied: 0, sendingDays: 7, strikes: 0 }), 80);
});

test("without enough sends a chip isn't judged by its replies", () => {
  assert.equal(autoPacePercent({ sent: 50, replied: 0, sendingDays: 10, strikes: 0 }), 100);
  assert.equal(autoPacePercent({ ...healthy, replied: 1 }), 200);
  assert.equal(autoPacePercent({ ...healthy, strikes: 1 }), 300);
});

const now = new Date("2026-11-10T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60_000);

test("a contact rests between campaigns and pauses after 10 without an answer in 14 days", () => {
  const tenInARow = Array.from({ length: 10 }, (_, index) => daysAgo(index + 1));
  assert.equal(audienceSkipReason({ sentAt: [], lastReplyAt: null }, now), null);
  assert.equal(audienceSkipReason({ sentAt: [daysAgo(0.5)], lastReplyAt: null }, now), "AUTO_SENT_RECENTLY");
  assert.equal(audienceSkipReason({ sentAt: [daysAgo(1)], lastReplyAt: null }, now), null);
  assert.equal(audienceSkipReason({ sentAt: [daysAgo(0.5)], lastReplyAt: null }, now, 6), null);
  assert.equal(audienceSkipReason({ sentAt: tenInARow, lastReplyAt: null }, now), "AUTO_NO_RESPONSE");
  assert.equal(audienceSkipReason({ sentAt: tenInARow, lastReplyAt: daysAgo(4) }, now), null);
  // After two weeks those sends no longer count: a pause, not a removal.
  assert.equal(audienceSkipReason({ sentAt: tenInARow.map((date) => new Date(date.getTime() - 15 * 24 * 60 * 60_000)), lastReplyAt: null }, now), null);
});

test("only a clear request to stop counts as opt-out", () => {
  for (const text of ["Sair", "PARAR", "não quero", "nao quero mais", "Não me mande mais!", "pare de mandar"]) assert.equal(isOptOutReply(text), true, text);
  for (const text of ["quero saber o preço", "não quero esse, tem outro?", "sair daqui a pouco", null, ""]) assert.equal(isOptOutReply(text), false, String(text));
});
