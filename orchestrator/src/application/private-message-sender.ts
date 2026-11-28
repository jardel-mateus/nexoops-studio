import { DomainError } from "../domain/errors.js";
import type {
  PrivateSendDiagnostics,
  SocketMessageResult,
} from "../domain/types.js";
import type { GroupMedia } from "../infrastructure/baileys/session-manager.js";
import type {
  PrivateRecipientInput,
  PrivateRecipientResolution,
} from "../infrastructure/baileys/session-manager.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { sendExtraAttachments } from "./message-attachments.js";

export type PrivateMessageSendInput = PrivateRecipientInput & {
  quoted?: PrivateSendDiagnostics["quoted"];
  instanceId: string;
  campaignId?: string;
  targetId?: string;
  slot?: string | null;
  text: string;
  idempotencyKey: string;
  media?: GroupMedia;
  onResolved?: (resolution: PrivateRecipientResolution) => Promise<void> | void;
};

export type PrivateMessageSendResult = {
  resolution: PrivateRecipientResolution;
  result: SocketMessageResult | null;
};

function isPrivateJid(value: string | null | undefined): boolean {
  if (!value) return false;
  const jid = value.trim().toLowerCase();
  return (
    jid.endsWith("@s.whatsapp.net") ||
    jid.endsWith("@c.us") ||
    jid.endsWith("@lid")
  ) && !jid.includes("-");
}

/**
 * The single-account private transport boundary.
 *
 * Both regular campaigns and multi-region contact campaigns must use this
 * class. It intentionally owns recipient resolution, provider invocation and
 * provider-return validation, while callers retain ownership of their own
 * persistence/audit state machines.
 */
export class PrivateMessageSender {
  public constructor(private readonly sessions: WhatsAppProvider) {}

  public async send(input: PrivateMessageSendInput): Promise<PrivateMessageSendResult> {
    const recipient: PrivateRecipientInput = {
      ...(input.contactId !== undefined ? { contactId: input.contactId } : {}),
      ...(input.jid !== undefined ? { jid: input.jid } : {}),
      ...(input.externalRef !== undefined ? { externalRef: input.externalRef } : {}),
      ...(input.phoneE164 !== undefined ? { phoneE164: input.phoneE164 } : {}),
    };
    const resolution = await this.sessions.resolvePrivateRecipient(input.instanceId, recipient);
    if (!resolution.resolved || !resolution.sendJid) {
      return { resolution, result: null };
    }

    await input.onResolved?.(resolution);

    const diagnostics: PrivateSendDiagnostics = {
      ...(input.quoted ? { quoted: input.quoted } : {}),
      ...(input.campaignId !== undefined ? { campaignId: input.campaignId } : {}),
      ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
      ...(input.contactId !== undefined && input.contactId !== null ? { contactId: input.contactId } : {}),
      slot: input.slot ?? null,
      storedPhone: input.phoneE164 ?? null,
      normalizedPhone: normalizePhone(input.phoneE164),
      canonicalJid: resolution.canonicalJid,
      pnJid: resolution.pnJid,
      lid: resolution.lid,
      resolvedSendJid: resolution.sendJid,
      messageText: input.text,
      mediaAsset: input.media ? { mimeType: input.media.mimeType, fileName: input.media.fileName ?? null } : null,
    };
    const result = await this.sessions.sendText(
      input.instanceId,
      resolution.sendJid,
      input.text,
      input.idempotencyKey,
      input.media,
      diagnostics,
    );
    if (!result.messageId?.trim()) {
      throw new DomainError(
        "O provedor não retornou uma identificação de mensagem.",
        "PROVIDER_MESSAGE_ID_MISSING",
      );
    }
    if (result.remoteJid && !isPrivateJid(result.remoteJid)) {
      throw new DomainError(
        "O provedor retornou um destinatário que não é privado.",
        "PROVIDER_REMOTE_JID_INVALID",
      );
    }
    return { resolution, result };
  }

  /**
   * 2nd, 3rd… attachments to the recipient the main message went to. Callers
   * run it only after persisting the main message as sent, so a failure here
   * never makes it look unsent (and never resends it). Returns the failures.
   */
  public sendExtraMedia(instanceId: string, sendJid: string, idempotencyKey: string, extras: readonly GroupMedia[]): Promise<number> {
    return sendExtraAttachments(extras, (media, index) =>
      this.sessions.sendText(instanceId, sendJid, "", `${idempotencyKey}:extra:${index + 1}`, media, {
        slot: null,
        storedPhone: null,
        normalizedPhone: null,
        canonicalJid: null,
        pnJid: null,
        lid: null,
        resolvedSendJid: sendJid,
        messageText: "",
        mediaAsset: { mimeType: media.mimeType, fileName: media.fileName ?? null },
      }),
    );
  }
}

function normalizePhone(value: string | null | undefined): string | null {
  const digits = value?.replace(/\D/g, "") ?? "";
  return digits ? `+${digits}` : null;
}
