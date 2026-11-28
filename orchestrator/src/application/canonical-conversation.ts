import { Prisma, type PrismaClient } from "@prisma/client";

/** Only provider-backed aliases from this exact account may equate a LID to a PN. */
export async function resolveCanonicalRemoteIdentity(
  db: PrismaClient,
  instanceId: string,
  accountIdentityJid: string,
  remoteJid: string,
): Promise<{ jid: string; aliases: string[] }> {
  const normalized = remoteJid.trim().toLowerCase().replace(/:\d+(?=@)/, "");
  const identity = await db.accountContactIdentity.findUnique({
    where: { instanceId_accountIdentityJid_canonicalJid: { instanceId, accountIdentityJid, canonicalJid: normalized } },
    select: { phoneE164: true },
  });
  const phone = identity?.phoneE164 ?? (/^\d{10,15}@s\.whatsapp\.net$/.test(normalized) ? `+${normalized.split("@")[0]}` : null);
  if (!phone || !/^\+\d{10,15}$/.test(phone)) return { jid: normalized, aliases: [normalized] };
  const records = await db.accountContactIdentity.findMany({
    where: { instanceId, accountIdentityJid, phoneE164: phone },
    select: { canonicalJid: true },
  });
  const jid = `${phone.slice(1)}@s.whatsapp.net`;
  return { jid, aliases: [...new Set([jid, normalized, ...records.map((row) => row.canonicalJid)])] };
}

/** Serializes ALL canonical inbox writers, without changing transport or campaign consent. */
export async function ensureCanonicalConversation(
  db: PrismaClient,
  input: { instanceId: string; accountIdentityJid: string; accountIdentityPhone: string | null; remoteJid: string; contactId?: string | null },
) {
  const identity = await resolveCanonicalRemoteIdentity(db, input.instanceId, input.accountIdentityJid, input.remoteJid);
  return db.$transaction(async (tx) => {
    const lockKey = `${input.instanceId}|${input.accountIdentityJid}|${identity.jid}`;
    // A transaction-level advisory lock also protects against another worker/process.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    // Incoming unread increments / mark-read do not use the advisory lock. Lock the
    // actual rows too, so a merge cannot overwrite a concurrent count or preview.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Conversation"
      WHERE "instanceId" = ${input.instanceId}::uuid AND "accountIdentityJid" = ${input.accountIdentityJid}
      AND "contactJid" IN (${Prisma.join(identity.aliases)}) ORDER BY id FOR UPDATE`);
    const rows = await tx.conversation.findMany({
      where: { instanceId: input.instanceId, accountIdentityJid: input.accountIdentityJid, contactJid: { in: identity.aliases } },
      orderBy: { createdAt: "asc" },
    });
    const keeper = rows.find((row) => row.contactJid === identity.jid) ?? rows[0];
    if (!keeper) return tx.conversation.create({ data: {
      instanceId: input.instanceId, accountIdentityJid: input.accountIdentityJid,
      accountIdentityPhone: input.accountIdentityPhone, contactJid: identity.jid, contactId: input.contactId ?? null,
    } });
    const duplicates = rows.filter((row) => row.id !== keeper.id);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "OperationalNotification"
      WHERE "instanceId" = ${input.instanceId}::uuid AND "accountIdentityJid" = ${input.accountIdentityJid}
      AND "sourceType" = 'PRIVATE' AND "conversationKey" IN (${Prisma.join(identity.aliases)})
      ORDER BY id FOR UPDATE`);
    const notifications = await tx.operationalNotification.findMany({
      where: { instanceId: input.instanceId, accountIdentityJid: input.accountIdentityJid, sourceType: "PRIVATE", conversationKey: { in: identity.aliases } },
      orderBy: { lastMessageAt: "desc" },
    });
    if (notifications.length) {
      const notificationKeeper = notifications.find((row) => row.conversationKey === identity.jid) ?? notifications[0]!;
      const latestNotification = notifications[0]!;
      await tx.operationalNotification.deleteMany({ where: { id: { in: notifications.filter((row) => row.id !== notificationKeeper.id).map((row) => row.id) } } });
      const unreadCount = notifications.reduce((sum, row) => sum + row.unreadCount, 0);
      await tx.operationalNotification.update({ where: { id: notificationKeeper.id }, data: {
        conversationKey: identity.jid, displayName: latestNotification.displayName, preview: latestNotification.preview,
        lastMessageAt: latestNotification.lastMessageAt, unreadCount,
        seenAt: unreadCount ? null : latestNotification.seenAt,
      } });
    }
    const latest = [...rows].sort((a, b) => (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0))[0]!;
    for (const row of duplicates) {
      // Provider IDs are already unique per instance: move records, never recreate/drop media.
      await tx.inboundMessage.updateMany({ where: { conversationId: row.id }, data: { conversationId: keeper.id, contactJid: identity.jid } });
      await tx.conversationNote.updateMany({ where: { conversationId: row.id }, data: { conversationId: keeper.id } });
      await tx.conversation.delete({ where: { id: row.id } });
    }
    if (duplicates.length) await tx.auditLog.create({ data: {
      instanceId: input.instanceId, event: "inbox.canonical_conversations_merged",
      payload: { accountIdentityJid: input.accountIdentityJid, canonicalJid: identity.jid, keeperId: keeper.id, mergedIds: duplicates.map((row) => row.id) },
    } });
    return tx.conversation.update({ where: { id: keeper.id }, data: {
      contactJid: identity.jid,
      contactId: input.contactId ?? keeper.contactId ?? rows.find((row) => row.contactId)?.contactId ?? null,
      lastMessageAt: latest.lastMessageAt, lastText: latest.lastText,
      unreadCount: rows.reduce((sum, row) => sum + row.unreadCount, 0),
    } });
  }, { timeout: 15_000 });
}
