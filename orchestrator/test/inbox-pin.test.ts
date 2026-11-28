import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { InboxService } from "../src/application/inbox-service.js";
import { ContactIdentityService } from "../src/application/contact-identity-service.js";

function makeService(conversation: { instanceId: string; accountIdentityJid: string; contactJid: string } | null) {
  const writes: Array<Record<string, unknown>> = [];
  const db = {
    conversation: { findUnique: async () => conversation },
    inboxPin: {
      upsert: async (input: Record<string, unknown>) => { writes.push(input); return input; },
      deleteMany: async (input: Record<string, unknown>) => { writes.push(input); return { count: 1 }; },
    },
  } as unknown as PrismaClient;
  const sessions = {
    liveAccountIdentity: (instanceId: string) => ({ instanceId, connected: true, jid: "5554111111111@s.whatsapp.net", phone: "+5554111111111", name: "Conta" }),
    listPromotionGroups: async () => [{ id: "120363000000000000@g.us" }],
  };
  const service = new InboxService(db, sessions as never, { record: async () => undefined } as never, {} as never, new ContactIdentityService(db));
  return { service, writes };
}

test("private pin is persisted using the active instance, account and canonical conversation JID", async () => {
  const { service, writes } = makeService({ instanceId: "slot-1a", accountIdentityJid: "5554111111111@s.whatsapp.net", contactJid: "5554999999999@s.whatsapp.net" });
  assert.deepEqual(await service.setPin({ instanceId: "slot-1a", kind: "CONVERSATION", targetId: "conversation-id", pinned: true }, "operator"), { pinned: true });
  const write = writes[0] as { create: Record<string, unknown> };
  assert.equal(write.create.instanceId, "slot-1a");
  assert.equal(write.create.accountIdentityJid, "5554111111111@s.whatsapp.net");
  assert.equal(write.create.targetKind, "CONVERSATION");
  assert.equal(write.create.targetJid, "5554999999999@s.whatsapp.net");
});

test("pinning a conversation owned by another slot is rejected without writes", async () => {
  const { service, writes } = makeService({ instanceId: "slot-3a", accountIdentityJid: "5554333333333@s.whatsapp.net", contactJid: "5554999999999@s.whatsapp.net" });
  await assert.rejects(service.setPin({ instanceId: "slot-1a", kind: "CONVERSATION", targetId: "conversation-id", pinned: true }, "operator"), /não pertence à conta ativa/i);
  assert.equal(writes.length, 0);
});

test("group pin uses the group id and the active account-scoped key", async () => {
  const { service, writes } = makeService(null);
  await service.setPin({ instanceId: "slot-1a", kind: "GROUP", targetId: "120363000000000000@g.us", pinned: true }, "operator");
  const write = writes[0] as { create: Record<string, unknown> };
  assert.equal(write.create.targetKind, "GROUP");
  assert.equal(write.create.targetJid, "120363000000000000@g.us");
  assert.equal(write.create.accountIdentityJid, "5554111111111@s.whatsapp.net");
});
