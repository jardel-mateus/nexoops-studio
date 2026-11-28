import type { Logger } from "pino";
import type { WhatsAppProvider } from "./whatsapp-provider.js";

/**
 * Names saved in Nexo go to the phone's address book of the account logged
 * in now, through WhatsApp's own "save contact" (verified-app-state.ts: sent
 * only on a state checked against the server). One write at a time per
 * instance, paced.
 */

const WRITE_INTERVAL_MS = 1_100;

let mirrorHandler: ((input: { instanceId: string; accountIdentityJid: string; phoneE164: string; name: string }) => void) | null = null;

/** Called wherever a name is saved manually in Nexo; no-op until installed. */
export function mirrorContactNameToPhoneBook(input: { instanceId: string; accountIdentityJid: string; phoneE164: string | null; name: string }): void {
  if (!mirrorHandler || !input.phoneE164 || !input.name.trim()) return;
  mirrorHandler({ ...input, phoneE164: input.phoneE164 });
}

export function installPhoneBookMirror(sessions: WhatsAppProvider, logger: Logger): void {
  const queues = new Map<string, Promise<unknown>>();
  mirrorHandler = (input) => {
    const previous = queues.get(input.instanceId) ?? Promise.resolve();
    const next = previous.then(async () => {
      // Never write to the agenda of a different number logged in the slot.
      if (sessions.liveAccountIdentity(input.instanceId).jid !== input.accountIdentityJid || !sessions.writePhoneContact) return;
      await sessions.writePhoneContact(input.instanceId, { pnJid: `${input.phoneE164.replace(/\D/g, "")}@s.whatsapp.net`, name: input.name });
      await new Promise((resolve) => setTimeout(resolve, WRITE_INTERVAL_MS));
    }).catch((error: unknown) => {
      logger.warn({ error, instanceId: input.instanceId }, "nome não gravado na agenda do celular");
    });
    queues.set(input.instanceId, next);
  };
}
