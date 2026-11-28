import type { PrismaClient } from "@prisma/client";
import type { WAMessageKey } from "@whiskeysockets/baileys";
import type { WhatsAppProvider } from "./whatsapp-provider.js";

/** Receipts per chat, like WhatsApp Web; never a burst of the whole archive. */
const RECEIPTS_PER_CHAT = 20;

/**
 * Newest inbound rows of each private conversation still unread locally, in
 * one query (no per-conversation round trip), capped per chat in memory.
 */
export async function privateReadReceiptKeys(db: PrismaClient, conversationIds: readonly string[]): Promise<Map<string, WAMessageKey[]>> {
  const byInstance = new Map<string, WAMessageKey[]>();
  if (conversationIds.length === 0) return byInstance;
  const rows = await db.inboundMessage.findMany({
    where: { conversationId: { in: [...conversationIds] }, fromMe: false, readAt: null },
    orderBy: { timestamp: "desc" },
    take: Math.min(conversationIds.length * RECEIPTS_PER_CHAT * 4, 20_000),
    select: { instanceId: true, conversationId: true, remoteJid: true, providerMessageId: true },
  });
  const perChat = new Map<string, number>();
  for (const row of rows) {
    const used = perChat.get(row.conversationId) ?? 0;
    if (used >= RECEIPTS_PER_CHAT) continue;
    perChat.set(row.conversationId, used + 1);
    const keys = byInstance.get(row.instanceId) ?? [];
    keys.push({ remoteJid: row.remoteJid, id: row.providerMessageId, fromMe: false });
    byInstance.set(row.instanceId, keys);
  }
  return byInstance;
}

/** Newest inbound messages of a group (receipts for already-read ones are harmless). */
export async function groupReadReceiptKeys(db: PrismaClient, instanceId: string, accountIdentityJid: string | null, groupId: string): Promise<WAMessageKey[]> {
  const rows = await db.promotionSourceMessage.findMany({
    where: { instanceId, groupId, fromMe: false, ...(accountIdentityJid ? { accountIdentityJid } : {}) },
    orderBy: { messageTimestamp: "desc" },
    take: RECEIPTS_PER_CHAT,
    select: { providerMessageId: true, senderJid: true },
  });
  return rows.map((row) => ({
    remoteJid: groupId,
    id: row.providerMessageId,
    fromMe: false,
    ...(row.senderJid ? { participant: row.senderJid } : {}),
  }));
}

/** Fire-and-forget: a provider hiccup must never fail the local read action. */
export function sendReadReceipts(sessions: WhatsAppProvider, instanceId: string, keys: readonly WAMessageKey[]): void {
  if (keys.length === 0 || !sessions.markMessagesRead) return;
  void sessions.markMessagesRead(instanceId, keys).catch(() => undefined);
}
