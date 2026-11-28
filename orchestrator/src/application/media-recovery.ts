/**
 * Old media needs the phone to re-upload it, and a phone that doesn't answer
 * took 30 s per file. The browser only keeps about 6 connections per site, so
 * a few of those images held every other request of the page, including the
 * conversation being opened. Here the screen waits a few seconds at most; the
 * recovery goes on in the background, runs once per file, a few at a time per
 * chip, and a file the phone couldn't deliver isn't asked for again for a while.
 */

export const MEDIA_RECOVERY_WAIT_MS = 4_000;
const MAX_RUNNING_PER_CHIP = 3;
const FAILURE_MEMORY_MS = 30 * 60_000;

const running = new Map<string, Promise<unknown>>();
const runningByChip = new Map<string, number>();
const failedAt = new Map<string, number>();

export async function recoverMediaBounded<T>(chipId: string, messageId: string, task: () => Promise<T | null>, waitMs = MEDIA_RECOVERY_WAIT_MS, now = Date.now): Promise<T | null> {
  const failed = failedAt.get(messageId);
  if (failed !== undefined) {
    if (now() - failed < FAILURE_MEMORY_MS) return null;
    failedAt.delete(messageId);
  }
  let current = running.get(messageId) as Promise<T | null> | undefined;
  if (!current) {
    const active = runningByChip.get(chipId) ?? 0;
    if (active >= MAX_RUNNING_PER_CHIP) return null;
    runningByChip.set(chipId, active + 1);
    current = task()
      .catch(() => null)
      .then((result) => {
        if (result === null) failedAt.set(messageId, now());
        return result;
      })
      .finally(() => {
        running.delete(messageId);
        runningByChip.set(chipId, Math.max(0, (runningByChip.get(chipId) ?? 1) - 1));
      });
    running.set(messageId, current);
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  return Promise.race([current, timeout]).finally(() => clearTimeout(timer));
}

/** Test helper. */
export function resetMediaRecovery(): void {
  running.clear();
  runningByChip.clear();
  failedAt.clear();
}
