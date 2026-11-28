import test from "node:test";
import assert from "node:assert/strict";
import { UnreadReconciliationService } from "../src/application/unread-reconciliation-service.js";

function buildHarness() {
  const conversation = {
    id: "conversation-1",
    contactJid: "555499999999@s.whatsapp.net",
    contactId: null,
    unreadCount: 0,
    lastMessageAt: new Date("2026-10-01T12:00:00.000Z"),
    lastText: "duas mensagens",
    contact: { firstName: "Contato" },
  };
  const state = {
    unreadMessages: 2,
    notification: null as null | { id: string; unreadCount: number },
  };
  const tx = {
    conversation: {
      update: async ({ data }: { data: { unreadCount: number } }) => {
        conversation.unreadCount = data.unreadCount;
        return conversation;
      },
      updateMany: async () => ({ count: 0 }),
    },
    inboundMessage: {
      updateMany: async ({ data }: { data: { readAt?: Date } }) => {
        if (data.readAt) state.unreadMessages = 0;
        return { count: 0 };
      },
    },
    instance: { findUnique: async () => ({ notifyPrivate: true }) },
    operationalNotification: {
      findUnique: async () => state.notification,
      upsert: async ({ create, update }: { create: { id?: string; unreadCount: number }; update: { unreadCount: number | { increment: number } } }) => {
        const increment = typeof update.unreadCount === "object" ? update.unreadCount.increment : update.unreadCount;
        state.notification = {
          id: state.notification?.id ?? create.id ?? "notification-1",
          unreadCount: state.notification ? (typeof increment === "number" ? increment : state.notification.unreadCount) : create.unreadCount,
        };
        return state.notification;
      },
      update: async () => state.notification,
      updateMany: async () => ({ count: 0 }),
    },
  };
  const db = {
    instance: { findUnique: async () => ({ notifyPrivate: true }), findMany: async () => [{ id: "instance-1", connectedAccountJid: "555490000000@s.whatsapp.net" }] },
    conversation: {
      findMany: async () => [conversation],
      aggregate: async () => ({ _sum: { unreadCount: conversation.unreadCount } }),
    },
    inboundMessage: {
      groupBy: async () => [{ conversationId: conversation.id, _count: { _all: state.unreadMessages } }],
      updateMany: tx.inboundMessage.updateMany,
    },
    operationalNotification: {
      aggregate: async () => ({ _sum: { unreadCount: state.notification?.unreadCount ?? 0 } }),
      updateMany: tx.operationalNotification.updateMany,
    },
    $transaction: async <T>(callback: (value: typeof tx) => Promise<T>) => callback(tx),
  };
  const sessions = { liveAccountIdentity: () => ({ instanceId: "instance-1", connected: true, jid: "555490000000@s.whatsapp.net", phone: "+555490000000", name: "Conta" }) };
  const audit = { record: async () => undefined };
  const logger = { info: () => undefined };
  return { service: new UnreadReconciliationService(db as never, sessions as never, audit as never, logger as never), state, conversation };
}

test("reconcilia contador local e índice operacional de forma idempotente", async () => {
  const harness = buildHarness();
  const first = await harness.service.reconcile("instance-1", "test");
  assert.equal(first.nexoUnread, 2);
  assert.equal(first.notificationUnread, 2);
  assert.equal(first.difference, 0);
  assert.equal(first.repairedConversations, 1);
  assert.equal(first.repairedNotifications, 1);

  const second = await harness.service.reconcile("instance-1", "duplicate-event");
  assert.equal(second.difference, 0);
  assert.equal(harness.state.notification?.unreadCount, 2);
});

test("aplica unread nativo de chat apenas quando o timestamp é atual", async () => {
  const harness = buildHarness();
  const result = await harness.service.reconcile("instance-1", "chats.update", [
    { jid: harness.conversation.contactJid, unreadCount: 4, lastMessageAt: new Date("2026-10-01T12:01:00.000Z") },
  ]);
  assert.equal(result.providerUnread, 4);
  assert.equal(result.providerScope, "chat-event");
  assert.equal(result.nexoUnread, 4);
  assert.equal(result.notificationUnread, 4);
  assert.equal(result.difference, 0);
});
