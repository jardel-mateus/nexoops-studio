import type { PrivateSendDiagnostics, SocketMessageResult } from "../domain/types.js";
import type { WAMessage, WAMessageKey } from "@whiskeysockets/baileys";
import type {
  AvailableContact,
  GroupMedia,
  GroupParticipant,
  GroupSummary,
  PrivateRecipientInput,
  PrivateRecipientResolution,
} from "../infrastructure/baileys/session-manager.js";

export type LiveAccountIdentity = {
  instanceId: string;
  connected: boolean;
  jid: string | null;
  phone: string | null;
  name: string | null;
};

export type ProviderChatUnreadState = {
  jid: string;
  unreadCount: number;
  lastMessageAt: Date | null;
};

/**
 * Boundary used by application services to talk to WhatsApp.
 *
 * SessionManager is the only production implementation today. Keeping this
 * contract deliberately small lets a provider spike (such as Evolution API)
 * be evaluated without creating a second runtime or bypassing queue/audit
 * rules. Provider implementations must still honor the same instance and
 * ownership semantics.
 */
export interface WhatsAppProvider {
  ensureConnected(instanceId: string): Promise<boolean>;
  beginAuthentication(instanceId: string): Promise<void>;
  disconnect(instanceId: string): Promise<void>;
  removeAccount(instanceId: string): Promise<void>;
  stop(instanceId: string, releaseLease?: boolean): Promise<void>;
  close(): Promise<void>;
  assertOwner(instanceId: string): Promise<void>;
  isReady(instanceId: string): boolean;
  hasLocalSession(instanceId: string): boolean;
  liveAccountIdentity(instanceId: string): LiveAccountIdentity;
  resolvePrivateRecipient(instanceId: string, input: PrivateRecipientInput): Promise<PrivateRecipientResolution>;
  sendText(instanceId: string, recipientJidOrPhone: string, text: string, idempotencyKey: string, media?: GroupMedia, diagnostics?: PrivateSendDiagnostics): Promise<SocketMessageResult>;
  sendGroupMessage(instanceId: string, groupId: string, text: string, media?: GroupMedia, quoted?: WAMessage): Promise<SocketMessageResult>;
  sendReaction?(instanceId: string, key: WAMessageKey, emoji: string): Promise<SocketMessageResult>;
  /** Standard read receipts (like WhatsApp Web) so the phone clears the chat too. */
  markMessagesRead?(instanceId: string, keys: readonly WAMessageKey[]): Promise<void>;
  deleteMessage?(instanceId: string, key: WAMessageKey): Promise<SocketMessageResult>;
  /** Read-only check of the contacts app-state against the server (see verified-contact-patch.ts). */
  verifyPhoneContactState?(instanceId: string, collection?: "critical_block" | "critical_unblock_low" | "regular_high" | "regular_low" | "regular", sampleAction?: string): Promise<unknown>;
  /** Phone address-book write; sends nothing unless the state was verified first. */
  writePhoneContact?(instanceId: string, input: { pnJid: string; lidJid?: string | null; name: string }): Promise<unknown>;
  /** Phone address-book removal; sends nothing unless the record was found in the verified state. */
  removePhoneContact?(instanceId: string, input: { pnJid: string; dryRun?: boolean }): Promise<{ removed: string | null; found: string | null }>;
  /** "Quer continuar recebendo?" poll; the vote comes back through the session. */
  sendConsentPoll?(instanceId: string, input: { jid: string; contactId: string; campaignId: string }): Promise<void>;
  /** Drops a removed contact from the live session's memory. */
  forgetContact?(instanceId: string, jids: readonly string[]): void;
  /** WhatsApp "Editar mensagem" (protocol message, own text messages). */
  editMessage?(instanceId: string, key: WAMessageKey, text: string): Promise<SocketMessageResult>;
  listPromotionGroups(instanceId: string): Promise<readonly GroupSummary[]>;
  listGroupParticipants(instanceId: string, groupId: string, options?: { take?: number | undefined; skip?: number | undefined }): Promise<{ participants: readonly GroupParticipant[]; total: number }>;
  /** Asks the phone for the page older than a stored message (on-demand history). */
  requestConversationHistory?(input: { instanceId: string; remoteJid: string; oldestMessageId: string; oldestMessageTimestamp: Date; fromMe: boolean; count?: number }): Promise<void>;
  listAvailableContacts(instanceId: string, options?: { take?: number | undefined; skip?: number | undefined; synchronize?: boolean }): Promise<{ contacts: readonly AvailableContact[]; total: number }>;
  profilePictureUrl(instanceId: string, jidOrPhone: string): Promise<string | null>;
  getSyncState?(instanceId: string): {
    status: "READY" | "SYNCING" | "DEGRADED" | "ERROR";
    generation: number | null;
    revision: number;
    lastReconciledAt: string | null;
  };
  reconcileLight?(instanceId: string, reason?: "manual" | "periodic"): Promise<{
    status: "READY" | "SYNCING" | "DEGRADED" | "ERROR";
    generation: number | null;
    revision: number;
    lastReconciledAt: string | null;
  }>;
  downloadDeferredMedia?(
    instanceId: string,
    expectedAccountIdentityJid: string,
    providerMessageId: string,
    encryptedDescriptor: unknown,
    /** When present, expired media is re-requested from the phone (media retry). */
    messageKey?: { remoteJid: string; fromMe: boolean; participant?: string | null },
  ): Promise<{ storageKey: string; sizeBytes: number; mimeType: string; fileName: string | null } | null>;
}
