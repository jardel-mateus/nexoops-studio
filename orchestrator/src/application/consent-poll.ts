import { createHash } from "node:crypto";

/**
 * "Quer continuar recebendo?" as a WhatsApp poll: the contact just taps an
 * option. Sent in the shop's name; asked at most once a month per person and
 * a few per chip per campaign, because each poll is one more message.
 */

export const CONSENT_POLL_QUESTION = "Quer continuar recebendo nossas ofertas?";
export const CONSENT_POLL_YES = "Sim, quero continuar";
export const CONSENT_POLL_NO = "Não, pode parar";
export const CONSENT_POLLS_PER_CHIP = 10;
export const CONSENT_REPEAT_DAYS = 30;

const sha256 = (text: string) => createHash("sha256").update(Buffer.from(text)).digest("hex");

/** WhatsApp delivers a vote as the SHA-256 of the chosen option. */
export function consentAnswerFromVote(selectedOptions: ReadonlyArray<Uint8Array>): "YES" | "NO" | null {
  const selected = selectedOptions.map((option) => Buffer.from(option).toString("hex"));
  if (selected.includes(sha256(CONSENT_POLL_NO))) return "NO";
  return selected.includes(sha256(CONSENT_POLL_YES)) ? "YES" : null;
}
