import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { ContactIdentityService } from "../src/application/contact-identity-service.js";

test("identity reads start concurrently and repeated account labels preserve names", async () => {
  const started: string[] = [];
  let providerQuery: { where: { enabled: boolean; sourceAccountJid: { in: string[] } } } | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const read = (table: string) => async () => {
    started.push(table);
    await gate;
    return [];
  };
  const db = {
    contact: { findMany: read("contact") },
    whatsAppContact: { findMany: async (query: typeof providerQuery) => { providerQuery = query; return read("provider")(); } },
    accountContactIdentity: { findMany: read("identity") },
  } as unknown as PrismaClient;
  const service = new ContactIdentityService(db);
  const pending = service.resolveMany("slot-a", Array.from({ length: 3_000 }, (_, index) => ({
    jid: `555499${String(index).padStart(7, "0")}@s.whatsapp.net`,
    accountIdentityJid: "5554999999999@s.whatsapp.net",
    name: index === 0 ? "Dono da conta" : `Contato ${index}`,
    localAccountNames: ["Dono da conta"],
  })));
  // Releasing in finally also prevents a failing assertion leaving promises pending.
  try { assert.deepEqual(started, ["contact", "provider", "identity"]); }
  finally { release(); }
  const identities = await pending;
  assert.equal(providerQuery?.where.enabled, true);
  assert.deepEqual(providerQuery?.where.sourceAccountJid, { in: ["5554999999999@s.whatsapp.net"] });
  assert.equal(identities.length, 3_000);
  assert.notEqual(identities[0]?.displayName, "Dono da conta");
  assert.equal(identities[1]?.displayName, "Contato 1");
  assert.equal(identities[2_999]?.displayName, "Contato 2999");
});
