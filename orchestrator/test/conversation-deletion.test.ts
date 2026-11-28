import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { deleteLocalPrivateConversation } from "../src/application/conversation-deletion.js";

const account = "555499430950@s.whatsapp.net";
const other = "5511999990000@s.whatsapp.net";

type Scoped = { instanceId: string; accountIdentityJid: string };
type Conversation = Scoped & { id: string; contactJid: string };
type Notification = Scoped & { sourceType: string; conversationKey: string };
type Pin = Scoped & { targetKind: string; targetJid: string };

function fakeDb() {
  const identities = [
    { instanceId: "a", accountIdentityJid: account, canonicalJid: "78782736146641@lid", phoneE164: "+5521971820718" },
    { instanceId: "a", accountIdentityJid: account, canonicalJid: "5521971820718@s.whatsapp.net", phoneE164: "+5521971820718" },
  ];
  const state = {
    conversations: [
      { id: "c-pn", instanceId: "a", accountIdentityJid: account, contactJid: "5521971820718@s.whatsapp.net" },
      { id: "c-lid", instanceId: "a", accountIdentityJid: account, contactJid: "78782736146641@lid" },
      { id: "c-keep", instanceId: "a", accountIdentityJid: account, contactJid: "5554000000000@s.whatsapp.net" },
      { id: "c-other", instanceId: "b", accountIdentityJid: other, contactJid: "5521971820718@s.whatsapp.net" },
    ] as Conversation[],
    notifications: [
      { instanceId: "a", accountIdentityJid: account, sourceType: "PRIVATE", conversationKey: "78782736146641@lid" },
      { instanceId: "a", accountIdentityJid: account, sourceType: "GROUP", conversationKey: "120363@g.us" },
      { instanceId: "b", accountIdentityJid: other, sourceType: "PRIVATE", conversationKey: "5521971820718@s.whatsapp.net" },
    ] as Notification[],
    pins: [
      { instanceId: "a", accountIdentityJid: account, targetKind: "CONVERSATION", targetJid: "5521971820718@s.whatsapp.net" },
      { instanceId: "b", accountIdentityJid: other, targetKind: "CONVERSATION", targetJid: "5521971820718@s.whatsapp.net" },
    ] as Pin[],
  };
  const scoped = (row: Scoped, where: Scoped) => row.instanceId === where.instanceId && row.accountIdentityJid === where.accountIdentityJid;
  const db = {
    accountContactIdentity: {
      findMany: async ({ where }: { where: Scoped & { canonicalJid?: string; phoneE164?: { in: string[] } } }) =>
        identities.filter((row) => scoped(row, where)
          && (where.canonicalJid === undefined || row.canonicalJid === where.canonicalJid)
          && (where.phoneE164 === undefined || where.phoneE164.in.includes(row.phoneE164))),
    },
    conversation: {
      findMany: async ({ where }: { where: Scoped & { contactJid: { in: string[] } } }) =>
        state.conversations.filter((row) => scoped(row, where) && where.contactJid.in.includes(row.contactJid)),
      deleteMany: ({ where }: { where: { id: { in: string[] } } }) => () => {
        state.conversations = state.conversations.filter((row) => !where.id.in.includes(row.id));
      },
    },
    operationalNotification: {
      deleteMany: ({ where }: { where: Scoped & { sourceType: string; conversationKey: { in: string[] } } }) => () => {
        state.notifications = state.notifications.filter((row) => !(scoped(row, where) && row.sourceType === where.sourceType && where.conversationKey.in.includes(row.conversationKey)));
      },
    },
    inboxPin: {
      deleteMany: ({ where }: { where: Scoped & { targetKind: string; targetJid: { in: string[] } } }) => () => {
        state.pins = state.pins.filter((row) => !(scoped(row, where) && row.targetKind === where.targetKind && where.targetJid.in.includes(row.targetJid)));
      },
    },
    $transaction: async (operations: Array<() => void>) => operations.forEach((operation) => operation()),
  } as unknown as PrismaClient;
  return { db, state };
}

test("deleting a chat removes the phone and LID conversations, notification and pin of that account only", async () => {
  const { db, state } = fakeDb();
  const removed = await deleteLocalPrivateConversation(db, "a", account, ["78782736146641@lid"]);
  assert.equal(removed, 2);
  assert.deepEqual(state.conversations.map((row) => row.id), ["c-keep", "c-other"]);
  assert.deepEqual(state.notifications.map((row) => row.sourceType + ":" + row.instanceId), ["GROUP:a", "PRIVATE:b"]);
  assert.deepEqual(state.pins.map((row) => row.instanceId), ["b"]);
});

test("an unknown chat deletes nothing", async () => {
  const { db, state } = fakeDb();
  assert.equal(await deleteLocalPrivateConversation(db, "a", account, ["123@lid"]), 0);
  assert.equal(state.conversations.length, 4);
});
