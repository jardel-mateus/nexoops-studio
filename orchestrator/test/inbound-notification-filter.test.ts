import test from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import {
  filterInboundNotifications,
  type UnreadNotificationProjection,
} from "../src/application/inbound-notification-filter.js";

const accountIdentityJid = "555490000000@s.whatsapp.net";

function notification(overrides: Partial<UnreadNotificationProjection> = {}): UnreadNotificationProjection {
  return {
    id: "notification-1",
    instanceId: "instance-1",
    accountIdentityJid,
    sourceType: "PRIVATE",
    conversationKey: "555491111111@s.whatsapp.net",
    unreadCount: 4,
    lastMessageAt: new Date("2026-10-02T12:00:00.000Z"),
    preview: "outbound legado",
    ...overrides,
  };
}

test("consulta privada deriva não lidas apenas de mensagens inbound", async () => {
  const rows = [
    notification(),
    notification({ id: "outbound-only", conversationKey: "555492222222@s.whatsapp.net" }),
  ];
  const db = {
    conversation: {
      findMany: async () => rows.map((row, index) => ({
        id: `conversation-${index}`,
        instanceId: row.instanceId,
        accountIdentityJid: row.accountIdentityJid,
        contactJid: row.conversationKey,
      })),
    },
    inboundMessage: {
      findMany: async () => [{
        conversationId: "conversation-0",
        timestamp: new Date("2026-10-02T11:59:00.000Z"),
        text: "mensagem recebida",
        caption: null,
        messageType: "TEXT",
      }],
    },
    promotionSourceMessage: { findMany: async () => [] },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.equal(result.length, 1);
  assert.equal(result[0]?.id, "notification-1");
  assert.equal(result[0]?.unreadCount, 1);
  assert.equal(result[0]?.preview, "mensagem recebida");
});

test("notificação gravada pelo LID conta as não lidas da conversa gravada pelo número", async () => {
  const rows = [notification({ conversationKey: "78782736146641@lid", unreadCount: 3 })];
  const db = {
    accountContactIdentity: {
      findMany: async () => [
        { canonicalJid: "78782736146641@lid", phoneE164: "+5521971820718" },
        { canonicalJid: "5521971820718@s.whatsapp.net", phoneE164: "+5521971820718" },
      ],
    },
    conversation: {
      findMany: async () => [{ id: "conversation-pn", instanceId: "instance-1", accountIdentityJid, contactJid: "5521971820718@s.whatsapp.net" }],
    },
    inboundMessage: {
      findMany: async () => [1, 2, 3].map((index) => ({
        conversationId: "conversation-pn",
        timestamp: new Date(`2026-10-02T12:0${index}:00.000Z`),
        text: `mensagem ${index}`,
        caption: null,
        messageType: "TEXT",
      })),
    },
    promotionSourceMessage: { findMany: async () => [] },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.equal(result.length, 1);
  assert.equal(result[0]?.unreadCount, 3);
});

test("consulta de grupo exclui alerta legado cujo evento é outbound", async () => {
  const rows = [notification({
    sourceType: "GROUP",
    conversationKey: "120363000000000000@g.us",
  })];
  const db = {
    conversation: { findMany: async () => [] },
    inboundMessage: { findMany: async () => [] },
    promotionSourceMessage: {
      findMany: async () => [{
        instanceId: rows[0]!.instanceId,
        accountIdentityJid: rows[0]!.accountIdentityJid,
        groupId: rows[0]!.conversationKey,
      }],
    },
  } as unknown as PrismaClient;

  const result = await filterInboundNotifications(db, rows);

  assert.deepEqual(result, []);
});
