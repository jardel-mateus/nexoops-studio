import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ContactIdentityService } from "../src/application/contact-identity-service.js";

function identityService(scopedRows: Array<Record<string, unknown>> = [], providerRows: Array<Record<string, unknown>> = []) {
  const db = {
    contact: { findMany: async () => [{ phoneE164: "+5554999999999", externalRef: null, firstName: "NOME DE OUTRO SLOT", preferredInstanceId: "slot-3a", metadata: null }] },
    whatsAppContact: { findMany: async () => providerRows },
    accountContactIdentity: { findMany: async () => scopedRows },
  } as unknown as PrismaClient;
  return new ContactIdentityService(db);
}

test("account-scoped resolution never falls back to global Contact.firstName", async () => {
  const identity = await identityService().resolve("slot-1a", {
    jid: "5554999999999@s.whatsapp.net",
    phone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
  });
  assert.equal(identity.displayName, "+55 54 99999-9999");
});

test("conversation slot wins over contaminated global Contact preferredInstanceId", async () => {
  const identity = await identityService([{
    instanceId: "slot-1a",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
    canonicalJid: "5554999999999@s.whatsapp.net",
    phoneE164: "+5554999999999",
    displayName: "NOME DO 1A",
    avatarUrl: null,
    nameSource: "SAVED_CONTACT",
  }]).resolve("slot-1a", {
    jid: "5554999999999@s.whatsapp.net",
    phone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
    source: "PRIVATE_CHAT",
    pushName: "João Silva",
  });
  assert.equal(identity.displayName, "NOME DO 1A");
  assert.notEqual(identity.displayName, "NOME DE OUTRO SLOT");
  assert.equal(identity.nameSource, "SAVED_CONTACT");
  assert.equal(identity.nameSourceInstanceId, "slot-1a");
});

test("account-scoped manual name wins over saved name and profile fallback", async () => {
  const identity = await identityService([{
    accountIdentityJid: "5554111111111@s.whatsapp.net",
    canonicalJid: "5554999999999@s.whatsapp.net",
    phoneE164: "+5554999999999",
    displayName: "OFICINA JOÃO",
    avatarUrl: null,
    nameSource: "MANUAL_NEXO",
  }]).resolve("slot-1a", {
    jid: "5554999999999@s.whatsapp.net",
    phone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
    name: "João Silva",
    pushName: "João Silva",
  });
  assert.equal(identity.displayName, "OFICINA JOÃO");
});

test("saved name from this account wins over a profile push name", async () => {
  const identity = await identityService([], [{
    jid: "5554999999999@s.whatsapp.net",
    phoneE164: "+5554999999999",
    displayName: "JOÃO TRATOR",
    source: "WHATSAPP_CONTACT",
  }]).resolve("slot-1a", {
    jid: "5554999999999@s.whatsapp.net",
    phone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
    source: "PRIVATE_CHAT",
    pushName: "João Silva",
  });
  assert.equal(identity.displayName, "JOÃO TRATOR");
});

test("manual identity outranks a newer profile row with another JID alias for the same account phone", async () => {
  const identity = await identityService([
    {
      accountIdentityJid: "5554111111111@s.whatsapp.net",
      canonicalJid: "opaque-lid@lid",
      phoneE164: "+5554999999999",
      displayName: "João Silva",
      avatarUrl: null,
      nameSource: "PUSH_NAME",
      updatedAt: new Date("2026-10-10T12:00:00Z"),
    },
    {
      accountIdentityJid: "5554111111111@s.whatsapp.net",
      canonicalJid: "5554999999999@s.whatsapp.net",
      phoneE164: "+5554999999999",
      displayName: "OFICINA JOÃO",
      avatarUrl: null,
      nameSource: "MANUAL_NEXO",
      updatedAt: new Date("2026-10-01T12:00:00Z"),
    },
  ]).resolve("slot-1a", {
    jid: "opaque-lid@lid",
    phone: "+5554999999999",
    trustedPhone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
  });
  assert.equal(identity.displayName, "OFICINA JOÃO");
});

test("account-scoped resolution ignores caller-supplied global stored name", async () => {
  const identity = await identityService().resolve("slot-1a", {
    jid: "5554999999999@s.whatsapp.net",
    phone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
    storedName: "FORNECEDOR DE OUTRO SLOT",
    pushName: "João Silva",
  });
  assert.equal(identity.displayName, "João Silva");
  assert.equal(identity.nameSource, "PUSH_NAME");
  assert.equal(identity.nameSourceInstanceId, "slot-1a");
});

