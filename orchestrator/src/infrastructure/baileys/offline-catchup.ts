/**
 * A message that arrived while the chip was reconnecting comes through the
 * history path, not as live. If it's newer than the last time the chip was
 * connected, the person hasn't seen it: it must still alert. Older bootstrap
 * history stays quiet.
 */
export function isOfflineCatchupMessage(input: { allowAlerts: boolean; fromMe: boolean | null | undefined; providerSeconds: number; since: Date | null }): boolean {
  if (input.allowAlerts || input.fromMe || !input.since) return false;
  if (!Number.isSafeInteger(input.providerSeconds) || input.providerSeconds <= 0) return false;
  return input.providerSeconds * 1_000 >= input.since.getTime();
}
