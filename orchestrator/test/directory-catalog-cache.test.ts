import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { WhatsAppDirectoryService, invalidateDirectoryCatalog } from "../src/application/whatsapp-directory-service.js";

function harness() {
  let providerCalls = 0;
  let conversationQueries = 0;
  const conversations = [{ id: "c1", contactId: null, contactJid: "5554111111111@s.whatsapp.net", lastText: "oi", lastMessageAt: new Date(), unreadCount: 1, contact: { phoneE164: "+5554111111111" } }];
  const db = {
    recipientListMember: { findMany: async () => [] },
    conversation: { findMany: async () => { conversationQueries += 1; return conversations; } },
    inboxPin: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const sessions = {
    liveAccountIdentity: (instanceId: string) => ({ instanceId, connected: true, jid: "5554999999999@s.whatsapp.net", phone: "+5554999999999", name: "Conta" }),
    listAvailableContacts: async () => {
      providerCalls += 1;
      return { total: 2, contacts: [
        { id: "5554222222222@s.whatsapp.net", phone: "+5554222222222", name: "Ana", source: "WHATSAPP_CONTACT", validPhone: true },
        { id: "5554333333333@s.whatsapp.net", phone: "+5554333333333", name: "Bruno", source: "WHATSAPP_CONTACT", validPhone: true },
      ] };
    },
  };
  const identities = {
    resolveMany: async (_instanceId: string, inputs: Array<{ jid?: string | null; phone?: string | null; name?: string | null }>) => inputs.map((input) => ({
      jid: input.jid ?? null, phone: input.phone ?? null, formattedPhone: input.phone ?? "", displayName: input.name ?? input.phone ?? "?", avatarUrl: null, initials: "?", source: "x", isResolved: true, nameSource: "SAVED_CONTACT", nameSourceInstanceId: null,
    })),
  };
  const service = new WhatsAppDirectoryService(db, sessions as never, identities as never);
  return { service, conversations, providerCalls: () => providerCalls, conversationQueries: () => conversationQueries };
}

test("o catálogo de contatos do chip é reaproveitado; as conversas são sempre lidas na hora", async () => {
  invalidateDirectoryCatalog();
  const h = harness();
  const first = await h.service.getContacts("chip-1A");
  const second = await h.service.getContacts("chip-1A");
  assert.equal(h.providerCalls(), 1, "catálogo montado só uma vez");
  assert.equal(h.conversationQueries(), 2, "conversas lidas nas duas vezes");
  assert.equal(first.total, 3);
  assert.deepEqual(second.contacts.map((contact) => contact.displayName).sort(), first.contacts.map((contact) => contact.displayName).sort());
  // A new message changes the conversation preview at once (not cached).
  h.conversations[0]!.lastText = "mensagem nova";
  const third = await h.service.getContacts("chip-1A");
  assert.equal(third.contacts.find((contact) => contact.conversationId === "c1")?.lastText, "mensagem nova");
  assert.equal(h.providerCalls(), 1);
});

test("editar um contato reconstrói o catálogo daquele chip na hora", async () => {
  invalidateDirectoryCatalog();
  const h = harness();
  await h.service.getContacts("chip-1A");
  invalidateDirectoryCatalog("chip-1A");
  await h.service.getContacts("chip-1A");
  assert.equal(h.providerCalls(), 2);
});
