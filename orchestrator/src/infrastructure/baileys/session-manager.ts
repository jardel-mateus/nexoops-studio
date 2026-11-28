import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  makeWASocket,
  downloadContentFromMessage,
} from "@whiskeysockets/baileys";
import { randomUUID } from "node:crypto";
import type { AnyMessageContent, BaileysEventMap, DownloadableMessage, GroupMetadata, WAMessage, WAMessageKey, WASocket } from "@whiskeysockets/baileys";
import { Prisma, type InstanceStatus, type PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import {
  LeaseUnavailableError,
  SessionUnavailableError,
} from "../../domain/errors.js";
import type { PrivateSendDiagnostics, SocketMessageResult } from "../../domain/types.js";
import { DomainError } from "../../domain/errors.js";
import { brazilPhoneVariants, sameBrazilPhone } from "../../domain/brazil-phone.js";
import type { ProviderChatUnreadState } from "../../application/whatsapp-provider.js";
import { ContactIdentityService, formatContactPhone } from "../../application/contact-identity-service.js";
import { ensureCanonicalConversation } from "../../application/canonical-conversation.js";
import { conversationAliasJids } from "../../application/conversation-aliases.js";
import { deleteLocalPrivateConversation } from "../../application/conversation-deletion.js";
import { applyPrivateReaction } from "../../application/message-reaction.js";
import { invalidateDirectoryCatalog } from "../../application/whatsapp-directory-service.js";
import { AuthCrypto } from "../prisma/auth-crypto.js";
import { AuditLogger } from "../prisma/audit-log.js";
import { PrismaAuthStateRepository } from "../prisma/auth-state-repository.js";
import { InstanceLeaseRepository } from "../prisma/instance-lease.js";
import { maxInboundMediaBytes, persistInboundMedia, type InboundMediaType } from "../media/media-storage.js";
import { resolveProviderContactName } from "./provider-contact-name.js";
import { rebuildVerifiedState, removeVerifiedContact, writeVerifiedContact, type AppStateCollection, type VerificationReport } from "./verified-app-state.js";
import { decryptPollVote } from "@whiskeysockets/baileys";
import { CONSENT_POLL_NO, CONSENT_POLL_QUESTION, CONSENT_POLL_YES, consentAnswerFromVote } from "../../application/consent-poll.js";
import { isOfflineCatchupMessage } from "./offline-catchup.js";
import { isSessionEventOwnedByCurrent } from "./session-event-ownership.js";
import { isDuplicateInboundProviderMessage } from "./inbound-message-idempotency.js";
import { createSessionScope, type SessionScope } from "./session-scope.js";
import { canUpdateProviderSnapshot } from "./account-scoped-provider-snapshot.js";
import { voiceDetails } from "../media/voice-waveform.js";

const RESTRICTION_WINDOW_MS = 15 * 60_000;
/** Different people refusing within the window; one or two can be single contacts' issues. */
const RESTRICTION_ACKS_TO_HOLD = 5;
/** Any chip WhatsApp restricted, removed or blocked rests this long and goes back by itself: nobody has to release it. */
const AUTO_RELEASE_MS = 24 * 60 * 60_000;

type ManagedSession = {
  socket: WASocket;
  generation: number;
  /** Immutable ownership namespace for this socket generation. */
  scope: SessionScope | null;
  accountIdentityJid: string | null;
  eventDisposers: Array<() => void>;
  pendingContactWrites: Map<string, { contact: ProviderContactSnapshot; source: "WHATSAPP_HISTORY" | "WHATSAPP_CONTACT" | "PRIVATE_CHAT"; owner: SessionEventOwner }>;
  contactFlushTimer: NodeJS.Timeout | null;
  contactFlushInFlight: boolean;
  renewTimer: NodeJS.Timeout;
  reconciliationTimer: NodeJS.Timeout | null;
  /** Debounced reconciliation after Baileys finishes a history/contact batch. */
  historyReconciliationTimer: NodeJS.Timeout | null;
  syncStatus: "READY" | "SYNCING" | "DEGRADED" | "ERROR";
  syncRevision: number;
  lastReconciledAt: Date | null;
  isStopping: boolean;
  isReady: boolean;
  /**
   * The socket can be READY while Baileys is still flushing bootstrap/offline
   * events.  Alerts stay disabled until the account snapshot is established.
   */
  liveAlertsEnabled: boolean;
  sessionOpenedAt: Date | null;
  /**
   * Last known connected timestamp before this socket was opened. Messages
   * replayed by Baileys at or after this instant are the offline catch-up
   * window and must remain unread, while older bootstrap history stays quiet.
   */
  offlineCatchupSince: Date | null;
  baselineEstablishedAt: Date | null;
  historyMessageCount: number;
  liveMessageCount: number;
  knownContacts: Map<
    string,
    KnownContact
  >;
  groupNames: Map<string, string>;
  groupCatalog: { expiresAt: number; groups: readonly GroupSummary[] } | null;
  profilePictureCache: Map<string, { url: string | null; expiresAt: number }>;
  privateRecipientCache: Map<string, PrivateRecipientResolution>;
  /** When WhatsApp last refused messages with "account restricted" (463). */
  restrictionAcks: Array<{ at: number; jid: string }>;
};

type KnownContact = {
  id: string;
  pnJid?: string | null;
  lid?: string | null;
  name: string | null;
  pushName?: string | null;
  notify?: string | null;
  verifiedName?: string | null;
  businessName?: string | null;
  phone: string | null;
  source: string;
};

type SessionEventOwner = {
  generation: number;
  accountIdentityJid: string;
};

type ProviderContactSnapshot = {
  id?: string;
  lid?: string;
  phoneNumber?: string;
  name?: string;
  pushName?: string;
  notify?: string;
  verifiedName?: string;
  businessName?: string;
  imgUrl?: string | null;
};

type DisconnectShape = {
  output?: { statusCode?: number };
};

export type GroupSummary = {
  id: string;
  name: string;
  canPost: boolean;
  unavailableReason: string | null;
  participantCount: number;
};
export type GroupMedia = {
  data: Buffer;
  mimeType: string;
  fileName?: string | null | undefined;
  audioMode?: "AUDIO" | "PTT" | null | undefined;
  mediaKind?: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "STICKER" | undefined;
};
export type PrivateRecipientInput = {
  contactId?: string | null;
  jid?: string | null;
  externalRef?: string | null;
  phoneE164?: string | null;
};
export type PrivateRecipientResolution = {
  sendJid: string | null;
  source: "PN" | "LID_MAPPING" | "ON_WHATSAPP" | "KNOWN_CONTACT" | "UNRESOLVED";
  resolved: boolean;
  reason: string | null;
  canonicalJid: string | null;
  pnJid: string | null;
  lid: string | null;
};
export type GroupParticipant = {
  id: string;
  name: string | null;
  phone: string | null;
  validPhone: boolean;
  source: string;
};
export type AvailableContact = {
  id: string;
  pnJid?: string | null;
  lid?: string | null;
  name: string | null;
  pushName?: string | null;
  notify?: string | null;
  verifiedName?: string | null;
  businessName?: string | null;
  phone: string | null;
  validPhone: boolean;
  source: string;
};

export type AccountReconciliationResult = {
  instanceId: string;
  accountIdentityJid: string;
  generation: number;
  contactsCollected: number;
  savedContactCount: number;
  pushNameCount: number;
  groupsCollected: number;
  conversations: number;
  notifications: number;
  legacyUnscoped: number;
  ownerMismatchServedToUi: number;
  reconciledAt: string;
};

type InboundMediaPayload = {
  caption?: string | null;
  mimetype?: string | null;
  fileName?: string | null;
  fileLength?: number | string | null;
  mediaKey?: Uint8Array | null;
  directPath?: string | null;
  url?: string | null;
  mediaKeyTimestamp?: number | string | null;
};

type IncomingMessage = {
  key: {
    id?: string | null;
    remoteJid?: string | null;
    participant?: string | null;
    remoteJidAlt?: string | null;
    fromMe?: boolean | null;
  };
  messageTimestamp?: number | { toString(): string } | null;
  pushName?: string | null;
  message?: {
    reactionMessage?: { key?: WAMessageKey | null; text?: string | null } | null;
    conversation?: string | null;
    extendedTextMessage?: { text?: string | null } | null;
    imageMessage?: InboundMediaPayload | null;
    videoMessage?: InboundMediaPayload | null;
    ptvMessage?: InboundMediaPayload | null;
    documentMessage?: InboundMediaPayload | null;
    audioMessage?: (InboundMediaPayload & { ptt?: boolean | null }) | null;
    stickerMessage?: InboundMediaPayload | null;
    ephemeralMessage?: { message?: IncomingMessage["message"] | null } | null;
    viewOnceMessage?: { message?: IncomingMessage["message"] | null } | null;
    viewOnceMessageV2?: { message?: IncomingMessage["message"] | null } | null;
    documentWithCaptionMessage?: {
      message?: IncomingMessage["message"] | null;
    } | null;
    contactMessage?: { displayName?: string | null; vcard?: string | null } | null;
    pollUpdateMessage?: {
      pollCreationMessageKey?: { id?: string | null } | null;
      vote?: { encPayload?: Uint8Array | null; encIv?: Uint8Array | null } | null;
    } | null;
    contactsArrayMessage?: {
      contacts?: Array<{ displayName?: string | null; vcard?: string | null } | null> | null;
    } | null;
  } | null;
};

function getDisconnectCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  return (error as DisconnectShape).output?.statusCode;
}

function normalizeE164(phoneE164: string): string {
  const normalized = phoneE164.replace(/\D/g, "");
  if (normalized.length < 10 || normalized.length > 15) {
    throw new Error(
      "O telefone do destinatário deve estar em E.164, incluindo DDI.",
    );
  }
  return normalized;
}

function canonicalJid(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/:\d+(?=@)/, "");
}

function jidAliases(value: string): string[] {
  const canonical = canonicalJid(value);
  const bare = canonical.split("@")[0] ?? canonical;
  return [...new Set([value.trim().toLowerCase(), canonical, bare])];
}

function jidPhone(value: string | undefined): string | null {
  if (!value) return null;
  const jid = canonicalJid(value);
  const [local, server] = jid.split("@");
  if (!local || (server && server !== "s.whatsapp.net" && server !== "c.us"))
    return null;
  const digits = local.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

function isPhoneJid(value: string | null | undefined): boolean {
  return jidPhone(value ?? undefined) !== null;
}

function trustedStoredPhone(
  jid: string,
  metadata: unknown,
): string | null {
  const direct = jidPhone(jid);
  if (direct) return direct;
  const canonical = canonicalJid(jid);
  if (!canonical.endsWith("@lid") || typeof metadata !== "object" || metadata === null)
    return null;
  const pnJid = (metadata as { pnJid?: unknown }).pnJid;
  // A LID may expose a phone only through an explicit PN mapping captured
  // from Baileys, never by interpreting the LID's numeric local part.
  return typeof pnJid === "string" ? jidPhone(pnJid) : null;
}

function isPrivateUserJid(value: string | null | undefined): boolean {
  if (!value) return false;
  const jid = canonicalJid(value);
  if (
    !jid ||
    jid.includes("-") ||
    jid.endsWith("@g.us") ||
    jid.endsWith("@newsletter") ||
    jid.endsWith("@broadcast") ||
    jid.endsWith("@status") ||
    jid.endsWith("@system")
  )
    return false;
  const [, server] = jid.split("@");
  return server === "s.whatsapp.net" || server === "c.us" || server === "lid";
}

function isStatusBroadcast(key: IncomingMessage["key"]): boolean {
  return [key.remoteJid, key.remoteJidAlt]
    .filter((value): value is string => Boolean(value))
    .some((value) => canonicalJid(value) === "status@broadcast");
}

type PrivateMessageResolution = {
  remoteJid: string;
  conversationJid: string;
  alternateJid: string | null;
  phoneJid: string | null;
};

function resolvePrivateMessage(
  key: IncomingMessage["key"],
): PrivateMessageResolution | null {
  const primary = key.remoteJid ? canonicalJid(key.remoteJid) : null;
  const alternate = key.remoteJidAlt ? canonicalJid(key.remoteJidAlt) : null;
  const candidates = [
    ...new Set(
      [primary, alternate].filter((value): value is string => Boolean(value)),
    ),
  ];
  const privateJids = candidates.filter((value) => isPrivateUserJid(value));
  if (privateJids.length === 0) return null;
  const phoneJid =
    privateJids.find((value) => jidPhone(value) !== null) ?? null;
  const remoteJid =
    primary && isPrivateUserJid(primary) ? primary : (privateJids[0] as string);
  return {
    remoteJid,
    conversationJid: phoneJid ?? remoteJid,
    alternateJid: privateJids.find((value) => value !== remoteJid) ?? null,
    phoneJid,
  };
}

function unwrapMessage(
  message: IncomingMessage["message"],
): NonNullable<IncomingMessage["message"]> {
  let current = message;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const nested =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.documentWithCaptionMessage?.message;
    if (!nested) break;
    current = nested;
  }
  return current ?? {};
}

/**
 * Shared contact cards (vCard), shown like WhatsApp: "👤 Name" and the number,
 * which the Central renders as a clickable number to open that chat.
 */
export function contactCardText(message: NonNullable<IncomingMessage["message"]>): string | null {
  const cards = [
    ...(message.contactMessage ? [message.contactMessage] : []),
    ...(message.contactsArrayMessage?.contacts ?? []),
  ].slice(0, 10);
  if (cards.length === 0) return null;
  const blocks = cards.map((card) => {
    const vcard = card?.vcard ?? "";
    const name = card?.displayName?.trim()
      || /^FN[^:\r\n]*:([^\r\n]+)$/im.exec(vcard)?.[1]?.trim()
      || "Contato";
    const phones = [...vcard.matchAll(/^(?:item\d+\.)?TEL([^:\r\n]*):([^\r\n]+)$/gim)]
      .map((match) => {
        const waid = /waid=(\d+)/i.exec(match[1] ?? "")?.[1];
        return waid ?? (match[2] ?? "").replace(/\D/g, "");
      })
      .filter((digits, index, all) => digits.length >= 8 && digits.length <= 15 && all.indexOf(digits) === index)
      .slice(0, 5);
    return [`👤 ${name.slice(0, 120)}`, ...phones.map((digits) => formatContactPhone(`+${digits}`))].join("\n");
  });
  return blocks.join("\n\n");
}

type DownloadedInboundMedia = {
  storageKey: string;
  sizeBytes: number;
  mimeType: string;
  fileName: string | null;
};

type InboundMediaCandidate = {
  value: InboundMediaPayload;
  type: InboundMediaType;
  isVideoNote: boolean;
};

type DeferredMediaDescriptor = {
  version: 1;
  type: InboundMediaType;
  mediaKeyBase64: string;
  directPath: string | null;
  url: string | null;
  mimetype: string | null;
  fileName: string | null;
  fileLength: string | null;
  mediaKeyTimestamp: string | null;
};

function findInboundMedia(message: NonNullable<IncomingMessage["message"]>): InboundMediaCandidate | null {
  if (message.ptvMessage) return { value: message.ptvMessage, type: "video", isVideoNote: true };
  if (message.videoMessage) return { value: message.videoMessage, type: "video", isVideoNote: false };
  if (message.imageMessage) return { value: message.imageMessage, type: "image", isVideoNote: false };
  if (message.audioMessage) return { value: message.audioMessage, type: "audio", isVideoNote: false };
  if (message.documentMessage) return { value: message.documentMessage, type: "document", isVideoNote: false };
  if (message.stickerMessage) return { value: message.stickerMessage, type: "sticker", isVideoNote: false };
  return null;
}

function safeInboundMimeType(candidate: InboundMediaCandidate): string {
  const provided = candidate.value.mimetype?.trim() ?? "";
  const safe = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[a-z0-9!#$&^_.+-]+=(?:[a-z0-9!#$&^_.+-]+|"[^\r\n"]*"))*$/i.test(provided)
    ? provided.slice(0, 120)
    : "application/octet-stream";
  return safe;
}

function deferredMediaDescriptor(candidate: InboundMediaCandidate): DeferredMediaDescriptor | null {
  const payload = candidate.value;
  if (!payload.mediaKey || (!payload.directPath && !payload.url)) return null;
  return {
    version: 1,
    type: candidate.type,
    mediaKeyBase64: Buffer.from(payload.mediaKey).toString("base64"),
    directPath: payload.directPath?.slice(0, 4_096) ?? null,
    url: payload.url?.slice(0, 4_096) ?? null,
    mimetype: payload.mimetype?.slice(0, 120) ?? null,
    fileName: payload.fileName?.slice(0, 255) ?? null,
    fileLength: payload.fileLength === null || payload.fileLength === undefined ? null : String(payload.fileLength).slice(0, 32),
    mediaKeyTimestamp: payload.mediaKeyTimestamp === null || payload.mediaKeyTimestamp === undefined ? null : String(payload.mediaKeyTimestamp).slice(0, 32),
  };
}

function candidateFromDeferredDescriptor(value: unknown): InboundMediaCandidate | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const descriptor = value as Partial<DeferredMediaDescriptor>;
  const validTypes = new Set<InboundMediaType>(["image", "video", "audio", "document", "sticker"]);
  if (descriptor.version !== 1 || !descriptor.type || !validTypes.has(descriptor.type) || typeof descriptor.mediaKeyBase64 !== "string") return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(descriptor.mediaKeyBase64) || (!descriptor.directPath && !descriptor.url)) return null;
  const mediaKey = Buffer.from(descriptor.mediaKeyBase64, "base64");
  if (mediaKey.length !== 32) return null;
  return {
    type: descriptor.type,
    isVideoNote: false,
    value: {
      mediaKey,
      ...(descriptor.directPath ? { directPath: descriptor.directPath } : {}),
      ...(descriptor.url ? { url: descriptor.url } : {}),
      ...(descriptor.mimetype ? { mimetype: descriptor.mimetype } : {}),
      ...(descriptor.fileName ? { fileName: descriptor.fileName } : {}),
      ...(descriptor.fileLength ? { fileLength: descriptor.fileLength } : {}),
      ...(descriptor.mediaKeyTimestamp ? { mediaKeyTimestamp: descriptor.mediaKeyTimestamp } : {}),
    },
  };
}

/**
 * Some media (notably stickers) carry a `url` on an internal WhatsApp host
 * such as https://a.whatsapp.net/... that does not resolve (ENOTFOUND). When
 * the directPath is present, always download through the official media CDN.
 */
export function mediaDownloadPayload(payload: DownloadableMessage): DownloadableMessage {
  if (!payload.directPath) return payload;
  const usableUrl = typeof payload.url === "string" && /^https:\/\/mmg\.whatsapp\.net\//.test(payload.url) ? payload.url : undefined;
  return { ...payload, url: usableUrl ?? `https://mmg.whatsapp.net${payload.directPath}` };
}

async function downloadInboundMedia(
  instanceId: string,
  accountIdentityJid: string,
  providerMessageId: string,
  candidate: InboundMediaCandidate,
): Promise<DownloadedInboundMedia> {
  const payload = candidate.value as DownloadableMessage;
  if (!payload.mediaKey || (!payload.directPath && !payload.url)) throw new Error("O evento não contém chave e caminho de mídia baixável.");
  const stream = await downloadContentFromMessage(mediaDownloadPayload(payload), candidate.type);
  // Baileys starts piping the encrypted response before the caller can pass
  // it to the storage pipeline.  Expired historical media can therefore emit
  // a decrypt error in that small window; without an early listener Node
  // treats it as an uncaught error and terminates the orchestrator.  The
  // storage pipeline still receives and handles the failure, while this
  // listener isolates one bad media item from the WhatsApp session.
  const onStreamError = () => undefined;
  stream.once("error", onStreamError);
  try {
    const stored = await persistInboundMedia(instanceId, accountIdentityJid, providerMessageId, candidate.type, stream, maxInboundMediaBytes(candidate.type));
    const fileName = candidate.value.fileName?.trim().replace(/[\r\n]/g, "").slice(0, 255) || null;
    return { ...stored, mimeType: safeInboundMimeType(candidate), fileName };
  } finally {
    stream.removeListener("error", onStreamError);
  }
}

function usablePersistedName(value: string | null | undefined, phone: string | null): string | null {
  const name = value?.trim().replace(/\s+/g, " ") ?? "";
  if (!name || !/[A-Za-zÀ-ÿ]/.test(name)) return null;
  const nameDigits = name.replace(/\D/g, "");
  const phoneDigits = phone?.replace(/\D/g, "") ?? "";
  return nameDigits && phoneDigits && nameDigits === phoneDigits ? null : name.slice(0, 120);
}

function comparableName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]/g, "");
}

function isLocalAccountName(value: string | null | undefined, localNames: readonly string[]): boolean {
  const normalized = value?.trim().replace(/\s+/g, " ") ?? "";
  const key = normalized ? comparableName(normalized) : "";
  return Boolean(key && localNames.some((name) => comparableName(name) === key));
}

function safeProviderName(
  value: string | null | undefined,
  phone: string | null,
  localNames: readonly string[],
): string | null {
  const candidate = usablePersistedName(value, phone);
  return candidate && !isLocalAccountName(candidate, localNames) ? candidate : null;
}

function preferredProviderName(
  current: string | null | undefined,
  next: string | null | undefined,
  phone: string | null,
  localNames: readonly string[] = [],
): string | null {
  const candidate = safeProviderName(next, phone, localNames);
  // Provider data is the authoritative name for the currently connected
  // account. Never keep an older/global label merely because it already
  // exists; account-scoped identity storage prevents cross-account leakage.
  return candidate ?? safeProviderName(current, phone, localNames);
}

function accountNamePriority(source: string | null | undefined): number {
  if (source === "MANUAL_NEXO" || source === "MANUAL") return 0;
  if (source === "WHATSAPP_CONTACT" || source === "SAVED_CONTACT" || source === "ADDRESS_BOOK") return 1;
  if (source === "PUSH_NAME" || source === "PROFILE_NAME" || source === "WHATSAPP_HISTORY" || source === "PRIVATE_CHAT") return 2;
  return 3;
}

