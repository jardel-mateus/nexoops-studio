import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ContactService } from "../src/application/contact-service.js";
import type { ContactIdentityService } from "../src/application/contact-identity-service.js";
import type { WhatsAppDirectoryService } from "../src/application/whatsapp-directory-service.js";
import type { WhatsAppProvider } from "../src/application/whatsapp-provider.js";
import type { AuditLogger } from "../src/infrastructure/prisma/audit-log.js";

function fixture() {
  const account = "5554999999999@s.whatsapp.net";
  const phone = "+5554888888888";
  const queries: unknown[] = [];
  const directoryQueries: unknown[] = [];
  const member = {
    contactId: "contact-current", source: "WHATSAPP_SYNC", sourceAccountJid: account,
    campaignStatus: "CANDIDATE", contact: {
      id: "contact-current", firstName: "Nome antigo", phoneE164: phone,
      externalRef: "5554888888888@s.whatsapp.net", metadata: {},
      consentStatus: "PENDING", optedInAt: null, createdAt: new Date("2026-10-01T00:00:00Z"),
    },
  };
  const snapshot = {
    accountIdentity: account,
    contacts: [
      { jid: member.contact.externalRef, phone, displayName: "Nome atual", source: "WHATSAPP", identity: {} },
      { jid: "unresolved@lid", phone: null, displayName: "Identidade pendente", source: "WHATSAPP", identity: {} },
    ],
  };
  const db = {
    instance: { findUnique: async () => ({ code: "1A", campaignAudienceMode: "ALL_ELIGIBLE", campaignAudienceMarker: null }) },
    recipientList: { findUniqueOrThrow: async () => ({ id: "list-current" }) },
    recipientListMember: { findMany: async (query: unknown) => { queries.push(query); return [member]; } },
  } as unknown as PrismaClient;
  const sessions = {
    liveAccountIdentity: () => ({ connected: true, jid: account, phone: account.split("@")[0], name: "Conta local" }),
    isReady: () => true,
  } as unknown as WhatsAppProvider;
  const directory = {
    getContacts: async (_instanceId: string, options: { query?: string }) => {
      directoryQueries.push(options);
      return options.query ? { ...snapshot, contacts: snapshot.contacts.filter((row) => row.displayName.includes(options.query!)) } : snapshot;
    },
  } as unknown as WhatsAppDirectoryService;
  const service = new ContactService(db, {} as AuditLogger, {} as ContactIdentityService, sessions, directory);
  return { service, snapshot, queries, directoryQueries, account };
}

test("contact management uses current directory names and retains unresolved identities without inventing consent or phone", async () => {
  const { service, queries, account } = fixture();
  const page = await service.list("slot-current");
  assert.equal(page.total, 2);
  assert.equal(page.contacts[0]?.name, "Nome atual");
  assert.equal(page.contacts[0]?.id, "contact-current");
  assert.equal(page.contacts[0]?.consentStatus, "PENDING");
  assert.equal(page.contacts[1]?.registered, false);
  assert.equal(page.contacts[1]?.phone, "");
  assert.equal(page.contacts[1]?.eligible, false);
  assert.equal(page.contacts[1]?.consentStatus, "PENDING");
  assert.equal((queries[0] as { where: { sourceAccountJid: string } }).where.sourceAccountJid, account);
});

test("audience search uses the displayed directory name, not stale global contact names", async () => {
  const { service, queries } = fixture();
  const page = await service.list("slot-current", { query: "Nome atual" });
  const audience = await service.listEligibleIds("slot-current", "Nome atual");
  assert.equal(page.total, 1);
  assert.deepEqual(audience.ids, ["contact-current"]);
  assert.equal((queries[0] as { where: { contact?: unknown } }).where.contact, undefined);
});

test("account change during a directory read never exposes the old account snapshot", async () => {
  const { service, snapshot } = fixture();
  snapshot.accountIdentity = "5554777777777@s.whatsapp.net";
  assert.equal((await service.list("slot-current")).total, 0);
  assert.deepEqual(await service.listEligibleIds("slot-current"), { ids: [], total: 0 });
});
