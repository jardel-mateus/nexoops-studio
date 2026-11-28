import type { PrismaClient } from "@prisma/client";

export async function applyPrivateReaction(db: PrismaClient, instanceId: string, owner: string, providerMessageId: string, sender: string, emoji: string) {
  return db.$transaction(async (tx) => {
    const lock = `reaction|${instanceId}|${providerMessageId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const row = await tx.inboundMessage.findFirst({
      where: { instanceId, providerMessageId, conversation: { accountIdentityJid: owner } },
      select: { id: true, mediaMetadata: true },
    });
    if (!row) return;
    const metadata = row.mediaMetadata && typeof row.mediaMetadata === "object" && !Array.isArray(row.mediaMetadata) ? row.mediaMetadata : {};
    const previous = Array.isArray(metadata.reactions) ? metadata.reactions : [];
    const reactions = previous.filter((reaction) => reaction && typeof reaction === "object" && !Array.isArray(reaction) && reaction.sender !== sender);
    if (emoji) reactions.push({ sender, emoji, timestamp: new Date().toISOString() });
    await tx.inboundMessage.update({ where: { id: row.id }, data: { mediaMetadata: { ...metadata, reactions } } });
  });
}
