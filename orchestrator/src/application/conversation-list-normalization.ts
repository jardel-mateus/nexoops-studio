export type ConversationListRow = {
  id: string;
  instanceId: string;
  contactJid: string;
  contactId: string | null;
  phoneE164?: string | null;
  unreadCount: number;
  lastMessageAt: Date | null;
  updatedAt: Date;
};

function canonicalJid(value: string): string {
  return value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

/**
 * Collapses legacy duplicate conversation rows without mutating the database.
 * The scope is always instanceId + canonical remote JID; an empty JID falls
 * back to the row id so incomplete records never collapse into one another.
 */
export function deduplicateConversationRows<T extends ConversationListRow>(rows: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const phone = row.phoneE164?.replace(/\D/g, "") || "";
    const remote = phone ? `phone:${phone}` : canonicalJid(row.contactJid) || `row:${row.id}`;
    const key = `${row.instanceId}\u0000${remote}`;
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, row);
      continue;
    }
    const previousTime = previous.lastMessageAt?.getTime() ?? previous.updatedAt.getTime();
    const nextTime = row.lastMessageAt?.getTime() ?? row.updatedAt.getTime();
    const newest = nextTime >= previousTime ? row : previous;
    byKey.set(key, {
      ...newest,
      contactId: newest.contactId ?? previous.contactId,
      unreadCount: Math.max(previous.unreadCount, row.unreadCount),
    } as T);
  }
  return [...byKey.values()];
}
