import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import { test } from "node:test";
import { hmacSign } from "@whiskeysockets/baileys";
import { findContactRecordKey } from "../src/infrastructure/baileys/verified-app-state.js";
import { isMultiSendHeld } from "../src/application/multi-region-campaign-service.js";

const oldKey = { id: "old", keyData: Buffer.alloc(32, 1) };
const newKey = { id: "new", keyData: Buffer.alloc(32, 2) };

function indexMac(jid: string, keyData: Uint8Array): string {
  const indexKey = Buffer.from(hkdfSync("sha256", keyData, Buffer.alloc(0), "WhatsApp Mutation Keys", 160)).subarray(0, 32);
  return hmacSign(Buffer.from(JSON.stringify(["contact", jid])), indexKey).toString("base64");
}

test("a contact saved with an older sync key is found with that key", () => {
  const jid = "5511999990000@s.whatsapp.net";
  const map = { [indexMac(jid, oldKey.keyData)]: { valueMac: new Uint8Array(32) } };
  assert.equal(findContactRecordKey(map, jid, [newKey, oldKey]), "old");
});

test("a contact that isn't in the address book is never removed", () => {
  const map = { [indexMac("5511999990000@s.whatsapp.net", newKey.keyData)]: { valueMac: new Uint8Array(32) } };
  assert.equal(findContactRecordKey(map, "5511888880000@s.whatsapp.net", [newKey, oldKey]), null);
});

test("a held chip waits; a dated hold ends by itself", () => {
  const now = new Date("2026-11-06T12:00:00Z");
  assert.equal(isMultiSendHeld({ multiSendHoldReason: null }, now), false);
  assert.equal(isMultiSendHeld(undefined, now), false);
  assert.equal(isMultiSendHeld({ multiSendHoldReason: "SESSION_REMOVED", multiSendHoldUntil: null }, now), true);
  assert.equal(isMultiSendHeld({ multiSendHoldReason: "REACHOUT_TIMELOCK", multiSendHoldUntil: new Date("2026-11-06T13:00:00Z") }, now), true);
  assert.equal(isMultiSendHeld({ multiSendHoldReason: "REACHOUT_TIMELOCK", multiSendHoldUntil: new Date("2026-11-06T11:00:00Z") }, now), false);
});
