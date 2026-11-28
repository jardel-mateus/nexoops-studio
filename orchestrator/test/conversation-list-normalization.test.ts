import assert from "node:assert/strict";
import test from "node:test";
import { deduplicateConversationRows } from "../src/application/conversation-list-normalization.js";

const date = (value: string) => new Date(`2026-10-10T${value}:00.000Z`);

test("deduplicates legacy rows by instance and canonical remote JID", () => {
  const rows = deduplicateConversationRows([
    { id: "old", instanceId: "1a", contactJid: "5555:4@s.whatsapp.net", contactId: null, unreadCount: 1, lastMessageAt: date("10:00"), updatedAt: date("10:00") },
    { id: "new", instanceId: "1a", contactJid: "5555@s.whatsapp.net", contactId: "contact-1", unreadCount: 3, lastMessageAt: date("10:05"), updatedAt: date("10:05") },
    { id: "other-slot", instanceId: "3a", contactJid: "5555@s.whatsapp.net", contactId: "contact-3", unreadCount: 2, lastMessageAt: date("10:05"), updatedAt: date("10:05") },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.instanceId === "1a")?.id, "new");
  assert.equal(rows.find((row) => row.instanceId === "1a")?.contactId, "contact-1");
  assert.equal(rows.find((row) => row.instanceId === "1a")?.unreadCount, 3);
  assert.equal(rows.find((row) => row.instanceId === "3a")?.contactId, "contact-3");
});

test("does not collapse incomplete rows with no remote JID", () => {
  const rows = deduplicateConversationRows([
    { id: "missing-a", instanceId: "1a", contactJid: "", contactId: null, unreadCount: 0, lastMessageAt: null, updatedAt: date("10:00") },
    { id: "missing-b", instanceId: "1a", contactJid: "", contactId: null, unreadCount: 0, lastMessageAt: null, updatedAt: date("10:01") },
  ]);
  assert.deepEqual(rows.map((row) => row.id).sort(), ["missing-a", "missing-b"]);
});
