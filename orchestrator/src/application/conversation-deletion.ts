import type { PrismaClient } from "@prisma/client";
import { conversationAliasJids } from "./conversation-aliases.js";

/**
 * Removes a private chat from the Central exactly as WhatsApp's "Apagar
 * conversa" does: the conversation, its messages and notes (cascade), its
 * notification and its pin. Every alias (phone JID / LID) of the same person
 * in this account is included, never another account's data. A new message
 * from the contact opens a fresh conversation, as on the phone.
 */
export async function deleteLocalPrivateConversation(
  db: PrismaClient,
  instanceId: string,
  accountIdentityJid: string,
  jids: readonly string[],
): Promise<number> {
  const aliasSets = await Promise.all(
    [...new Set(jids.filter(Boolean))].map((jid) =>
      conversationAliasJids(db, instanceId, accountIdentityJid, jid).catch(() => [jid]),
    ),
  );
  const aliases = [...new Set(aliasSets.flat())];
  if (aliases.length === 0) return 0;
  const conversations = await db.conversation.findMany({
    where: { instanceId, accountIdentityJid, contactJid: { in: aliases } },
    select: { id: true },
  });
  const ids = conversations.map((row) => row.id);
  await db.$transaction([
    db.conversation.deleteMany({ where: { id: { in: ids } } }),
    db.operationalNotification.deleteMany({
      where: { instanceId, accountIdentityJid, sourceType: "PRIVATE", conversationKey: { in: aliases } },
    }),
    db.inboxPin.deleteMany({
      where: { instanceId, accountIdentityJid, targetKind: "CONVERSATION", targetJid: { in: aliases } },
    }),
  ]);
  return ids.length;
}
