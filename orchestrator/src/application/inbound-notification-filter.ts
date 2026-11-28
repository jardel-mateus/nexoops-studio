import type { PrismaClient } from "@prisma/client";
import { conversationAliasJids } from "./conversation-aliases.js";

export type UnreadNotificationProjection = {
  id: string;
  instanceId: string;
  accountIdentityJid: string | null;
  sourceType: string;
  conversationKey: string;
  unreadCount: number;
  lastMessageAt: Date;
  preview?: string | null;
};

function notificationKey(row: Pick<UnreadNotificationProjection, "instanceId" | "accountIdentityJid" | "sourceType" | "conversationKey">): string {
  return `${row.instanceId}\u0000${row.accountIdentityJid ?? ""}\u0000${row.sourceType}\u0000${row.conversationKey}`;
}

/**
 * Defensively derives private unread counts from unread inbound message rows,
 * and rejects group alerts whose current notification timestamp points at an
 * outbound provider message. No conversation or message history is changed.
 */
export async function filterInboundNotifications<T extends UnreadNotificationProjection>(
  db: PrismaClient,
  rows: readonly T[],
): Promise<Array<T & { unreadCount: number; lastMessageAt: Date; preview?: string | null }>> {
  const privateRows = rows.filter((row) => row.sourceType === "PRIVATE" && row.accountIdentityJid);
  // A notification may be keyed by the LID while its conversation uses the
  // phone JID (or the reverse); resolve every alias of the same person so the
  // unread count is not lost between the two identities.
  const aliasesByRow = new Map<string, string[]>();
  await Promise.all(privateRows.map(async (row) => {
    const aliases = await conversationAliasJids(db, row.instanceId, row.accountIdentityJid as string, row.conversationKey).catch(() => [row.conversationKey]);
    aliasesByRow.set(notificationKey(row), aliases);
  }));
  const conversations = privateRows.length > 0
    ? await db.conversation.findMany({
        where: {
          OR: privateRows.map((row) => ({
            instanceId: row.instanceId,
            accountIdentityJid: row.accountIdentityJid,
            contactJid: { in: aliasesByRow.get(notificationKey(row)) ?? [row.conversationKey] },
          })),
        },
        orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
        select: { id: true, instanceId: true, accountIdentityJid: true, contactJid: true },
      })
    : [];
  const conversationByJid = new Map<string, (typeof conversations)[number]>();
  for (const conversation of conversations) {
    const key = `${conversation.instanceId}\u0000${conversation.accountIdentityJid ?? ""}\u0000${conversation.contactJid}`;
    if (!conversationByJid.has(key)) conversationByJid.set(key, conversation);
  }
  const conversationByKey = new Map<string, (typeof conversations)[number]>();
  for (const row of privateRows) {
    for (const alias of aliasesByRow.get(notificationKey(row)) ?? [row.conversationKey]) {
      const conversation = conversationByJid.get(`${row.instanceId}\u0000${row.accountIdentityJid ?? ""}\u0000${alias}`);
      if (conversation) { conversationByKey.set(notificationKey(row), conversation); break; }
    }
  }
  const privateConversationIds = conversations.map((conversation) => conversation.id);
  const inboundMessages = privateConversationIds.length > 0
    ? await db.inboundMessage.findMany({
        where: {
          conversationId: { in: privateConversationIds },
          fromMe: false,
          readAt: null,
        },
        orderBy: { timestamp: "desc" },
        select: { conversationId: true, timestamp: true, text: true, caption: true, messageType: true },
      })
    : [];
  const inboundByConversation = new Map<string, typeof inboundMessages>();
  for (const message of inboundMessages) {
    const messages = inboundByConversation.get(message.conversationId) ?? [];
    messages.push(message);
    inboundByConversation.set(message.conversationId, messages);
  }

  const groupRows = rows.filter((row) => row.sourceType === "GROUP" && row.accountIdentityJid);
  const outboundGroupMessages = groupRows.length > 0
    ? await db.promotionSourceMessage.findMany({
        where: {
          OR: groupRows.map((row) => ({
            instanceId: row.instanceId,
            accountIdentityJid: row.accountIdentityJid,
            groupId: row.conversationKey,
            fromMe: true,
            messageTimestamp: row.lastMessageAt,
          })),
        },
        select: { instanceId: true, accountIdentityJid: true, groupId: true },
      })
    : [];
  const outboundGroupKeys = new Set(
    outboundGroupMessages.map((message) => notificationKey({
      instanceId: message.instanceId,
      accountIdentityJid: message.accountIdentityJid,
      sourceType: "GROUP",
      conversationKey: message.groupId,
    })),
  );

  const result: Array<T & { unreadCount: number; lastMessageAt: Date; preview?: string | null }> = [];
  for (const row of rows) {
    if (row.sourceType === "PRIVATE") {
      const conversation = conversationByKey.get(notificationKey(row));
      const inbound = conversation ? inboundByConversation.get(conversation.id) ?? [] : [];
      if (inbound.length === 0) continue;
      const latest = inbound[0]!;
      result.push({
        ...row,
        unreadCount: inbound.length,
        lastMessageAt: latest.timestamp,
        preview: latest.text?.trim() || latest.caption?.trim() || `Mensagem ${latest.messageType.toLocaleLowerCase("pt-BR")}`,
      });
      continue;
    }
    if (row.sourceType === "GROUP" && outboundGroupKeys.has(notificationKey(row))) continue;
    if (row.unreadCount > 0) result.push(row);
  }
  return result;
}
