/**
 * Immutable ownership carried by every Baileys socket generation.
 *
 * A slot (instanceId) is not an account.  The account JID is therefore part
 * of the namespace key for every provider event and directory record.
 */
export type SessionScope = Readonly<{
  instanceId: string;
  accountJid: string;
}>;

export function createSessionScope(instanceId: string, accountJid: string): SessionScope {
  const normalizedInstanceId = instanceId.trim();
  const normalizedAccountJid = accountJid.trim().toLowerCase();
  if (!normalizedInstanceId || !normalizedAccountJid) {
    throw new Error("SessionScope exige instanceId e accountJid.");
  }
  return Object.freeze({
    instanceId: normalizedInstanceId,
    accountJid: normalizedAccountJid,
  });
}

export function sessionScopeKey(scope: SessionScope): string {
  return `${scope.instanceId}\u0000${scope.accountJid}`;
}

export function scopedDirectoryKey(scope: SessionScope, canonicalContactJid: string): string {
  return `${sessionScopeKey(scope)}\u0000${canonicalContactJid.trim().toLowerCase()}`;
}
