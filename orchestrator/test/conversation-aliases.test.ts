import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { conversationAliasJids } from "../src/application/conversation-aliases.js";

type Row = { instanceId: string; accountIdentityJid: string; canonicalJid: string; phoneE164: string | null };

function fakeDb(rows: Row[]): PrismaClient {
  return {
    accountContactIdentity: {
      findMany: async ({ where }: { where: { instanceId: string; accountIdentityJid?: string; canonicalJid?: string; phoneE164?: { in: string[] } } }) =>
        rows.filter((row) => row.instanceId === where.instanceId
          && (!where.accountIdentityJid || row.accountIdentityJid === where.accountIdentityJid)
          && (where.canonicalJid === undefined || row.canonicalJid === where.canonicalJid)
          && (where.phoneE164 === undefined || (row.phoneE164 !== null && where.phoneE164.in.includes(row.phoneE164)))),
    },
  } as unknown as PrismaClient;
}

const account = "555499430950@s.whatsapp.net";
const rows: Row[] = [
  { instanceId: "a", accountIdentityJid: account, canonicalJid: "78782736146641@lid", phoneE164: "+5521971820718" },
  { instanceId: "a", accountIdentityJid: account, canonicalJid: "5521971820718@s.whatsapp.net", phoneE164: "+5521971820718" },
  // Same phone known by a different account/instance must never leak in.
  { instanceId: "b", accountIdentityJid: "5511999990000@s.whatsapp.net", canonicalJid: "999@lid", phoneE164: "+5521971820718" },
];

test("a phone JID resolves to the LID known by the same account", async () => {
  const aliases = await conversationAliasJids(fakeDb(rows), "a", account, "5521971820718@s.whatsapp.net");
  assert.ok(aliases.includes("78782736146641@lid"));
  assert.ok(aliases.includes("5521971820718@s.whatsapp.net"));
});

test("a LID resolves to the phone JID through the account identity table", async () => {
  const aliases = await conversationAliasJids(fakeDb(rows), "a", account, "78782736146641@lid");
  assert.ok(aliases.includes("5521971820718@s.whatsapp.net"));
});

test("aliases never cross instances and an unknown JID only returns itself", async () => {
  const aliases = await conversationAliasJids(fakeDb(rows), "a", account, "5521971820718@s.whatsapp.net");
  assert.equal(aliases.includes("999@lid"), false);
  assert.deepEqual(await conversationAliasJids(fakeDb(rows), "a", account, "123456@lid"), ["123456@lid"]);
});