test("phone fallback remains scoped when no saved or profile name exists", async () => {
  const identity = await identityService().resolve("slot-1a", {
    jid: "5554999999999@s.whatsapp.net",
    phone: "+5554999999999",
    accountIdentityJid: "5554111111111@s.whatsapp.net",
  });
  assert.equal(identity.displayName, "+55 54 99999-9999");
  assert.equal(identity.nameSource, "PHONE");
  assert.equal(identity.nameSourceInstanceId, "slot-1a");
});

test("mixed account batches keep the same phone name isolated per WhatsApp account", async () => {
  const accountRows = [
    { accountIdentityJid: "5554111111111@s.whatsapp.net", canonicalJid: "5554999999999@s.whatsapp.net", phoneE164: "+5554999999999", displayName: "CLIENTE 1A", source: "WHATSAPP_CONTACT" },
    { accountIdentityJid: "5554333333333@s.whatsapp.net", canonicalJid: "5554999999999@s.whatsapp.net", phoneE164: "+5554999999999", displayName: "FORNECEDOR 3A", source: "WHATSAPP_CONTACT" },
  ];
  const db = {
    contact: { findMany: async () => [] },
    whatsAppContact: {
      findMany: async (args: { where: { sourceAccountJid?: { in?: string[] } } }) => accountRows
        .filter((row) => (args.where.sourceAccountJid?.in ?? []).includes(row.accountIdentityJid)),
    },
    accountContactIdentity: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const identities = await new ContactIdentityService(db).resolveMany("instance-shared", [
    { jid: "5554999999999@s.whatsapp.net", phone: "+5554999999999", accountIdentityJid: "5554111111111@s.whatsapp.net" },
    { jid: "5554999999999@s.whatsapp.net", phone: "+5554999999999", accountIdentityJid: "5554333333333@s.whatsapp.net" },
  ]);
  assert.deepEqual(identities.map((identity) => identity.displayName), ["CLIENTE 1A", "FORNECEDOR 3A"]);
});

test("synthetic 1A/3A/8A directory stays account-scoped", async () => {
  const rows = [
    { accountIdentityJid: "5554111111111@s.whatsapp.net", canonicalJid: "5554999999999@s.whatsapp.net", phoneE164: "+5554999999999", displayName: "JOÃO 1A", source: "WHATSAPP_CONTACT" },
    { accountIdentityJid: "5554333333333@s.whatsapp.net", canonicalJid: "5554999999999@s.whatsapp.net", phoneE164: "+5554999999999", displayName: "JOÃO 3A", source: "WHATSAPP_CONTACT" },
    { accountIdentityJid: "5554888888888@s.whatsapp.net", canonicalJid: "5554777777777@s.whatsapp.net", phoneE164: "+5554777777777", displayName: "CONTATO C", source: "WHATSAPP_CONTACT" },
  ];
  const db = {
    contact: { findMany: async () => [] },
    whatsAppContact: {
      findMany: async (args: { where: { sourceAccountJid?: { in?: string[] } } }) => rows
        .filter((row) => (args.where.sourceAccountJid?.in ?? []).includes(row.accountIdentityJid)),
    },
    accountContactIdentity: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const identities = await new ContactIdentityService(db).resolveManyForInstances([
    { instanceId: "1a", identity: { jid: rows[0]!.canonicalJid, phone: rows[0]!.phoneE164, accountIdentityJid: rows[0]!.accountIdentityJid } },
    { instanceId: "3a", identity: { jid: rows[1]!.canonicalJid, phone: rows[1]!.phoneE164, accountIdentityJid: rows[1]!.accountIdentityJid } },
    { instanceId: "8a", identity: { jid: rows[2]!.canonicalJid, phone: rows[2]!.phoneE164, accountIdentityJid: rows[2]!.accountIdentityJid } },
  ]);
  assert.deepEqual(identities.map((identity) => identity.displayName), ["JOÃO 1A", "JOÃO 3A", "CONTATO C"]);
  assert.equal(new Set(identities.map((identity) => identity.nameSourceInstanceId)).size, 3);
});
