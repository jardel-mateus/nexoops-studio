import type { PrismaClient } from "@prisma/client";

function digitsOf(value: string | null | undefined): string {
  return value?.replace(/\D/g, "") ?? "";
}

/**
 * Every JID this account knows for the same person (phone JID and LID).
 * Notifications are keyed by the JID of the message that produced them while a
 * conversation keeps the JID it was first created with, so a lookup by exact
 * JID can miss the conversation. The aliases come only from the account's own
 * identity table, so they never cross accounts.
 */
export async function conversationAliasJids(
  db: PrismaClient,
  instanceId: string,
  accountIdentityJid: string | null,
  jid: string,
): Promise<string[]> {
  const aliases = new Set<string>([jid]);
  const scope = { instanceId, ...(accountIdentityJid ? { accountIdentityJid } : {}) };
  const phones = new Set<string>();
  if (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@c.us")) phones.add(digitsOf(jid.split("@")[0]));
  const first = await db.accountContactIdentity.findMany({
    where: { ...scope, canonicalJid: jid },
    select: { phoneE164: true },
    take: 20,
  }).catch(() => []);
  for (const row of first) if (row.phoneE164) phones.add(digitsOf(row.phoneE164));
  phones.delete("");
  if (phones.size === 0) return [...aliases];
  const variants = [...phones].flatMap((phone) => [phone, `+${phone}`]);
  const related = await db.accountContactIdentity.findMany({
    where: { ...scope, phoneE164: { in: variants } },
    select: { canonicalJid: true },
    take: 50,
  }).catch(() => []);
  for (const row of related) aliases.add(row.canonicalJid);
  for (const phone of phones) aliases.add(`${phone}@s.whatsapp.net`);
  return [...aliases];
}
