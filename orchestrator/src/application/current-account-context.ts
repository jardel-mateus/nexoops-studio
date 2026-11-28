import type { LiveAccountIdentity, WhatsAppProvider } from "./whatsapp-provider.js";

/**
 * The only account context application services should use for operational
 * reads and writes.  The database copy of an account identity is history; the
 * Baileys socket is the authority for what is live right now.
 */
export type CurrentAccountContextSnapshot = {
  instanceId: string;
  accountIdentity: string | null;
  phone: string | null;
  jid: string | null;
  accountName: string | null;
  ready: boolean;
};

export type InstanceOwner = {
  instanceId: string;
  accountPhone: string | null;
  accountJid: string | null;
};

export function normalizeOwnerJid(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

export function normalizeOwnerPhone(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

export function phoneFromOwnerJid(value: string | null | undefined): string | null {
  const jid = normalizeOwnerJid(value);
  if (!jid || (!jid.endsWith("@s.whatsapp.net") && !jid.endsWith("@c.us"))) return null;
  return normalizeOwnerPhone(jid.split("@")[0]);
}

/** Read-only ownership predicate. A row must belong to the live instance and
 * match its live account JID, or its normalized account phone for legacy rows.
 */
export function matchesInstanceOwner(
  owner: InstanceOwner,
  row: { instanceId?: string | null; accountIdentityJid?: string | null; accountIdentityPhone?: string | null; sourceAccountJid?: string | null },
): boolean {
  if (row.instanceId !== owner.instanceId || (!owner.accountJid && !owner.accountPhone)) return false;
  const rowJid = normalizeOwnerJid(row.accountIdentityJid ?? row.sourceAccountJid);
  const rowPhone = normalizeOwnerPhone(row.accountIdentityPhone) ?? phoneFromOwnerJid(rowJid);
  return Boolean((owner.accountJid && rowJid && owner.accountJid === rowJid)
    || (owner.accountPhone && rowPhone && owner.accountPhone === rowPhone));
}

export class CurrentAccountContext {
  public constructor(private readonly sessions: Pick<WhatsAppProvider, "liveAccountIdentity" | "isReady">) {}

  public get(instanceId: string): CurrentAccountContextSnapshot {
    const live: LiveAccountIdentity = this.sessions.liveAccountIdentity(instanceId);
    const ready = Boolean(live.connected && live.jid && this.sessions.isReady(instanceId));
    return {
      instanceId,
      accountIdentity: ready ? live.jid : null,
      phone: ready ? live.phone : null,
      jid: ready ? live.jid : null,
      accountName: ready ? live.name : null,
      ready,
    };
  }

  /**
   * The socket is the authority for the account currently connected to a
   * slot. Database identity columns are only accepted as legacy fallbacks in
   * read predicates; they never define this owner.
   */
  public getInstanceOwner(instanceId: string): InstanceOwner {
    const live = this.sessions.liveAccountIdentity(instanceId);
    const accountJid = live.connected ? normalizeOwnerJid(live.jid) : null;
    return {
      instanceId,
      accountJid,
      accountPhone: live.connected
        ? normalizeOwnerPhone(live.phone) ?? phoneFromOwnerJid(accountJid)
        : null,
    };
  }

  public many(instanceIds: readonly string[]): Map<string, CurrentAccountContextSnapshot> {
    return new Map(instanceIds.map((instanceId) => [instanceId, this.get(instanceId)]));
  }
}
