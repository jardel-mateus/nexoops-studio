import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ContactIdentityService } from "../src/application/contact-identity-service.js";
import { InboxService } from "../src/application/inbox-service.js";
import type { WhatsAppProvider } from "../src/application/whatsapp-provider.js";

function makeForwardService(options: { membership: boolean }) {
  const instanceId = "00000000-0000-4000-8000-000000000001";
  const accountJid = "5554111111111@s.whatsapp.net";
  const contactId = "00000000-0000-4000-8000-000000000002";
  const sourceId = "00000000-0000-4000-8000-000000000003";
  const recipientPhone = "+5554999999999";
  const writes: Array<{ target: string; args: unknown }> = [];
  const source = {
    id: sourceId,
    instanceId,
    conversationId: "00000000-0000-4000-8000-000000000004",
    providerMessageId: "provider-source",
    text: "Mensagem encaminhada",
    caption: null,
    messageType: "TEXT",
    mediaAvailable: false,
    conversation: { accountIdentityJid: accountJid },
  };
  const db = {
    inboundMessage: {
      findUnique: async (args: { select?: Record<string, boolean> }) => args.select?.timestamp
        ? { instanceId, timestamp: new Date("2026-10-10T10:00:00.000Z") }
        : source,
      upsert: async (args: unknown) => { writes.push({ target: "inboundMessage.upsert", args }); return {}; },
    },
    recipientList: { findUnique: async () => ({ id: "list-1a" }) },
    recipientListMember: {
      findFirst: async (args: unknown) => {
        writes.push({ target: "recipientListMember.findFirst", args });
        return options.membership ? { contactId, contact: { phoneE164: recipientPhone } } : null;
      },
    },
    accountContactIdentity: {
      findUnique: async () => null,
      findMany: async () => [],
    },
    conversation: {
      update: async (args: unknown) => { writes.push({ target: "conversation.update", args }); return {}; },
    },
    $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
      $executeRaw: async () => 0,
      $queryRaw: async () => [],
      conversation: {
        findMany: async () => [],
        create: async (args: unknown) => {
          writes.push({ target: "conversation.create", args });
          return { id: "00000000-0000-4000-8000-000000000005", instanceId, accountIdentityJid: accountJid, contactJid: recipientPhone.slice(1) + "@s.whatsapp.net", contactId };
        },
      },
    }),
  } as unknown as PrismaClient;
  let sendCalls = 0;
  const privateSender = {
    send: async (input: unknown) => {
      sendCalls += 1;
      writes.push({ target: "privateSender.send", args: input });
      return { result: { messageId: "provider-forwarded" }, resolution: { sendJid: recipientPhone.slice(1) + "@s.whatsapp.net", pnJid: recipientPhone.slice(1) + "@s.whatsapp.net" } };
    },
  };
  const sessions = {
    liveAccountIdentity: (id: string) => ({ instanceId: id, connected: true, jid: accountJid, phone: "+5554111111111", name: "Conta 1A" }),
    isReady: () => true,
  } as unknown as WhatsAppProvider;
  const service = new InboxService(db, sessions, { record: async () => undefined } as never, privateSender as never, new ContactIdentityService(db));
  return { service, writes, sendCalls: () => sendCalls, instanceId, contactId, sourceId, accountJid, recipientPhone };
}

test("forwarding can create a conversation for a contact owned by the current slot", async () => {
  const fixture = makeForwardService({ membership: true });
  const result = await fixture.service.forwardMessage({
    source: { kind: "PRIVATE", messageId: fixture.sourceId },
    destinations: [{ kind: "PRIVATE", contactId: fixture.contactId }],
  }, "operator");
  assert.equal(result.results[0]?.status, "SENT");
  assert.equal(fixture.sendCalls(), 1);
  const membership = fixture.writes.find((write) => write.target === "recipientListMember.findFirst")?.args as { where: { listId: string; contactId: string; sourceAccountJid: string } };
  assert.deepEqual(membership.where, { listId: "list-1a", contactId: fixture.contactId, sourceAccountJid: fixture.accountJid });
  const senderInput = fixture.writes.find((write) => write.target === "privateSender.send")?.args as { instanceId: string; contactId: string; phoneE164: string };
  assert.equal(senderInput.instanceId, fixture.instanceId);
  assert.equal(senderInput.contactId, fixture.contactId);
  assert.equal(senderInput.phoneE164, fixture.recipientPhone);
  assert.equal(fixture.writes.some((write) => write.target === "conversation.create"), true);
  assert.equal(fixture.writes.some((write) => write.target === "inboundMessage.upsert"), true);
});

test("forwarding rejects a contact not owned by the active account before sending", async () => {
  const fixture = makeForwardService({ membership: false });
  const result = await fixture.service.forwardMessage({
    source: { kind: "PRIVATE", messageId: fixture.sourceId },
    destinations: [{ kind: "PRIVATE", contactId: fixture.contactId }],
  }, "operator");
  assert.equal(result.results[0]?.status, "FAILED");
  assert.equal(fixture.sendCalls(), 0);
});
