import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ContactService } from "../src/application/contact-service.js";
import type { ContactIdentityService } from "../src/application/contact-identity-service.js";
import type { WhatsAppProvider } from "../src/application/whatsapp-provider.js";
import type { AuditLogger } from "../src/infrastructure/prisma/audit-log.js";

function serviceFixture(options: { otherSlot?: boolean } = {}) {
  const accountIdentityJid = "5554999999999@s.whatsapp.net";
  const oldPhone = "+5554888888888";
  const writes: Array<{ target: string; args: unknown }> = [];
  const db = {
    recipientList: { findUniqueOrThrow: async () => ({ id: "list-1a" }) },
    recipientListMember: {
      findUnique: async () => null,
      findUniqueOrThrow: async () => ({ sourceAccountJid: accountIdentityJid, contact: { phoneE164: oldPhone } }),
      findMany: async () => options.otherSlot
        ? [{ sourceAccountJid: "5554333333333@s.whatsapp.net", list: { instanceId: "instance-3a" } }]
        : [{ sourceAccountJid: accountIdentityJid, list: { instanceId: "instance-1a" } }],
      create: async () => ({}),
    },
    contact: {
      findUnique: async (args: unknown) => { writes.push({ target: "contact.findUnique", args }); return null; },
      update: async (args: unknown) => { writes.push({ target: "contact.update", args }); return {}; },
      upsert: async (args: unknown) => {
        writes.push({ target: "contact.upsert", args });
        return { id: "contact-1", phoneE164: oldPhone, consentStatus: "PENDING" };
      },
    },
    accountContactIdentity: {
      updateMany: async (args: unknown) => { writes.push({ target: "identity.updateMany", args }); return { count: 0 }; },
      upsert: async (args: unknown) => { writes.push({ target: "identity.upsert", args }); return {}; },
    },
  } as unknown as PrismaClient;
  const sessions = {
    liveAccountIdentity: () => ({ connected: true, jid: accountIdentityJid, phone: "5554999999999", name: "Conta 1A" }),
    isReady: () => true,
  } as unknown as WhatsAppProvider;
  const audit = { record: async () => undefined } as unknown as AuditLogger;
  const service = new ContactService(db, audit, {} as ContactIdentityService, sessions);
  return { service, writes, oldPhone, accountIdentityJid };
}

test("editing a shared phone from one slot is rejected before changing the shared Contact row", async () => {
  const { service, writes } = serviceFixture({ otherSlot: true });
  await assert.rejects(
    service.update("instance-1a", "contact-1", { name: "Nome local", phone: "+5554777777777", manualName: true }, "operator"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "CONTACT_PHONE_SHARED_ACROSS_SLOTS",
  );
  assert.equal(writes.some((write) => write.target === "contact.update"), false);
});

test("consent-only edits do not promote a displayed provider name to MANUAL_NEXO", async () => {
  const { service, writes, oldPhone } = serviceFixture();
  await service.update("instance-1a", "contact-1", { name: "Perfil WhatsApp", phone: oldPhone, consentStatus: "OPTED_IN" }, "operator");
  assert.equal(writes.some((write) => write.target.startsWith("identity.")), false);
});

test("manual contact names are persisted per account without becoming the global Contact.firstName", async () => {
  const { service, writes, accountIdentityJid, oldPhone } = serviceFixture();
  await service.create("instance-1a", { name: "CLIENTE 1A", phone: oldPhone }, "operator");
  const contactCreate = writes.find((write) => write.target === "contact.upsert")?.args as { create?: { firstName?: string | null } };
  const identityCreate = writes.find((write) => write.target === "identity.upsert")?.args as { create?: { instanceId?: string; accountIdentityJid?: string; displayName?: string; nameSource?: string } };
  assert.equal(contactCreate.create?.firstName, null);
  assert.equal(identityCreate.create?.instanceId, "instance-1a");
  assert.equal(identityCreate.create?.accountIdentityJid, accountIdentityJid);
  assert.equal(identityCreate.create?.displayName, "CLIENTE 1A");
  assert.equal(identityCreate.create?.nameSource, "MANUAL_NEXO");
});