/** Quoted message (reply) referenced by a provider message, if any. */
function quotedReferenceFromMessage(message: unknown): { providerMessageId: string; text: string | null } | null {
  const visit = (value: unknown, depth: number): { providerMessageId: string; text: string | null } | null => {
    if (depth > 6 || !value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const context = record.contextInfo as Record<string, unknown> | undefined;
    const stanzaId = typeof context?.stanzaId === "string" ? context.stanzaId.trim() : "";
    if (stanzaId) {
      const quoted = context?.quotedMessage as Record<string, unknown> | undefined;
      const text = [
        quoted?.conversation,
        (quoted?.extendedTextMessage as Record<string, unknown> | undefined)?.text,
        (quoted?.imageMessage as Record<string, unknown> | undefined)?.caption,
        (quoted?.videoMessage as Record<string, unknown> | undefined)?.caption,
        (quoted?.documentMessage as Record<string, unknown> | undefined)?.caption,
      ].find((candidate): candidate is string => typeof candidate === "string" && Boolean(candidate.trim()));
      return { providerMessageId: stanzaId.slice(0, 128), text: text?.trim().slice(0, 500) ?? null };
    }
    for (const child of Object.values(record)) {
      const found = visit(child, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return visit(message, 0);
}

export class SessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly appStateWrites = new Map<string, Promise<unknown>>();
  private readonly lastAccountReconciliations = new Map<string, AccountReconciliationResult>();  private reconciliationWriteChain: Promise<void> = Promise.resolve();
  private nextSessionGeneration = 0;
  private unreadReconciliationHandler:
    | ((instanceId: string, reason: string, chats?: readonly ProviderChatUnreadState[]) => Promise<void>)
    | undefined;
  private inboxEventHandler:
    | ((event: { instanceId: string; kind: "messages" | "read-state" }) => void)
    | undefined;

  public constructor(
    private readonly db: PrismaClient,
    private readonly authStates: PrismaAuthStateRepository,
    private readonly leases: InstanceLeaseRepository,
    private readonly audit: AuditLogger,
    private readonly logger: Logger,
    private readonly workerId: string,
    private readonly leaseTtlMs: number,
    private readonly leaseRenewMs: number,
    private readonly identities: ContactIdentityService,
    private readonly authCrypto?: AuthCrypto,
  ) {}

  public async ensureConnected(instanceId: string): Promise<boolean> {
    return this.connect(instanceId, true);
  }

  public getAccountReconciliationReport(): readonly AccountReconciliationResult[] {
    return [...this.lastAccountReconciliations.values()];
  }

  public async reconcileReadyAccounts(concurrency = 2): Promise<void> {
    const instanceIds = [...this.sessions.entries()]
      .filter(([, managed]) => managed.isReady && !managed.isStopping && managed.scope)
      .map(([instanceId]) => instanceId);
    let cursor = 0;
    const run = async (): Promise<void> => {
      while (cursor < instanceIds.length) {
        const instanceId = instanceIds[cursor++];
        if (!instanceId) return;
        try {
          await this.reconcileWhatsAppAccount(instanceId);
        } catch (error) {
          this.logger.warn({ error, instanceId }, "reconciliação de startup da conta não concluída");
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(concurrency, 1), 3), }, () => run()));
  }

  /**
   * Baileys delivers the history snapshot in chunks while contact persistence is
   * intentionally batched.  Reconcile only after the tail of that stream has
   * settled; otherwise a freshly paired account can expose a partial directory
   * until the operator manually presses Sync.
   */
  private scheduleHistoryReconciliation(
    instanceId: string,
    managed: ManagedSession,
    accountIdentityJid: string,
    delayMs: number,
  ): void {
    if (managed.historyReconciliationTimer) clearTimeout(managed.historyReconciliationTimer);
    managed.historyReconciliationTimer = setTimeout(() => {
      managed.historyReconciliationTimer = null;
      void (async () => {
        if (
          managed.isStopping ||
          !managed.isReady ||
          !this.isCurrentSession(instanceId, managed, managed.generation, accountIdentityJid)
        ) return;
        try {
          await this.drainPrivateContactQueue(instanceId, managed);
          if (
            managed.isStopping ||
            !managed.isReady ||
            !this.isCurrentSession(instanceId, managed, managed.generation, accountIdentityJid)
          ) return;
          const result = await this.reconcileWhatsAppAccount(instanceId);
          this.logger.info(
            {
              instanceId,
              accountIdentity: accountIdentityJid,
              contacts: result.contactsCollected,
              groups: result.groupsCollected,
              conversations: result.conversations,
            },
            "BAILEYS_HISTORY_CONTACT_CATALOG_RECONCILED",
          );
        } catch (error) {
          this.logger.warn({ error, instanceId, accountIdentityJid }, "reconciliação pós-histórico não concluída");
        }
      })();
    }, Math.max(delayMs, 250));
  }

  /** Waits for queued contact upserts before rebuilding the account snapshot. */
  private async drainPrivateContactQueue(instanceId: string, managed: ManagedSession): Promise<void> {
    if (managed.contactFlushTimer) {
      clearTimeout(managed.contactFlushTimer);
      managed.contactFlushTimer = null;
    }
    const deadline = Date.now() + 120_000;
    while (!managed.isStopping && (managed.pendingContactWrites.size > 0 || managed.contactFlushInFlight)) {
      if (!managed.contactFlushInFlight && managed.pendingContactWrites.size > 0) {
        await this.flushPrivateContactQueue(instanceId, managed);
        continue;
      }
      if (Date.now() >= deadline) {
        this.logger.warn(
          { instanceId, pending: managed.pendingContactWrites.size },
          "fila de contatos não esvaziou dentro do prazo de reconciliação",
        );
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Rebuilds only the derived account snapshot for the current Baileys socket. */
  public async reconcileWhatsAppAccount(instanceId: string): Promise<AccountReconciliationResult> {
    const managed = this.requireReadySession(instanceId);
    const scope = managed.scope;
    if (!scope) throw new SessionUnavailableError(instanceId);
    const generation = managed.generation;
    const accountIdentityJid = scope.accountJid;
    const isCurrent = () => this.isCurrentSession(instanceId, managed, generation, accountIdentityJid);
    managed.syncStatus = "SYNCING";
    managed.groupCatalog = null;
    managed.groupNames.clear();
    managed.knownContacts.clear();
    managed.privateRecipientCache.clear();
    managed.profilePictureCache.clear();
    managed.syncRevision += 1;
    try {
      await this.hydrateContactCatalog(instanceId, managed, generation, accountIdentityJid);
      if (!isCurrent()) throw new SessionUnavailableError(instanceId);
      const contactPage = await this.listAvailableContacts(instanceId, { take: 100_000, skip: 0, synchronize: false });
      if (!isCurrent()) throw new SessionUnavailableError(instanceId);
      const groups = await this.listPromotionGroups(instanceId);
      if (!isCurrent()) throw new SessionUnavailableError(instanceId);
      const [conversationCount, notifications, scopedRows, legacyUnscoped] = await Promise.all([
        this.db.conversation.count({ where: { instanceId, accountIdentityJid } }),
        this.db.operationalNotification.count({ where: { instanceId, accountIdentityJid } }),
        this.db.accountContactIdentity.findMany({ where: { instanceId, accountIdentityJid }, select: { nameSource: true } }),
        this.db.whatsAppContact.count({ where: { instanceId, sourceAccountJid: null, enabled: true } }),
      ]);
      const result: AccountReconciliationResult = {
        instanceId,
        accountIdentityJid,
        generation,
        contactsCollected: contactPage.total,
        savedContactCount: scopedRows.filter((row) => ["WHATSAPP_CONTACT", "SAVED_CONTACT", "ADDRESS_BOOK"].includes(row.nameSource ?? "")).length,
        pushNameCount: scopedRows.filter((row) => ["PUSH_NAME", "PROFILE_NAME", "WHATSAPP_HISTORY", "PRIVATE_CHAT"].includes(row.nameSource ?? "")).length,
        groupsCollected: groups.length,
        conversations: conversationCount,
        notifications,
        legacyUnscoped,
        ownerMismatchServedToUi: 0,
        reconciledAt: new Date().toISOString(),
      };
      this.lastAccountReconciliations.set(instanceId, result);
      managed.lastReconciledAt = new Date(result.reconciledAt);
      managed.syncStatus = "READY";
      managed.syncRevision += 1;
      await this.persistAccountReconciliationReport();
      return result;
    } catch (error) {
      if (isCurrent()) managed.syncStatus = "DEGRADED";
      this.logger.warn({ error, instanceId, accountIdentityJid, generation }, "reconciliação completa da conta falhou");
      throw error;
    }
  }

  private async persistAccountReconciliationReport(): Promise<void> {
    const filePath = process.env.ACCOUNT_RECONCILIATION_PATH ?? "/app/diagnostics/ACCOUNT-RECONCILIATION.txt";
    const report = [...this.lastAccountReconciliations.values()]
      .sort((left, right) => left.instanceId.localeCompare(right.instanceId))
      .map((item) => [
        `INSTANCE: ${item.instanceId}`,
        `ACCOUNT JID: ${item.accountIdentityJid}`,
        `GENERATION: ${item.generation}`,
        `CONTATOS COLETADOS: ${item.contactsCollected}`,
        `SAVED CONTACT: ${item.savedContactCount}`,
        `PUSH NAME: ${item.pushNameCount}`,
        `GRUPOS: ${item.groupsCollected}`,
        `CONVERSAS: ${item.conversations}`,
        `NOTIFICAÇÕES: ${item.notifications}`,
        `LEGACY_UNSCOPED: ${item.legacyUnscoped}`,
        `OWNER MISMATCH SERVIDO À UI: ${item.ownerMismatchServedToUi}`,
        `RECONCILIADO EM: ${item.reconciledAt}`,
        "",
      ].join("\n"))
      .join("\n");
    this.reconciliationWriteChain = this.reconciliationWriteChain.then(async () => {
      const directory = filePath.replace(/[\\/][^\\/]+$/, "");
      await mkdir(directory, { recursive: true });
      await writeFile(filePath, `NEXO OPS — ACCOUNT RECONCILIATION\n\n${report}`, "utf8");
    }).catch((error) => this.logger.warn({ error, filePath }, "não foi possível gravar relatório de reconciliação"));
    await this.reconciliationWriteChain;
  }

  /** Runs after the current account identity and captured provider events are persisted. */
  public setUnreadReconciliationHandler(
    handler: (instanceId: string, reason: string, chats?: readonly ProviderChatUnreadState[]) => Promise<void>,
  ): void {
    this.unreadReconciliationHandler = handler;
  }

  /**
   * WhatsApp Web's "load older messages": requests the page before the oldest
   * stored message from the phone. Results arrive via messaging-history.set
   * and are persisted (deduplicated) without generating alerts.
   */
  public async requestConversationHistory(input: {
    instanceId: string;
    remoteJid: string;
    oldestMessageId: string;
    oldestMessageTimestamp: Date;
    fromMe: boolean;
    count?: number;
  }): Promise<void> {
    const managed = this.sessions.get(input.instanceId);
    if (!managed || managed.isStopping || !managed.isReady) return;
    const timestamp = input.oldestMessageTimestamp.getTime();
    if (!Number.isFinite(timestamp) || timestamp <= 0 || !input.oldestMessageId.trim()) return;
    // The protocol field is oldestMsgTimestampMs (milliseconds, as whatsmeow
    // sends it); seconds make the phone answer with an empty page.
    await managed.socket.fetchMessageHistory(
      Math.min(Math.max(input.count ?? 50, 1), 50),
      { remoteJid: canonicalJid(input.remoteJid), id: input.oldestMessageId.trim(), fromMe: input.fromMe },
      Math.floor(timestamp),
    );
    this.logger.info({ instanceId: input.instanceId, remoteJid: input.remoteJid, anchor: input.oldestMessageId }, "HISTORY_ON_DEMAND_REQUESTED");
  }

  /**
   * Sends standard read receipts for messages viewed on the platform, as
   * WhatsApp Web does; WhatsApp relays them to the account's other devices so
   * the phone clears the same chats. Only receipts: this never writes
   * app-state patches (chatModify), which can get a companion unlinked.
   */
  public async markMessagesRead(instanceId: string, keys: readonly WAMessageKey[]): Promise<void> {
    const managed = this.sessions.get(instanceId);
    if (!managed || managed.isStopping || !managed.isReady) return;
    const receipts = keys
      .filter((key) => Boolean(key.id && key.remoteJid))
      .map((key) => {
        const remoteJid = canonicalJid(key.remoteJid as string);
        // `participant` belongs to group receipts only.
        const participant = remoteJid.endsWith("@g.us") && key.participant ? canonicalJid(key.participant) : null;
        return { remoteJid, id: key.id as string, fromMe: false, ...(participant ? { participant } : {}) };
      });
    if (receipts.length === 0) return;
    await managed.socket.readMessages(receipts);
    this.logger.info({ instanceId, chats: new Set(receipts.map((key) => key.remoteJid)).size, receipts: receipts.length }, "WHATSAPP_READ_RECEIPTS_SENT");
  }

  /**
   * Mirrors a chat read on WhatsApp (phone, Web or while this platform was
   * offline): the conversation, its inbound rows and its alert become read
   * under every identity (LID/phone) of the same person in this account.
   */
  private async applyProviderChatRead(instanceId: string, accountIdentityJid: string, jid: string): Promise<void> {
    const seenAt = new Date();
    if (jid.endsWith("@g.us")) {
      await this.db.operationalNotification.updateMany({
        where: { instanceId, accountIdentityJid, sourceType: "GROUP", conversationKey: jid, unreadCount: { gt: 0 } },
        data: { unreadCount: 0, seenAt },
      });
    } else {
      const aliases = await conversationAliasJids(this.db, instanceId, accountIdentityJid, jid).catch(() => [jid]);
      const conversations = await this.db.conversation.findMany({
        where: { instanceId, accountIdentityJid, contactJid: { in: aliases } },
        select: { id: true },
      });
      const ids = conversations.map((row) => row.id);
      if (ids.length > 0) {
        await this.db.conversation.updateMany({ where: { id: { in: ids } }, data: { unreadCount: 0 } });
        await this.db.inboundMessage.updateMany({ where: { conversationId: { in: ids }, fromMe: false, readAt: null }, data: { readAt: seenAt } });
      }
      await this.db.operationalNotification.updateMany({
        where: { instanceId, accountIdentityJid, sourceType: "PRIVATE", conversationKey: { in: aliases }, unreadCount: { gt: 0 } },
        data: { unreadCount: 0, seenAt },
      });
    }
    this.inboxEventHandler?.({ instanceId, kind: "read-state" });
  }

  /** Notifies connected dashboards (SSE) after a provider event is persisted. */
  public setInboxEventHandler(
    handler: (event: { instanceId: string; kind: "messages" | "read-state" }) => void,
  ): void {
    this.inboxEventHandler = handler;
  }

  /** Opens an interactive Baileys session even before the account phone is known. */
  public async beginAuthentication(instanceId: string): Promise<void> {
    const current = await this.db.instance.findUnique({
      where: { id: instanceId },
      select: { status: true },
    });
    if (current?.status === "LOGGED_OUT") {
      await this.resetExpiredSession(instanceId);
    }

    await this.db.instance.update({
      where: { id: instanceId },
      data: {
        enabled: true,
        status: "CONNECTING",
        connectionQr: null,
        qrUpdatedAt: null,
        lastConnectionError: null,
        lastActivityAt: new Date(),
      },
    });
    await this.connect(instanceId, false);
  }

  public async listPromotionGroups(
    instanceId: string,
  ): Promise<readonly GroupSummary[]> {
    const managed = this.sessions.get(instanceId);
    if (!managed || !managed.isReady || managed.isStopping)
      throw new SessionUnavailableError(instanceId);
    if (managed.groupCatalog && managed.groupCatalog.expiresAt > Date.now()) {
      return managed.groupCatalog.groups;
    }
    const groups =
      (await managed.socket.groupFetchAllParticipating()) as Record<
        string,
        {
          subject?: string;
          announce?: boolean;
          participants?: Array<{
            id?: string;
            lid?: string;
            admin?: string | null;
            phoneNumber?: string;
            name?: string;
            pushName?: string;
            notify?: string;
            verifiedName?: string;
            businessName?: string;
          }>;
        }
      >;
    const ownId = managed.scope?.accountJid ?? "";
    const persistedGroupNames = await this.db.instanceMonitoredGroup.findMany({
      where: { instanceId, sourceAccountJid: ownId || "__NO_CURRENT_ACCOUNT__" },
      select: { groupId: true, groupName: true },
    });
    const persistedNames = new Map(
      persistedGroupNames
        .filter((group) => group.groupName.trim())
        .map((group) => [canonicalJid(group.groupId), group.groupName.trim()]),
    );
    const result = Object.entries(groups)
      .map(([id, group]) => {
        const groupId = canonicalJid(id);
        const name = group.subject?.trim() || persistedNames.get(groupId) || id;
        managed.groupNames.set(groupId, name);
        const ownParticipant = group.participants?.find(
          (participant) =>
            participant.id === ownId ||
            participant.id?.split(":")[0] === ownId.split(":")[0],
        );
        const canPost =
          group.announce !== true ||
          ownParticipant?.admin === "admin" ||
          ownParticipant?.admin === "superadmin";
        return {
          id,
          name,
          canPost,
          unavailableReason: canPost
            ? null
            : "Somente administradores podem publicar neste grupo.",
          participantCount: group.participants?.length ?? 0,
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name, "pt-BR"));
    managed.groupCatalog = { groups: result, expiresAt: Date.now() + 5 * 60_000 };
    return result;
  }

  /**
   * Monitoring follows the live account catalog automatically. It is deliberately
   * separate from InstanceDefaultGroup, which remains an explicit sending choice.
   */
  private async syncMonitoredGroups(
    instanceId: string,
    managed: ManagedSession,
    groups: readonly GroupSummary[],
  ): Promise<void> {
    const accountIdentityJid = managed.scope?.accountJid ?? null;
    if (!accountIdentityJid) return;
    const persisted = await this.db.instanceMonitoredGroup.findMany({
      where: { instanceId, sourceAccountJid: accountIdentityJid },
      select: { groupId: true, groupName: true },
    });
    const persistedById = new Map(
      persisted
        .filter((group) => group.groupName.trim())
        .map((group) => [canonicalJid(group.groupId), group.groupName.trim()]),
    );
    const current = groups.map((group) => {
      const groupId = canonicalJid(group.id) ?? group.id;
      return {
        groupId,
        groupName: group.name.trim() || persistedById.get(groupId) || groupId,
      };
    });
    const groupIds = current.map((group) => group.groupId);
    await this.db.$transaction(async (tx) => {
      // A slot can only expose one live account at a time. Quarantine rows
      // from a previous account before replacing the current snapshot; keep
      // them as history instead of deleting them.
      await tx.instanceMonitoredGroup.updateMany({
        where: {
          instanceId,
          OR: [
            { sourceAccountJid: null },
            { sourceAccountJid: { not: accountIdentityJid } },
            ...(groupIds.length > 0
              ? [{ sourceAccountJid: accountIdentityJid, groupId: { notIn: groupIds } }]
              : [{ sourceAccountJid: accountIdentityJid }]),
          ],
        },
        data: { sourceAccountJid: null },
      });
      for (const group of current) {
        await tx.instanceMonitoredGroup.upsert({
          where: { instanceId_groupId: { instanceId, groupId: group.groupId } },
          create: {
            instanceId,
            groupId: group.groupId,
            groupName: group.groupName,
            sourceAccountJid: accountIdentityJid,
          },
          update: {
            groupName: group.groupName,
            sourceAccountJid: accountIdentityJid,
          },
        });
      }
    });
  }

  public async listGroupParticipants(
    instanceId: string,
    groupId: string,
    options: { take?: number | undefined; skip?: number | undefined } = {},
  ): Promise<{ participants: readonly GroupParticipant[]; total: number }> {
    const managed = this.requireReadySession(instanceId);
    const metadata = await managed.socket.groupMetadata(groupId);
    managed.groupNames.set(canonicalJid(groupId), metadata.subject || groupId);
    for (const participant of metadata.participants)
      this.rememberContact(
        managed,
        participant,
        `Grupo: ${metadata.subject || groupId}`,
      );
    const ownId = managed.scope?.accountJid ?? "";
    const visibleParticipants = metadata.participants.filter((participant) => canonicalJid(participant.id) !== ownId);
    const identities = await this.identities.resolveMany(instanceId, visibleParticipants.map((participant) => {
      const participantFields = participant as typeof participant & { pushName?: string; notify?: string; verifiedName?: string; businessName?: string };
      return {
      jid: participant.id,
      phone: jidPhone(participant.phoneNumber) ?? jidPhone(participant.id),
      accountIdentityJid: ownId,
      name: participant.name,
      pushName: participantFields.pushName,
      notify: participantFields.notify,
      verifiedName: participantFields.verifiedName,
      businessName: participantFields.businessName,
      source: `Grupo: ${metadata.subject || groupId}`,
      localAccountNames: managed.socket.user?.name ? [managed.socket.user.name] : [],
      };
    }));
    const participants = visibleParticipants
      .map((participant, index) => {
        const cached = this.lookupContact(managed, participant.id);
        const phone =
          jidPhone(participant.phoneNumber) ??
          jidPhone(participant.id) ??
          cached?.phone ??
          null;
        return {
          id: canonicalJid(participant.id),
          name: identities[index]?.displayName === identities[index]?.formattedPhone
            ? null
            : identities[index]?.displayName ?? null,
          phone: identities[index]?.phone ?? phone,
          validPhone: phone !== null,
          source: cached?.source ?? `Grupo: ${metadata.subject || groupId}`,
        };
      })
      .sort((left, right) =>
        (left.name ?? left.phone ?? left.id).localeCompare(
          right.name ?? right.phone ?? right.id,
          "pt-BR",
        ),
      );
    const skip = Math.max(options.skip ?? 0, 0);
    const take = Math.min(Math.max(options.take ?? 100, 1), 500);
    return {
      participants: participants.slice(skip, skip + take),
      total: participants.length,
    };
  }

  /** Returns only contacts/chats Baileys has actually exposed to this live session. */
  public async listAvailableContacts(
    instanceId: string,
    options: { take?: number | undefined; skip?: number | undefined; synchronize?: boolean } = {},
  ): Promise<{ contacts: readonly AvailableContact[]; total: number }> {
    const managed = this.requireReadySession(instanceId);
    const ownId = managed.scope?.accountJid ?? "";
    const generation = managed.generation;
    const isCurrent = () => this.isCurrentSession(instanceId, managed, generation, ownId);
    const assertCurrent = () => {
      if (!isCurrent()) throw new SessionUnavailableError(instanceId);
    };
    const unique = new Map<string, KnownContact>();
    const persisted = await this.db.whatsAppContact.findMany({
      where: {
        instanceId,
        enabled: true,
        sourceAccountJid: ownId || "__NO_CURRENT_ACCOUNT__",
      },
      orderBy: { lastSeenAt: "desc" },
      select: { jid: true, displayName: true, phoneE164: true, source: true, metadata: true },
    });
    assertCurrent();
    const scopedIdentities = await this.db.accountContactIdentity.findMany({
      where: { instanceId, accountIdentityJid: ownId || "__NO_CURRENT_ACCOUNT__" },
      orderBy: { updatedAt: "desc" },
      select: { canonicalJid: true, phoneE164: true, displayName: true, nameSource: true },
      take: 100_000,
    });
    assertCurrent();
    const detectedSources = new Set([
      "WHATSAPP_HISTORY",
      "WHATSAPP_CONTACT",
      "PRIVATE_CHAT",
    ]);
    const rawContacts = new Map<string, KnownContact>();
    const addContact = (contact: KnownContact): void => {
      const phone = contact.phone;
      const key = phone ? `phone:${phone}` : `jid:${canonicalJid(contact.id)}`;
      const previous = rawContacts.get(key);
      if (!previous) {
        rawContacts.set(key, contact);
        return;
      }
      rawContacts.set(key, {
        ...previous,
        ...contact,
        name: usablePersistedName(contact.name, phone) ?? usablePersistedName(previous.name, phone),
        pushName: contact.pushName ?? previous.pushName ?? null,
        notify: contact.notify ?? previous.notify ?? null,
        verifiedName: contact.verifiedName ?? previous.verifiedName ?? null,
        businessName: contact.businessName ?? previous.businessName ?? null,
        pnJid: contact.pnJid ?? previous.pnJid ?? null,
        lid: contact.lid ?? previous.lid ?? null,
        phone: contact.phone ?? previous.phone ?? null,
      });
    };
    for (const contact of persisted) {
      const metadata = typeof contact.metadata === "object" && contact.metadata !== null
        ? contact.metadata as Record<string, unknown>
        : {};
      const metadataString = (key: string): string | null => typeof metadata[key] === "string" && String(metadata[key]).trim()
        ? canonicalJid(String(metadata[key]))
        : null;
      if (detectedSources.has(contact.source) && isPrivateUserJid(contact.jid))
        addContact({
          id: canonicalJid(contact.jid),
          name: contact.displayName,
          pushName: typeof metadata.pushName === "string" ? metadata.pushName : null,
          notify: typeof metadata.notify === "string" ? metadata.notify : null,
          verifiedName: typeof metadata.verifiedName === "string" ? metadata.verifiedName : null,
          businessName: typeof metadata.businessName === "string" ? metadata.businessName : null,
          pnJid: metadataString("pnJid"),
          lid: metadataString("lid") ?? (canonicalJid(contact.jid)?.endsWith("@lid") ? canonicalJid(contact.jid) : null),
          phone: trustedStoredPhone(contact.jid, contact.metadata) ?? contact.phoneE164,
          source: contact.source,
        });
    }
    for (const identity of scopedIdentities) {
      if (!isPrivateUserJid(identity.canonicalJid) || canonicalJid(identity.canonicalJid) === ownId) continue;
      addContact({
        id: canonicalJid(identity.canonicalJid),
        name: usablePersistedName(identity.displayName, identity.phoneE164),
        phone: identity.phoneE164 ?? jidPhone(identity.canonicalJid),
        source: identity.nameSource ?? "WHATSAPP_CONTACT",
      });
    }
    // Baileys v7 rc14 does not expose makeInMemoryStore. Its history/chats
    // events are the provider snapshot available after a restart; preserve
    // those private JIDs in the same account-scoped directory instead of
    // falling back to RecipientList or silently returning zero contacts.
    const conversationSnapshot = await this.db.conversation.findMany({
      where: { instanceId, accountIdentityJid: ownId || "__NO_CURRENT_ACCOUNT__" },
      select: { contactJid: true },
      take: 100_000,
    });
    assertCurrent();
    for (const conversation of conversationSnapshot) {
      if (!isPrivateUserJid(conversation.contactJid) || canonicalJid(conversation.contactJid) === ownId) continue;
      addContact({
        id: canonicalJid(conversation.contactJid),
        name: null,
        phone: jidPhone(conversation.contactJid),
        source: "PRIVATE_CHAT",
      });
    }
    const removedJids = new Set((await this.db.whatsAppContact.findMany({
      where: { instanceId, enabled: false, sourceAccountJid: ownId || "__NO_CURRENT_ACCOUNT__" },
      select: { jid: true },
    })).map((contact) => canonicalJid(contact.jid)));
    assertCurrent();
    for (const contact of managed.knownContacts.values()) {
      if (!contact.source.startsWith("Grupo:") && isPrivateUserJid(contact.id) && !removedJids.has(canonicalJid(contact.id)))
        addContact(contact);
    }
    const raw = [...rawContacts.values()];
    const identities = await this.identities.resolveMany(instanceId, raw.map((contact) => ({
      jid: contact.id,
      phone: contact.phone,
      accountIdentityJid: ownId,
      name: contact.name,
      pushName: contact.pushName,
      notify: contact.notify,
      verifiedName: contact.verifiedName,
      businessName: contact.businessName,
      source: contact.source,
      localAccountNames: managed.socket.user?.name ? [managed.socket.user.name] : [],
    })));
    assertCurrent();
    raw.forEach((contact, index) => {
      const identity = identities[index]!;
      const key = contact.phone ? `phone:${contact.phone}` : `jid:${canonicalJid(contact.id)}`;
      unique.set(key, {
        ...contact,
        name: identity.displayName === identity.formattedPhone ? null : identity.displayName,
        phone: identity.phone ?? contact.phone,
      });
    });
    // A LID row may acquire its trusted phone only during identity
    // resolution, after the first provider-keyed merge above.  Reconcile that
    // final value in memory as well so PN/LID never leave two visible rows for
    // one account-scoped contact.
    const canonicalUnique = new Map<string, KnownContact>();
    for (const contact of unique.values()) {
      const key = contact.phone ? `phone:${contact.phone}` : `jid:${canonicalJid(contact.id)}`;
      const previous = canonicalUnique.get(key);
      if (!previous) {
        canonicalUnique.set(key, contact);
        continue;
      }
      canonicalUnique.set(key, {
        ...previous,
        ...contact,
        name: usablePersistedName(contact.name, contact.phone) ?? usablePersistedName(previous.name, contact.phone),
        pushName: contact.pushName ?? previous.pushName ?? null,
        notify: contact.notify ?? previous.notify ?? null,
        verifiedName: contact.verifiedName ?? previous.verifiedName ?? null,
        businessName: contact.businessName ?? previous.businessName ?? null,
        pnJid: contact.pnJid ?? previous.pnJid ?? null,
        lid: contact.lid ?? previous.lid ?? null,
        phone: contact.phone ?? previous.phone ?? null,
      });
    }
    const contacts = [...canonicalUnique.values()]
      .filter((contact) => canonicalJid(contact.id) !== ownId && contact.phone !== jidPhone(ownId))
      .map((contact) => ({ ...contact, validPhone: contact.phone !== null }))
      .sort((left, right) =>
        (left.name ?? left.phone ?? left.id).localeCompare(
          right.name ?? right.phone ?? right.id,
          "pt-BR",
        ),
      );
    // Central reads must not synchronously rewrite thousands of memberships.
    // Explicit synchronization and the session's startup reconciliation retain
    // the existing durable projection and consent rules.
    if (options.synchronize !== false)
      await this.syncCurrentRecipientList(instanceId, managed, generation, ownId, contacts);
    assertCurrent();
    const skip = Math.max(options.skip ?? 0, 0);
    // The directory is a complete live snapshot. Keep an explicit caller
    // page size when one is supplied, but never impose a provider-side 500
    // row ceiling that silently hides contacts from the current account.
    const take = Math.max(options.take ?? contacts.length, 1);
    return {
      contacts: contacts.slice(skip, skip + take),
      total: contacts.length,
    };
  }

  /**
   * Projects the current Baileys contact catalog into the slot-owned list.
   * Auto-synced memberships are the only rows this routine is allowed to
   * remove; manual/VCF/CSV memberships remain untouched.
   */
  private async syncCurrentRecipientList(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentity: string,
    contacts: readonly AvailableContact[],
  ): Promise<void> {
    const isCurrent = () => this.isCurrentSession(instanceId, managed, generation, accountIdentity);
    if (!isCurrent()) return;
    const list = await this.db.recipientList.findUnique({
      where: { instanceId },
      select: { id: true },
    });
    if (!isCurrent() || !list) return;
    const validContacts = contacts.filter(
      (contact) => contact.validPhone && contact.phone,
    );
    const contactIds: string[] = [];
    for (const available of validContacts) {
      if (!isCurrent()) return;
      const phoneE164 = available.phone as string;
      const existingByPhone = await this.db.contact.findUnique({
        where: { phoneE164 },
        select: { id: true, externalRef: true },
      });
      if (!isCurrent()) return;
      const refOwner = available.id
        ? await this.db.contact.findUnique({ where: { externalRef: available.id }, select: { id: true, phoneE164: true } })
        : null;
      if (!isCurrent()) return;
      const existingContact = existingByPhone ?? (refOwner?.phoneE164 === phoneE164 ? refOwner : null);
      const contact = existingContact
        ? await this.db.contact.update({
            where: { id: existingContact.id },
            data: {
              ...(isPhoneJid(available.id) && (!refOwner || refOwner.id === existingContact.id) ? { externalRef: available.id } : {}),
            },
            select: { id: true },
          })
        : await this.db.contact.create({
            data: {
              phoneE164,
              // Provider names belong to AccountContactIdentity/WhatsAppContact;
              // Contact.firstName is global by phone and cannot safely store them.
              firstName: null,
               ...(isPhoneJid(available.id) && !refOwner ? { externalRef: available.id } : {}),
              metadata: { source: "WHATSAPP_SYNC" },
              consentStatus: "PENDING",
              preferredInstanceId: instanceId,
            },
            select: { id: true },
          });
      if (!isCurrent()) return;
      contactIds.push(contact.id);
      const existingMembership = await this.db.recipientListMember.findUnique({
        where: { listId_contactId: { listId: list.id, contactId: contact.id } },
        select: { source: true, sourceAccountJid: true },
      });
      if (!isCurrent()) return;
      if (!existingMembership) {
        await this.db.recipientListMember.create({
          data: {
            listId: list.id,
            contactId: contact.id,
            source: "WHATSAPP_SYNC",
            sourceAccountJid: accountIdentity,
          },
        });
        if (!isCurrent()) return;
      } else {
        const isAutomaticSource = ["WHATSAPP", "WHATSAPP_SYNC"].includes(existingMembership.source);
        await this.db.recipientListMember.update({
          where: { listId_contactId: { listId: list.id, contactId: contact.id } },
          // Preserve the original provenance for manual/imported rows while
          // associating every contact visible in this live snapshot with the
          // currently connected account.
          data: {
            ...(isAutomaticSource ? { source: "WHATSAPP_SYNC" } : {}),
            sourceAccountJid: accountIdentity,
          },
        });
        if (!isCurrent()) return;
      }
    }
    if (!isCurrent()) return;
    // Keep stale automatic rows for audit; losing them makes ownership
    // diagnosis impossible. Null ownership is the quarantine state.
    await this.db.recipientListMember.updateMany({
      where: {
        listId: list.id,
        source: "WHATSAPP_SYNC",
        OR: [
          { sourceAccountJid: null },
          { sourceAccountJid: { not: accountIdentity } },
          ...(contactIds.length > 0 ? [{ contactId: { notIn: contactIds } }] : [{}]),
        ],
      },
      data: { sourceAccountJid: null, campaignStatus: "CANDIDATE" },
    });
    // Manual/imported memberships remain in the list for audit and future
    // reuse, but a contact that disappeared from this live snapshot must no
    // longer look owned by the current WhatsApp account.
    await this.db.recipientListMember.updateMany({
      where: {
        listId: list.id,
        source: { notIn: ["WHATSAPP", "WHATSAPP_SYNC"] },
        sourceAccountJid: accountIdentity,
        ...(contactIds.length > 0 ? { contactId: { notIn: contactIds } } : {}),
      },
      data: { sourceAccountJid: null, campaignStatus: "CANDIDATE" },
    });
  }

  /** Lazy, cached profile photo lookup. Missing/private photos are normal and return null. */
  public async profilePictureUrl(
    instanceId: string,
    jidOrPhone: string,
  ): Promise<string | null> {
    const managed = this.requireReadySession(instanceId);
    const normalized = jidOrPhone.includes("@")
      ? canonicalJid(jidOrPhone)
      : `${normalizeE164(jidOrPhone)}@s.whatsapp.net`;
    const cached = managed.profilePictureCache.get(normalized);
    if (cached && cached.expiresAt > Date.now()) return cached.url;
    try {
      const url = await managed.socket
        .profilePictureUrl(normalized, "image")
        .catch(() => null);
      managed.profilePictureCache.set(normalized, {
        url: url ?? null,
        expiresAt: Date.now() + 6 * 60 * 60 * 1_000,
      });
      return url ?? null;
    } catch (error) {
      this.logger.debug(
        { error, instanceId, jid: normalized },
        "foto de perfil indisponível",
      );
      managed.profilePictureCache.set(normalized, {
        url: null,
        expiresAt: Date.now() + 10 * 60 * 1_000,
      });
      return null;
    }
  }

  public async sendGroupMessage(
    instanceId: string,
    groupId: string,
    text: string,
    media?: GroupMedia,
    quoted?: WAMessage,
  ): Promise<SocketMessageResult> {
    await this.assertOwner(instanceId);
    const managed = this.sessions.get(instanceId);
    if (!managed || managed.isStopping || !managed.isReady)
      throw new SessionUnavailableError(instanceId);

    const startedAt = Date.now();
    const send = (content: AnyMessageContent) => managed.socket.sendMessage(groupId, content, quoted ? { quoted } : {});
    const sendMedia = async () => {
      if (!media) return send({ text });
      if (media.mediaKind === "STICKER") return send({ sticker: media.data });
      if (media.mimeType.startsWith("image/")) {
        return send({
          image: media.data,
          mimetype: media.mimeType as `image/${string}`,
          ...(text ? { caption: text } : {}),
        });
      }
      if (media.mimeType.startsWith("video/")) {
        return send({
          video: media.data,
          mimetype: media.mimeType as `video/${string}`,
          ...(text ? { caption: text } : {}),
        });
      }
      if (!media.mimeType.startsWith("audio/")) {
        return send({
          document: media.data,
          mimetype: media.mimeType,
          fileName: media.fileName ?? "documento",
          ...(text ? { caption: text } : {}),
        });
      }
      const voice = media.audioMode === "PTT" ? await voiceDetails(media.data) : undefined;
      return send({
        audio: media.data,
        mimetype: media.mimeType,
        ...(media.audioMode === "PTT" ? { ptt: true } : {}),
        ...(voice ?? {}),
      });
    };
    // Baileys does not support captions on audio. Preserve the composed text
    // as its own message, then transport the audio as the second message.
    const message = media?.mimeType.startsWith("audio/") && text.trim()
      ? (await managed.socket.sendMessage(groupId, { text }), await sendMedia())
      : await sendMedia();
    const messageId = message?.key.id;
    if (!messageId)
      throw new Error(
        "Baileys não retornou um identificador de publicação em grupo.",
      );
    return { messageId, latencyMs: Date.now() - startedAt };
  }

  public async sendReaction(instanceId: string, key: WAMessageKey, emoji: string): Promise<SocketMessageResult> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    if (!key.remoteJid || !key.id) throw new Error("Mensagem de referência inválida.");
    const start = Date.now();
    const result = await managed.socket.sendMessage(key.remoteJid, { react: { key, text: emoji } });
    if (!result?.key.id) throw new Error("O provedor não confirmou a submissão da reação.");
    return { messageId: result.key.id, latencyMs: Date.now() - start };
  }

  public async deleteMessage(instanceId: string, key: WAMessageKey): Promise<SocketMessageResult> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    if (!key.remoteJid || !key.id || key.fromMe !== true) throw new Error("Mensagem inválida para apagar para todos.");
    const start = Date.now();
    const result = await managed.socket.sendMessage(key.remoteJid, { delete: key });
    if (!result?.key.id) throw new Error("O provedor não confirmou a exclusão da mensagem.");
    return { messageId: result.key.id, latencyMs: Date.now() - start };
  }

  /**
   * WhatsApp "Editar mensagem": a MESSAGE_EDIT protocol message (like a
   * reaction or "apagar para todos"), not an app-state patch.
   */
  public async editMessage(instanceId: string, key: WAMessageKey, text: string): Promise<SocketMessageResult> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    if (!key.remoteJid || !key.id || key.fromMe !== true) throw new Error("Somente mensagens enviadas pela conta podem ser editadas.");
    const start = Date.now();
    const result = await managed.socket.sendMessage(key.remoteJid, { text, edit: key });
    if (!result?.key.id) throw new Error("O provedor não confirmou a edição da mensagem.");
    return { messageId: result.key.id, latencyMs: Date.now() - start };
  }

  /** Read-only: rebuilds an app-state collection from the server and checks every MAC. */
  public async verifyPhoneContactState(instanceId: string, collection: AppStateCollection = "critical_unblock_low", sampleAction = "contact"): Promise<VerificationReport> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    return (await rebuildVerifiedState(managed.socket, collection, { sampleAction })).report;
  }

  /** One verified app-state write at a time per instance (verified-app-state.ts). */
  private serializeAppStateWrite<T>(instanceId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.appStateWrites.get(instanceId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    this.appStateWrites.set(instanceId, run.catch(() => undefined));
    return run;
  }

  /**
   * Saves a name in the phone's address book (see verified-app-state.ts:
   * nothing is sent unless the state was verified against the server first).
   * One write at a time per instance.
   */
  public async writePhoneContact(instanceId: string, input: { pnJid: string; lidJid?: string | null; name: string }): Promise<VerificationReport> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    const name = input.name.replace(/[\r\n]+/g, " ").trim().slice(0, 100);
    // The address book is keyed by the number WhatsApp registered (Brazilian
    // mobiles may be with or without the 9th digit).
    const variants = brazilPhoneVariants(input.pnJid.split("@")[0]).map((digits) => `${digits}@s.whatsapp.net`);
    const registered = variants.length
      ? await managed.socket.onWhatsApp(...variants).then((rows) => rows?.find((row) => row.exists)?.jid ?? null).catch(() => null)
      : null;
    const pnJid = canonicalJid(registered ?? input.pnJid);
    if (!name || !pnJid.endsWith("@s.whatsapp.net")) throw new Error("Contato inválido para a agenda.");
    if (!registered) throw new Error("Este número não tem WhatsApp; nada foi gravado na agenda.");
    const lidJid = input.lidJid
      ? canonicalJid(input.lidJid)
      : await managed.socket.signalRepository.lidMapping.getLIDForPN(pnJid).then((lid) => (lid ? canonicalJid(lid) : null)).catch(() => null);
    const report = await this.serializeAppStateWrite(instanceId, () => writeVerifiedContact(managed.socket, { pnJid, lidJid, name }));
    this.logger.info({ instanceId, pnJid, version: report.version }, "contato gravado na agenda do celular (estado verificado)");
    return report;
  }

  /**
   * Removes a contact from the phone's address book (verified-app-state.ts:
   * nothing is sent unless the record is in the state checked with the server).
   */
  public async removePhoneContact(instanceId: string, input: { pnJid: string; dryRun?: boolean }): Promise<{ removed: string | null; found: string | null }> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    const digits = input.pnJid.split("@")[0] ?? "";
    const variants = brazilPhoneVariants(digits).map((value) => `${value}@s.whatsapp.net`);
    const registered = variants.length
      ? await managed.socket.onWhatsApp(...variants).then((rows) => rows?.find((row) => row.exists)?.jid ?? null).catch(() => null)
      : null;
    const candidates = [...new Set([...(registered ? [canonicalJid(registered)] : []), ...variants.map(canonicalJid)])];
    const { report, removed, found } = await this.serializeAppStateWrite(instanceId, () => removeVerifiedContact(managed.socket, candidates, input.dryRun ? { dryRun: true } : {}));
    this.logger.info({ instanceId, found, removed, version: report.version }, removed ? "contato removido da agenda do celular (estado verificado)" : "exclusão de contato: nada enviado à agenda do celular");
    return { removed, found };
  }

  /** The poll's secret is kept: without it the vote can't be read later. */
  public async sendConsentPoll(instanceId: string, input: { jid: string; contactId: string; campaignId: string }): Promise<void> {
    const managed = this.requireReadySession(instanceId);
    const sent = await managed.socket.sendMessage(input.jid, { poll: { name: CONSENT_POLL_QUESTION, values: [CONSENT_POLL_YES, CONSENT_POLL_NO], selectableCount: 1 } });
    const providerMessageId = sent?.key.id;
    const secret = sent?.message?.messageContextInfo?.messageSecret;
    if (!providerMessageId || !secret) throw new Error("O provedor não confirmou a enquete.");
    await this.db.consentPoll.create({ data: { instanceId, campaignId: input.campaignId, contactId: input.contactId, providerMessageId, messageSecret: Buffer.from(secret).toString("base64") } });
  }

  /** A tap on the poll: "não" stops the campaigns for this contact, in every chip. */
  private async applyConsentVote(instanceId: string, managed: ManagedSession, incoming: IncomingMessage): Promise<void> {
    const update = incoming.message?.pollUpdateMessage;
    const pollId = update?.pollCreationMessageKey?.id;
    const vote = update?.vote;
    if (!pollId || !vote?.encPayload || !vote.encIv) return;
    const poll = await this.db.consentPoll.findUnique({ where: { instanceId_providerMessageId: { instanceId, providerMessageId: pollId } } });
    if (!poll) return;
    const key = incoming.key as typeof incoming.key & { remoteJidAlt?: string | null; participantAlt?: string | null };
    const user = managed.socket.user;
    const known = (values: ReadonlyArray<string | null | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)).map(canonicalJid))];
    // The vote is sealed with the JIDs each side used, phone number or LID.
    for (const pollCreatorJid of known([user?.id, user?.lid])) {
      for (const voterJid of known([key.remoteJid, key.remoteJidAlt, key.participant, key.participantAlt])) {
        let selected: Uint8Array[];
        try {
          selected = decryptPollVote({ encPayload: vote.encPayload, encIv: vote.encIv }, { pollCreatorJid, pollMsgId: pollId, pollEncKey: Buffer.from(poll.messageSecret, "base64"), voterJid }).selectedOptions ?? [];
        } catch {
          continue;
        }
        const answer = consentAnswerFromVote(selected);
        if (!answer) return;
        const now = new Date();
        await this.db.consentPoll.update({ where: { id: poll.id }, data: { answer, answeredAt: now } });
        await this.db.contact.update({
          where: { id: poll.contactId },
          data: answer === "NO" ? { consentStatus: "OPTED_OUT", optedOutAt: now } : { consentStatus: "OPTED_IN", optedInAt: now, optedOutAt: null },
        });
        await this.audit.record({ event: "contact.consent_poll_answered", instanceId, payload: { contactId: poll.contactId, answer } });
        return;
      }
    }
    this.logger.warn({ instanceId, pollId }, "voto da enquete não pôde ser lido");
  }

  public forgetContact(instanceId: string, jids: readonly string[]): void {
    const managed = this.sessions.get(instanceId);
    if (!managed) return;
    const gone = new Set(jids.map(canonicalJid));
    for (const [key, contact] of managed.knownContacts) if (gone.has(canonicalJid(contact.id))) managed.knownContacts.delete(key);
  }

  /**
   * WhatsApp restricted this account: the multi send skips the chip (other
   * chips go on). `until` null = until someone releases it; a dated hold never
   * replaces one that needs a person.
   */
  private async holdMultiSend(instanceId: string, reason: string, until: Date | null): Promise<void> {
    const held = await this.db.instance.updateMany({
      where: { id: instanceId, ...(until ? { OR: [{ multiSendHoldReason: null }, { multiSendHoldUntil: { not: null } }] } : {}) },
      data: { multiSendHoldReason: reason, multiSendHoldUntil: until, multiSendHeldAt: new Date() },
    });
    if (held.count === 0) return;
    await this.audit.record({ event: "instance.multi_send_held", level: "WARN", instanceId, payload: { reason, until: until?.toISOString() ?? null } });
  }

  /** An edit made on the phone, by the contact or from this platform. */
  private async applyProviderEdit(instanceId: string, accountIdentityJid: string, providerMessageId: string, text: string): Promise<void> {
    const markEdited = (value: Prisma.JsonValue | null) => ({
      ...(value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}),
      edited: true,
    }) as Prisma.InputJsonValue;
    const privateRows = await this.db.inboundMessage.findMany({
      where: { instanceId, providerMessageId, status: { not: "DELETED" }, conversation: { accountIdentityJid } },
      select: { id: true, messageType: true, mediaMetadata: true },
    });
    for (const row of privateRows) {
      const isText = row.messageType === "TEXT" || row.messageType === "EXTENDED_TEXT";
      await this.db.inboundMessage.update({
        where: { id: row.id },
        data: { ...(isText ? { text } : { caption: text }), mediaMetadata: markEdited(row.mediaMetadata) },
      });
    }
    const groupRows = await this.db.promotionSourceMessage.findMany({
      where: { instanceId, providerMessageId, accountIdentityJid },
      select: { id: true, messageType: true, mediaMetadata: true },
    });
    for (const row of groupRows) {
      const isText = row.messageType === "TEXT" || row.messageType === "EXTENDED_TEXT";
      await this.db.promotionSourceMessage.update({
        where: { id: row.id },
        data: {
          ...(isText ? { textContent: text } : { caption: text }),
          preview: text.replace(/\s+/g, " ").trim().slice(0, 500),
          mediaMetadata: markEdited(row.mediaMetadata),
        },
      });
    }
    if (privateRows.length + groupRows.length > 0) {
      this.logger.info({ instanceId, providerMessageId, rows: privateRows.length + groupRows.length }, "WHATSAPP_MESSAGE_EDIT_APPLIED");
      this.inboxEventHandler?.({ instanceId, kind: "messages" });
    }
  }

  /** Keeps credentials by design; this only closes the live local socket. */
  public async disconnect(instanceId: string): Promise<void> {
    await this.stop(instanceId);
    await this.db.instance.update({
      where: { id: instanceId },
      data: {
        status: "STOPPED",
        connectionQr: null,
        qrUpdatedAt: null,
        lastActivityAt: new Date(),
      },
    });
  }

  /** This is intentionally separate from disconnect and is only called after explicit UI confirmation. */
  public async removeAccount(instanceId: string): Promise<void> {
    await this.stop(instanceId);
    await this.db.$transaction([
      this.db.sessionAuthKey.deleteMany({ where: { instanceId } }),
      this.db.sessionAuthState.deleteMany({ where: { instanceId } }),
      this.db.instance.update({
        where: { id: instanceId },
        data: {
          enabled: false,
          status: "PROVISIONING",
          phoneNumber: null,
          accountName: null,
          connectionQr: null,
          qrUpdatedAt: null,
          sourceGroupId: null,
          sourceGroupName: null,
          lastConnectionError: null,
          lastActivityAt: new Date(),
        },
      }),
    ]);
  }

  /**
   * Baileys cannot recover a session after WhatsApp invalidates its credentials.
   * The next explicit connection request starts a clean authentication flow while
   * keeping the slot enabled, so operators do not need to remove the account by hand.
   */
  private async resetExpiredSession(instanceId: string): Promise<void> {
    await this.stop(instanceId);
    await this.db.$transaction([
      this.db.sessionAuthKey.deleteMany({ where: { instanceId } }),
      this.db.sessionAuthState.deleteMany({ where: { instanceId } }),
      this.db.instance.update({
        where: { id: instanceId },
        data: {
          status: "PROVISIONING",
          phoneNumber: null,
          accountName: null,
          connectionQr: null,
          qrUpdatedAt: null,
          sourceGroupId: null,
          sourceGroupName: null,
          lastConnectionError: null,
          lastActivityAt: new Date(),
        },
      }),
    ]);
    await this.audit.record({
      event: "instance.expired_session_reset",
      level: "WARN",
      instanceId,
      payload: { reason: "baileys_credentials_invalidated" },
    });
  }

  private async connect(
    instanceId: string,
    requirePhone: boolean,
  ): Promise<boolean> {
    if (this.sessions.has(instanceId)) return true;

    const instance = await this.db.instance.findUnique({
      where: { id: instanceId },
      select: {
        id: true,
        name: true,
        status: true,
        enabled: true,
        phoneNumber: true,
        lastConnectedAt: true,
      },
    });
    if (
      !instance ||
      !instance.enabled ||
      (requirePhone && !instance.phoneNumber) ||
      instance.status === "STOPPED" ||
      instance.status === "LOGGED_OUT"
    )
      return false;

    const acquired = await this.leases.tryAcquire(
      instanceId,
      this.workerId,
      this.leaseTtlMs,
    );
    if (!acquired) return false;

    try {
      await this.db.instance.update({
        where: { id: instanceId },
        data: { status: "CONNECTING", lastActivityAt: new Date() },
      });
      const auth = await this.authStates.load(instanceId);
      const { version } = await fetchLatestBaileysVersion();
      const baileysLogger = this.logger.child({
        instanceId,
        service: "baileys",
      }) as unknown as NonNullable<
        Parameters<typeof makeCacheableSignalKeyStore>[1]
      >;
      const socket = makeWASocket({
        version,
        auth: {
          ...auth.state,
          keys: makeCacheableSignalKeyStore(auth.state.keys, baileysLogger),
        },
        browser: Browsers.ubuntu("Nexo Orchestrator"),
        logger: baileysLogger,
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        // WhatsApp only sends the full archive while pairing a new QR Code
        // (reconnects never re-download it). Accept it so a newly linked
        // account brings its whole chat history; replay never raises alerts.
        syncFullHistory: true,
        generateHighQualityLinkPreview: true,
      });
      const managed: ManagedSession = {
        socket,
        generation: ++this.nextSessionGeneration,
        scope: null,
        accountIdentityJid: null,
        eventDisposers: [],
        pendingContactWrites: new Map(),
        contactFlushTimer: null,
        contactFlushInFlight: false,
        reconciliationTimer: null,
        historyReconciliationTimer: null,
        syncStatus: "SYNCING",
        syncRevision: 0,
        lastReconciledAt: null,
        isStopping: false,
        isReady: false,
        liveAlertsEnabled: false,
        sessionOpenedAt: null,
        offlineCatchupSince: instance.lastConnectedAt,
        baselineEstablishedAt: null,
        historyMessageCount: 0,
        liveMessageCount: 0,
        knownContacts: new Map(),
        groupNames: new Map(),
        groupCatalog: null,
        profilePictureCache: new Map(),
        privateRecipientCache: new Map(),
        restrictionAcks: [],
        renewTimer: setInterval(() => {
          void this.renewLease(instanceId);
        }, this.leaseRenewMs),
      };

      this.sessions.set(instanceId, managed);
      const sessionGeneration = managed.generation;
      const listen = <T extends keyof BaileysEventMap>(
        event: T,
        handler: (payload: BaileysEventMap[T]) => void,
      ): void => {
        socket.ev.on(event, handler);
        managed.eventDisposers.push(() => socket.ev.off(event, handler));
      };
      const isCurrentManagedSession = (expectedAccountIdentity?: string) => {
        const socketIdentity = canonicalJid(managed.socket.user?.id ?? "");
        const currentIdentity = managed.accountIdentityJid ?? socketIdentity;
        return isSessionEventOwnedByCurrent({
          sessionIsCurrent: this.sessions.get(instanceId) === managed,
          eventGeneration: sessionGeneration,
          currentGeneration: managed.generation,
          eventAccountIdentity: expectedAccountIdentity ?? currentIdentity,
          currentAccountIdentity: currentIdentity,
          socketAccountIdentity: socketIdentity,
          isStopping: managed.isStopping,
        });
      };
      const currentSessionScope = (): SessionScope | null => {
        const scope = managed.scope;
        if (!scope || !isCurrentManagedSession(scope.accountJid)) return null;
        return scope;
      };
      const persistContactFromEvent = (
        contact: ProviderContactSnapshot,
        source: "WHATSAPP_HISTORY" | "WHATSAPP_CONTACT" | "PRIVATE_CHAT",
        accountIdentityJid: string,
      ): Promise<void> => {
        this.queuePrivateContact(instanceId, managed, contact, source, {
          generation: sessionGeneration,
          accountIdentityJid,
        });
        return Promise.resolve();
      };
      listen("creds.update", () => {
        if (!isCurrentManagedSession()) return;
        void auth.saveCreds().catch((error: unknown) => {
          this.logger.error(
            { error, instanceId },
            "falha ao persistir credenciais Baileys",
          );
        });
      });
      listen("connection.update", (update) => {
        // WhatsApp tells when the "can't reach new people" restriction ends.
        const timelock = update.reachoutTimeLock;
        if (timelock) {
          const applied = timelock.isActive
            ? this.holdMultiSend(instanceId, "REACHOUT_TIMELOCK", timelock.timeEnforcementEnds ?? new Date(Date.now() + 24 * 60 * 60_000))
            : this.db.instance.updateMany({ where: { id: instanceId, multiSendHoldReason: "REACHOUT_TIMELOCK" }, data: { multiSendHoldReason: null, multiSendHoldUntil: null, multiSendHeldAt: null } });
          void applied.catch((error: unknown) => this.logger.warn({ error, instanceId }, "falha ao registrar restrição do WhatsApp"));
        }
        void this.handleConnectionUpdate(instanceId, managed, update).catch(
          (error: unknown) => {
            if (this.sessions.get(instanceId) !== managed || managed.isStopping) return;
            this.logger.error(
              { error, instanceId },
              "falha ao tratar alteração de conexão",
            );
          },
        );
      });
      listen("contacts.upsert", (contacts) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        for (const contact of contacts) {
          this.rememberContact(managed, contact);
          this.invalidateContactPhoto(managed, contact.id, contact.imgUrl);
          void persistContactFromEvent(contact, "WHATSAPP_CONTACT", accountIdentityJid).catch((error: unknown) =>
            this.logger.warn(
              { error, instanceId },
              "falha ao persistir contato privado",
            ),
          );
        }
      });
      listen("contacts.update", (contacts) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        for (const contact of contacts) {
          this.rememberContact(managed, contact);
          this.invalidateContactPhoto(managed, contact.id, contact.imgUrl);
          void persistContactFromEvent(contact, "WHATSAPP_CONTACT", accountIdentityJid).catch((error: unknown) =>
            this.logger.warn(
              { error, instanceId },
              "falha ao atualizar contato privado",
            ),
          );
        }
      });
      listen("messaging-history.set", (payload) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        const history = payload as {
          contacts?: Array<{
            id?: string;
            lid?: string;
            phoneNumber?: string;
            name?: string;
            notify?: string;
            verifiedName?: string;
            businessName?: string;
          }>;
          chats?: Array<{
            id?: string;
            unreadCount?: number | null;
            conversationTimestamp?: number | null;
            lastMessageRecvTimestamp?: number | null;
          }>;
          /** Baileys supplies these when history contains LID-only contacts. */
          lidPnMappings?: Array<{ lid?: string | null; pn?: string | null }>;
          messages?: IncomingMessage[];
        };
        // A history contact can arrive as an opaque LID.  Persist the provider's
        // LID→phone mapping first so it is not discarded by the phone-only
        // campaign projection and so the same person is merged in the directory.
        for (const mapping of history.lidPnMappings ?? []) {
          const lid = typeof mapping.lid === "string" ? canonicalJid(mapping.lid) : "";
          const pn = typeof mapping.pn === "string" ? canonicalJid(mapping.pn) : "";
          if (!lid || !pn || !isPhoneJid(pn) || !lid.endsWith("@lid")) continue;
          const mappedContact = { id: pn, phoneNumber: pn, lid };
          this.rememberContact(managed, mappedContact);
          void persistContactFromEvent(mappedContact, "WHATSAPP_HISTORY", accountIdentityJid).catch((error: unknown) =>
            this.logger.warn({ error, instanceId }, "falha ao persistir mapeamento LID/telefone do histórico"),
          );
        }
        for (const contact of history.contacts ?? []) {
          this.rememberContact(managed, contact);
          void persistContactFromEvent(contact, "WHATSAPP_HISTORY", accountIdentityJid).catch((error: unknown) =>
            this.logger.warn(
              { error, instanceId },
              "falha ao persistir contato do histórico",
            ),
          );
        }
        for (const chat of history.chats ?? []) {
          if (chat.id && isPrivateUserJid(chat.id))
            void persistContactFromEvent({ id: chat.id }, "PRIVATE_CHAT", accountIdentityJid).catch((error: unknown) =>
              this.logger.warn(
                { error, instanceId },
                "falha ao persistir chat privado",
              ),
            );
        }
        const historyMessages = history.messages ?? [];
        // Like the live path, a received message carries the sender's profile
        // name (pushName). Keep it for unsaved contacts so the inbox shows the
        // same "~Name" WhatsApp shows instead of a bare number.
        const profileNames = new Map<string, ProviderContactSnapshot>();
        for (const incoming of historyMessages) {
          if (incoming.key.fromMe || !incoming.pushName?.trim() || isStatusBroadcast(incoming.key)) continue;
          const resolved = resolvePrivateMessage(incoming.key);
          if (!resolved) continue;
          profileNames.set(resolved.conversationJid, {
            id: resolved.conversationJid,
            ...(resolved.alternateJid?.endsWith("@lid") ? { lid: resolved.alternateJid } : {}),
            ...(resolved.phoneJid ? { phoneNumber: resolved.phoneJid } : {}),
            pushName: incoming.pushName.trim(),
          });
        }
        for (const contact of profileNames.values()) {
          this.rememberContact(managed, contact);
          void persistContactFromEvent(contact, "PRIVATE_CHAT", accountIdentityJid).catch((error: unknown) =>
            this.logger.warn({ error, instanceId }, "falha ao persistir nome de perfil do histórico"),
          );
        }
        const providerChats = (history.chats ?? [])
          .filter((chat) => chat.id && isPrivateUserJid(chat.id) && typeof chat.unreadCount === "number")
          .map((chat) => ({
            jid: canonicalJid(chat.id as string),
            unreadCount: Math.max(0, Math.floor(chat.unreadCount as number)),
            lastMessageAt:
              typeof (chat.lastMessageRecvTimestamp ?? chat.conversationTimestamp) === "number"
                ? new Date((chat.lastMessageRecvTimestamp ?? chat.conversationTimestamp as number) * 1_000)
                : null,
          }));
        const captureTasks: Promise<unknown>[] = [];
        if (historyMessages.length > 0) {
          this.logger.info(
            {
              instanceId,
              accountIdentity: accountIdentityJid,
              contacts: history.contacts?.length ?? 0,
              chats: history.chats?.length ?? 0,
              messages: historyMessages.length,
              isLatest: Boolean((payload as { isLatest?: boolean }).isLatest),
              progress: (payload as { progress?: number | null }).progress ?? null,
            },
            "BAILEYS_HISTORY_SYNC_RECEIVED",
          );
          captureTasks.push(
            this.capturePromotionMessages(instanceId, historyMessages, false, { generation: sessionGeneration, accountIdentityJid }),
            this.capturePrivateMessages(instanceId, historyMessages, false, { generation: sessionGeneration, accountIdentityJid }),
          );
        }
        void Promise.allSettled(captureTasks).then(async () => {
          await this.drainPrivateContactQueue(instanceId, managed);
          if (!isCurrentManagedSession(accountIdentityJid)) return;
          // Older pages / recovered media keys: let open chats refresh.
          if (historyMessages.length > 0) this.inboxEventHandler?.({ instanceId, kind: "messages" });
          if (managed.liveAlertsEnabled)
            await this.unreadReconciliationHandler?.(instanceId, "history-sync", providerChats);
          this.scheduleHistoryReconciliation(instanceId, managed, accountIdentityJid, 1_500);
        }).catch((error: unknown) =>
          this.logger.warn(
            { error, instanceId },
            "falha ao reconciliar não lidas após histórico",
          ),
        );
      });
      listen("messaging-history.status", (status) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        this.logger.info(
          {
            instanceId,
            accountIdentity: accountIdentityJid,
            syncType: status.syncType,
            status: status.status,
            explicit: status.explicit,
          },
          "BAILEYS_HISTORY_SYNC_STATUS",
        );
        const normalizedStatus = String(status.status).toLowerCase();
        if (normalizedStatus === "complete" || normalizedStatus === "paused")
          this.scheduleHistoryReconciliation(instanceId, managed, accountIdentityJid, 5_000);
      });
      listen("chats.upsert", (chats) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        const providerChats: ProviderChatUnreadState[] = [];
        for (const chat of chats) {
          const id =
            "id" in chat && typeof chat.id === "string" ? chat.id : null;
          if (id && isPrivateUserJid(id) && typeof chat.unreadCount === "number") {
            const timestamp = chat.lastMessageRecvTimestamp ?? chat.conversationTimestamp;
            providerChats.push({
              jid: canonicalJid(id),
              unreadCount: Math.max(0, Math.floor(chat.unreadCount)),
              lastMessageAt: typeof timestamp === "number" ? new Date(timestamp * 1_000) : null,
            });
          }
          if (id && isPrivateUserJid(id))
            void persistContactFromEvent({ id }, "PRIVATE_CHAT", accountIdentityJid).catch((error: unknown) =>
              this.logger.warn(
                { error, instanceId },
                "falha ao persistir chat conhecido",
              ),
            );
        }
        if (providerChats.length > 0 && managed.liveAlertsEnabled)
          void (this.unreadReconciliationHandler?.(instanceId, "chats-upsert", providerChats) ?? Promise.resolve()).catch((error: unknown) =>
            this.logger.warn({ error, instanceId }, "falha ao reconciliar não lidas após chats.upsert"),
          );
      });
      listen("chats.update", (chats) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        const providerChats: ProviderChatUnreadState[] = [];
        for (const chat of chats) {
          const id =
            "id" in chat && typeof chat.id === "string" ? chat.id : null;
          // unreadCount 0 is WhatsApp's explicit "chat read" (on the phone or
          // another device, also replayed after an offline period). A positive
          // value is only a +1 delta of a new message, never a read state.
          if (id && chat.unreadCount === 0 && (isPrivateUserJid(id) || id.endsWith("@g.us"))) {
            void this.applyProviderChatRead(instanceId, accountIdentityJid, canonicalJid(id)).catch((error: unknown) =>
              this.logger.warn({ error, instanceId }, "falha ao aplicar leitura feita no WhatsApp"),
            );
          }
          if (id && isPrivateUserJid(id) && typeof chat.unreadCount === "number") {
            const timestamp = chat.lastMessageRecvTimestamp ?? chat.conversationTimestamp;
            providerChats.push({
              jid: canonicalJid(id),
              unreadCount: Math.max(0, Math.floor(chat.unreadCount)),
              lastMessageAt: typeof timestamp === "number" ? new Date(timestamp * 1_000) : null,
            });
          }
          if (id && isPrivateUserJid(id))
            void persistContactFromEvent({ id }, "PRIVATE_CHAT", accountIdentityJid).catch((error: unknown) =>
              this.logger.warn(
                { error, instanceId },
                "falha ao atualizar chat conhecido",
              ),
            );
        }
        if (providerChats.length > 0 && managed.liveAlertsEnabled)
          void (this.unreadReconciliationHandler?.(instanceId, "chats-update", providerChats) ?? Promise.resolve()).catch((error: unknown) =>
            this.logger.warn({ error, instanceId }, "falha ao reconciliar não lidas após chats.update"),
          );
      });
      listen("chats.delete", (chatIds) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const owner = scope.accountJid;
        // "Apagar conversa" on the phone (or on another linked device): the
        // chat leaves the Central too. Groups keep their campaign history.
        const privateIds = chatIds.filter((id) => isPrivateUserJid(id)).map((id) => canonicalJid(id));
        this.logger.info({ instanceId, accountIdentity: owner, deletedChatCount: chatIds.length, privateChats: privateIds.length }, "BAILEYS_CHAT_DELETED");
        if (privateIds.length === 0) return;
        void deleteLocalPrivateConversation(this.db, instanceId, owner, privateIds)
          .then((removed) => {
            this.logger.info({ instanceId, accountIdentity: owner, removedConversations: removed }, "WHATSAPP_CHAT_DELETE_APPLIED");
            this.inboxEventHandler?.({ instanceId, kind: "messages" });
          })
          .catch((error: unknown) =>
            this.logger.warn({ error, instanceId, accountIdentity: owner }, "falha ao apagar conversa removida no WhatsApp"),
          );
      });
      listen("messages.delete", (event) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const owner = scope.accountJid;
        void this.applyProviderMessageDeletion(instanceId, managed, sessionGeneration, owner, event).catch((error: unknown) =>
          this.logger.warn({ error, instanceId, accountIdentity: owner }, "falha ao aplicar remoção de mensagem Baileys"),
        );
      });
      listen("messages.reaction", (events) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const owner = scope.accountJid;
        void this.applyProviderReactions(instanceId, managed, sessionGeneration, owner, events).catch((error: unknown) =>
          this.logger.warn({ error, instanceId, accountIdentity: owner }, "falha ao aplicar reações Baileys"),
        );
      });
      listen("groups.upsert", (groups) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const owner = scope.accountJid;
        void this.applyGroupMetadataBatch(instanceId, managed, sessionGeneration, owner, groups, true).catch((error: unknown) =>
          this.logger.warn({ error, instanceId, accountIdentity: owner }, "falha ao aplicar grupos Baileys"),
        );
      });
      listen("groups.update", (groups) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const owner = scope.accountJid;
        void this.applyGroupMetadataBatch(instanceId, managed, sessionGeneration, owner, groups, false).catch((error: unknown) =>
          this.logger.warn({ error, instanceId, accountIdentity: owner }, "falha ao atualizar metadados de grupos Baileys"),
        );
      });
      listen("group-participants.update", (update) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const owner = scope.accountJid;
        if (!canonicalJid(update.id).endsWith("@g.us")) return;
        void this.refreshGroupAfterParticipantUpdate(instanceId, managed, sessionGeneration, owner, update).catch((error: unknown) =>
          this.logger.warn({ error, instanceId, groupId: update.id, accountIdentity: owner }, "falha ao atualizar membros/metadados do grupo"),
        );
      });
      listen("messages.update", (updates) => {
        const scope = currentSessionScope();
        if (!scope) return;
        // One 463 can be a single contact's missing token; repeated ones mean
        // the account is restricted, and each retry worsens the restriction.
        // Counted per person: repeats for the same contact are one refusal.
        const refusedBy = [...new Set(updates.filter(({ update }) => update.messageStubParameters?.[0] === "463").map(({ key }) => canonicalJid(key.remoteJid ?? "")).filter(Boolean))];
        if (refusedBy.length > 0) {
          const now = Date.now();
          const recent = managed.restrictionAcks.filter((entry) => now - entry.at < RESTRICTION_WINDOW_MS && !refusedBy.includes(entry.jid));
          managed.restrictionAcks = [...recent, ...refusedBy.map((jid) => ({ at: now, jid }))];
          if (managed.restrictionAcks.length >= RESTRICTION_ACKS_TO_HOLD) {
            managed.restrictionAcks = [];
            void this.holdMultiSend(instanceId, "ACCOUNT_RESTRICTED", new Date(now + AUTO_RELEASE_MS)).catch((error: unknown) => this.logger.warn({ error, instanceId }, "falha ao pausar o chip no multi envios"));
          }
        }
        // Edited messages (phone, contact or this platform) update the text.
        for (const { key, update } of updates) {
          const edited = (update.message as { editedMessage?: { message?: IncomingMessage["message"] | null } | null } | null | undefined)?.editedMessage?.message;
          if (!key.id || !edited) continue;
          const inner = unwrapMessage(edited);
          const text = (
            inner.conversation ??
            inner.extendedTextMessage?.text ??
            inner.imageMessage?.caption ??
            inner.videoMessage?.caption ??
            inner.documentMessage?.caption ??
            ""
          ).trim();
          if (!text) continue;
          void this.applyProviderEdit(instanceId, scope.accountJid, key.id, text).catch((error: unknown) =>
            this.logger.warn({ error, instanceId }, "falha ao aplicar edição de mensagem"),
          );
        }
        if (!managed.liveAlertsEnabled) return;
        const owner = scope.accountJid;
        for (const { key, update } of updates) {
          const status = update.status;
          if (!key.id || status == null || status < 0) continue;
          const label = status >= 4 ? "READ" : status === 3 ? "DELIVERED" : status === 2 ? "SENT" : status === 0 ? "FAILED" : "SUBMITTED";
          const previous = label === "READ" ? ["SUBMITTED", "SENT", "DELIVERED"] : label === "DELIVERED" ? ["SUBMITTED", "SENT"] : ["SUBMITTED"];
          void this.db.inboundMessage.updateMany({
            where: { instanceId, providerMessageId: key.id, fromMe: true, status: { in: previous }, conversation: { accountIdentityJid: owner } },
            data: { status: label },
          }).catch((error: unknown) => this.logger.warn({ error, instanceId }, "falha ao persistir confirmação de mensagem"));
        }
        void (this.unreadReconciliationHandler?.(instanceId, "messages-update") ?? Promise.resolve())
          .then(() => this.inboxEventHandler?.({ instanceId, kind: "read-state" }))
          .catch((error: unknown) =>
            this.logger.warn({ error, instanceId }, "falha ao reconciliar não lidas após messages.update"),
          );
      });
      listen("message-receipt.update", () => {
        const scope = currentSessionScope();
        if (!scope || !managed.liveAlertsEnabled) return;
        const owner = scope.accountJid;
        void (this.unreadReconciliationHandler?.(instanceId, "message-receipt-update") ?? Promise.resolve()).catch((error: unknown) =>
          this.logger.warn({ error, instanceId }, "falha ao reconciliar não lidas após message-receipt.update"),
        );
      });
      listen("messages.upsert", (event) => {
        const scope = currentSessionScope();
        if (!scope) return;
        const accountIdentityJid = scope.accountJid;
        const upsertType = (event as { type?: string }).type ?? "notify";
        const isHistorical = upsertType !== "notify" || !managed.liveAlertsEnabled;
        if (isHistorical) managed.historyMessageCount += event.messages.length;
        else managed.liveMessageCount += event.messages.length;
        this.logger.info(
          {
            instanceId,
            accountIdentity: accountIdentityJid,
            upsertType,
            classification: isHistorical ? "HISTORY" : "LIVE",
            messages: event.messages.length,
            historyMessageCount: managed.historyMessageCount,
            liveMessageCount: managed.liveMessageCount,
          },
          "BAILEYS_MESSAGE_BATCH_CLASSIFIED",
        );
        for (const incoming of event.messages as IncomingMessage[]) {
          if (incoming.message?.pollUpdateMessage && !incoming.key.fromMe) {
            void this.applyConsentVote(instanceId, managed, incoming).catch((error: unknown) => this.logger.warn({ error, instanceId }, "falha ao registrar voto da enquete"));
            continue;
          }
          // Status broadcasts are not private conversations. Baileys may
          // expose the author's PN as remoteJidAlt, which otherwise makes a
          // status image look like a new private chat.
          if (isStatusBroadcast(incoming.key)) continue;
          const resolved = resolvePrivateMessage(incoming.key);
          if (!incoming.key.fromMe && resolved) {
            const message = incoming.message ? unwrapMessage(incoming.message) : null;
            const messageType = message?.extendedTextMessage?.text
              ? "EXTENDED_TEXT"
              : message?.conversation
                ? "TEXT"
                  : message?.imageMessage
                    ? "IMAGE"
                  : message?.videoMessage || message?.ptvMessage
                    ? "VIDEO"
                    : message?.documentMessage
                      ? "DOCUMENT"
                      : message?.audioMessage
                        ? "AUDIO"
                        : message?.stickerMessage
                          ? "STICKER"
                          : "UNKNOWN";
            const textPreview = (
              message?.conversation?.trim() ??
              message?.extendedTextMessage?.text?.trim() ??
              message?.imageMessage?.caption?.trim() ??
              message?.videoMessage?.caption?.trim() ??
              message?.ptvMessage?.caption?.trim() ??
              message?.documentMessage?.caption?.trim() ??
              ""
            )
              .replace(/\s+/g, " ")
              .slice(0, 200);
            const timestamp = Number(incoming.messageTimestamp?.toString() ?? 0);
            this.logger.info(
              {
                instanceId,
                messageId: incoming.key.id ?? null,
                remoteJid: incoming.key.remoteJid
                  ? canonicalJid(incoming.key.remoteJid)
                  : null,
                fromMe: false,
                messageType,
                textPreview,
                timestamp:
                  Number.isSafeInteger(timestamp) && timestamp > 0
                    ? new Date(timestamp * 1_000).toISOString()
                    : null,
                conversationJid: resolved.conversationJid,
              },
              "INBOUND_PRIVATE_MESSAGE_UPSERT_TRACE",
            );
          }
          if (resolved) {
            const contact = {
              id: resolved.conversationJid,
              ...(resolved.alternateJid?.endsWith("@lid")
                ? { lid: resolved.alternateJid }
                : {}),
              ...(resolved.phoneJid ? { phoneNumber: resolved.phoneJid } : {}),
              ...(incoming.pushName ? { pushName: incoming.pushName } : {}),
            };
            this.rememberContact(managed, contact);
            void persistContactFromEvent(contact, "PRIVATE_CHAT", accountIdentityJid).catch((error: unknown) =>
              this.logger.warn(
                { error, instanceId },
                "falha ao persistir contato de conversa privada",
              ),
            );
          }
        }
        const promotionCapture = this.capturePromotionMessages(
          instanceId,
          event.messages as IncomingMessage[],
          !isHistorical,
          { generation: sessionGeneration, accountIdentityJid },
        ).catch((error: unknown) => {
          this.logger.warn(
            { error, instanceId },
            "falha ao registrar mensagem da fonte de promoções",
          );
        });
        const privateCapture = this.capturePrivateMessages(
          instanceId,
          event.messages as IncomingMessage[],
          !isHistorical,
          { generation: sessionGeneration, accountIdentityJid },
        ).catch((error: unknown) => {
          this.logger.warn(
            { error, instanceId },
            "falha ao registrar mensagem privada na caixa de entrada",
          );
        });
        // Tell open dashboards once both projections are committed, so the
        // conversation list/thread refresh immediately (not on the next poll).
        void Promise.all([promotionCapture, privateCapture])
          .then(() => this.inboxEventHandler?.({ instanceId, kind: "messages" }))
          .catch(() => undefined);
        void privateCapture.then(() => {
          if (!isCurrentManagedSession(accountIdentityJid)) return;
          if (!isHistorical) return this.unreadReconciliationHandler?.(instanceId, "messages-upsert");
          return undefined;
        }).catch((error: unknown) =>
          this.logger.warn(
            { error, instanceId },
            "falha ao reconciliar não lidas após mensagem",
          ),
        );
      });

      await this.audit.record({
        event: "instance.connection_requested",
        instanceId,
        payload: { workerId: this.workerId, instanceName: instance.name },
      });
      return true;
    } catch (error) {
      await this.leases.release(instanceId, this.workerId);
      await this.db.instance.updateMany({
        where: { id: instanceId, leaseOwner: null },
        data: { status: "DEGRADED", consecutiveFailures: { increment: 1 } },
      });
      await this.audit.record({
        event: "instance.connection_failed",
        level: "ERROR",
        instanceId,
        payload: {
          message: error instanceof Error ? error.message : "erro desconhecido",
        },
      });
      throw error;
    }
  }

  public hasLocalSession(instanceId: string): boolean {
    return this.sessions.has(instanceId);
  }

  public isReady(instanceId: string): boolean {
    return this.sessions.get(instanceId)?.isReady === true;
  }

  public async downloadDeferredMedia(
    instanceId: string,
    expectedAccountIdentityJid: string,
    providerMessageId: string,
    encryptedDescriptor: unknown,
    messageKey?: { remoteJid: string; fromMe: boolean; participant?: string | null },
  ): Promise<DownloadedInboundMedia | null> {
    const managed = this.sessions.get(instanceId);
    const accountIdentityJid = canonicalJid(expectedAccountIdentityJid);
    if (
      !this.authCrypto ||
      !managed?.isReady ||
      managed.isStopping ||
      managed.accountIdentityJid !== accountIdentityJid ||
      !this.isCurrentSession(instanceId, managed, managed.generation, accountIdentityJid)
    ) return null;

    let candidate: InboundMediaCandidate | null = null;
    try {
      const descriptor = this.authCrypto.decrypt<unknown>(encryptedDescriptor as Prisma.JsonValue);
      candidate = candidateFromDeferredDescriptor(descriptor);
    } catch {
      return null;
    }
    if (!candidate) return null;

    try {
      const downloaded = await downloadInboundMedia(instanceId, accountIdentityJid, providerMessageId, candidate);
      if (!this.isCurrentSession(instanceId, managed, managed.generation, accountIdentityJid)) return null;
      return downloaded;
    } catch (error) {
      this.logger.warn({ instanceId, providerMessageId, mediaType: candidate.type, error, errorMessage: error instanceof Error ? `${error.message}${(error as { cause?: { code?: string; message?: string } }).cause ? ` (${(error as { cause?: { code?: string; message?: string } }).cause?.code ?? ""} ${(error as { cause?: { code?: string; message?: string } }).cause?.message ?? ""})` : ""}` : String(error) }, "DEFERRED_MEDIA_DOWNLOAD_FAILED");
      if (!messageKey) return null;
    }

    // Old media is purged from WhatsApp's CDN. Like WhatsApp Web, ask the
    // phone to re-upload it (media retry), then download the fresh copy.
    try {
      const mediaField = `${candidate.type}Message`;
      const reuploaded = await Promise.race([
        managed.socket.updateMediaMessage({
          key: {
            remoteJid: canonicalJid(messageKey.remoteJid),
            id: providerMessageId,
            fromMe: messageKey.fromMe,
            ...(messageKey.participant ? { participant: canonicalJid(messageKey.participant) } : {}),
          },
          message: { [mediaField]: { ...candidate.value } },
        } as WAMessage),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("O celular não respondeu ao pedido de reenvio da mídia.")), 30_000)),
      ]);
      const refreshed = (reuploaded.message as Record<string, unknown> | null | undefined)?.[mediaField] as InboundMediaCandidate["value"] | undefined;
      if (!refreshed?.directPath) return null;
      const downloaded = await downloadInboundMedia(instanceId, accountIdentityJid, providerMessageId, { ...candidate, value: { ...candidate.value, ...refreshed } });
      if (!this.isCurrentSession(instanceId, managed, managed.generation, accountIdentityJid)) return null;
      this.logger.info({ instanceId, providerMessageId, mediaType: candidate.type }, "MEDIA_REUPLOAD_RECOVERED");
      return downloaded;
    } catch (error) {
      this.logger.warn({ instanceId, providerMessageId, mediaType: candidate.type, errorMessage: error instanceof Error ? error.message : String(error) }, "MEDIA_REUPLOAD_FAILED");
      return null;
    }
  }

  public getSyncState(instanceId: string): {
    status: "READY" | "SYNCING" | "DEGRADED" | "ERROR";
    generation: number | null;
    revision: number;
    lastReconciledAt: string | null;
  } {
    const managed = this.sessions.get(instanceId);
    return {
      status: managed?.syncStatus ?? "DEGRADED",
      generation: managed?.generation ?? null,
      revision: managed?.syncRevision ?? 0,
      lastReconciledAt: managed?.lastReconciledAt?.toISOString() ?? null,
    };
  }

  /** Rechecks the current account's local directory counts and unread projection; it never requests a provider history snapshot. */
  public async reconcileLight(
    instanceId: string,
    reason: "manual" | "periodic" = "manual",
  ): Promise<ReturnType<SessionManager["getSyncState"]>> {
    const managed = this.requireReadySession(instanceId);
    const generation = managed.generation;
    const accountIdentityJid = managed.accountIdentityJid;
    if (!accountIdentityJid) throw new SessionUnavailableError(instanceId);
    const isCurrent = () => this.isCurrentSession(instanceId, managed, generation, accountIdentityJid);
    managed.syncStatus = "SYNCING";
    try {
      const savedIdentity = await this.db.instance.findUnique({
        where: { id: instanceId },
        select: { connectedAccountJid: true },
      });
      if (!isCurrent()) return this.getSyncState(instanceId);
      if (canonicalJid(savedIdentity?.connectedAccountJid ?? "") !== accountIdentityJid)
        throw new Error("A identidade persistida não corresponde à sessão WhatsApp atual.");
      const [privateDirectoryCount, conversationCount] = await Promise.all([
        this.db.whatsAppContact.count({
          where: {
            instanceId,
            enabled: true,
            sourceAccountJid: accountIdentityJid,
            source: { in: ["WHATSAPP_HISTORY", "WHATSAPP_CONTACT", "PRIVATE_CHAT"] },
          },
        }),
        this.db.conversation.count({ where: { instanceId, accountIdentityJid } }),
      ]);
      if (!isCurrent()) return this.getSyncState(instanceId);
      await this.unreadReconciliationHandler?.(instanceId, `light-sync-${reason}`);
      if (!isCurrent()) return this.getSyncState(instanceId);
      managed.lastReconciledAt = new Date();
      managed.syncStatus = "READY";
      await this.audit.record({
        event: "whatsapp.light_sync_completed",
        instanceId,
        payload: {
          accountIdentityJid,
          generation,
          reason,
          privateDirectoryCount,
          conversationCount,
          cachedGroupCount: managed.groupCatalog?.groups.length ?? null,
        },
      });
      return this.getSyncState(instanceId);
    } catch (error) {
      if (isCurrent()) managed.syncStatus = "DEGRADED";
      this.logger.warn({ error, instanceId, accountIdentityJid, generation, reason }, "reconciliação leve WhatsApp falhou");
      throw error;
    }
  }

  /** Returns only the live Baileys account identity; never exposes auth material. */
  public liveAccountIdentity(instanceId: string): {
    instanceId: string;
    connected: boolean;
    jid: string | null;
    phone: string | null;
    name: string | null;
  } {
    const managed = this.sessions.get(instanceId);
    const socketUser = managed?.socket.user;
    const jid = managed?.scope?.accountJid ?? null;
    const connected = Boolean(managed && managed.isReady && !managed.isStopping && jid);
    return {
      instanceId,
      connected,
      jid: connected ? jid : null,
      phone: connected ? (jidPhone(jid ?? undefined) ?? socketUser?.id?.split(":")[0] ?? null) : null,
      name: connected ? socketUser?.name ?? null : null,
    };
  }

  /**
   * Reattaches legacy inbox rows to the account that is currently live.
   *
   * Before account identity was persisted, conversations were still valid
   * rows but had a NULL owner.  The current inbox deliberately excludes
   * those rows to prevent cross-account leakage.  Once Baileys has exposed
   * the live catalog for this session, a legacy row can be classified without
   * guessing: its JID (or an alias/phone from the catalog) must be present in
   * that catalog.  Rows that cannot be classified are kept untouched.
   */
  public async reconcileCurrentConversationOwnership(
    instanceId: string,
  ): Promise<{ reassigned: number; merged: number; skipped: number }> {
    const managed = this.sessions.get(instanceId);
    const accountIdentityJid = managed?.scope?.accountJid ?? null;
    if (!managed || managed.isStopping || !managed.isReady || !accountIdentityJid)
      return { reassigned: 0, merged: 0, skipped: 0 };

    const catalog = await this.db.whatsAppContact.findMany({
      where: {
        instanceId,
        enabled: true,
        sourceAccountJid: accountIdentityJid,
      },
      select: { jid: true, phoneE164: true, metadata: true },
    });
    const catalogJids = new Set<string>();
    const catalogPhones = new Set<string>();
    for (const contact of catalog) {
      if (isPrivateUserJid(contact.jid)) catalogJids.add(canonicalJid(contact.jid));
      if (contact.phoneE164) catalogPhones.add(contact.phoneE164);
      const metadata = contact.metadata;
      if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
        const aliasJid = (metadata as { aliasJid?: unknown }).aliasJid;
        if (typeof aliasJid === "string" && isPrivateUserJid(aliasJid))
          catalogJids.add(canonicalJid(aliasJid));
      }
    }
    if (catalogJids.size === 0 && catalogPhones.size === 0)
      return { reassigned: 0, merged: 0, skipped: 0 };

    const legacy = await this.db.conversation.findMany({
      where: { instanceId, accountIdentityJid: null },
      select: { id: true, contactJid: true, contactId: true, lastMessageAt: true, lastText: true, unreadCount: true },
      orderBy: { lastMessageAt: "asc" },
    });
    let reassigned = 0;
    let merged = 0;
    let skipped = 0;
    for (const row of legacy) {
      const canonicalContactJid = canonicalJid(row.contactJid);
      const contactPhone = jidPhone(canonicalContactJid);
      if (!catalogJids.has(canonicalContactJid) && !(contactPhone && catalogPhones.has(contactPhone))) {
        skipped += 1;
        continue;
      }
      const current = await this.db.conversation.findFirst({
        where: { instanceId, accountIdentityJid, contactJid: row.contactJid },
        select: { id: true, lastMessageAt: true, lastText: true, unreadCount: true },
      });
      if (!current) {
        await this.db.conversation.update({
          where: { id: row.id },
          data: {
            accountIdentityJid,
            accountIdentityPhone: jidPhone(accountIdentityJid),
          },
        });
        reassigned += 1;
        continue;
      }
      await this.db.$transaction(async (tx) => {
        const messages = await tx.inboundMessage.findMany({
          where: { conversationId: row.id },
          select: { id: true, providerMessageId: true },
        });
        for (const message of messages) {
          const duplicate = await tx.inboundMessage.findUnique({
            where: { instanceId_providerMessageId: { instanceId, providerMessageId: message.providerMessageId } },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== message.id) {
            await tx.inboundMessage.delete({ where: { id: message.id } });
          } else {
            await tx.inboundMessage.update({ where: { id: message.id }, data: { conversationId: current.id } });
          }
        }
        await tx.conversationNote.updateMany({ where: { conversationId: row.id }, data: { conversationId: current.id } });
        const lastMessageAt = [row.lastMessageAt, current.lastMessageAt]
          .filter((value): value is Date => value instanceof Date)
          .sort((left, right) => right.getTime() - left.getTime())[0] ?? null;
        const lastText = row.lastMessageAt && (!current.lastMessageAt || row.lastMessageAt >= current.lastMessageAt)
          ? row.lastText
          : current.lastText;
        await tx.conversation.update({
          where: { id: current.id },
          data: {
            ...(lastMessageAt ? { lastMessageAt } : {}),
            ...(lastText !== null ? { lastText } : {}),
            unreadCount: { increment: row.unreadCount },
          },
        });
        await tx.conversation.delete({ where: { id: row.id } });
      });
      merged += 1;
    }
    if (reassigned || merged) {
      await this.audit.record({
        event: "inbox.legacy_conversations_reconciled",
        instanceId,
        payload: { accountIdentityJid, reassigned, merged, skipped },
      });
    }
    const aliases = await this.db.accountContactIdentity.findMany({
      where: { instanceId, accountIdentityJid, phoneE164: { not: null } },
      select: { canonicalJid: true, phoneE164: true },
    });
    const phoneByAlias = new Map(aliases.map((row) => [row.canonicalJid, row.phoneE164!]));
    const currentRows = await this.db.conversation.findMany({
      where: { instanceId, accountIdentityJid }, select: { contactJid: true },
    });
    const counts = new Map<string, number>();
    for (const row of currentRows) {
      const phone = phoneByAlias.get(row.contactJid);
      if (phone) counts.set(phone, (counts.get(phone) ?? 0) + 1);
    }
    for (const [phone, count] of counts) {
      if (count < 2) continue;
      await ensureCanonicalConversation(this.db, {
        instanceId, accountIdentityJid, accountIdentityPhone: jidPhone(accountIdentityJid),
        remoteJid: `${phone.slice(1)}@s.whatsapp.net`,
      });
      merged += count - 1;
    }
    return { reassigned, merged, skipped };
  }

  public async assertOwner(instanceId: string): Promise<void> {
    if (!(await this.leases.assertOwnership(instanceId, this.workerId))) {
      await this.stop(instanceId, false);
      throw new LeaseUnavailableError(instanceId);
    }
  }

  private requireReadySession(instanceId: string): ManagedSession {
    const managed = this.sessions.get(instanceId);
    if (!managed || managed.isStopping || !managed.isReady)
      throw new SessionUnavailableError(instanceId);
    return managed;
  }

  private rememberContact(
    managed: ManagedSession,
    contact: {
      id?: string;
      lid?: string;
      phoneNumber?: string;
      name?: string;
      pushName?: string;
      notify?: string;
      verifiedName?: string;
      businessName?: string;
    },
    source = "WhatsApp",
  ): void {
    if (!contact.id) return;
    const canonicalId = canonicalJid(contact.id);
    const existing = this.lookupContact(managed, canonicalId);
    const pnJid = contact.phoneNumber && isPhoneJid(contact.phoneNumber)
      ? canonicalJid(contact.phoneNumber)
      : existing?.pnJid ?? (isPhoneJid(canonicalId) ? canonicalId : null);
    const lid = contact.lid
      ? canonicalJid(contact.lid)
      : existing?.lid ?? (canonicalId.endsWith("@lid") ? canonicalId : null);
    const phone = jidPhone(contact.phoneNumber) ?? jidPhone(contact.id) ?? existing?.phone ?? null;
    const entry: KnownContact = {
      id: canonicalId,
      // Keep the raw provider snapshot until the central resolver has merged
      // it with the durable Contact record. Dropping these fields here makes
      // a later catalog read unable to recover a name that was present in the
      // Baileys event.
      name: usablePersistedName(contact.name, phone) ?? usablePersistedName(existing?.name, phone),
      pushName: contact.pushName?.trim() || existing?.pushName || null,
      notify: contact.notify?.trim() || existing?.notify || null,
      verifiedName: contact.verifiedName?.trim() || existing?.verifiedName || null,
      businessName: contact.businessName?.trim() || existing?.businessName || null,
      pnJid,
      lid,
      phone,
      source: source.startsWith("Grupo:") && existing && !existing.source.startsWith("Grupo:") ? existing.source : source,
    };
    for (const alias of [...jidAliases(contact.id), ...(contact.lid ? jidAliases(contact.lid) : [])])
      managed.knownContacts.set(alias, entry);
  }

  /** Rehydrates only the catalog already exposed by Baileys/events; it is incremental and never replaces operator data. */
  private async hydrateContactCatalog(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentityJid: string,
  ): Promise<void> {
    const isCurrent = () => this.isCurrentSession(instanceId, managed, generation, accountIdentityJid);
    if (!isCurrent()) return;
    const persisted = await this.db.whatsAppContact.findMany({
      where: {
        instanceId,
        enabled: true,
        sourceAccountJid: accountIdentityJid,
      },
      select: {
        jid: true,
        phoneE164: true,
        displayName: true,
        source: true,
        metadata: true,
      },
      orderBy: { lastSeenAt: "desc" },
      take: 100_000,
    });
    if (!isCurrent()) return;
    for (const contact of persisted) {
      if (!isCurrent()) return;
      const trustedPhone = trustedStoredPhone(contact.jid, contact.metadata);
      const metadata = typeof contact.metadata === "object" && contact.metadata !== null
        ? contact.metadata as Record<string, unknown>
        : {};
      this.rememberContact(
        managed,
        {
          id: contact.jid,
          ...(typeof metadata.lid === "string" ? { lid: metadata.lid } : {}),
          ...(trustedPhone ? { phoneNumber: trustedPhone } : {}),
          ...(contact.displayName ? { name: contact.displayName } : {}),
          ...(typeof metadata.pushName === "string" ? { pushName: metadata.pushName } : {}),
          ...(typeof metadata.notify === "string" ? { notify: metadata.notify } : {}),
          ...(typeof metadata.verifiedName === "string" ? { verifiedName: metadata.verifiedName } : {}),
          ...(typeof metadata.businessName === "string" ? { businessName: metadata.businessName } : {}),
        },
        contact.source,
      );
    }
    if (!isCurrent()) return;
    await this.audit.record({
      event: "contacts.catalog_hydrated",
      instanceId,
      payload: { persistedContacts: persisted.length },
    });
    if (!isCurrent()) return;
    try {
      // Use the same live catalog exposed by the public provider boundary to
      // reconcile the slot list immediately after a session becomes ready.
      // Startup hydration is intentionally read-only.  Explicit operator
      // sync remains available through POST /sync; opening/reconnecting a
      // slot must not rebuild or upsert the durable directory.
      await this.listAvailableContacts(instanceId, { take: 5_000, skip: 0, synchronize: false });
    } catch (error) {
      this.logger.debug(
        { error, instanceId },
        "catálogo privado ainda não disponível para sincronização inicial",
      );
    }
  }

  private queuePrivateContact(
    instanceId: string,
    managed: ManagedSession,
    contact: ProviderContactSnapshot,
    source: "WHATSAPP_HISTORY" | "WHATSAPP_CONTACT" | "PRIVATE_CHAT",
    owner: SessionEventOwner,
  ): void {
    if (!this.isCurrentSession(instanceId, managed, owner.generation, owner.accountIdentityJid)) return;
    const jid = canonicalJid(contact.id ?? contact.lid ?? "");
    if (!isPrivateUserJid(jid)) return;
    const phoneKey = contact.phoneNumber && jidPhone(contact.phoneNumber)
      ? `phone:${jidPhone(contact.phoneNumber)}`
      : `jid:${jid}`;
    const previous = managed.pendingContactWrites.get(phoneKey);
    managed.pendingContactWrites.set(phoneKey, {
      contact: { ...(previous?.contact ?? {}), ...contact },
      source,
      owner,
    });
    if (managed.contactFlushTimer) return;
    managed.contactFlushTimer = setTimeout(() => {
      managed.contactFlushTimer = null;
      void this.flushPrivateContactQueue(instanceId, managed);
    }, 25);
  }

  private async flushPrivateContactQueue(
    instanceId: string,
    managed: ManagedSession,
  ): Promise<void> {
    if (managed.contactFlushInFlight) return;
    managed.contactFlushInFlight = true;
    const batch = [...managed.pendingContactWrites.entries()].slice(0, 20);
    for (const [key] of batch) managed.pendingContactWrites.delete(key);
    try {
      await Promise.all(batch.map(async ([, item]) => {
        if (!this.isCurrentSession(instanceId, managed, item.owner.generation, item.owner.accountIdentityJid)) return;
        try {
          await this.persistPrivateContact(instanceId, item.contact, item.source, item.owner);
        } catch (error: unknown) {
          this.logger.warn(
            { error, instanceId, accountIdentityJid: item.owner.accountIdentityJid, generation: item.owner.generation },
            "falha ao persistir snapshot de contato em fila",
          );
        }
      }));
    } finally {
      managed.contactFlushInFlight = false;
      if (managed.pendingContactWrites.size > 0 && !managed.contactFlushTimer && !managed.isStopping) {
        managed.contactFlushTimer = setTimeout(() => {
          managed.contactFlushTimer = null;
          void this.flushPrivateContactQueue(instanceId, managed);
        }, 25);
      }
    }
  }

  private async persistPrivateContact(
    instanceId: string,
    contact: ProviderContactSnapshot,
    source: "WHATSAPP_HISTORY" | "WHATSAPP_CONTACT" | "PRIVATE_CHAT",
    expectedOwner?: SessionEventOwner,
  ): Promise<void> {
    const managed = this.sessions.get(instanceId);
    const accountIdentityJid = expectedOwner?.accountIdentityJid ?? managed?.scope?.accountJid ?? null;
    const generation = expectedOwner?.generation ?? managed?.generation;
    const isCurrent = () => Boolean(
      managed && accountIdentityJid && generation !== undefined &&
      this.isCurrentSession(instanceId, managed, generation, accountIdentityJid),
    );
    const primaryJid = canonicalJid(contact.id ?? contact.lid ?? "");
    const aliasJid =
      contact.id && contact.lid ? canonicalJid(contact.lid) : null;
    if (!managed || !isCurrent() || !accountIdentityJid || !isPrivateUserJid(primaryJid)) return;
    // A contact deleted here only comes back if the phone saves it again (a
    // name from the address book); history and chat events don't revive it.
    if (!(source === "WHATSAPP_CONTACT" && contact.name)) {
      const removed = await this.db.whatsAppContact.findUnique({
        where: { instanceId_jid: { instanceId, jid: primaryJid } },
        select: { enabled: true, metadata: true },
      });
      if (removed && !removed.enabled && (removed.metadata as { deletedAt?: string } | null)?.deletedAt) return;
      if (!isCurrent()) return;
    }
    const instanceIdentity = await this.db.instance.findUnique({
      where: { id: instanceId },
      select: { accountName: true, connectedAccountName: true },
    });
    if (!isCurrent()) return;
    const localAccountNames = [
      managed.socket.user?.name,
      instanceIdentity?.accountName,
      instanceIdentity?.connectedAccountName,
    ].filter((value): value is string => Boolean(value?.trim()));
    const knownContact = this.lookupContact(managed, primaryJid)
      ?? (aliasJid ? this.lookupContact(managed, aliasJid) : undefined);
    const phoneE164 =
      jidPhone(contact.phoneNumber) ??
      jidPhone(primaryJid) ??
      (aliasJid ? jidPhone(aliasJid) : null) ??
      knownContact?.phone ??
      null;
    const primaryIsPhoneJid = isPhoneJid(primaryJid);
    const explicitPnJid = contact.phoneNumber && isPhoneJid(contact.phoneNumber)
      ? canonicalJid(contact.phoneNumber)
      : primaryIsPhoneJid ? primaryJid : null;
    const providerMetadata = {
      source,
      ...(aliasJid ? { aliasJid } : {}),
      ...(explicitPnJid ? { pnJid: explicitPnJid } : {}),
      ...(contact.lid ? { lid: canonicalJid(contact.lid) } : primaryJid.endsWith("@lid") ? { lid: primaryJid } : {}),
      ...(contact.name ? { name: contact.name } : {}),
      ...(contact.pushName ? { pushName: contact.pushName } : {}),
      ...(contact.notify ? { notify: contact.notify } : {}),
      ...(contact.verifiedName ? { verifiedName: contact.verifiedName } : {}),
      ...(contact.businessName ? { businessName: contact.businessName } : {}),
    };
    const existingAccountIdentities = await this.db.accountContactIdentity.findMany({
      where: {
        instanceId,
        accountIdentityJid,
        OR: [
          { canonicalJid: primaryJid },
          ...(phoneE164 ? [{ phoneE164 }] : []),
        ],
      },
      orderBy: { updatedAt: "desc" },
      select: { displayName: true, nameSource: true },
    });
    // The same account can expose a PN and a LID row for one person. Pick the
    // strongest durable source first; updatedAt alone would let a later
    // profile/push event replace an older saved address-book label.
    let existingAccountIdentity = [...existingAccountIdentities].sort((left, right) =>
      accountNamePriority(left.nameSource) - accountNamePriority(right.nameSource),
    )[0];
    if (!isCurrent()) return;
    // The phone's address book is the source of truth: saving/renaming the
    // contact on the phone of the account logged in now arrives here as a
    // contact event with the address-book name, and it replaces a name given
    // in Nexo for this account only.
    const phoneSavedName = source === "WHATSAPP_CONTACT" ? contact.name?.trim().replace(/\s+/g, " ") || null : null;
    if (phoneSavedName && (existingAccountIdentity?.nameSource === "MANUAL_NEXO" || existingAccountIdentity?.nameSource === "MANUAL")) {
      if (phoneSavedName !== existingAccountIdentity?.displayName) {
        const phones = brazilPhoneVariants(phoneE164).map((digits) => `+${digits}`);
        await this.db.accountContactIdentity.updateMany({
          where: {
            instanceId,
            accountIdentityJid,
            nameSource: { in: ["MANUAL_NEXO", "MANUAL"] },
            OR: [
              { canonicalJid: { in: [primaryJid, ...(aliasJid ? [aliasJid] : [])] } },
              ...(phones.length ? [{ phoneE164: { in: phones } }] : []),
            ],
          },
          data: { displayName: phoneSavedName, nameSource: "SAVED_CONTACT" },
        });
        existingAccountIdentity = { displayName: phoneSavedName, nameSource: "SAVED_CONTACT" };
        invalidateDirectoryCatalog(instanceId);
        if (!isCurrent()) return;
      }
    }
    const identity = await this.identities.resolve(instanceId, {
      jid: primaryJid,
      phone: phoneE164,
      ...(primaryJid.endsWith("@lid") && phoneE164 ? { trustedPhone: phoneE164 } : {}),
      accountIdentityJid: managed?.scope?.accountJid ?? null,
      name: contact.name ?? knownContact?.name ?? undefined,
      pushName: contact.pushName ?? knownContact?.pushName ?? undefined,
      notify: contact.notify ?? knownContact?.notify ?? undefined,
      verifiedName: contact.verifiedName ?? knownContact?.verifiedName ?? undefined,
      businessName: contact.businessName ?? knownContact?.businessName ?? undefined,
      source,
      localAccountNames: managed?.socket.user?.name ? [managed.socket.user.name] : [],
    });
    if (!isCurrent()) return;
    const resolvedIdentityName = identity.displayName === identity.formattedPhone || isLocalAccountName(identity.displayName, localAccountNames)
      ? null
      : identity.displayName;
    const resolvedContactName = resolveProviderContactName({
      explicitName: contact.name,
      pushName: contact.notify ?? contact.pushName,
      existingName: existingAccountIdentity?.displayName,
      existingNameSource: existingAccountIdentity?.nameSource,
      resolvedName: resolvedIdentityName,
      phone: phoneE164,
      localAccountNames,
      providerSource: source,
    });
    const displayName = resolvedContactName.displayName;
    if (source === "WHATSAPP_CONTACT" && displayName && displayName !== existingAccountIdentity?.displayName) {
      invalidateDirectoryCatalog(instanceId);
    }
    const jids = [
      ...new Set(
        [primaryJid, aliasJid].filter((value): value is string =>
          Boolean(value && isPrivateUserJid(value)),
        ),
      ),
    ];
    for (const jid of jids) {
      if (!isCurrent()) return;
      const existingProvider = await this.db.whatsAppContact.findUnique({
        where: { instanceId_jid: { instanceId, jid } },
        select: { displayName: true, source: true, metadata: true, sourceAccountJid: true },
      });
      if (!isCurrent()) return;
      const providerOwnedByOtherAccount = Boolean(
        existingProvider?.sourceAccountJid &&
        !canUpdateProviderSnapshot(existingProvider.sourceAccountJid, accountIdentityJid),
      );
      const existingProviderForAccount = providerOwnedByOtherAccount ? null : existingProvider;
      const existingProviderMetadata =
        typeof existingProviderForAccount?.metadata === "object" && existingProviderForAccount.metadata !== null
          ? existingProviderForAccount.metadata as Record<string, unknown>
          : {};
      const mergedProviderMetadata = { ...existingProviderMetadata, ...providerMetadata };
      const providerName = resolveProviderContactName({
        explicitName: contact.name,
        pushName: contact.notify ?? contact.pushName,
        existingName: existingAccountIdentity?.displayName ?? existingProviderForAccount?.displayName,
        existingNameSource: existingAccountIdentity?.nameSource ?? existingProviderForAccount?.source,
        resolvedName: resolvedIdentityName,
        phone: phoneE164,
        localAccountNames,
        providerSource: source,
      });
      const persistedDisplayName = preferredProviderName(
        existingProviderForAccount?.displayName,
        providerName.displayName,
        phoneE164,
        localAccountNames,
      );
      if (!providerOwnedByOtherAccount) await this.db.whatsAppContact.upsert({
        where: { instanceId_jid: { instanceId, jid } },
        create: {
          instanceId,
          sourceAccountJid: accountIdentityJid,
          jid,
          phoneE164,
          displayName: persistedDisplayName,
          source,
          metadata: mergedProviderMetadata,
          lastSeenAt: new Date(),
        },
        update: {
          sourceAccountJid: accountIdentityJid,
          ...(phoneE164 ? { phoneE164 } : {}),
          ...(persistedDisplayName !== existingProviderForAccount?.displayName ? { displayName: persistedDisplayName } : {}),
          metadata: mergedProviderMetadata,
          source,
          lastSeenAt: new Date(),
          enabled: true,
        },
      });
      if (!isCurrent()) return;
      // Keep the provider name in an account-scoped identity cache. The
      // global Contact row remains useful for campaign membership, but it is
      // never the source of truth for the Central de Conversas.
      await this.db.accountContactIdentity.upsert({
        where: {
          instanceId_accountIdentityJid_canonicalJid: {
            instanceId,
            accountIdentityJid,
            canonicalJid: jid,
          },
        },
        create: {
          id: randomUUID(),
          instanceId,
          accountIdentityJid,
          canonicalJid: jid,
          phoneE164,
          displayName: displayName ?? persistedDisplayName,
          nameSource: displayName ? resolvedContactName.nameSource : providerName.nameSource,
        },
        update: {
          ...(phoneE164 ? { phoneE164 } : {}),
          ...(displayName !== null || persistedDisplayName !== null
            ? {
                displayName: displayName ?? persistedDisplayName,
                nameSource: displayName ? resolvedContactName.nameSource : providerName.nameSource,
              }
            : {}),
        },
      });
    }
    if (!isCurrent()) return;
    if (phoneE164) {
      const existingByPhone = await this.db.contact.findUnique({
        where: { phoneE164 },
        select: { id: true, metadata: true },
      });
      if (!isCurrent()) return;
      const existingContactMetadata =
        typeof existingByPhone?.metadata === "object" && existingByPhone.metadata !== null
          ? existingByPhone.metadata as Record<string, unknown>
          : {};
      const mergedContactMetadata = { ...existingContactMetadata, ...providerMetadata };
      const refOwner = primaryJid
        ? await this.db.contact.findUnique({
            where: { externalRef: primaryJid },
            select: { id: true, phoneE164: true },
          })
        : null;
      if (!isCurrent()) return;
      const contact = existingByPhone
        ? await this.db.contact.update({
            where: { id: existingByPhone.id },
            data: {
              // Keep the provider-resolved name only in account-scoped rows;
              // writing Contact.firstName here leaks labels between slots.
               ...(primaryIsPhoneJid && (!refOwner || refOwner.id === existingByPhone.id) ? { externalRef: primaryJid } : {}),
               metadata: mergedContactMetadata,
            },
            select: { id: true },
          })
        : refOwner?.phoneE164 === phoneE164
          ? refOwner
          : await this.db.contact.create({
            data: {
                phoneE164,
                firstName: null,
                 ...(primaryIsPhoneJid && !refOwner ? { externalRef: primaryJid } : {}),
                metadata: mergedContactMetadata,
                consentStatus: "PENDING",
                preferredInstanceId: instanceId,
              },
              select: { id: true },
            });
      if (!isCurrent()) return;
      const list = await this.db.recipientList.findUnique({
        where: { instanceId },
        select: { id: true },
      });
      if (!isCurrent()) return;
      if (list)
        await this.db.recipientListMember.upsert({
          where: {
            listId_contactId: { listId: list.id, contactId: contact.id },
          },
          create: {
            listId: list.id,
            contactId: contact.id,
            source: "WHATSAPP_SYNC",
            sourceAccountJid: accountIdentityJid,
          },
          // Provider events are incremental. If this contact already has a
          // membership (for example, from a previous account in this slot),
          // attach it to the live account without changing manual/imported
          // provenance or any consent/campaign status.
          update: { sourceAccountJid: accountIdentityJid },
        });
    }
    if (isCurrent()) managed.syncRevision += 1;
  }

  private lookupContact(managed: ManagedSession, id: string) {
    for (const alias of jidAliases(id)) {
      const contact = managed.knownContacts.get(alias);
      if (contact) return contact;
    }
    return undefined;
  }

  private isCurrentSession(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentityJid: string,
  ): boolean {
    return managed.isReady && isSessionEventOwnedByCurrent({
      sessionIsCurrent: this.sessions.get(instanceId) === managed,
      eventGeneration: generation,
      currentGeneration: managed.generation,
      eventAccountIdentity: accountIdentityJid,
      currentAccountIdentity: managed.accountIdentityJid ?? "",
      socketAccountIdentity: canonicalJid(managed.socket.user?.id ?? ""),
      isStopping: managed.isStopping,
    });
  }

  private invalidateContactPhoto(
    managed: ManagedSession,
    jid: string | undefined,
    imageUrl: string | null | undefined,
  ): void {
    if (!jid || imageUrl === undefined) return;
    const normalized = canonicalJid(jid);
    for (const alias of jidAliases(normalized)) managed.profilePictureCache.delete(alias);
    if (imageUrl === "changed") return;
    if (imageUrl === "removed" || imageUrl === null) {
      managed.profilePictureCache.set(normalized, {
        url: null,
        expiresAt: Date.now() + 10 * 60 * 1_000,
      });
    } else if (imageUrl.trim()) {
      managed.profilePictureCache.set(normalized, {
        url: imageUrl,
        expiresAt: Date.now() + 6 * 60 * 60 * 1_000,
      });
    }
  }

  /**
   * Resolves a private recipient at the provider boundary.  A phone number
   * alone is not proof that the account can receive messages: Baileys may
   * represent the same account with a PN JID or a LID JID.  We therefore
   * resolve the stored identity against the live session and return an
   * explicit unresolved result instead of allowing a guessed JID to become a
   * false SENT state.
   */
  public async resolvePrivateRecipient(
    instanceId: string,
    input: PrivateRecipientInput,
  ): Promise<PrivateRecipientResolution> {
    await this.assertOwner(instanceId);
    const managed = this.requireReadySession(instanceId);
    const raw = input.jid ?? input.externalRef ?? input.phoneE164 ?? "";
    const candidate = raw.includes("@") ? canonicalJid(raw) : null;
    const storedDigits = input.phoneE164?.replace(/\D/g, "") ?? "";
    const storedPhone = candidate?.endsWith("@lid")
      ? null
      : /^\d{10,15}$/.test(storedDigits)
        ? `+${storedDigits}`
        : null;
    const candidatePhone = jidPhone(candidate ?? undefined);
    if (candidatePhone && storedPhone && !sameBrazilPhone(candidatePhone, storedPhone)) {
      const result: PrivateRecipientResolution = {
        sendJid: null,
        source: "UNRESOLVED",
        resolved: false,
        reason: "RECIPIENT_IDENTITY_MISMATCH",
        canonicalJid: candidate,
        pnJid: `${storedPhone.slice(1)}@s.whatsapp.net`,
        lid: candidate?.endsWith("@lid") ? candidate : null,
      };
      this.logger.warn(
        { instanceId, contactId: input.contactId, storedPhone, candidatePhone, candidate },
        "identidade privada divergente; transporte bloqueado",
      );
      return result;
    }
    const normalizedPhone = storedPhone ?? candidatePhone;
    const cacheKey = `${input.contactId ?? ""}|${candidate ?? ""}|${normalizedPhone ?? ""}`;
    // Only a resolved recipient is reused. A failure (WhatsApp slow to answer,
    // number just registered) used to stick for the whole session, so every
    // retry to that contact failed without asking WhatsApp again.
    const cached = managed.privateRecipientCache.get(cacheKey);
    if (cached?.resolved) return cached;

    const unresolved = (reason: string): PrivateRecipientResolution => ({
      sendJid: null,
      source: "UNRESOLVED",
      resolved: false,
      reason,
      canonicalJid: candidate,
      pnJid: normalizedPhone ? `${normalizedPhone.slice(1)}@s.whatsapp.net` : null,
      lid: candidate?.endsWith("@lid") ? candidate : null,
    });

    if (!candidate && !normalizedPhone) {
      const result = unresolved("RECIPIENT_NOT_RESOLVED");
      managed.privateRecipientCache.set(cacheKey, result);
      return result;
    }
    if (candidate && !isPrivateUserJid(candidate)) {
      const result = unresolved("RECIPIENT_NOT_PRIVATE");
      managed.privateRecipientCache.set(cacheKey, result);
      return result;
    }

    let pnJid = normalizedPhone ? `${normalizedPhone.slice(1)}@s.whatsapp.net` : null;
    let source: PrivateRecipientResolution["source"] = "PN";
    try {
      if (candidate?.endsWith("@lid")) {
        const mappedPn = await managed.socket.signalRepository.lidMapping.getPNForLID(candidate);
        if (mappedPn) {
          const mapped = canonicalJid(mappedPn);
          const mappedPhone = jidPhone(mapped);
          if (mappedPhone) pnJid = mapped;
          source = "LID_MAPPING";
        }
      }

      if (pnJid) {
        // A number typed with the 9th digit can be registered without it (or
        // the other way round): look up both forms, the typed one first.
        let existing: { jid: string; exists: unknown } | undefined;
        let foundDigits = pnJid.split("@")[0] ?? "";
        for (const digits of brazilPhoneVariants(foundDigits)) {
          const records = (await managed.socket.onWhatsApp(digits)) ?? [];
          existing = records.find((entry) => entry.exists && isPrivateUserJid(entry.jid));
          if (existing) {
            foundDigits = digits;
            break;
          }
        }
        if (existing) {
          pnJid = `${foundDigits}@s.whatsapp.net`;
          const returnedJid = canonicalJid(existing.jid);
          // Baileys may return a LID for an onWhatsApp lookup.  When the
          // phone identity is known, transport through the matching PN JID;
          // this avoids treating a storage-only LID as a send destination.
          const sendJid = returnedJid.endsWith("@lid") ? pnJid : returnedJid;
          if (sendJid.endsWith("@s.whatsapp.net")) pnJid = sendJid;
          const resolvedPhone = jidPhone(sendJid);
          if (normalizedPhone && resolvedPhone && !sameBrazilPhone(normalizedPhone, resolvedPhone)) {
            const result = unresolved("RECIPIENT_IDENTITY_MISMATCH");
            managed.privateRecipientCache.set(cacheKey, result);
            return result;
          }
          const result: PrivateRecipientResolution = {
            sendJid,
            source: source === "LID_MAPPING" || returnedJid.endsWith("@lid") ? source : "ON_WHATSAPP",
            resolved: true,
            reason: null,
            canonicalJid: returnedJid,
            pnJid,
            lid: returnedJid.endsWith("@lid") ? returnedJid : (candidate?.endsWith("@lid") ? candidate : null),
          };
          managed.privateRecipientCache.set(cacheKey, result);
          return result;
        }
      } else if (candidate && isPrivateUserJid(candidate)) {
        const known = this.lookupContact(managed, candidate);
        if (known?.phone) {
          const knownPhone = known.phone.replace(/\D/g, "");
          const records = (await managed.socket.onWhatsApp(knownPhone)) ?? [];
          const existing = records.find((entry) => entry.exists && isPrivateUserJid(entry.jid));
          if (existing) {
            const sendJid = canonicalJid(existing.jid);
            const result: PrivateRecipientResolution = {
              sendJid,
              source: "KNOWN_CONTACT",
              resolved: true,
              reason: null,
              canonicalJid: sendJid,
              pnJid: `${knownPhone}@s.whatsapp.net`,
              lid: sendJid.endsWith("@lid") ? sendJid : null,
            };
            managed.privateRecipientCache.set(cacheKey, result);
            return result;
          }
        }
      }
    } catch (error) {
      this.logger.warn({ error, instanceId, contactId: input.contactId }, "falha ao resolver identidade privada");
      const result = unresolved("RECIPIENT_RESOLUTION_ERROR");
      managed.privateRecipientCache.set(cacheKey, result);
      return result;
    }

    const result = unresolved("RECIPIENT_NOT_ON_WHATSAPP");
    managed.privateRecipientCache.set(cacheKey, result);
    return result;
  }

  public async sendText(
    instanceId: string,
    recipientJidOrPhone: string,
    text: string,
    idempotencyKey: string,
    media?: GroupMedia,
    diagnostics?: PrivateSendDiagnostics,
  ): Promise<SocketMessageResult> {
    await this.assertOwner(instanceId);
    const managed = this.sessions.get(instanceId);
    if (!managed || managed.isStopping || !managed.isReady)
      throw new SessionUnavailableError(instanceId);

    const startedAt = Date.now();
    const jid = recipientJidOrPhone.includes("@")
      ? canonicalJid(recipientJidOrPhone)
      : `${normalizeE164(recipientJidOrPhone)}@s.whatsapp.net`;
    if (!isPrivateUserJid(jid))
      throw new Error("O destinatário resolvido não é um JID privado válido.");
    const deriveTransportMessageId = (key: string) => `3EB0${createHash("sha256")
      .update(key, "utf8")
      .digest("hex")
      .slice(0, 18)
      .toUpperCase()}`;
    const transportMessageId = deriveTransportMessageId(idempotencyKey);
    const socketUserJid = managed.socket.user?.id ? canonicalJid(managed.socket.user.id) : null;
    const connectionState = managed.isReady && !managed.isStopping ? "open" : "not-ready";
    const payloadType = media
      ? media.mimeType.startsWith("image/")
        ? "image"
      : media.mimeType.startsWith("video/")
          ? "video"
          : "audio"
      : "text";
    const trace = {
      functionName: "SessionManager.sendText -> managed.socket.sendMessage",
      campaignId: diagnostics?.campaignId,
      targetId: diagnostics?.targetId,
      slot: diagnostics?.slot ?? null,
      instanceId,
      contactId: diagnostics?.contactId,
      socketUserJid,
      canonicalJid: diagnostics?.canonicalJid ?? null,
      pnJid: diagnostics?.pnJid ?? null,
      lid: diagnostics?.lid ?? null,
      resolvedRecipientJid: jid,
      messageText: diagnostics?.messageText ?? text,
      mediaAsset: diagnostics?.mediaAsset ?? (media ? { mimeType: media.mimeType, fileName: media.fileName ?? null } : null),
      applicationIdempotencyKey: idempotencyKey,
      transportMessageId,
    };
    this.logger.debug(
      {
        campaignId: diagnostics?.campaignId,
        targetId: diagnostics?.targetId,
        slot: diagnostics?.slot ?? null,
        instanceId,
        contactId: diagnostics?.contactId,
        storedPhone: diagnostics?.storedPhone ?? null,
        normalizedPhone: diagnostics?.normalizedPhone ?? null,
        canonicalJid: diagnostics?.canonicalJid ?? null,
        pnJid: diagnostics?.pnJid ?? null,
        lid: diagnostics?.lid ?? null,
        resolvedSendJid: diagnostics?.resolvedSendJid ?? jid,
        socketUserJid,
        connectionState,
        payloadType,
        sendStartedAt: new Date(startedAt).toISOString(),
      },
      "private provider send started",
    );
    const voice = media?.audioMode === "PTT" && media.mimeType.startsWith("audio/") ? await voiceDetails(media.data) : undefined;
    const content = !media
      ? { text }
      : media.mediaKind === "STICKER"
        ? { sticker: media.data }
      : media.mimeType.startsWith("image/")
        ? {
            image: media.data,
            mimetype: media.mimeType as `image/${string}`,
            ...(text ? { caption: text } : {}),
          }
        : media.mimeType.startsWith("video/")
          ? {
              video: media.data,
              mimetype: media.mimeType as `video/${string}`,
              ...(text ? { caption: text } : {}),
            }
          : media.mimeType.startsWith("audio/")
          ? {
              audio: media.data,
              mimetype: media.mimeType,
              ...(media.audioMode === "PTT" ? { ptt: true } : {}),
              ...(voice ?? {}),
            }
          : {
              document: media.data,
              mimetype: media.mimeType,
              fileName: media.fileName ?? "documento",
              ...(text ? { caption: text } : {}),
            };
    const sendOne = async (payload: typeof content, messageId: string) => {
      const sendTrace = { ...trace, transportMessageId: messageId };
      this.logger.info(
        { ...sendTrace, phase: "before_sendMessage", providerReturn: null, providerMessageId: null },
        "private send trace",
      );
      const message = await managed.socket.sendMessage(jid, payload, { messageId, ...(diagnostics?.quoted ? { quoted: diagnostics.quoted } : {}) });
      const returnedId = message?.key.id;
      const providerRemoteJid = message?.key.remoteJid ?? null;
      this.logger.debug(
        {
          campaignId: diagnostics?.campaignId,
          targetId: diagnostics?.targetId,
          slot: diagnostics?.slot ?? null,
          instanceId,
          contactId: diagnostics?.contactId,
          resolvedSendJid: jid,
          providerReturned: Boolean(returnedId?.trim()),
          providerMessageId: returnedId ?? null,
          providerRemoteJid,
          fromMe: message?.key.fromMe ?? null,
          sendStartedAt: new Date(startedAt).toISOString(),
          sendFinishedAt: new Date().toISOString(),
        },
        "private provider send returned",
      );
      this.logger.info(
        {
          ...sendTrace,
          phase: "after_sendMessage",
          providerReturn: { messageId: returnedId ?? null, remoteJid: providerRemoteJid, fromMe: message?.key.fromMe ?? null },
          providerMessageId: returnedId ?? null,
        },
        "private send trace",
      );
      if (!returnedId) throw new Error("Baileys não retornou um identificador de mensagem.");
      return { message, messageId: returnedId, providerRemoteJid };
    };
    try {
      const isAudioWithText = Boolean(media?.mimeType.startsWith("audio/") && text.trim());
      if (isAudioWithText) await sendOne({ text }, transportMessageId);
      const result = await sendOne(
        content,
        isAudioWithText ? deriveTransportMessageId(`${idempotencyKey}:audio`) : transportMessageId,
      );

      return {
        messageId: result.messageId,
        latencyMs: Date.now() - startedAt,
        remoteJid: result.providerRemoteJid,
        fromMe: result.message?.key.fromMe ?? null,
      };
    } catch (error) {
      this.logger.warn(
        {
          campaignId: diagnostics?.campaignId,
          targetId: diagnostics?.targetId,
          slot: diagnostics?.slot ?? null,
          instanceId,
          contactId: diagnostics?.contactId,
          resolvedSendJid: jid,
          sendStartedAt: new Date(startedAt).toISOString(),
          error: error instanceof Error ? error.message : "falha desconhecida",
        },
        "private provider send failed",
      );
      throw error;
    }
  }

  public async stop(instanceId: string, releaseLease = true): Promise<void> {
    const managed = this.sessions.get(instanceId);
    if (!managed) {
      if (releaseLease) await this.leases.release(instanceId, this.workerId);
      return;
    }

    managed.isStopping = true;
    clearInterval(managed.renewTimer);
    if (managed.reconciliationTimer) clearInterval(managed.reconciliationTimer);
    if (managed.historyReconciliationTimer) clearTimeout(managed.historyReconciliationTimer);
    if (managed.contactFlushTimer) clearTimeout(managed.contactFlushTimer);
    managed.pendingContactWrites.clear();
    for (const dispose of managed.eventDisposers.splice(0)) dispose();
    this.sessions.delete(instanceId);
    await managed.socket.end(new Error("sessão encerrada pelo orquestrador"));
    if (releaseLease) await this.leases.release(instanceId, this.workerId);
  }

  public async close(): Promise<void> {
    await Promise.all(
      [...this.sessions.keys()].map((instanceId) => this.stop(instanceId)),
    );
  }

  private async renewLease(instanceId: string): Promise<void> {
    const renewed = await this.leases.renew(
      instanceId,
      this.workerId,
      this.leaseTtlMs,
    );
    if (!renewed) {
      this.logger.warn(
        { instanceId, workerId: this.workerId },
        "lease da instância perdido; encerrando socket",
      );
      await this.audit.record({
        event: "instance.lease_lost",
        level: "WARN",
        instanceId,
        payload: { workerId: this.workerId },
      });
      await this.stop(instanceId, false);
    }
  }

  private async handleConnectionUpdate(
    instanceId: string,
    managed: ManagedSession,
    update: {
      connection?: "open" | "connecting" | "close";
      qr?: string;
      lastDisconnect?: { error?: unknown };
    },
  ): Promise<void> {
    const generation = managed.generation;
    const isCurrent = () => this.sessions.get(instanceId) === managed &&
      managed.generation === generation && !managed.isStopping;
    if (!isCurrent()) return;

    if (update.qr) {
      await this.db.instance.updateMany({
        where: { id: instanceId, leaseOwner: this.workerId },
        data: {
          status: "QR_REQUIRED",
          connectionQr: update.qr,
          qrUpdatedAt: new Date(),
          lastConnectionError: null,
          lastActivityAt: new Date(),
        },
      });
      if (!isCurrent()) return;
      await this.audit.record({ event: "instance.qr_required", instanceId });
      if (!isCurrent()) return;
    }

    if (update.connection === "open") {
      managed.isReady = true;
      managed.liveAlertsEnabled = false;
      managed.syncStatus = "SYNCING";
      managed.sessionOpenedAt = new Date();
      managed.baselineEstablishedAt = null;
      const connectedAccountJid = managed.socket.user?.id
        ? canonicalJid(managed.socket.user.id)
        : null;
      if (connectedAccountJid && managed.scope && managed.scope.accountJid !== connectedAccountJid) {
        // A socket generation must never change ownership in place.  The
        // reconnect path creates a new ManagedSession; a late open event from
        // another account is therefore stale and must not rewrite the scope.
        this.logger.warn({ instanceId, previousAccount: managed.scope.accountJid, connectedAccountJid }, "BAILEYS_SESSION_SCOPE_SWITCH_REJECTED");
        managed.isReady = false;
        managed.syncStatus = "ERROR";
        return;
      }
      if (connectedAccountJid && !managed.scope) {
        managed.scope = createSessionScope(instanceId, connectedAccountJid);
      }
      managed.accountIdentityJid = connectedAccountJid;
      const isCurrentAccount = () => isCurrent() && Boolean(connectedAccountJid) &&
        managed.accountIdentityJid === connectedAccountJid &&
        canonicalJid(managed.socket.user?.id ?? "") === connectedAccountJid;
      if (!connectedAccountJid) {
        managed.isReady = false;
        managed.syncStatus = "ERROR";
        return;
      }
      const phoneNumber =
        jidPhone(connectedAccountJid ?? undefined) ??
        managed.socket.user?.id.split(":")[0] ??
        null;
      const previousIdentity = await this.db.instance.findUnique({
        where: { id: instanceId },
        select: {
          connectedAccountJid: true,
          connectedAccountPhone: true,
          accountIdentityChangedAt: true,
          lastConnectedAt: true,
        },
      });
      if (!isCurrentAccount()) return;
      managed.offlineCatchupSince = previousIdentity?.lastConnectedAt ?? managed.offlineCatchupSince;
      const connectedAccountName = managed.socket.user?.name ?? null;
      const identityChanged = Boolean(
        connectedAccountJid &&
          previousIdentity?.connectedAccountJid !== connectedAccountJid,
      );
      const accountIdentityChangedAt = identityChanged
        ? new Date()
        : previousIdentity?.accountIdentityChangedAt ?? null;
      if (
        connectedAccountJid &&
        previousIdentity?.connectedAccountJid &&
        previousIdentity.connectedAccountJid !== connectedAccountJid
      ) {
        const list = await this.db.recipientList.findUnique({
          where: { instanceId },
          select: { id: true },
        });
        if (!isCurrentAccount()) return;
        const cleanup = await this.db.$transaction(async (tx) => {
          const assertCurrentAccount = () => {
            if (!isCurrentAccount()) throw new Error("Stale WhatsApp session generation");
          };
          assertCurrentAccount();
          const whatsappContacts = await tx.whatsAppContact.updateMany({
            where: { instanceId, sourceAccountJid: previousIdentity.connectedAccountJid },
            data: { enabled: false },
          });
          assertCurrentAccount();
          const privateCampaigns = await tx.campaign.updateMany({
            where: { targetInstanceId: instanceId, status: "RUNNING" },
            data: { status: "PAUSED" },
          });
          assertCurrentAccount();
          const recipientLinks = list
            ? await tx.recipientListMember.updateMany({
                where: {
                  listId: list.id,
                  source: { in: ["WHATSAPP", "WHATSAPP_SYNC"] },
                  sourceAccountJid: previousIdentity.connectedAccountJid,
                },
                data: { sourceAccountJid: null, campaignStatus: "CANDIDATE" },
              })
            : { count: 0 };
          assertCurrentAccount();
          const manualLinks = list
            ? await tx.recipientListMember.updateMany({
                where: {
                  listId: list.id,
                  source: { notIn: ["WHATSAPP", "WHATSAPP_SYNC"] },
                  sourceAccountJid: previousIdentity.connectedAccountJid,
                },
                data: { sourceAccountJid: null, campaignStatus: "CANDIDATE" },
              })
            : { count: 0 };
          assertCurrentAccount();
          const defaultGroups = await tx.instanceDefaultGroup.updateMany({
            where: {
              instanceId,
              sourceAccountJid: previousIdentity.connectedAccountJid,
            },
            data: { sourceAccountJid: null },
          });
          assertCurrentAccount();
          const monitoredGroups = await tx.instanceMonitoredGroup.updateMany({
            where: {
              instanceId,
              sourceAccountJid: previousIdentity.connectedAccountJid,
            },
            data: { sourceAccountJid: null },
          });
          assertCurrentAccount();
          return {
            whatsappContactsRemoved: whatsappContacts.count,
            recipientLinksRemoved: recipientLinks.count,
            manualLinksReset: manualLinks.count,
            privateCampaignsPaused: privateCampaigns.count,
            defaultGroupsRemoved: defaultGroups.count,
            monitoredGroupsRemoved: monitoredGroups.count,
          };
        });
        if (!isCurrentAccount()) return;
        await this.audit.record({
          event: "instance.account_identity_changed",
          level: "WARN",
          instanceId,
          payload: {
            previousAccountJid: previousIdentity.connectedAccountJid,
            previousAccountPhone: previousIdentity.connectedAccountPhone,
            connectedAccountJid,
            connectedAccountPhone: phoneNumber,
            automaticLinksCleared: true,
            ...cleanup,
          },
        });
        if (!isCurrentAccount()) return;
      }
      const instanceUpdate = await this.db.instance.updateMany({
        where: {
          id: instanceId,
          leaseOwner: this.workerId,
          connectedAccountJid: previousIdentity?.connectedAccountJid ?? null,
        },
        data: {
          status: "READY",
          phoneNumber,
          connectedAccountJid,
          connectedAccountPhone: phoneNumber,
          connectedAccountName,
          accountName: connectedAccountName,
          accountIdentityChangedAt,
          // A restriction belongs to the number that took it, not to the slot.
          ...(identityChanged ? { multiSendHoldReason: null, multiSendHoldUntil: null, multiSendHeldAt: null, multiSendAutoPacePercent: 100 } : {}),
          lastConnectedAt: new Date(),
          lastActivityAt: new Date(),
          connectionQr: null,
          qrUpdatedAt: null,
          lastConnectionError: null,
          consecutiveFailures: 0,
        },
      });
      if (!isCurrentAccount() || instanceUpdate.count === 0) return;
      // Older versions held a chip after a disconnect; connected again, it sends.
      await this.db.instance.updateMany({
        where: { id: instanceId, multiSendHoldReason: { in: ["SESSION_REMOVED", "ACCOUNT_BLOCKED"] } },
        data: { multiSendHoldReason: null, multiSendHoldUntil: null, multiSendHeldAt: null },
      }).catch((error: unknown) => this.logger.warn({ error, instanceId }, "falha ao liberar o chip reconectado no multi"));
      await this.audit.record({
        event: "instance.connected",
        instanceId,
        payload: { phoneNumber },
      });
      if (!isCurrentAccount()) return;
      void (async () => {
        try {
          await this.hydrateContactCatalog(instanceId, managed, generation, connectedAccountJid);
          if (!isCurrentAccount()) return;
          await this.establishLiveBaseline(instanceId, managed);
          if (!isCurrentAccount()) return;
          await this.unreadReconciliationHandler?.(instanceId, "ready");
          if (!isCurrentAccount()) return;
          managed.baselineEstablishedAt = new Date();
          managed.liveAlertsEnabled = true;
          managed.syncStatus = "READY";
          managed.lastReconciledAt = managed.baselineEstablishedAt;
          if (managed.reconciliationTimer) clearInterval(managed.reconciliationTimer);
          // Do not run a background contact/unread reconciliation loop.  The
          // Central reads snapshots only; a sync is explicit and operator-driven.
          managed.reconciliationTimer = null;
          this.logger.info(
            {
              instanceId,
              accountIdentity: connectedAccountJid,
              sessionOpenedAt: managed.sessionOpenedAt?.toISOString() ?? null,
              baselineEstablishedAt: managed.baselineEstablishedAt.toISOString(),
              historyMessageCount: managed.historyMessageCount,
              liveMessageCount: managed.liveMessageCount,
            },
            "BAILEYS_LIVE_BASELINE_ESTABLISHED",
          );
        } catch (error: unknown) {
          if (this.sessions.get(instanceId) === managed && !managed.isStopping)
            managed.syncStatus = "DEGRADED";
          this.logger.warn(
            { error, instanceId },
            "falha ao hidratar/reconciliar catálogo privado após conexão",
          );
        }
      })();
      return;
    }

    if (update.connection === "close") {
      managed.isReady = false;
      managed.liveAlertsEnabled = false;
      managed.syncStatus = "DEGRADED";
      managed.baselineEstablishedAt = null;
      const code = getDisconnectCode(update.lastDisconnect?.error);
      if (code === DisconnectReason.restartRequired) {
        await this.audit.record({
          event: "instance.reconnect_requested",
          level: "INFO",
          instanceId,
          payload: { code, reason: "baileys_restart_required" },
        });
        if (!isCurrent()) return;
        await this.restartAfterBaileysRequest(instanceId);
        return;
      }
      const permanent =
        code === DisconnectReason.loggedOut ||
        code === DisconnectReason.forbidden;
      await this.updateStatus(
        instanceId,
        permanent ? "LOGGED_OUT" : "DEGRADED",
      );
      // No hold here: a disconnected chip can't send anyway, its leftovers
      // leave the campaign after 10 min offline, and once it connects again
      // (same number) it is a working chip. A hold here kept good chips out.
      if (!isCurrent()) return;
      await this.audit.record({
        event: "instance.disconnected",
        level: permanent ? "WARN" : "ERROR",
        instanceId,
        payload: { code, permanent },
      });
      if (!isCurrent()) return;
      await this.stop(instanceId);
    }
  }

  private async restartAfterBaileysRequest(instanceId: string): Promise<void> {
    await this.stop(instanceId);
    await this.db.instance.updateMany({
      where: { id: instanceId, enabled: true },
      data: {
        status: "CONNECTING",
        connectionQr: null,
        qrUpdatedAt: null,
        lastConnectionError: null,
        lastActivityAt: new Date(),
      },
    });

    try {
      await this.connect(instanceId, false);
    } catch (error) {
      this.logger.error(
        { error, instanceId },
        "falha ao reiniciar sessão após solicitação do Baileys",
      );
    }
  }

  private async updateStatus(
    instanceId: string,
    status: InstanceStatus,
  ): Promise<void> {
    await this.db.instance.updateMany({
      where: { id: instanceId, leaseOwner: this.workerId },
      data: {
        status,
        ...(status === "DEGRADED" || status === "LOGGED_OUT"
          ? { lastDisconnectedAt: new Date(), lastActivityAt: new Date() }
          : { lastActivityAt: new Date() }),
        ...(status === "DEGRADED"
          ? { consecutiveFailures: { increment: 1 } }
          : {}),
        ...(status === "DEGRADED" || status === "LOGGED_OUT"
          ? {
              connectionQr: null,
              qrUpdatedAt: null,
              lastConnectionError: `Código de desconexão: ${status}`,
            }
          : {}),
      },
    });
  }

  private async resolveGroupName(
    managed: ManagedSession,
    groupId: string,
  ): Promise<string> {
    const canonical = canonicalJid(groupId);
    const cached = managed.groupNames.get(canonical);
    if (cached) return cached;
    try {
      const metadata = await managed.socket.groupMetadata(groupId);
      const name = metadata.subject?.trim() || groupId;
      managed.groupNames.set(canonical, name);
      return name;
    } catch (error) {
      this.logger.debug(
        { error, groupId },
        "nome do grupo indisponível durante captura",
      );
      return groupId;
    }
  }

  /**
   * Reconciles the unread counters for a live account without marking the
   * persisted history as read. The dashboard establishes its own silent
   * notification baseline, so reconnecting the socket must not discard
   * notifications received while the UI was closed.
   */
  private async establishLiveBaseline(
    instanceId: string,
    managed: ManagedSession,
  ): Promise<void> {
    const accountIdentityJid = managed.scope?.accountJid ?? null;
    const cutoff = managed.sessionOpenedAt ?? new Date();
    if (!accountIdentityJid) return;

    const result = await this.db.$transaction(async (tx) => {
      const conversations = await tx.conversation.findMany({
        where: { instanceId, accountIdentityJid },
        select: { id: true },
      });
      const unreadRows = conversations.length
        ? await tx.inboundMessage.groupBy({
            by: ["conversationId"],
            where: {
              instanceId,
              conversationId: { in: conversations.map((conversation) => conversation.id) },
              fromMe: false,
              readAt: null,
            },
            _count: { _all: true },
          })
        : [];
      const unreadByConversation = new Map(
        unreadRows.map((row) => [row.conversationId, row._count._all]),
      );
      for (const conversation of conversations) {
        await tx.conversation.update({
          where: { id: conversation.id },
          data: { unreadCount: unreadByConversation.get(conversation.id) ?? 0 },
        });
      }
      return {
        historicalMessagesMarkedRead: 0,
        conversationsRebased: conversations.length,
        notificationsSilenced: 0,
      };
    }, { maxWait: 10_000, timeout: 30_000 });
    await this.audit.record({
      event: "inbox.live_baseline_established",
      instanceId,
      payload: {
        accountIdentityJid,
        cutoff: cutoff.toISOString(),
        offlineCatchupSince: managed.offlineCatchupSince?.toISOString() ?? null,
        ...result,
      },
    });
  }

  private async recordOperationalNotification(input: {
    instanceId: string;
    sourceType: "PRIVATE" | "GROUP";
    fromMe: boolean;
    conversationKey: string;
    displayName: string;
    preview: string;
    timestamp: Date;
    accountIdentityJid: string;
    generation: number;
  }): Promise<void> {
    const managed = this.sessions.get(input.instanceId);
    const accountIdentityJid = input.accountIdentityJid;
    if (input.fromMe || !managed || !this.isCurrentSession(input.instanceId, managed, input.generation, accountIdentityJid))
      return;
    const key = {
      instanceId: input.instanceId,
      accountIdentityJid,
      sourceType: input.sourceType,
      conversationKey: input.conversationKey,
    };
    const current = await this.db.operationalNotification.findUnique({
      where: { instanceId_accountIdentityJid_sourceType_conversationKey: key },
      select: { lastMessageAt: true },
    });
    // A late, older message increments the count without replacing the
    // newest preview/time shown for this alert.
    const isNewest = !current || input.timestamp >= current.lastMessageAt;
    await this.db.operationalNotification.upsert({
      where: {
        instanceId_accountIdentityJid_sourceType_conversationKey: key,
      },
      create: {
        instanceId: input.instanceId,
        accountIdentityJid,
        sourceType: input.sourceType,
        conversationKey: input.conversationKey,
        displayName: input.displayName.slice(0, 200),
        preview: input.preview.slice(0, 2_000),
        unreadCount: 1,
        lastMessageAt: input.timestamp,
      },
      update: {
        displayName: input.displayName.slice(0, 200),
        unreadCount: { increment: 1 },
        seenAt: null,
        ...(isNewest ? { preview: input.preview.slice(0, 2_000), lastMessageAt: input.timestamp } : {}),
      },
    });
  }

  private async applyProviderMessageDeletion(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentityJid: string,
    event: BaileysEventMap["messages.delete"],
  ): Promise<void> {
    if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
    const keys = "keys" in event ? event.keys : [];
    const deleteAllJid = "all" in event && event.all ? canonicalJid(event.jid) : null;
    const targets: Array<{ id?: string; remoteJid?: string; fromMe?: boolean }> = keys
      .filter((key) => Boolean(key.id))
      .map((key) => ({
        ...(key.id ? { id: key.id } : {}),
        ...(key.remoteJid ? { remoteJid: canonicalJid(key.remoteJid) } : {}),
        ...(typeof key.fromMe === "boolean" ? { fromMe: key.fromMe } : {}),
      }));
    if (deleteAllJid && isPrivateUserJid(deleteAllJid)) targets.push({ remoteJid: deleteAllJid });

    for (const target of targets) {
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      if (target.remoteJid && !isPrivateUserJid(target.remoteJid)) continue;
      const messageWhere = {
        instanceId,
        ...(target.id ? { providerMessageId: target.id } : {}),
        ...(target.remoteJid ? { remoteJid: target.remoteJid } : {}),
        ...(target.fromMe === undefined ? {} : { fromMe: target.fromMe }),
        conversation: { accountIdentityJid },
      };
      const previous = await this.db.inboundMessage.findMany({
        where: messageWhere,
        select: { id: true, conversationId: true, timestamp: true, remoteJid: true },
        take: target.id ? 1 : 10_000,
      });
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      if (previous.length === 0) continue;
      await this.db.inboundMessage.updateMany({
        where: messageWhere,
        data: {
          text: "Mensagem apagada",
          caption: null,
          status: "DELETED",
          mediaData: null,
          mediaMimeType: null,
          mediaFileName: null,
          mediaMetadata: Prisma.JsonNull,
        },
      });
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      for (const conversationId of new Set(previous.map((message) => message.conversationId))) {
        const conversation = await this.db.conversation.findFirst({
          where: { id: conversationId, instanceId, accountIdentityJid },
          select: { id: true, lastMessageAt: true },
        });
        if (!conversation || !this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) continue;
        const deletedLastMessage = previous.some((message) =>
          message.conversationId === conversationId &&
          (!conversation.lastMessageAt || message.timestamp >= conversation.lastMessageAt),
        );
        if (deletedLastMessage)
          await this.db.conversation.updateMany({
            where: { id: conversationId, instanceId, accountIdentityJid },
            data: { lastText: "Mensagem apagada" },
          });
      }
      const remoteJid = target.remoteJid ?? previous[0]?.remoteJid;
      if (remoteJid && isPrivateUserJid(remoteJid))
        await this.db.operationalNotification.updateMany({
          where: { instanceId, accountIdentityJid, sourceType: "PRIVATE", conversationKey: remoteJid },
          data: { preview: "Mensagem apagada" },
        });
    }
  }

  private async applyProviderReactions(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentityJid: string,
    events: BaileysEventMap["messages.reaction"],
  ): Promise<void> {
    for (const event of events) {
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const targetMessageId = event.key?.id?.trim();
      const reactionMessage = event.reaction as typeof event.reaction & {
        key?: WAMessageKey | null;
        text?: string | null;
      };
      if (!targetMessageId || !reactionMessage.key) continue;
      const sender = reactionMessage.key.fromMe
        ? accountIdentityJid
        : canonicalJid(reactionMessage.key.participant ?? reactionMessage.key.remoteJid ?? "");
      if (!sender) continue;
      await applyPrivateReaction(
        this.db,
        instanceId,
        accountIdentityJid,
        targetMessageId,
        sender,
        reactionMessage.text ?? "",
      );
    }
  }

  private async applyGroupMetadataBatch(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentityJid: string,
    updates: readonly Partial<GroupMetadata>[],
    includeNew: boolean,
  ): Promise<void> {
    for (const update of updates) {
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const groupId = update.id ? canonicalJid(update.id) : "";
      if (!groupId.endsWith("@g.us")) continue;
      this.invalidateContactPhoto(managed, groupId, "changed");
      const existingGroups = managed.groupCatalog?.groups ?? [];
      const previous = existingGroups.find((group) => canonicalJid(group.id) === groupId);
      const subject = update.subject?.trim();
      const name = subject || previous?.name || managed.groupNames.get(groupId) || groupId;
      if (subject) managed.groupNames.set(groupId, name);
      const ownParticipant = update.participants?.find((participant) => {
        const participantJid = canonicalJid(participant.id ?? "");
        return participantJid === accountIdentityJid ||
          Boolean(jidPhone(participantJid) && jidPhone(participantJid) === jidPhone(accountIdentityJid));
      });
      const canPost = update.announce === false
        ? true
        : update.announce === true && update.participants
          ? ownParticipant?.admin === "admin" || ownParticipant?.admin === "superadmin"
          : previous?.canPost ?? true;
      const summary: GroupSummary = {
        id: groupId,
        name,
        canPost,
        unavailableReason: canPost ? null : "Somente administradores podem publicar neste grupo.",
        participantCount: update.participants?.length ?? previous?.participantCount ?? 0,
      };
      if (managed.groupCatalog && (previous || includeNew)) {
        const groups = previous
          ? existingGroups.map((group) => canonicalJid(group.id) === groupId ? summary : group)
          : [...existingGroups, summary];
        managed.groupCatalog = {
          groups: groups.sort((left, right) => left.name.localeCompare(right.name, "pt-BR")),
          expiresAt: Date.now() + 5 * 60_000,
        };
      }
      if (!subject) continue;
      await Promise.all([
        this.db.instanceDefaultGroup.updateMany({
          where: { instanceId, groupId, sourceAccountJid: accountIdentityJid },
          data: { groupName: name },
        }),
        this.db.instanceMonitoredGroup.updateMany({
          where: { instanceId, groupId, sourceAccountJid: accountIdentityJid },
          data: { groupName: name },
        }),
      ]);
    }
  }

  private async refreshGroupAfterParticipantUpdate(
    instanceId: string,
    managed: ManagedSession,
    generation: number,
    accountIdentityJid: string,
    update: BaileysEventMap["group-participants.update"],
  ): Promise<void> {
    const groupId = canonicalJid(update.id);
    const ownPhone = jidPhone(accountIdentityJid);
    const currentAccountWasRemoved = update.action === "remove" && update.participants.some((participant) => {
      const participantJid = canonicalJid(participant.id ?? "");
      return participantJid === accountIdentityJid || Boolean(ownPhone && jidPhone(participantJid) === ownPhone);
    });
    if (currentAccountWasRemoved) {
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      if (managed.groupCatalog)
        managed.groupCatalog = {
          groups: managed.groupCatalog.groups.filter((group) => canonicalJid(group.id) !== groupId),
          expiresAt: Date.now() + 5 * 60_000,
        };
      await Promise.all([
        this.db.instanceDefaultGroup.updateMany({
          where: { instanceId, groupId, sourceAccountJid: accountIdentityJid },
          data: { sourceAccountJid: null },
        }),
        this.db.instanceMonitoredGroup.updateMany({
          where: { instanceId, groupId, sourceAccountJid: accountIdentityJid },
          data: { sourceAccountJid: null },
        }),
      ]);
      return;
    }
    const metadata = await managed.socket.groupMetadata(groupId);
    if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
    await this.applyGroupMetadataBatch(instanceId, managed, generation, accountIdentityJid, [metadata], true);
  }

  private async capturePromotionMessages(
    instanceId: string,
    messages: readonly IncomingMessage[],
    allowNotifications = true,
    expectedOwner?: SessionEventOwner,
  ): Promise<void> {
    const managed = this.sessions.get(instanceId);
    if (!managed || managed.isStopping) return;
    const accountIdentityJid = expectedOwner?.accountIdentityJid ?? managed.scope?.accountJid ?? null;
    const generation = expectedOwner?.generation ?? managed.generation;
    if (!accountIdentityJid || !this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;

    for (const incoming of messages) {
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const remoteJid = incoming.key.remoteJid
        ? canonicalJid(incoming.key.remoteJid)
        : null;
      const providerMessageId = incoming.key.id?.trim() || null;
      if (
        !remoteJid?.endsWith("@g.us") ||
        !providerMessageId ||
        !incoming.message
      )
        continue;

      const message = unwrapMessage(incoming.message);
      const cardText = contactCardText(message);
      const textContent =
        message.conversation?.trim() ||
        message.extendedTextMessage?.text?.trim() ||
        cardText ||
        null;
      const mediaCandidate = findInboundMedia(message);
      const media = mediaCandidate?.value ?? null;
      const caption = media?.caption?.trim() || null;
      const hasMedia = Boolean(mediaCandidate);
      if (!textContent && !caption && !hasMedia) continue;

      const messageType = message.extendedTextMessage?.text
        ? "EXTENDED_TEXT"
        : message.conversation || cardText
          ? "TEXT"
          : message.imageMessage
            ? "IMAGE"
            : message.videoMessage || message.ptvMessage
              ? "VIDEO"
              : message.documentMessage
                ? "DOCUMENT"
                : message.audioMessage
                  ? "AUDIO"
                  : "STICKER";
      const timestamp = Number(
        incoming.messageTimestamp?.toString() ?? Math.floor(Date.now() / 1_000),
      );
      const messageTimestamp =
        Number.isSafeInteger(timestamp) && timestamp > 0
          ? new Date(timestamp * 1_000)
          : new Date();
      const preview = (textContent ?? caption ?? `[${messageType}]`)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 500);
      const mediaSizeRaw = media?.fileLength ?? null;
      const mediaSizeBytes =
        mediaSizeRaw === null || mediaSizeRaw === undefined
          ? null
          : Number(mediaSizeRaw);
      const mediaMimeType = mediaCandidate ? safeInboundMimeType(mediaCandidate) : null;
      let downloadedMedia: DownloadedInboundMedia | null = null;
      if (allowNotifications && mediaCandidate) {
        try {
          downloadedMedia = await downloadInboundMedia(instanceId, accountIdentityJid, providerMessageId, mediaCandidate);
        } catch (error) {
          this.logger.warn({ instanceId, providerMessageId, mediaType: mediaCandidate.type, error, errorMessage: error instanceof Error ? `${error.message}${(error as { cause?: { code?: string; message?: string } }).cause ? ` (${(error as { cause?: { code?: string; message?: string } }).cause?.code ?? ""} ${(error as { cause?: { code?: string; message?: string } }).cause?.message ?? ""})` : ""}` : String(error) }, "INBOUND_MEDIA_DOWNLOAD_FAILED");
        }
      }
      const deferredDescriptor = mediaCandidate ? deferredMediaDescriptor(mediaCandidate) : null;
      const deferredDownload = !downloadedMedia && deferredDescriptor && this.authCrypto
        ? this.authCrypto.encrypt(deferredDescriptor)
        : undefined;
      const mediaMetadata = mediaCandidate
        ? {
            mimeType: mediaMimeType,
            fileName: media?.fileName?.slice(0, 255) ?? null,
            fileLength: mediaSizeRaw === null ? null : String(mediaSizeRaw),
            ...(mediaCandidate.isVideoNote ? { isVideoNote: true } : {}),
            ...(deferredDownload ? { deferredDownload } : {}),
          }
        : undefined;
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const senderJid = incoming.key.participant
        ? canonicalJid(incoming.key.participant)
        : incoming.key.remoteJidAlt
          ? canonicalJid(incoming.key.remoteJidAlt)
          : null;
      const fromMe = incoming.key.fromMe === true;
      this.logger.info(
        { instanceId, providerMessageId, remoteJid, fromMe, messageType },
        "MESSAGE_UPSERT",
      );
      const groupName = await this.resolveGroupName(managed, remoteJid);
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const existingSource = await this.db.promotionSourceMessage.findUnique({
        where: {
          instanceId_providerMessageId: { instanceId, providerMessageId },
        },
        select: { id: true },
      });
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      await this.db.promotionSourceMessage.upsert({
        where: {
          instanceId_providerMessageId: { instanceId, providerMessageId },
        },
        create: {
          instanceId,
          accountIdentityJid,
          groupId: remoteJid,
          groupName,
          providerMessageId,
          messageTimestamp,
          messageType,
          preview,
          textContent: textContent ?? null,
          caption,
          hasMedia,
          senderJid,
          fromMe,
          direction: fromMe ? "SELF" : "INCOMING",
          mediaMimeType: downloadedMedia?.mimeType ?? mediaMimeType,
          mediaFileName: downloadedMedia?.fileName ?? media?.fileName?.slice(0, 255) ?? null,
          mediaSizeBytes: downloadedMedia?.sizeBytes ?? (Number.isSafeInteger(mediaSizeBytes) ? mediaSizeBytes : null),
          mediaAvailable: Boolean(downloadedMedia || deferredDownload),
          ...(mediaMetadata ? { mediaMetadata } : {}),
          ...(downloadedMedia
            ? {
                mediaStorageKey: downloadedMedia.storageKey,
                mediaMimeType: downloadedMedia.mimeType,
                mediaSizeBytes: downloadedMedia.sizeBytes,
              }
            : {}),
          // Replies inside a group keep the quoted provider id for "jump to".
          quotedMessageId: quotedReferenceFromMessage(incoming.message)?.providerMessageId ?? null,
        },
        update: {
          accountIdentityJid,
          groupName,
          messageTimestamp,
          preview,
          textContent: textContent ?? null,
          caption,
          hasMedia,
          senderJid,
          fromMe,
          direction: fromMe ? "SELF" : "INCOMING",
          mediaMimeType: downloadedMedia?.mimeType ?? mediaMimeType,
          mediaFileName: downloadedMedia?.fileName ?? media?.fileName?.slice(0, 255) ?? null,
          mediaSizeBytes: Number.isSafeInteger(mediaSizeBytes)
            ? downloadedMedia?.sizeBytes ?? mediaSizeBytes
            : downloadedMedia?.sizeBytes ?? null,
          ...(mediaMetadata ? { mediaMetadata } : {}),
          ...(deferredDownload ? { mediaAvailable: true } : {}),
          ...(downloadedMedia
            ? {
                mediaStorageKey: downloadedMedia.storageKey,
                mediaMimeType: downloadedMedia.mimeType,
                mediaSizeBytes: downloadedMedia.sizeBytes,
                mediaAvailable: true,
              }
            : {}),
        },
      });
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const offlineCatchup = isOfflineCatchupMessage({ allowAlerts: allowNotifications, fromMe, providerSeconds: timestamp, since: managed.offlineCatchupSince });
      if ((allowNotifications || offlineCatchup) && !existingSource && !fromMe) {
        const [monitoring, monitoredCount, preferences] = await Promise.all([
          this.db.instanceMonitoredGroup.findUnique({
            where: { instanceId_groupId: { instanceId, groupId: remoteJid } },
            select: { id: true },
          }),
          this.db.instanceMonitoredGroup.count({ where: { instanceId } }),
          this.db.instance.findUnique({
            where: { id: instanceId },
            select: { notifyMonitoredGroups: true },
          }),
        ]);
        // With group alerts enabled, an account that has not narrowed the
        // list to specific monitored groups is alerted for every group (the
        // behavior operators relied on); a configured list still restricts it.
        if (preferences?.notifyMonitoredGroups && (monitoring || monitoredCount === 0)) {
          await this.recordOperationalNotification({
            instanceId,
            sourceType: "GROUP",
            fromMe,
            conversationKey: remoteJid,
            displayName: groupName,
            preview,
            timestamp: messageTimestamp,
            accountIdentityJid,
            generation,
          });
        }
      }
    }
  }

  private async capturePrivateMessages(
    instanceId: string,
    messages: readonly IncomingMessage[],
    allowAlerts = true,
    expectedOwner?: SessionEventOwner,
  ): Promise<void> {
    const managed = this.sessions.get(instanceId);
    const accountIdentityJid = expectedOwner?.accountIdentityJid ?? managed?.scope?.accountJid ?? null;
    const generation = expectedOwner?.generation ?? managed?.generation;
    const accountIdentityPhone = jidPhone(accountIdentityJid ?? undefined);
    // A message without a live owner must remain out of the current inbox;
    // assigning it to a slot would recreate the old-account leakage.
    if (!managed || !accountIdentityJid || generation === undefined || !this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
    for (const incoming of messages) {
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const resolved = resolvePrivateMessage(incoming.key);
      const providerMessageId = incoming.key.id?.trim() || null;
      if (isStatusBroadcast(incoming.key) || !resolved || !providerMessageId || !incoming.message) continue;
      const { remoteJid, conversationJid, phoneJid } = resolved;
      const message = unwrapMessage(incoming.message);
      if (message.reactionMessage?.key?.id) {
        await applyPrivateReaction(this.db, instanceId, accountIdentityJid, message.reactionMessage.key.id,
          incoming.key.fromMe ? accountIdentityJid : canonicalJid(incoming.key.participant ?? remoteJid), message.reactionMessage.text ?? "");
        if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
        continue;
      }
      const cardText = contactCardText(message);
      const textContent =
        message.conversation?.trim() ||
        message.extendedTextMessage?.text?.trim() ||
        cardText ||
        null;
      const mediaCandidate = findInboundMedia(message);
      const media = mediaCandidate?.value ?? null;
      const caption = media?.caption?.trim() || null;
      const hasMedia = Boolean(mediaCandidate);
      const timestamp = Number(
        incoming.messageTimestamp?.toString() ?? 0,
      );
      const hasProviderTimestamp = Number.isSafeInteger(timestamp) && timestamp > 0;
      const messageTimestamp = hasProviderTimestamp
        ? new Date(timestamp * 1_000)
        : new Date();
      const offlineCatchupMessage = isOfflineCatchupMessage({ allowAlerts, fromMe: incoming.key.fromMe, providerSeconds: timestamp, since: managed.offlineCatchupSince });
      const shouldAlert = allowAlerts || offlineCatchupMessage;
      if (!textContent && !caption && !hasMedia) continue;
      const messageType = message.extendedTextMessage?.text
        ? "TEXT"
        : message.conversation || cardText
          ? "TEXT"
          : message.imageMessage
            ? "IMAGE"
              : message.videoMessage || message.ptvMessage
                ? "VIDEO"
              : message.documentMessage
                ? "DOCUMENT"
                : message.audioMessage
                ? "AUDIO"
                  : "STICKER";
      let downloadedMedia: DownloadedInboundMedia | null = null;
      if (shouldAlert && mediaCandidate) {
        try {
          downloadedMedia = await downloadInboundMedia(instanceId, accountIdentityJid, providerMessageId, mediaCandidate);
        } catch (error) {
          this.logger.warn({ instanceId, providerMessageId, mediaType: mediaCandidate.type, error, errorMessage: error instanceof Error ? `${error.message}${(error as { cause?: { code?: string; message?: string } }).cause ? ` (${(error as { cause?: { code?: string; message?: string } }).cause?.code ?? ""} ${(error as { cause?: { code?: string; message?: string } }).cause?.message ?? ""})` : ""}` : String(error) }, "INBOUND_MEDIA_DOWNLOAD_FAILED");
        }
      }
      const deferredDescriptor = mediaCandidate ? deferredMediaDescriptor(mediaCandidate) : null;
      const deferredDownload = !downloadedMedia && deferredDescriptor && this.authCrypto
        ? this.authCrypto.encrypt(deferredDescriptor)
        : undefined;
      const safeMimeType = mediaCandidate ? safeInboundMimeType(mediaCandidate) : null;
      const rawMediaSize = media?.fileLength === null || media?.fileLength === undefined ? null : Number(media.fileLength);
      const expectedMediaSizeBytes = rawMediaSize !== null && Number.isSafeInteger(rawMediaSize) && rawMediaSize >= 0 ? rawMediaSize : null;
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const contactPhone = jidPhone(phoneJid ?? remoteJid);
      const contact = contactPhone
        ? await this.db.contact.findUnique({
            where: { phoneE164: contactPhone },
            select: { id: true },
          })
        : null;
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const [privateIdentity] = await this.identities.resolveMany(instanceId, [{
        jid: phoneJid ?? conversationJid,
        phone: contactPhone,
        accountIdentityJid,
        pushName: incoming.pushName,
        source: "PRIVATE_CHAT",
        localAccountNames: managed.socket.user?.name ? [managed.socket.user.name] : [],
      }]);
      const notificationDisplayName = privateIdentity && privateIdentity.displayName !== privateIdentity.formattedPhone
        ? privateIdentity.displayName
        : contactPhone ?? "Contato";
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      const conversation = await ensureCanonicalConversation(this.db, {
        instanceId, accountIdentityJid, accountIdentityPhone,
        remoteJid: conversationJid, contactId: contact?.id ?? null,
      });
      if (!this.isCurrentSession(instanceId, managed, generation, accountIdentityJid)) return;
      // A reply carries the quoted message id (stanzaId) and its text: keep
      // both so the Central shows the quote and can jump to the original.
      const inboundQuote = quotedReferenceFromMessage(message);
      let persisted = false;
      try {
        persisted = await this.db.$transaction(async (tx) => {
        const liveOwner = await tx.instance.findFirst({
          where: { id: instanceId, connectedAccountJid: accountIdentityJid },
          select: { id: true },
        });
        if (!liveOwner) return false;
        const existing = await tx.inboundMessage.findUnique({
          where: {
            instanceId_providerMessageId: { instanceId, providerMessageId },
          },
          select: { id: true, mediaAvailable: true },
        });
        if (existing) {
          if (downloadedMedia) {
            await tx.inboundMessage.update({
              where: { id: existing.id },
              data: {
                mediaStorageKey: downloadedMedia.storageKey,
                mediaSizeBytes: downloadedMedia.sizeBytes,
                mediaAvailable: true,
                mediaMimeType: downloadedMedia.mimeType,
                mediaFileName: downloadedMedia.fileName,
                mediaMetadata: {
                  mimeType: downloadedMedia.mimeType,
                  fileName: downloadedMedia.fileName,
                  fileLength: String(downloadedMedia.sizeBytes),
                  ...(mediaCandidate?.isVideoNote ? { isVideoNote: true } : {}),
                },
              },
            });
          } else if (deferredDownload && !existing.mediaAvailable) {
            // A row imported earlier without its media (e.g. old stickers):
            // keep the provider download descriptor now replayed by history so
            // the media opens on demand instead of "Mídia não disponível".
            await tx.inboundMessage.update({
              where: { id: existing.id },
              data: {
                mediaAvailable: true,
                mediaMimeType: safeMimeType,
                mediaMetadata: {
                  mimeType: safeMimeType,
                  fileName: media?.fileName?.slice(0, 255) ?? null,
                  fileLength: media?.fileLength === null || media?.fileLength === undefined ? null : String(media.fileLength),
                  ...(mediaCandidate?.isVideoNote ? { isVideoNote: true } : {}),
                  deferredDownload,
                },
              },
            });
          }
          return false;
        }
        await tx.inboundMessage.create({
          data: {
            instanceId,
            conversationId: conversation.id,
            contactId: contact?.id ?? null,
            providerMessageId,
            contactJid: conversation.contactJid,
            remoteJid,
            senderJid: incoming.key.fromMe
              ? null
              : incoming.key.participant
                ? canonicalJid(incoming.key.participant)
                : remoteJid,
            fromMe: incoming.key.fromMe === true,
            direction: incoming.key.fromMe === true ? "OUTGOING" : "INCOMING",
            status: incoming.key.fromMe === true ? "SENT" : "RECEIVED",
            timestamp: messageTimestamp,
            messageType: message.audioMessage?.ptt ? "VOICE" : messageType,
            text: textContent,
            caption,
            ...(mediaCandidate
              ? {
                  mediaAvailable: Boolean(downloadedMedia || deferredDownload),
                  mediaMimeType: downloadedMedia?.mimeType ?? safeMimeType,
                  mediaFileName: downloadedMedia?.fileName ?? media?.fileName?.slice(0, 255) ?? null,
                  mediaSizeBytes: downloadedMedia?.sizeBytes ?? expectedMediaSizeBytes,
                  mediaMetadata: {
                    mimeType: downloadedMedia?.mimeType ?? safeMimeType,
                    fileName: downloadedMedia?.fileName ?? media?.fileName?.slice(0, 255) ?? null,
                    fileLength: downloadedMedia?.sizeBytes ?? (media?.fileLength === null || media?.fileLength === undefined ? null : String(media.fileLength)),
                    ...(mediaCandidate.isVideoNote ? { isVideoNote: true } : {}),
                    ...(deferredDownload ? { deferredDownload } : {}),
                    ...(inboundQuote ? { quote: inboundQuote } : {}),
                  },
                  ...(downloadedMedia ? { mediaStorageKey: downloadedMedia.storageKey } : {}),
                }
              : inboundQuote
                ? { mediaMetadata: { quote: inboundQuote } }
                : {}),
            // InboundMessage has no quotedMessageId column in this schema: the
            // quote lives in mediaMetadata (read by the Central for jump-to).
            readAt: incoming.key.fromMe || !shouldAlert ? new Date() : null,
          },
        });
        await tx.conversation.updateMany({
          where: { id: conversation.id, OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: messageTimestamp } }] },
          data: { lastMessageAt: messageTimestamp, lastText: textContent ?? caption ?? `[${message.audioMessage?.ptt ? "VOICE" : messageType}]` },
        });
        if (shouldAlert && !incoming.key.fromMe) {
          await tx.conversation.update({
            where: { id: conversation.id },
            data: { unreadCount: { increment: 1 } },
          });
          const preferences = await tx.instance.findUnique({
            where: { id: instanceId },
            select: { notifyPrivate: true },
          });
          if (preferences?.notifyPrivate) {
            const notificationKey = {
              instanceId,
              accountIdentityJid,
              sourceType: "PRIVATE",
              conversationKey: conversation.contactJid,
            } as const;
            const notificationPreview = textContent ?? caption ?? (messageType === "TEXT" ? "Mensagem recebida" : `[${messageType}]`);
            const currentAlert = await tx.operationalNotification.findUnique({
              where: { instanceId_accountIdentityJid_sourceType_conversationKey: notificationKey },
              select: { lastMessageAt: true },
            });
            // An older message (history/offline catch-up arriving late) still
            // counts as unread but must not replace the newest preview/time.
            const isNewest = !currentAlert || messageTimestamp >= currentAlert.lastMessageAt;
            await tx.operationalNotification.upsert({
              where: { instanceId_accountIdentityJid_sourceType_conversationKey: notificationKey },
              create: {
                ...notificationKey,
                displayName: notificationDisplayName,
                preview: notificationPreview,
                unreadCount: 1,
                lastMessageAt: messageTimestamp,
              },
              update: {
                displayName: notificationDisplayName,
                unreadCount: { increment: 1 },
                seenAt: null,
                ...(isNewest ? { preview: notificationPreview, lastMessageAt: messageTimestamp } : {}),
              },
            });
          }
        }
        return true;
        }, { maxWait: 10_000, timeout: 30_000 });
      } catch (error) {
        if (!isDuplicateInboundProviderMessage(error)) throw error;
        this.logger.debug({ instanceId, providerMessageId }, "inbound duplicado ignorado por constraint idempotente");
        continue;
      }
      if (!persisted) continue;
      await this.audit.record({
        event: "inbox.message_received",
        instanceId,
        payload: {
          providerMessageId,
          contactJid: conversationJid,
          remoteJid,
          messageType,
          fromMe: incoming.key.fromMe === true,
          direction: incoming.key.fromMe === true ? "OUTGOING" : "INCOMING",
        },
      });
    }
  }
}
