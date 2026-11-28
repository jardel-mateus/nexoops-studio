import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import { DomainError } from "../domain/errors.js";
import { brazilPhoneVariants } from "../domain/brazil-phone.js";
import { chronologicalStableSort } from "./chronological-stable-sort.js";
import { PrivateMessageSender } from "./private-message-sender.js";
import type { LiveAccountIdentity, WhatsAppProvider } from "./whatsapp-provider.js";
import type { GroupMedia } from "../infrastructure/baileys/session-manager.js";
import { ContactIdentityService } from "./contact-identity-service.js";
import { ensureCanonicalConversation } from "./canonical-conversation.js";
import { conversationAliasJids } from "./conversation-aliases.js";
import { deleteLocalPrivateConversation } from "./conversation-deletion.js";
import { invalidateDirectoryCatalog } from "./whatsapp-directory-service.js";
import { mirrorContactNameToPhoneBook } from "./phone-book-mirror.js";
import { recoverMediaBounded } from "./media-recovery.js";

/** Messages shown when a chat opens; older ones load on demand. */
const MESSAGES_PER_PAGE = 300;
import { groupReadReceiptKeys, privateReadReceiptKeys, sendReadReceipts } from "./whatsapp-read-sync.js";
import { decodeMediaInput } from "./media-service.js";
import type { WAMessage } from "@whiskeysockets/baileys";
import { applyPrivateReaction } from "./message-reaction.js";
import { normalizeSearchText } from "./search-normalization.js";
import { persistInboundMedia, resolveStoredMedia, type InboundMediaType } from "../infrastructure/media/media-storage.js";
import { deduplicateConversationRows } from "./conversation-list-normalization.js";
import { CurrentAccountContext, matchesInstanceOwner, type InstanceOwner } from "./current-account-context.js";

type InboxMediaResponse = {
  data?: Buffer;
  path?: string;
  sizeBytes: number;
  mimeType: string;
  fileName: string | null;
};

function metadataObject(value: Prisma.JsonValue | null | undefined): Record<string, Prisma.JsonValue> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, Prisma.JsonValue>
    : null;
}

function safeMediaMetadata(value: Prisma.JsonValue | null | undefined): Record<string, unknown> | null {
  const metadata = metadataObject(value);
  if (!metadata) return null;
  const safe: Record<string, unknown> = {
    mimeType: typeof metadata.mimeType === "string" ? metadata.mimeType : null,
    fileName: typeof metadata.fileName === "string" ? metadata.fileName : null,
    fileLength: typeof metadata.fileLength === "string" || typeof metadata.fileLength === "number" ? String(metadata.fileLength) : null,
    ...(metadata.isVideoNote === true ? { isVideoNote: true } : {}),
    ...(metadata.edited === true ? { edited: true } : {}),
  };
  const quote = metadata.quote;
  // Keep the quoted provider id (not secret): the Central uses it to jump to
  // the replied message when the operator clicks the quote preview.
  if (quote && typeof quote === "object" && !Array.isArray(quote)) {
    const text = typeof quote.text === "string" ? quote.text : null;
    const messageId = typeof quote.providerMessageId === "string" ? quote.providerMessageId : null;
    if (text || messageId) safe.quote = { text, ...(messageId ? { messageId } : {}) };
  }
  if (Array.isArray(metadata.reactions)) {
    safe.reactions = metadata.reactions.flatMap((reaction) =>
      reaction && typeof reaction === "object" && !Array.isArray(reaction) && typeof reaction.emoji === "string"
        ? [{ emoji: reaction.emoji }]
        : [],
    );
  }
  return safe;
}

function deferredMediaFrom(value: Prisma.JsonValue | null | undefined): Prisma.JsonValue | null {
  const metadata = metadataObject(value);
  const descriptor = metadata?.deferredDownload;
  return descriptor && typeof descriptor === "object" && !Array.isArray(descriptor) ? descriptor : null;
}

function normalizePhone(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

type InboxMediaInput = {
  dataBase64: string;
  mimeType: string;
  fileName?: string | null | undefined;
  audioMode?: "AUDIO" | "PTT" | null | undefined;
  mediaKind?: "STICKER" | undefined;
};

type ForwardDestination =
  | { kind: "PRIVATE"; conversationId: string }
  | { kind: "PRIVATE"; contactId: string }
  | { kind: "GROUP"; instanceId: string; groupId: string };

type ForwardSource =
  | { kind: "PRIVATE"; instanceId?: string | undefined; messageId: string }
  | { kind: "GROUP"; instanceId: string; groupId: string; messageId: string };

type ForwardInput = {
  source?: ForwardSource;
  sources?: ForwardSource[];
  destinations: ForwardDestination[];
};

async function decodeMedia(input: InboxMediaInput | null | undefined): Promise<GroupMedia | undefined> {
  if (!input) return undefined;
  return decodeMediaInput(input);
}

function normalizeMessageType(value: string | null | undefined): "TEXT" | "IMAGE" | "AUDIO" | "VOICE" | "VIDEO" | "DOCUMENT" | "STICKER" {
  const normalized = (value ?? "").toUpperCase();
  if (normalized === "EXTENDED_TEXT" || normalized === "CONVERSATION" || normalized === "TEXT") return "TEXT";
  if (normalized === "IMAGE") return "IMAGE";
  if (normalized === "AUDIO_MESSAGE" || normalized === "AUDIO") return "AUDIO";
  if (normalized === "PTT" || normalized === "VOICE") return "VOICE";
  if (normalized === "VIDEO_MESSAGE" || normalized === "VIDEO") return "VIDEO";
  if (normalized === "DOCUMENT_MESSAGE" || normalized === "DOCUMENT") return "DOCUMENT";
  if (normalized === "STICKER") return "STICKER";
  return "TEXT";
}

function friendlyMediaLabel(value: string | null | undefined): string {
  switch (normalizeMessageType(value)) {
    case "IMAGE": return "[Imagem]";
    case "AUDIO": return "[Áudio]";
    case "VOICE": return "[Mensagem de voz]";
    case "VIDEO": return "[Vídeo]";
    case "DOCUMENT": return "[Documento]";
    case "STICKER": return "[Figurinha]";
    default: return "[Mensagem]";
  }
}

function mediaPreview(media: GroupMedia | null | undefined): string {
  if (!media) return "Mensagem enviada";
  if (media.mediaKind === "STICKER") return "[Figurinha]";
  if (media.mimeType.startsWith("image/")) return "[Imagem]";
  if (media.mimeType.startsWith("video/")) return "[Vídeo]";
  if (media.mimeType.startsWith("audio/")) return media.audioMode === "PTT" ? "[Mensagem de voz]" : "[Áudio]";
  return "[Documento]";
}

function quoteMessage(source: { providerMessageId: string; remoteJid: string; fromMe: boolean; senderJid: string | null; text: string | null; caption: string | null; messageType: string }): WAMessage {
  const body = source.text ?? source.caption ?? friendlyMediaLabel(source.messageType);
  return { key: { id: source.providerMessageId, remoteJid: source.remoteJid, fromMe: source.fromMe, ...(source.senderJid ? { participant: source.senderJid } : {}) }, message: { conversation: body } };
}

const MEDIA_MESSAGE_TYPES = new Set(["IMAGE", "VIDEO", "AUDIO", "VOICE", "STICKER", "DOCUMENT"]);

type MissingMediaRow = {
  providerMessageId: string;
  timestamp: Date;
  fromMe: boolean;
  messageType: string;
  mediaAvailable: boolean;
};

export class InboxService {
  private readonly accountContext: CurrentAccountContext;
  /** Recently requested history anchors (media-key recovery), by time. */
  private readonly missingMediaRequests = new Map<string, number>();

  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
    private readonly audit: AuditLogger,
    private readonly privateSender: PrivateMessageSender,
    private readonly identities: ContactIdentityService,
  ) {
    this.accountContext = new CurrentAccountContext(sessions);
  }

  /** Single ownership authority used by all inbox reads. */
  public getInstanceOwner(instanceId: string): InstanceOwner {
    return this.accountContext.getInstanceOwner(instanceId);
  }

  private liveIdentity(instanceId: string): LiveAccountIdentity {
    const identity = this.sessions.liveAccountIdentity(instanceId);
    if (!identity.connected || !identity.jid) {
      throw new DomainError("A conta WhatsApp desta conversa não está conectada.", "INSTANCE_NOT_READY");
    }
    return identity;
  }

  private async currentIdentityPairs(instanceId: string): Promise<Array<{ instanceId: string; accountIdentityJid: string; accountIdentityPhone: string | null }>> {
    if (!instanceId?.trim()) {
      throw new DomainError("A conta da Central é obrigatória.", "INSTANCE_ID_REQUIRED");
    }
    const instances = await this.db.instance.findMany({
      where: { id: instanceId },
      select: { id: true },
    });
    const live = instances
      .map((instance) => this.accountContext.getInstanceOwner(instance.id))
      .filter((owner): owner is InstanceOwner & { accountJid: string } => Boolean(owner.accountJid))
      .map((owner) => ({ instanceId: owner.instanceId, accountIdentityJid: owner.accountJid, accountIdentityPhone: owner.accountPhone }));
    return live;
  }

  /**
   * Loads an already persisted media item into the same transport shape used by
   * replies.  Forwarding never reaches the provider unless the source media is
   * available, so a missing/deferred file is reported per destination instead
   * of producing a misleading success.
   */
  /**
   * The original WhatsApp file, forwarded as it is — like WhatsApp does. It
   * already came from WhatsApp, so it skips the operator-upload checks
   * (size caps, document allow-list, base64, re-encoding) that made some
   * forwards fail. The kind comes from the original message.
   */
  private async forwardMediaFromResponse(response: InboxMediaResponse | null, messageType: string): Promise<GroupMedia | undefined> {
    if (!response) return undefined;
    const bytes = response.data ?? (response.path ? await readFile(response.path) : null);
    if (!bytes?.length) return undefined;
    const data = Buffer.from(bytes);
    const kind = normalizeMessageType(messageType);
    const baseMime = (response.mimeType.toLowerCase().split(";")[0] ?? "").trim() || "application/octet-stream";
    if (kind === "STICKER") {
      return { data, mimeType: "image/webp", fileName: response.fileName ?? "figurinha.webp", mediaKind: "STICKER", audioMode: null };
    }
    if (baseMime.startsWith("audio/") || kind === "AUDIO" || kind === "VOICE") {
      // A WhatsApp voice note (Ogg/Opus) stays a voice note.
      const voice = kind === "VOICE" || baseMime === "audio/ogg" || baseMime === "audio/opus";
      return voice
        ? { data, mimeType: "audio/ogg; codecs=opus", fileName: response.fileName, mediaKind: "AUDIO", audioMode: "PTT" }
        : { data, mimeType: baseMime.startsWith("audio/") ? baseMime : "audio/mpeg", fileName: response.fileName, mediaKind: "AUDIO", audioMode: "AUDIO" };
    }
    if (baseMime.startsWith("image/") && kind !== "DOCUMENT") return { data, mimeType: baseMime, fileName: response.fileName, mediaKind: "IMAGE", audioMode: null };
    if (baseMime.startsWith("video/") && kind !== "DOCUMENT") return { data, mimeType: baseMime, fileName: response.fileName, mediaKind: "VIDEO", audioMode: null };
    return { data, mimeType: baseMime, fileName: response.fileName ?? "documento", mediaKind: "DOCUMENT", audioMode: null };
  }

  private async assertCurrentConversation(instanceId: string, conversationId: string): Promise<void> {
    if (!instanceId?.trim()) {
      throw new DomainError("A conta da Central é obrigatória.", "INSTANCE_ID_REQUIRED");
    }
    const row = await this.db.conversation.findFirst({
      where: { id: conversationId, instanceId },
      select: { instanceId: true, accountIdentityJid: true, accountIdentityPhone: true },
    });
    if (!row) throw new DomainError("Esta conversa não pertence à conta selecionada.", "CONVERSATION_SCOPE_MISMATCH");
    this.liveIdentity(row.instanceId);
    if (!matchesInstanceOwner(this.getInstanceOwner(row.instanceId), row))
      throw new DomainError("Esta conversa pertence a uma identidade antiga ou não auditada.", "CONVERSATION_NOT_CURRENT_ACCOUNT");
  }

  public async listConversations(options: { instanceId: string; regionNumber?: number; slot?: "A" | "B"; city?: string; phone?: string; search?: string; unreadOnly?: boolean; take?: number }) {
    const search = options.search?.trim();
    const currentIdentities = await this.currentIdentityPairs(options.instanceId);
    if (currentIdentities.length === 0) return [];
    const currentJidPairs = currentIdentities.map(({ instanceId, accountIdentityJid }) => ({ instanceId, accountIdentityJid }));
    const conversationOwners = currentIdentities.map(({ instanceId, accountIdentityJid, accountIdentityPhone }) => ({
      instanceId,
      OR: [
        { accountIdentityJid },
        ...(accountIdentityPhone ? [{ accountIdentityPhone }] : []),
      ],
    }));
    const pinRows = await this.db.inboxPin.findMany({ where: { AND: [{ OR: currentJidPairs }, { targetKind: "CONVERSATION" }] }, select: { instanceId: true, accountIdentityJid: true, targetJid: true } });
    const phoneQuery = search && /^[+\d\s().-]+$/.test(search) ? search.replace(/\D/g, "") : null;
    const namedIdentities = search ? await this.db.accountContactIdentity.findMany({
      where: { AND: [{ OR: currentJidPairs }, { OR: [{ displayName: { contains: search, mode: "insensitive" } }, ...(phoneQuery ? [{ phoneE164: { contains: phoneQuery } }] : [])] }] },
      select: { instanceId: true, accountIdentityJid: true, canonicalJid: true },
    }) : [];
    const searchFilters = [
      ...(search
        ? [{
            OR: [
              { contactJid: { contains: search, mode: "insensitive" as const } },
              { lastText: { contains: search, mode: "insensitive" as const } },
              { contact: { phoneE164: { contains: search } } },
              ...(phoneQuery ? [{ contactJid: { contains: phoneQuery } }, { contact: { phoneE164: { contains: phoneQuery } } }] : []),
              ...namedIdentities.map((identity) => ({ instanceId: identity.instanceId, accountIdentityJid: identity.accountIdentityJid, contactJid: identity.canonicalJid })),
            ],
          }]
        : []),
      ...(options.phone
        ? [{
            OR: [
              { contactJid: { contains: options.phone } },
              { contact: { phoneE164: { contains: options.phone } } },
            ],
          }]
        : []),
    ];
    const conversationWhere: Prisma.ConversationWhereInput = {
      OR: conversationOwners,
        ...(options.unreadOnly ? { unreadCount: { gt: 0 } } : {}),
        ...(searchFilters.length > 0 ? { AND: searchFilters } : {}),
        ...(options.regionNumber === undefined || options.slot || options.city
          ? { instance: { ...(options.regionNumber === undefined ? {} : { regionNumber: options.regionNumber }), ...(options.slot ? { slot: options.slot } : {}), ...(options.city ? { city: { contains: options.city, mode: "insensitive" as const } } : {}) } }
          : {}),
      };
    const [recentRows, pinnedRows] = await Promise.all([
      this.db.conversation.findMany({
        where: conversationWhere,
        orderBy: [{ lastMessageAt: "desc" }, { updatedAt: "desc" }],
        take: Math.min(Math.max(options.take ?? 100, 1), 500),
        include: {
          instance: { select: { code: true, city: true, regionNumber: true } },
          contact: { select: { phoneE164: true } },
        },
      }),
      pinRows.length === 0
        ? Promise.resolve([])
        : this.db.conversation.findMany({
          where: { AND: [conversationWhere, { OR: pinRows.map((pin) => ({ instanceId: pin.instanceId, accountIdentityJid: pin.accountIdentityJid, contactJid: pin.targetJid })) }] },
          orderBy: [{ lastMessageAt: "desc" }, { updatedAt: "desc" }],
          take: 500,
          include: {
            instance: { select: { code: true, city: true, regionNumber: true } },
            contact: { select: { phoneE164: true } },
          },
        }),
    ]);
    const rows = deduplicateConversationRows([...new Map([...recentRows, ...pinnedRows].map((row) => [row.id, row])).values()].map((row) => ({
      ...row,
      phoneE164: row.contact?.phoneE164 ?? null,
    })));
    const localAccountNames = new Map(currentIdentities.map((current) => {
      const live = this.sessions.liveAccountIdentity(current.instanceId);
      return [current.instanceId, live.name ? [live.name] : []] as const;
    }));
    const identities = await this.identities.resolveManyForInstances(
      rows.map((row) => ({
        instanceId: row.instanceId,
        identity: {
          jid: row.contactJid,
          phone: row.contact?.phoneE164,
          accountIdentityJid: row.accountIdentityJid,
          localAccountNames: localAccountNames.get(row.instanceId) ?? [],
        },
      })),
    );
    return rows.map((row) => ({
      id: row.id,
      instanceId: row.instanceId,
      code: row.instance.code,
      city: row.instance.city,
      regionNumber: row.instance.regionNumber,
      contactId: row.contactId,
      identity: identities[rows.indexOf(row)]!,
      lastText: row.lastText && /^\[(EXTENDED_TEXT|CONVERSATION|TEXT|IMAGE|AUDIO|AUDIO_MESSAGE|PTT|VOICE|VIDEO|VIDEO_MESSAGE|DOCUMENT|DOCUMENT_MESSAGE|STICKER)\]$/i.test(row.lastText)
        ? friendlyMediaLabel(row.lastText.slice(1, -1))
        : row.lastText,
      lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
      unreadCount: row.unreadCount,
      isPinned: pinRows.some((pin) => pin.instanceId === row.instanceId && pin.accountIdentityJid === row.accountIdentityJid && (pin.targetJid === row.contactJid || pin.targetJid.trim().toLowerCase().replace(/:\d+(?=@)/, "") === row.contactJid.trim().toLowerCase().replace(/:\d+(?=@)/, ""))),
    })).sort((left, right) => Number(right.isPinned) - Number(left.isPinned)
      || (right.lastMessageAt ?? "").localeCompare(left.lastMessageAt ?? ""));
  }

  /**
   * Group conversations are a read model over the live group roster and the
   * inbound group messages already persisted by the notification pipeline.
   * They intentionally share the same account ownership boundary as private
   * conversations and never expose a stale identity after a reconnect.
   */
  public async listGroups(options: { instanceId: string; unreadOnly?: boolean; search?: string; take?: number }) {
    const current = await this.currentIdentityPairs(options.instanceId);
    if (current.length === 0) return [];
    const instanceIds = current.map((row) => row.instanceId);
    const accountByInstance = new Map(current.map((row) => [row.instanceId, row.accountIdentityJid]));
    const instances = await this.db.instance.findMany({
      where: { id: { in: instanceIds } },
      select: { id: true, code: true, city: true, regionNumber: true, accountName: true, connectedAccountName: true },
    });
    const instanceById = new Map(instances.map((row) => [row.id, row]));
    const [liveGroups, notifications, messages, groupPins] = await Promise.all([
      Promise.all(current.map(async ({ instanceId }) => ({ instanceId, groups: await this.sessions.listPromotionGroups(instanceId).catch(() => []) }))),
      this.db.operationalNotification.findMany({
        where: { instanceId: { in: instanceIds }, sourceType: "GROUP" },
        select: { instanceId: true, accountIdentityJid: true, conversationKey: true, unreadCount: true, lastMessageAt: true, preview: true, displayName: true },
      }),
      this.db.promotionSourceMessage.findMany({
        where: { instanceId: { in: instanceIds } },
        orderBy: { messageTimestamp: "desc" },
         // Group list is a bounded read model; message detail is loaded only
         // after the operator opens one group.
         take: 1_000,
        select: { instanceId: true, accountIdentityJid: true, groupId: true, groupName: true, messageTimestamp: true, preview: true, textContent: true, caption: true, senderJid: true, fromMe: true },
      }),
      this.db.inboxPin.findMany({ where: { AND: [{ OR: current.map(({ instanceId, accountIdentityJid }) => ({ instanceId, accountIdentityJid })) }, { targetKind: "GROUP" }] }, select: { instanceId: true, accountIdentityJid: true, targetJid: true } }),
    ]);
    const notificationByKey = new Map(notifications.map((row) => [`${row.instanceId}\u0000${row.accountIdentityJid ?? ""}\u0000${row.conversationKey}`, row]));
    const latestByKey = new Map<string, (typeof messages)[number]>();
    for (const message of messages) {
      if ((accountByInstance.get(message.instanceId) ?? "") !== (message.accountIdentityJid ?? "")) continue;
      const key = `${message.instanceId}\u0000${message.groupId}`;
      if (!latestByKey.has(key)) latestByKey.set(key, message);
    }
    const latestSenderRows = [...latestByKey.entries()]
      .map(([key, message]) => ({ key, message }))
      .filter(({ message }) => Boolean(message.senderJid));
    const resolvedSenders = await this.identities.resolveManyForInstances(
      latestSenderRows.map(({ message }) => {
        const instance = instanceById.get(message.instanceId);
        const accountIdentityJid = accountByInstance.get(message.instanceId) ?? null;
        return {
          instanceId: message.instanceId,
          identity: {
            jid: message.senderJid,
            accountIdentityJid,
            localAccountNames: [instance?.accountName, instance?.connectedAccountName].filter((value): value is string => Boolean(value)),
          },
        };
      }),
    );
    const senderNameByKey = new Map(latestSenderRows.map(({ key, message }, index) => [
      key,
      message.fromMe
        ? "Nexo"
        : resolvedSenders[index]?.displayName || message.senderJid,
    ]));
    const search = normalizeSearchText(options.search);
    const result = liveGroups.flatMap(({ instanceId, groups }) => groups.map((group) => {
      const instance = instanceById.get(instanceId)!;
      const latest = latestByKey.get(`${instanceId}\u0000${group.id}`);
      const notification = notificationByKey.get(`${instanceId}\u0000${accountByInstance.get(instanceId) ?? ""}\u0000${group.id}`);
      const name = group.name || latest?.groupName || group.id;
      const rawLastText = latest?.textContent?.trim() || latest?.caption?.trim() || latest?.preview?.trim() || "";
      const lastText = /^\[(EXTENDED_TEXT|CONVERSATION|TEXT|IMAGE|AUDIO|AUDIO_MESSAGE|PTT|VOICE|VIDEO|VIDEO_MESSAGE|DOCUMENT|DOCUMENT_MESSAGE|STICKER)\]$/i.test(rawLastText)
        ? friendlyMediaLabel(rawLastText.slice(1, -1))
        : rawLastText || null;
      return {
        id: `group:${instanceId}:${group.id}`,
        kind: "GROUP" as const,
        instanceId,
        groupId: group.id,
        code: instance.code,
        city: instance.city,
        regionNumber: instance.regionNumber,
        name,
        participantCount: group.participantCount ?? null,
        canPost: group.canPost,
        unreadCount: notification?.unreadCount ?? 0,
        lastText,
        lastMessageAt: latest?.messageTimestamp.toISOString() ?? notification?.lastMessageAt.toISOString() ?? null,
        senderName: latest
          ? senderNameByKey.get(`${instanceId}\u0000${group.id}`) ?? latest.senderJid ?? null
          : null,
        isPinned: groupPins.some((pin) => pin.instanceId === instanceId && pin.accountIdentityJid === accountByInstance.get(instanceId) && pin.targetJid === group.id),
      };
    })).filter((group) => (!options.unreadOnly || group.unreadCount > 0) && (!search || normalizeSearchText(`${group.name} ${group.lastText ?? ""}`).includes(search)));
    result.sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));
    return result.slice(0, Math.min(Math.max(options.take ?? 100, 1), 500));
  }

  public async setPin(input: { instanceId: string; kind: "CONVERSATION" | "GROUP"; targetId: string; pinned: boolean }, actor: string): Promise<{ pinned: boolean }> {
    const live = this.liveIdentity(input.instanceId);
    if (!live.jid) throw new DomainError("A conta WhatsApp ativa não tem identidade confirmada.", "ACCOUNT_IDENTITY_REQUIRED");
    let targetJid: string;
    if (input.kind === "CONVERSATION") {
      const conversation = await this.db.conversation.findUnique({ where: { id: input.targetId }, select: { instanceId: true, accountIdentityJid: true, contactJid: true } });
      if (!conversation || conversation.instanceId !== input.instanceId || conversation.accountIdentityJid !== live.jid) {
        throw new DomainError("Esta conversa não pertence à conta ativa.", "CONVERSATION_NOT_CURRENT_ACCOUNT");
      }
      targetJid = conversation.contactJid;
    } else {
      const group = (await this.sessions.listPromotionGroups(input.instanceId)).find((item) => item.id === input.targetId);
      if (!group) throw new DomainError("Este grupo não pertence à conta ativa.", "GROUP_NOT_FOUND");
      targetJid = group.id;
    }
    const key = { instanceId: input.instanceId, accountIdentityJid: live.jid, targetKind: input.kind, targetJid };
    if (input.pinned) {
      await this.db.inboxPin.upsert({
        where: { instanceId_accountIdentityJid_targetKind_targetJid: key },
        create: { id: randomUUID(), ...key },
        update: {},
      });
    } else {
      await this.db.inboxPin.deleteMany({ where: key });
    }
    await this.audit.record({ event: input.pinned ? "inbox.item_pinned" : "inbox.item_unpinned", instanceId: input.instanceId, correlationId: actor, payload: { kind: input.kind, targetJid, accountIdentityJid: live.jid } });
    return { pinned: input.pinned };
  }

  public async getGroup(instanceId: string, groupId: string, options: { before?: Date; take?: number } = {}) {
    const live = this.liveIdentity(instanceId);
    const group = (await this.sessions.listPromotionGroups(instanceId)).find((item) => item.id === groupId);
    if (!group || !live.jid) throw new DomainError("Este grupo não está acessível por esta conta.", "GROUP_NOT_FOUND");
    const instance = await this.db.instance.findUniqueOrThrow({ where: { id: instanceId }, select: { code: true, city: true, regionNumber: true } });
    const pageSize = Math.min(Math.max(options.take ?? MESSAGES_PER_PAGE, 50), 500);
    const [newestFirst, participants] = await Promise.all([
      // The NEWEST window (an ascending "take" returned the oldest 500 and
      // hid every new message of a busy group); older pages use `before`.
      this.db.promotionSourceMessage.findMany({
        where: { instanceId, groupId, accountIdentityJid: live.jid, ...(options.before ? { messageTimestamp: { lt: options.before } } : {}) },
        orderBy: { messageTimestamp: "desc" },
        take: pageSize + 1,
        select: {
          id: true, providerMessageId: true, messageTimestamp: true, fromMe: true, senderJid: true,
          messageType: true, textContent: true, caption: true, preview: true, mediaAvailable: true,
          mediaMimeType: true, mediaFileName: true, quotedMessageId: true, mediaMetadata: true,
        },
      }),
      this.sessions.listGroupParticipants(instanceId, groupId, { take: 500, skip: 0 }),
    ]);
    const hasMoreStored = newestFirst.length > pageSize;
    const messages = newestFirst.slice(0, pageSize).reverse();
    // Paging past the stored archive asks the phone for the older page.
    if (options.before && !hasMoreStored && messages[0]) {
      const oldest = messages[0];
      void this.sessions.requestConversationHistory?.({
        instanceId,
        remoteJid: groupId,
        oldestMessageId: oldest.providerMessageId,
        oldestMessageTimestamp: oldest.messageTimestamp,
        fromMe: oldest.fromMe,
      }).catch(() => undefined);
    }
    const asMissingMediaRow = (message: { providerMessageId: string; messageTimestamp: Date; fromMe: boolean; messageType: string; mediaAvailable: boolean }): MissingMediaRow => ({
      providerMessageId: message.providerMessageId,
      timestamp: message.messageTimestamp,
      fromMe: message.fromMe,
      messageType: message.messageType,
      mediaAvailable: message.mediaAvailable,
    });
    void this.requestMissingMediaKeys(instanceId, groupId, messages.map(asMissingMediaRow), async (missing) => {
      const newer = await this.db.promotionSourceMessage.findFirst({
        where: { instanceId, groupId, accountIdentityJid: live.jid, messageTimestamp: { gt: missing.timestamp } },
        orderBy: { messageTimestamp: "asc" },
        select: { providerMessageId: true, messageTimestamp: true, fromMe: true, messageType: true, mediaAvailable: true },
      });
      return newer ? asMissingMediaRow(newer) : null;
    }).catch(() => undefined);
    const participantNames = new Map(participants.participants.map((participant) => [participant.id.toLowerCase(), participant.name || participant.phone || participant.id]));
    const senderInputs = [...new Set(messages.map((message) => message.senderJid).filter((jid): jid is string => Boolean(jid)))];
    const senderIdentities = await this.identities.resolveMany(instanceId, senderInputs.map((jid) => ({ jid, accountIdentityJid: live.jid })));
    const senderNames = new Map(senderInputs.map((jid, index) => [jid.toLowerCase(), senderIdentities[index]?.displayName ?? null]));
    return {
      id: `group:${instanceId}:${groupId}`,
      kind: "GROUP" as const,
      instanceId,
      groupId,
      code: instance.code,
      city: instance.city,
      regionNumber: instance.regionNumber,
      name: group.name,
      participantCount: participants.total,
      canPost: group.canPost,
      participants: participants.participants,
      hasMoreMessages: hasMoreStored || messages.length > 0,
      oldestMessageAt: messages[0]?.messageTimestamp.toISOString() ?? null,
      messages: messages.map((message) => ({
        id: message.id,
        providerMessageId: message.providerMessageId,
        timestamp: message.messageTimestamp.toISOString(),
        fromMe: message.fromMe,
        senderJid: message.senderJid,
        senderName: message.senderJid
          ? (() => {
              const resolved = senderNames.get(message.senderJid.toLowerCase()) ?? null;
              const isOwnName = Boolean(resolved && live.name && resolved.trim().toLocaleLowerCase("pt-BR") === live.name.trim().toLocaleLowerCase("pt-BR"));
              return resolved && !resolved.startsWith("+") && !isOwnName
                ? resolved
                : participantNames.get(message.senderJid.toLowerCase()) ?? message.senderJid;
            })()
          : null,
        messageType: normalizeMessageType(message.messageType),
        text: message.textContent,
        caption: message.caption,
        preview: message.preview,
        mediaAvailable: message.mediaAvailable,
        mediaMimeType: message.mediaMimeType,
        mediaFileName: message.mediaFileName,
        quotedMessageId: message.quotedMessageId,
        edited: metadataObject(message.mediaMetadata)?.edited === true,
      })),
    };
  }

  public async getGroupMedia(
    instanceId: string,
    groupId: string,
    messageId: string,
    options: { fullWait?: boolean } = {},
  ): Promise<InboxMediaResponse | null> {
    const message = await this.db.promotionSourceMessage.findUnique({
      where: { id: messageId },
      select: {
        instanceId: true,
        groupId: true,
        accountIdentityJid: true,
        providerMessageId: true,
        fromMe: true,
        senderJid: true,
        mediaData: true,
        mediaStorageKey: true,
        mediaAvailable: true,
        mediaMetadata: true,
        mediaMimeType: true,
        mediaFileName: true,
      },
    });
    if (
      !message ||
      message.instanceId !== instanceId ||
      message.groupId !== groupId ||
      !message.mediaMimeType
    ) return null;
    const live = this.liveIdentity(instanceId);
    if (!live.connected || !live.jid || message.accountIdentityJid !== live.jid) return null;
    if (message.mediaStorageKey) {
      const file = await resolveStoredMedia(message.mediaStorageKey);
      if (file) return { ...file, mimeType: message.mediaMimeType, fileName: message.mediaFileName };
    }
    if (message.mediaData?.length) {
      return { data: Buffer.from(message.mediaData), sizeBytes: message.mediaData.length, mimeType: message.mediaMimeType, fileName: message.mediaFileName };
    }
    const deferred = message.mediaAvailable ? deferredMediaFrom(message.mediaMetadata) : null;
    const downloadDeferredMedia = this.sessions.downloadDeferredMedia?.bind(this.sessions);
    if (!deferred || !downloadDeferredMedia) return null;
    const accountJid = live.jid;
    const recover = async (): Promise<InboxMediaResponse | null> => {
      const recovered = await downloadDeferredMedia(instanceId, accountJid, message.providerMessageId, deferred, {
        remoteJid: groupId,
        fromMe: message.fromMe,
        participant: message.fromMe ? null : message.senderJid,
      });
      if (!recovered) return null;
      const metadata = metadataObject(message.mediaMetadata);
      await this.db.promotionSourceMessage.updateMany({
        where: { id: messageId, instanceId, groupId, accountIdentityJid: accountJid },
        data: {
          mediaStorageKey: recovered.storageKey,
          mediaSizeBytes: recovered.sizeBytes,
          mediaAvailable: true,
          mediaMimeType: recovered.mimeType,
          mediaFileName: recovered.fileName,
          mediaMetadata: {
            mimeType: recovered.mimeType,
            fileName: recovered.fileName,
            fileLength: String(recovered.sizeBytes),
            ...(metadata?.isVideoNote === true ? { isVideoNote: true } : {}),
          },
        },
      });
      const file = await resolveStoredMedia(recovered.storageKey);
      return file ? { ...file, mimeType: recovered.mimeType, fileName: recovered.fileName } : null;
    };
    return options.fullWait ? recover() : recoverMediaBounded(instanceId, messageId, recover);
  }

  public async markGroupRead(instanceId: string, groupId: string): Promise<void> {
    const live = this.liveIdentity(instanceId);
    sendReadReceipts(this.sessions, instanceId, await groupReadReceiptKeys(this.db, instanceId, live.jid, groupId));
    await this.db.operationalNotification.updateMany({ where: { instanceId, accountIdentityJid: live.jid ?? "__no_live_account__", sourceType: "GROUP", conversationKey: groupId }, data: { unreadCount: 0, seenAt: new Date() } });
  }

  /**
   * Sends a manual reply from the currently connected account to one real
   * WhatsApp group. This deliberately does not reuse campaign targets: the
   * group is resolved again from the live provider and the outbound event is
   * stored under the same account identity that owns the conversation.
   */
  public async sendGroupReply(
    instanceId: string,
    groupId: string,
    text: string,
    actor: string,
    mediaInput?: InboxMediaInput,
    quotedMessageId?: string,
  ): Promise<{ messageId: string }> {
    const normalized = text.trim();
    const media = await decodeMedia(mediaInput);
    if (!normalized && !media) throw new DomainError("A mensagem não pode estar vazia.", "EMPTY_MESSAGE");
    const live = this.liveIdentity(instanceId);
    if (!this.sessions.isReady(instanceId)) {
      throw new DomainError("A conta WhatsApp desta conversa não está pronta para envio.", "INSTANCE_NOT_READY");
    }
    const group = (await this.sessions.listPromotionGroups(instanceId)).find((item) => item.id === groupId);
    if (!group) throw new DomainError("Este grupo não está acessível por esta conta.", "GROUP_NOT_FOUND");
    if (!group.canPost) {
      throw new DomainError("Somente administradores podem enviar mensagens neste grupo.", "GROUP_POST_FORBIDDEN");
    }
    const source = quotedMessageId ? await this.db.promotionSourceMessage.findFirst({ where: { id: quotedMessageId, instanceId, accountIdentityJid: live.jid, groupId } }) : null;
    if (quotedMessageId && !source) throw new DomainError("A referência não pertence a este grupo.", "QUOTE_NOT_IN_CONVERSATION");
    const quoted = source ? quoteMessage({ ...source, remoteJid: groupId, text: source.textContent }) : undefined;
    const sent = await this.sessions.sendGroupMessage(instanceId, groupId, normalized, media, quoted);
    if (!sent.messageId?.trim()) {
      throw new DomainError("O provedor não retornou uma identificação de mensagem.", "PROVIDER_MESSAGE_ID_MISSING");
    }
    const timestamp = new Date();
    const messageType = media
      ? media.mediaKind === "STICKER" ? "STICKER" : media.mimeType.startsWith("image/")
        ? "IMAGE"
        : media.mimeType.startsWith("video/")
          ? "VIDEO"
          : media.mimeType.startsWith("audio/")
            ? media.audioMode === "PTT" ? "VOICE" : "AUDIO"
            : "DOCUMENT"
      : "TEXT";
    await this.db.promotionSourceMessage.upsert({
      where: { instanceId_providerMessageId: { instanceId, providerMessageId: sent.messageId } },
      create: {
        instanceId,
        accountIdentityJid: live.jid,
        groupId,
        groupName: group.name,
        providerMessageId: sent.messageId,
        messageTimestamp: timestamp,
        messageType,
        quotedMessageId: source?.providerMessageId ?? null,
        preview: (normalized || mediaPreview(media)).slice(0, 500),
        textContent: normalized || null,
        caption: media && !media.mimeType.startsWith("audio/") ? (normalized || null) : null,
        hasMedia: Boolean(media),
        senderJid: live.jid,
        fromMe: true,
        direction: "SELF",
        ...(media ? {
          mediaMimeType: media.mimeType,
          mediaFileName: media.fileName ?? null,
          mediaSizeBytes: media.data.length,
          mediaAvailable: true,
          mediaData: media.data as unknown as Uint8Array<ArrayBuffer>,
        } : {}),
      },
      update: {},
    });
    await this.audit.record({
      event: "inbox.group_reply_sent",
      instanceId,
      correlationId: actor,
      payload: { groupId, groupName: group.name, providerMessageId: sent.messageId, latencyMs: sent.latencyMs, accountIdentityJid: live.jid },
    });
    return { messageId: sent.messageId };
  }

  public async getConversation(conversationId: string, instanceId: string, options: { before?: Date; take?: number } = {}) {
    await this.assertCurrentConversation(instanceId, conversationId);
    const pageSize = Math.min(Math.max(options.take ?? MESSAGES_PER_PAGE, 50), 500);
    const row = await this.db.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      include: {
        instance: { select: { code: true, city: true, regionNumber: true } },
        contact: { select: { phoneE164: true } },
        // Newest window first; "Carregar mensagens anteriores" pages back
        // with `before`. One extra row tells whether older history exists.
        messages: {
          ...(options.before ? { where: { timestamp: { lt: options.before } } } : {}),
          orderBy: { timestamp: "desc" },
          take: pageSize + 1,
          select: {
            id: true, providerMessageId: true, remoteJid: true, fromMe: true, direction: true, status: true,
            timestamp: true, messageType: true, text: true, caption: true, mediaMetadata: true,
            mediaAvailable: true, mediaMimeType: true, mediaFileName: true, readAt: true,
          },
        },
        notes: { orderBy: { createdAt: "asc" }, take: 200 },
      },
    });
    const live = this.liveIdentity(row.instanceId);
    const [identity] = await this.identities.resolveMany(row.instanceId, [{
      jid: row.contactJid,
      phone: row.contact?.phoneE164,
      accountIdentityJid: live.jid,
      localAccountNames: live.name ? [live.name] : [],
    }]);
    const hasMoreStored = row.messages.length > pageSize;
    const pageRows = row.messages.slice(0, pageSize);
    // The local archive ended while paging back: ask the phone for the page
    // before the oldest stored message (WhatsApp Web's "load older"). The
    // rows arrive through the history event and appear on the next request.
    if (options.before && !hasMoreStored) {
      const oldest = await this.db.inboundMessage.findFirst({
        where: { conversationId },
        orderBy: { timestamp: "asc" },
        select: { remoteJid: true, providerMessageId: true, timestamp: true, fromMe: true },
      });
      if (oldest) {
        void this.sessions.requestConversationHistory?.({
          instanceId: row.instanceId,
          remoteJid: oldest.remoteJid,
          oldestMessageId: oldest.providerMessageId,
          oldestMessageTimestamp: oldest.timestamp,
          fromMe: oldest.fromMe,
        }).catch(() => undefined);
      }
    }
    const chatJid = pageRows[0]?.remoteJid;
    if (chatJid) {
      void this.requestMissingMediaKeys(row.instanceId, chatJid, pageRows.slice().reverse(), (missing) =>
        this.db.inboundMessage.findFirst({
          where: { conversationId, timestamp: { gt: missing.timestamp } },
          orderBy: { timestamp: "asc" },
          select: { providerMessageId: true, timestamp: true, fromMe: true, messageType: true, mediaAvailable: true },
        }),
      ).catch(() => undefined);
    }
    return {
      id: row.id,
      instanceId: row.instanceId,
      code: row.instance.code,
      city: row.instance.city,
      regionNumber: row.instance.regionNumber,
      contactId: row.contactId,
      identity: identity!,
      unreadCount: row.unreadCount,
      // While the phone may still hold older messages, keep the button.
      hasMoreMessages: hasMoreStored || pageRows.length > 0,
      oldestMessageAt: pageRows.at(-1)?.timestamp.toISOString() ?? null,
      messages: pageRows.slice().reverse().map((message) => ({
        id: message.id,
        providerMessageId: message.providerMessageId,
        remoteJid: message.remoteJid,
        fromMe: message.fromMe,
        direction: message.direction,
        status: message.status,
        timestamp: message.timestamp.toISOString(),
        messageType: normalizeMessageType(message.messageType),
        text: message.text,
        caption: message.caption,
        mediaMetadata: safeMediaMetadata(message.mediaMetadata),
        mediaAvailable: message.mediaAvailable,
        mediaMimeType: message.mediaMimeType,
        mediaFileName: message.mediaFileName,
        readAt: message.readAt?.toISOString() ?? null,
      })),
      notes: row.notes.map((note) => ({ id: note.id, author: note.author, text: note.text, createdAt: note.createdAt.toISOString() })),
    };
  }

  /**
   * Media imported without its download key (older history) shows as
   * unavailable. Like WhatsApp Web, ask the phone to replay that stretch of
   * history: the replay stores the key (session-manager) and the media opens
   * on the next refresh. `rows` is oldest → newest; each request anchors on
   * the message right after a missing one and covers the 50 before it.
   */
  private async requestMissingMediaKeys(
    instanceId: string,
    remoteJid: string,
    rows: readonly MissingMediaRow[],
    newerThan: (row: MissingMediaRow) => Promise<MissingMediaRow | null>,
  ): Promise<void> {
    if (!this.sessions.requestConversationHistory || !this.sessions.isReady(instanceId)) return;
    const now = Date.now();
    for (const [key, at] of this.missingMediaRequests) if (now - at > 10 * 60_000) this.missingMediaRequests.delete(key);
    let requests = 0;
    for (let index = rows.length - 1; index >= 0 && requests < 5; index -= 1) {
      const row = rows[index]!;
      if (row.mediaAvailable || !MEDIA_MESSAGE_TYPES.has(row.messageType.toUpperCase())) continue;
      const anchor = rows[index + 1] ?? await newerThan(row);
      if (!anchor) continue;
      index -= 49;
      const key = `${instanceId}:${remoteJid}:${anchor.providerMessageId}`;
      if (this.missingMediaRequests.has(key)) continue;
      this.missingMediaRequests.set(key, now);
      requests += 1;
      await this.sessions.requestConversationHistory({
        instanceId,
        remoteJid,
        oldestMessageId: anchor.providerMessageId,
        oldestMessageTimestamp: anchor.timestamp,
        fromMe: anchor.fromMe,
      }).catch(() => undefined);
    }
  }

  public async getMedia(messageId: string, instanceId: string, options: { fullWait?: boolean } = {}): Promise<InboxMediaResponse | null> {
    if (!instanceId?.trim()) throw new DomainError("A conta da Central é obrigatória.", "INSTANCE_ID_REQUIRED");
    const message = await this.db.inboundMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        providerMessageId: true,
        remoteJid: true,
        fromMe: true,
        mediaData: true,
        mediaStorageKey: true,
        mediaAvailable: true,
        mediaMetadata: true,
        mediaSizeBytes: true,
        mediaMimeType: true,
        mediaFileName: true,
        instanceId: true,
        conversation: { select: { instanceId: true, accountIdentityJid: true } },
      },
    });
    if (!message || message.instanceId !== instanceId || message.conversation.instanceId !== instanceId || message.conversation.instanceId !== message.instanceId || !message.mediaAvailable || !message.mediaMimeType) return null;
    const identity = this.sessions.liveAccountIdentity(message.instanceId);
    if (
      !identity.connected ||
      !identity.jid ||
      !message.conversation.accountIdentityJid ||
      message.conversation.accountIdentityJid !== identity.jid
    ) return null;
    if (message.mediaStorageKey) {
      const file = await resolveStoredMedia(message.mediaStorageKey);
      if (file) return { ...file, mimeType: message.mediaMimeType, fileName: message.mediaFileName };
    }
    if (message.mediaData?.length) {
      return { data: Buffer.from(message.mediaData), sizeBytes: message.mediaData.length, mimeType: message.mediaMimeType, fileName: message.mediaFileName };
    }
    const deferred = deferredMediaFrom(message.mediaMetadata);
    const downloadDeferredMedia = this.sessions.downloadDeferredMedia?.bind(this.sessions);
    if (!deferred || !downloadDeferredMedia) return null;
    const accountJid = identity.jid;
    const recover = async (): Promise<InboxMediaResponse | null> => {
      const recovered = await downloadDeferredMedia(message.instanceId, accountJid, message.providerMessageId, deferred, {
        remoteJid: message.remoteJid,
        fromMe: message.fromMe,
      });
      if (!recovered) return null;
      const metadata = metadataObject(message.mediaMetadata);
      await this.db.inboundMessage.updateMany({
        where: { id: message.id, instanceId: message.instanceId },
        data: {
          mediaStorageKey: recovered.storageKey,
          mediaSizeBytes: recovered.sizeBytes,
          mediaAvailable: true,
          mediaMimeType: recovered.mimeType,
          mediaFileName: recovered.fileName,
          mediaMetadata: {
            mimeType: recovered.mimeType,
            fileName: recovered.fileName,
            fileLength: String(recovered.sizeBytes),
            ...(metadata?.isVideoNote === true ? { isVideoNote: true } : {}),
          },
        },
      });
      const file = await resolveStoredMedia(recovered.storageKey);
      return file ? { ...file, mimeType: recovered.mimeType, fileName: recovered.fileName } : null;
    };
    return options.fullWait ? recover() : recoverMediaBounded(message.instanceId, message.id, recover);
  }

  public async addNote(conversationId: string, instanceId: string, text: string, actor: string) {
    const normalized = text.trim();
    if (!normalized) throw new Error("A nota interna não pode estar vazia.");
    await this.assertCurrentConversation(instanceId, conversationId);
    const conversation = await this.db.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { instanceId: true } });
    const note = await this.db.conversationNote.create({ data: { conversationId, author: actor.slice(0, 128), text: normalized.slice(0, 10_000) } });
    await this.audit.record({ event: "inbox.note_created", instanceId: conversation.instanceId, correlationId: actor, payload: { conversationId, noteId: note.id } });
    return { id: note.id, author: note.author, text: note.text, createdAt: note.createdAt.toISOString() };
  }

  public async markRead(conversationId: string, instanceId: string, actor: string): Promise<void> {
    await this.assertCurrentConversation(instanceId, conversationId);
    const conversation = await this.db.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { instanceId: true, accountIdentityJid: true, contactJid: true },
    });
    // Tell WhatsApp too, so the phone clears this chat (read receipts only).
    for (const [receiptInstanceId, keys] of await privateReadReceiptKeys(this.db, [conversationId])) {
      sendReadReceipts(this.sessions, receiptInstanceId, keys);
    }
    // The alert may be keyed by the other identity of the same person.
    const aliases = conversation.accountIdentityJid
      ? await conversationAliasJids(this.db, conversation.instanceId, conversation.accountIdentityJid, conversation.contactJid).catch(() => [conversation.contactJid])
      : [conversation.contactJid];
    await this.db.$transaction([
      this.db.conversation.update({ where: { id: conversationId }, data: { unreadCount: 0 } }),
      this.db.inboundMessage.updateMany({ where: { conversationId, fromMe: false, readAt: null }, data: { readAt: new Date() } }),
      ...(conversation.accountIdentityJid
        ? [this.db.operationalNotification.updateMany({
            where: {
              instanceId: conversation.instanceId,
              accountIdentityJid: conversation.accountIdentityJid,
              sourceType: "PRIVATE",
              conversationKey: { in: aliases },
            },
            data: { unreadCount: 0, seenAt: new Date() },
          })]
        : []),
    ]);
    await this.audit.record({ event: "inbox.conversation_read", instanceId: conversation.instanceId, correlationId: actor, payload: { conversationId } });
  }

  public async sendReply(conversationId: string, instanceId: string, text: string, actor: string, mediaInput?: InboxMediaInput, quotedMessageId?: string): Promise<{ messageId: string }> {
    const normalized = text.trim();
    const media = await decodeMedia(mediaInput);
    if (!normalized && !media) throw new DomainError("A mensagem não pode estar vazia.", "EMPTY_MESSAGE");
    await this.assertCurrentConversation(instanceId, conversationId);
    const conversation = await this.db.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { id: true, instanceId: true, contactJid: true, contactId: true, accountIdentityJid: true } });
    const source = quotedMessageId ? await this.db.inboundMessage.findFirst({ where: { id: quotedMessageId, conversationId } }) : null;
    if (quotedMessageId && !source) throw new DomainError("A referência não pertence a esta conversa.", "QUOTE_NOT_IN_CONVERSATION");
    const sent = await this.privateSender.send({
      instanceId: conversation.instanceId,
      jid: conversation.contactJid,
      text: normalized,
      idempotencyKey: `inbox-${conversationId}-${Date.now()}`,
      ...(source ? { quoted: quoteMessage(source) } : {}),
      ...(media ? { media } : {}),
    });
    if (!sent.result?.messageId) throw new DomainError(sent.resolution.reason ?? "O destinatário não pôde ser resolvido.", "RECIPIENT_UNRESOLVED");
    await this.persistOutgoing(conversation.instanceId, conversation.id, conversation.contactId, conversation.contactJid, sent.result.messageId, normalized || null, media);
    if (source) {
      const sentRow = await this.db.inboundMessage.findUniqueOrThrow({ where: { instanceId_providerMessageId: { instanceId: conversation.instanceId, providerMessageId: sent.result.messageId } }, select: { id: true, mediaMetadata: true } });
      const metadata = sentRow.mediaMetadata && typeof sentRow.mediaMetadata === "object" && !Array.isArray(sentRow.mediaMetadata) ? sentRow.mediaMetadata : {};
      await this.db.inboundMessage.update({ where: { id: sentRow.id }, data: { mediaMetadata: { ...metadata, quote: { providerMessageId: source.providerMessageId, text: source.text ?? source.caption ?? friendlyMediaLabel(source.messageType) } } } });
    }
    await this.audit.record({ event: "inbox.reply_sent", instanceId: conversation.instanceId, correlationId: actor, payload: { conversationId, providerMessageId: sent.result.messageId } });
    return { messageId: sent.result.messageId };
  }

  public async react(conversationId: string, instanceId: string, messageId: string, emoji: string, actor: string): Promise<{ messageId: string }> {
    await this.assertCurrentConversation(instanceId, conversationId);
    const source = await this.db.inboundMessage.findFirst({ where: { id: messageId, conversationId }, include: { conversation: { select: { accountIdentityJid: true } } } });
    if (!source || !source.conversation.accountIdentityJid) throw new DomainError("Mensagem não encontrada nesta conversa.", "MESSAGE_NOT_IN_CONVERSATION");
    if (!this.sessions.sendReaction) throw new DomainError("O provedor não suporta reações.", "REACTION_NOT_SUPPORTED");
    const result = await this.sessions.sendReaction(source.instanceId, quoteMessage(source).key, emoji);
    await applyPrivateReaction(this.db, source.instanceId, source.conversation.accountIdentityJid, source.providerMessageId, source.conversation.accountIdentityJid, emoji);
    await this.audit.record({ event: "inbox.reaction_submitted", instanceId: source.instanceId, correlationId: actor, payload: { messageId, providerMessageId: result.messageId } });
    return { messageId: result.messageId };
  }

  public async deleteMessage(conversationId: string, instanceId: string, messageId: string, actor: string): Promise<{ messageId: string }> {
    await this.assertCurrentConversation(instanceId, conversationId);
    const source = await this.db.inboundMessage.findFirst({ where: { id: messageId, conversationId } });
    if (!source || !source.fromMe) throw new DomainError("Somente mensagens enviadas pela conta podem ser apagadas para todos.", "MESSAGE_DELETE_FORBIDDEN");
    if (!this.sessions.deleteMessage) throw new DomainError("O provedor não suporta apagar mensagens.", "MESSAGE_DELETE_NOT_SUPPORTED");
    const result = await this.sessions.deleteMessage(source.instanceId, quoteMessage(source).key);
    await this.db.inboundMessage.update({ where: { id: source.id }, data: { status: "DELETED", text: "Mensagem apagada", caption: null, mediaData: null, mediaAvailable: false, mediaMimeType: null, mediaFileName: null, mediaSizeBytes: null, mediaStorageKey: null, mediaMetadata: Prisma.JsonNull } });
    await this.audit.record({ event: "inbox.message_deleted", instanceId: source.instanceId, correlationId: actor, payload: { conversationId, messageId, providerMessageId: result.messageId } });
    return { messageId: result.messageId };
  }

  /**
   * Renames the contact of a private conversation for this account (same
   * MANUAL_NEXO name the contacts panel writes). It is stored for the chat JID
   * and, when known, for the phone JID, so LID and phone chats agree. An empty
   * name removes the manual name and WhatsApp's name returns.
   */
  public async renameConversationContact(conversationId: string, instanceId: string, rawName: string, actor: string): Promise<{ displayName: string }> {
    await this.assertCurrentConversation(instanceId, conversationId);
    const live = this.liveIdentity(instanceId);
    const accountIdentityJid = live.jid!;
    const name = rawName.trim().replace(/\s+/g, " ");
    if (name.length > 120) throw new DomainError("O nome deve ter no máximo 120 caracteres.", "INVALID_NAME");
    const conversation = await this.db.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { contactJid: true, contact: { select: { phoneE164: true } } },
    });
    return this.saveManualContactName(instanceId, accountIdentityJid, conversation.contactJid, conversation.contact?.phoneE164 ?? null, name, actor, { conversationId });
  }

  /**
   * "Adicionar" for a number that has no conversation yet (a number tapped in
   * a message or a shared contact card): saves the name for this account so
   * the chat, the list and new messages already show it.
   */
  public async saveContactName(instanceId: string, input: { phone: string; name: string }, actor: string): Promise<{ displayName: string }> {
    const live = this.liveIdentity(instanceId);
    const digits = input.phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) throw new DomainError("Número de telefone inválido.", "INVALID_PHONE");
    const name = input.name.trim().replace(/\s+/g, " ");
    if (!name) throw new DomainError("Informe o nome do contato.", "INVALID_NAME");
    if (name.length > 120) throw new DomainError("O nome deve ter no máximo 120 caracteres.", "INVALID_NAME");
    return this.saveManualContactName(instanceId, live.jid!, `${digits}@s.whatsapp.net`, `+${digits}`, name, actor, {});
  }

  private async saveManualContactName(
    instanceId: string,
    accountIdentityJid: string,
    contactJid: string,
    knownPhone: string | null,
    name: string,
    actor: string,
    context: { conversationId?: string },
  ): Promise<{ displayName: string }> {
    const conversationId = context.conversationId ?? null;
    const chatJid = contactJid.trim().toLowerCase();
    const [identity] = await this.identities.resolveMany(instanceId, [{
      jid: chatJid,
      phone: knownPhone,
      accountIdentityJid,
    }]);
    const digits = identity?.phone?.replace(/\D/g, "") ?? "";
    const phoneE164 = digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
    // Both forms of a Brazilian mobile (with/without the 9th digit) are the
    // same chat, so the name follows whichever one WhatsApp uses.
    const jids = [...new Set([chatJid, ...(phoneE164 ? brazilPhoneVariants(digits).map((variant) => `${variant}@s.whatsapp.net`) : [])])];
    if (!name) {
      await this.db.accountContactIdentity.updateMany({
        where: {
          instanceId,
          accountIdentityJid,
          nameSource: "MANUAL_NEXO",
          OR: [{ canonicalJid: { in: jids } }, ...(phoneE164 ? [{ phoneE164 }] : [])],
        },
        data: { displayName: null, nameSource: null },
      });
    } else {
      if (phoneE164) {
        await this.db.accountContactIdentity.updateMany({
          where: { instanceId, accountIdentityJid, phoneE164, nameSource: "MANUAL_NEXO" },
          data: { displayName: name },
        });
      }
      for (const canonicalJid of jids) {
        const rowPhone = phoneE164 && canonicalJid.endsWith("@s.whatsapp.net") ? `+${canonicalJid.split("@")[0]}` : phoneE164;
        await this.db.accountContactIdentity.upsert({
          where: { instanceId_accountIdentityJid_canonicalJid: { instanceId, accountIdentityJid, canonicalJid } },
          create: { instanceId, accountIdentityJid, canonicalJid, phoneE164: rowPhone, displayName: name, nameSource: "MANUAL_NEXO" },
          update: { displayName: name, nameSource: "MANUAL_NEXO", ...(rowPhone ? { phoneE164: rowPhone } : {}) },
        });
      }
      mirrorContactNameToPhoneBook({ instanceId, accountIdentityJid, phoneE164, name });
    }
    await this.audit.record({
      event: "inbox.contact_renamed",
      instanceId,
      correlationId: actor,
      payload: { conversationId, jids, cleared: !name, accountIdentityJid },
    });
    const [updated] = await this.identities.resolveMany(instanceId, [{ jid: chatJid, phone: phoneE164, accountIdentityJid }]);
    invalidateDirectoryCatalog(instanceId);
    return { displayName: updated?.displayName ?? name };
  }

  /** "Apagar conversa" in the Central (the phone keeps its copy; see below). */
  public async deleteConversation(conversationId: string, instanceId: string, actor: string): Promise<{ deleted: true }> {
    await this.assertCurrentConversation(instanceId, conversationId);
    const live = this.liveIdentity(instanceId);
    const conversation = await this.db.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { contactJid: true },
    });
    const recent = await this.db.inboundMessage.findMany({
      where: { conversationId },
      orderBy: { timestamp: "desc" },
      take: 200,
      select: { providerMessageId: true, remoteJid: true, fromMe: true, timestamp: true },
    });
    // The chat as the phone knows it: the JID its messages arrive with (phone
    // number or LID), each with its newest message.
    const newestByChat = new Map<string, { id: string | null; fromMe: boolean; timestamp: Date }>();
    for (const message of recent) {
      const jid = message.remoteJid.trim().toLowerCase();
      if (!jid || jid.endsWith("@g.us") || jid.includes("broadcast") || newestByChat.has(jid)) continue;
      newestByChat.set(jid, { id: message.providerMessageId, fromMe: message.fromMe, timestamp: message.timestamp });
    }
    // Deliberately NOT sent to WhatsApp: deleting a chat is an app-state patch
    // (chatModify), and WhatsApp unlinked the session (device_removed) right
    // after such a patch twice (markRead and deleteChat). Deleting on the
    // phone still removes the chat here through the chats.delete event.
    const removed = await deleteLocalPrivateConversation(this.db, instanceId, live.jid!, [conversation.contactJid, ...newestByChat.keys()]);
    await this.audit.record({
      event: "inbox.conversation_deleted",
      instanceId,
      correlationId: actor,
      payload: { conversationId, contactJid: conversation.contactJid, chats: [...newestByChat.keys()], removedConversations: removed, accountIdentityJid: live.jid },
    });
    return { deleted: true };
  }

  /**
   * "Excluir contato": from the phone's address book first (nothing is sent
   * unless that record is confirmed on the server) and then from this account
   * here. As on WhatsApp, an existing chat stays, showing the number.
   */
  public async deleteContact(instanceId: string, input: { phone: string; dryRun?: boolean }, actor: string): Promise<{ deleted: boolean; removedFromPhone: boolean; foundOnPhone: boolean }> {
    const live = this.liveIdentity(instanceId);
    const accountJid = live.jid;
    const digits = input.phone.replace(/\D/g, "");
    if (!accountJid || digits.length < 8) throw new DomainError("Contato inválido para excluir.", "INVALID_CONTACT");
    if (!this.sessions.removePhoneContact) throw new DomainError("Provedor sem agenda.", "PHONE_CONTACTS_UNAVAILABLE");
    const phoneResult = await this.sessions.removePhoneContact(instanceId, { pnJid: `${digits}@s.whatsapp.net`, ...(input.dryRun ? { dryRun: true } : {}) });
    const removedFromPhone = Boolean(phoneResult.removed);
    const foundOnPhone = Boolean(phoneResult.found);
    if (input.dryRun) return { deleted: false, removedFromPhone, foundOnPhone };
    const variants = brazilPhoneVariants(digits);
    const phones = [...variants.map((value) => `+${value}`), ...variants];
    const numberJids = variants.map((value) => `${value}@s.whatsapp.net`);
    const identities = await this.db.accountContactIdentity.findMany({
      where: { instanceId, accountIdentityJid: accountJid, OR: [{ phoneE164: { in: phones } }, { canonicalJid: { in: numberJids } }] },
      select: { canonicalJid: true },
    });
    const jids = [...new Set([...numberJids, ...identities.map((row) => row.canonicalJid)])];
    const withChat = new Set((await this.db.conversation.findMany({
      where: { instanceId, accountIdentityJid: accountJid, contactJid: { in: jids } },
      select: { contactJid: true },
    })).map((row) => row.contactJid));
    const deletedAt = new Date().toISOString();
    await this.db.$transaction(async (tx) => {
      const providerRows = await tx.whatsAppContact.findMany({
        where: { instanceId, sourceAccountJid: accountJid, jid: { in: jids } },
        select: { jid: true, metadata: true },
      });
      const known = new Set(providerRows.map((row) => row.jid));
      for (const row of providerRows) {
        await tx.whatsAppContact.update({
          where: { instanceId_jid: { instanceId, jid: row.jid } },
          data: { enabled: false, metadata: { ...metadataObject(row.metadata), deletedAt } },
        });
      }
      // Marks the number too, so a later event doesn't bring it back.
      for (const jid of numberJids.filter((value) => !known.has(value))) {
        await tx.whatsAppContact.upsert({
          where: { instanceId_jid: { instanceId, jid } },
          create: { instanceId, sourceAccountJid: accountJid, jid, phoneE164: `+${jid.split("@")[0]}`, source: "WHATSAPP_CONTACT", enabled: false, metadata: { deletedAt } },
          update: {},
        });
      }
      await tx.accountContactIdentity.deleteMany({
        where: { instanceId, accountIdentityJid: accountJid, canonicalJid: { in: jids.filter((jid) => !withChat.has(jid)) } },
      });
      await tx.accountContactIdentity.updateMany({
        where: { instanceId, accountIdentityJid: accountJid, canonicalJid: { in: jids.filter((jid) => withChat.has(jid)) } },
        data: { displayName: null, nameSource: null },
      });
      await tx.recipientListMember.deleteMany({
        where: { sourceAccountJid: accountJid, list: { instanceId }, contact: { phoneE164: { in: phones } } },
      });
    });
    this.sessions.forgetContact?.(instanceId, jids);
    invalidateDirectoryCatalog(instanceId);
    await this.audit.record({ event: "inbox.contact_deleted", instanceId, correlationId: actor, payload: { removedFromPhone, foundOnPhone, accountIdentityJid: accountJid } });
    return { deleted: true, removedFromPhone, foundOnPhone };
  }

  /** "Pesquisar na conversa" (🔍): messages whose text, caption or file name contain the term. */
  public async searchConversation(conversationId: string, instanceId: string, rawQuery: string) {
    await this.assertCurrentConversation(instanceId, conversationId);
    const query = rawQuery.trim().replace(/\s+/g, " ");
    if (query.length < 2) return { results: [] };
    const rows = await this.db.inboundMessage.findMany({
      where: {
        conversationId,
        status: { not: "DELETED" },
        OR: [
          { text: { contains: query, mode: "insensitive" } },
          { caption: { contains: query, mode: "insensitive" } },
          { mediaFileName: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { timestamp: "desc" },
      take: 50,
      select: { id: true, providerMessageId: true, timestamp: true, fromMe: true, text: true, caption: true, mediaFileName: true, messageType: true },
    });
    return {
      results: rows.map((row) => ({
        id: row.id,
        providerMessageId: row.providerMessageId,
        timestamp: row.timestamp.toISOString(),
        fromMe: row.fromMe,
        senderName: null as string | null,
        messageType: normalizeMessageType(row.messageType),
        text: row.text ?? row.caption ?? row.mediaFileName ?? "",
      })),
    };
  }

  public async searchGroup(instanceId: string, groupId: string, rawQuery: string) {
    const live = this.liveIdentity(instanceId);
    const query = rawQuery.trim().replace(/\s+/g, " ");
    if (query.length < 2) return { results: [] };
    const rows = await this.db.promotionSourceMessage.findMany({
      where: {
        instanceId,
        groupId,
        accountIdentityJid: live.jid,
        OR: [
          { textContent: { contains: query, mode: "insensitive" } },
          { caption: { contains: query, mode: "insensitive" } },
          { mediaFileName: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { messageTimestamp: "desc" },
      take: 50,
      select: { id: true, providerMessageId: true, messageTimestamp: true, fromMe: true, senderJid: true, textContent: true, caption: true, mediaFileName: true, messageType: true },
    });
    const senders = [...new Set(rows.map((row) => row.senderJid).filter((jid): jid is string => Boolean(jid)))];
    const resolved = await this.identities.resolveMany(instanceId, senders.map((jid) => ({ jid, accountIdentityJid: live.jid })));
    const senderNames = new Map(senders.map((jid, index) => [jid, resolved[index]?.displayName ?? null]));
    return {
      results: rows.map((row) => ({
        id: row.id,
        providerMessageId: row.providerMessageId,
        timestamp: row.messageTimestamp.toISOString(),
        fromMe: row.fromMe,
        senderName: row.senderJid ? senderNames.get(row.senderJid) ?? null : null,
        messageType: normalizeMessageType(row.messageType),
        text: row.textContent ?? row.caption ?? row.mediaFileName ?? "",
      })),
    };
  }

  /** WhatsApp's edit window for a sent message. */
  private static readonly EDIT_WINDOW_MS = 15 * 60_000;

  private validateEdit(source: { fromMe: boolean; messageType: string; timestamp: Date; deleted: boolean }, text: string): string {
    const normalized = text.trim();
    if (!normalized) throw new DomainError("A mensagem não pode ficar vazia.", "EMPTY_MESSAGE");
    if (normalized.length > 4096) throw new DomainError("A mensagem é longa demais.", "MESSAGE_TOO_LONG");
    if (!source.fromMe || source.deleted) throw new DomainError("Somente mensagens enviadas pela conta podem ser editadas.", "MESSAGE_EDIT_FORBIDDEN");
    if (source.messageType !== "TEXT" && source.messageType !== "EXTENDED_TEXT") throw new DomainError("Somente mensagens de texto podem ser editadas.", "MESSAGE_EDIT_FORBIDDEN");
    if (Date.now() - source.timestamp.getTime() > InboxService.EDIT_WINDOW_MS) throw new DomainError("O WhatsApp só permite editar até 15 minutos depois do envio.", "MESSAGE_EDIT_EXPIRED");
    return normalized;
  }

  public async editMessage(conversationId: string, instanceId: string, messageId: string, text: string, actor: string): Promise<{ messageId: string }> {
    await this.assertCurrentConversation(instanceId, conversationId);
    const source = await this.db.inboundMessage.findFirst({ where: { id: messageId, conversationId } });
    if (!source) throw new DomainError("Mensagem não encontrada nesta conversa.", "MESSAGE_NOT_FOUND");
    const normalized = this.validateEdit({ fromMe: source.fromMe, messageType: source.messageType, timestamp: source.timestamp, deleted: source.status === "DELETED" }, text);
    if (!this.sessions.editMessage) throw new DomainError("O provedor não suporta editar mensagens.", "MESSAGE_EDIT_NOT_SUPPORTED");
    const result = await this.sessions.editMessage(source.instanceId, quoteMessage(source).key, normalized);
    await this.db.inboundMessage.update({
      where: { id: source.id },
      data: { text: normalized, mediaMetadata: { ...(metadataObject(source.mediaMetadata) ?? {}), edited: true } as Prisma.InputJsonValue },
    });
    await this.audit.record({ event: "inbox.message_edited", instanceId: source.instanceId, correlationId: actor, payload: { conversationId, messageId, providerMessageId: source.providerMessageId } });
    return { messageId: result.messageId };
  }

  public async editGroupMessage(instanceId: string, groupId: string, messageId: string, text: string, actor: string): Promise<{ messageId: string }> {
    const live = this.liveIdentity(instanceId);
    const source = await this.db.promotionSourceMessage.findFirst({ where: { id: messageId, instanceId, groupId, accountIdentityJid: live.jid } });
    if (!source) throw new DomainError("Mensagem não encontrada neste grupo.", "MESSAGE_NOT_IN_GROUP");
    const normalized = this.validateEdit({ fromMe: source.fromMe, messageType: source.messageType, timestamp: source.messageTimestamp, deleted: source.textContent === "Mensagem apagada" && !source.hasMedia }, text);
    if (!this.sessions.editMessage) throw new DomainError("O provedor não suporta editar mensagens.", "MESSAGE_EDIT_NOT_SUPPORTED");
    const result = await this.sessions.editMessage(instanceId, { remoteJid: groupId, id: source.providerMessageId, fromMe: true }, normalized);
    await this.db.promotionSourceMessage.update({
      where: { id: source.id },
      data: {
        textContent: normalized,
        preview: normalized.replace(/\s+/g, " ").slice(0, 500),
        mediaMetadata: { ...(metadataObject(source.mediaMetadata) ?? {}), edited: true } as Prisma.InputJsonValue,
      },
    });
    await this.audit.record({ event: "inbox.group_message_edited", instanceId, correlationId: actor, payload: { groupId, messageId, providerMessageId: source.providerMessageId } });
    return { messageId: result.messageId };
  }

  public async reactGroupMessage(instanceId: string, groupId: string, messageId: string, emoji: string, actor: string): Promise<{ messageId: string }> {
    const live = this.liveIdentity(instanceId);
    const source = await this.db.promotionSourceMessage.findFirst({ where: { id: messageId, instanceId, groupId, accountIdentityJid: live.jid } });
    if (!source) throw new DomainError("Mensagem não encontrada neste grupo.", "MESSAGE_NOT_IN_GROUP");
    if (!this.sessions.sendReaction) throw new DomainError("O provedor não suporta reações.", "REACTION_NOT_SUPPORTED");
    const result = await this.sessions.sendReaction(instanceId, {
      remoteJid: groupId,
      id: source.providerMessageId,
      fromMe: source.fromMe,
      ...(!source.fromMe && source.senderJid ? { participant: source.senderJid } : {}),
    }, emoji);
    await this.audit.record({ event: "inbox.group_reaction_submitted", instanceId, correlationId: actor, payload: { groupId, messageId, providerMessageId: result.messageId } });
    return { messageId: result.messageId };
  }

  public async deleteGroupMessage(instanceId: string, groupId: string, messageId: string, actor: string): Promise<{ messageId: string }> {
    const live = this.liveIdentity(instanceId);
    const source = await this.db.promotionSourceMessage.findFirst({ where: { id: messageId, instanceId, groupId, accountIdentityJid: live.jid } });
    if (!source || !source.fromMe) throw new DomainError("Somente mensagens enviadas pela conta podem ser apagadas para todos.", "MESSAGE_DELETE_FORBIDDEN");
    if (!this.sessions.deleteMessage) throw new DomainError("O provedor não suporta apagar mensagens.", "MESSAGE_DELETE_NOT_SUPPORTED");
    const result = await this.sessions.deleteMessage(instanceId, { remoteJid: groupId, id: source.providerMessageId, fromMe: true });
    await this.db.promotionSourceMessage.update({ where: { id: source.id }, data: { preview: "Mensagem apagada", textContent: "Mensagem apagada", caption: null, hasMedia: false, mediaData: null, mediaAvailable: false, mediaMimeType: null, mediaFileName: null, mediaSizeBytes: null, mediaStorageKey: null, mediaMetadata: Prisma.JsonNull } });
    await this.audit.record({ event: "inbox.group_message_deleted", instanceId, correlationId: actor, payload: { groupId, messageId, providerMessageId: result.messageId } });
    return { messageId: result.messageId };
  }

  /**
   * Forwards one persisted message to one or more conversations owned by the
   * same live WhatsApp account.  Each destination is processed independently,
   * with an auditable result, so one unavailable group never hides successes
   * delivered to the other destinations.
   */
  public async forwardMessage(input: ForwardInput, actor: string): Promise<{
    sourceMessageId: string;
    results: Array<{ sourceMessageId: string; destination: ForwardDestination; status: "SENT" | "FAILED"; messageId?: string; error?: string }>;
  }> {
    const sources = input.sources?.length ? input.sources : input.source ? [input.source] : [];
    if (sources.length === 0 || sources.length > 50) throw new DomainError("Selecione de 1 a 50 mensagens para encaminhar.", "INVALID_FORWARD_SOURCES");
    const sourceKeys = sources.map((source) => `${source.kind}:${source.kind === "GROUP" ? `${source.groupId}:` : ""}${source.messageId}`);
    if (new Set(sourceKeys).size !== sourceKeys.length) throw new DomainError("A mesma mensagem não pode ser encaminhada mais de uma vez na seleção.", "DUPLICATE_FORWARD_SOURCE");
    const scopedSources = await Promise.all(sources.map(async (source, index) => {
      if (source.kind === "PRIVATE") {
        const message = await this.db.inboundMessage.findUnique({ where: { id: source.messageId }, select: { instanceId: true, timestamp: true } });
        if (!message) throw new DomainError("Mensagem de origem não encontrada.", "MESSAGE_NOT_FOUND");
        if (source.instanceId && message.instanceId !== source.instanceId) throw new DomainError("A mensagem de origem não pertence à conta informada.", "FORWARD_SOURCE_SCOPE");
        return { source, instanceId: message.instanceId, timestamp: message.timestamp, index };
      }
      const message = await this.db.promotionSourceMessage.findUnique({ where: { id: source.messageId }, select: { instanceId: true, groupId: true, messageTimestamp: true } });
      if (!message || message.groupId !== source.groupId) throw new DomainError("Mensagem de origem não encontrada neste grupo.", "MESSAGE_NOT_FOUND");
      if (message.instanceId !== source.instanceId) throw new DomainError("A mensagem de origem não pertence à conta informada.", "FORWARD_SOURCE_SCOPE");
      return { source, instanceId: message.instanceId, timestamp: message.messageTimestamp, index };
    }));
    const sourceInstanceId = scopedSources[0]?.instanceId;
    if (!sourceInstanceId || scopedSources.some((item) => item.instanceId !== sourceInstanceId)) {
      throw new DomainError("As mensagens precisam pertencer à mesma conta WhatsApp.", "FORWARD_SOURCE_SCOPE");
    }
    const orderedSources = chronologicalStableSort(scopedSources, (item) => item.timestamp);
    const results: Array<{ sourceMessageId: string; destination: ForwardDestination; status: "SENT" | "FAILED"; messageId?: string; error?: string }> = [];
    // Each forward action is its own send (forwarding the same message again
    // must reach WhatsApp again); duplicates are only prevented inside it.
    const forwardRequestId = randomUUID();
    for (const { source } of orderedSources) {
      try {
        const response = await this.forwardOne({ source, destinations: input.destinations, forwardRequestId }, actor);
        results.push(...response.results.map((result) => ({ sourceMessageId: response.sourceMessageId, ...result })));
      } catch (error) {
        // One unavailable message never cancels the others in the selection.
        const message = error instanceof Error ? error.message : "Falha ao encaminhar mensagem.";
        results.push(...input.destinations.map((destination) => ({ sourceMessageId: source.messageId, destination, status: "FAILED" as const, error: message })));
        await this.audit.record({ event: "inbox.message_forward_failed", instanceId: sourceInstanceId, correlationId: actor, payload: { sourceMessageId: source.messageId, error: message } });
      }
    }
    return { sourceMessageId: orderedSources[0]!.source.messageId, results };
  }

  private async forwardOne(input: { source: ForwardSource; destinations: ForwardDestination[]; forwardRequestId: string }, actor: string): Promise<{
    sourceMessageId: string;
    results: Array<{ destination: ForwardDestination; status: "SENT" | "FAILED"; messageId?: string; error?: string }>;
  }> {
    if (input.destinations.length === 0 || input.destinations.length > 50) {
      throw new DomainError("Selecione ao menos um destino e no máximo 50.", "INVALID_FORWARD_DESTINATIONS");
    }
    const sourceInstanceId = input.source.kind === "PRIVATE"
      ? (await this.db.inboundMessage.findUnique({ where: { id: input.source.messageId }, select: { instanceId: true } }))?.instanceId
      : input.source.instanceId;
    if (!sourceInstanceId) throw new DomainError("Mensagem de origem não encontrada.", "MESSAGE_NOT_FOUND");
    if (input.source.kind === "PRIVATE" && input.source.instanceId && input.source.instanceId !== sourceInstanceId) {
      throw new DomainError("A mensagem de origem pertence a outra conta.", "MESSAGE_NOT_CURRENT_ACCOUNT");
    }
    const live = this.liveIdentity(sourceInstanceId);
    let text = "";
    let decodedSourceMedia: GroupMedia | undefined;
    let sourceHasMedia = false;
    let sourceProviderId = input.source.messageId;

    if (input.source.kind === "PRIVATE") {
      const source = await this.db.inboundMessage.findUnique({
        where: { id: input.source.messageId },
        select: {
          id: true, instanceId: true, conversationId: true, providerMessageId: true,
          text: true, caption: true, messageType: true, mediaAvailable: true,
          conversation: { select: { accountIdentityJid: true } },
        },
      });
      if (!source || source.instanceId !== sourceInstanceId || source.conversation.accountIdentityJid !== live.jid) {
        throw new DomainError("A mensagem de origem não pertence à conta conectada.", "MESSAGE_NOT_CURRENT_ACCOUNT");
      }
      text = source.text?.trim() || source.caption?.trim() || "";
      sourceProviderId = source.providerMessageId;
      sourceHasMedia = normalizeMessageType(source.messageType) !== "TEXT";
      if (source.mediaAvailable) {
        decodedSourceMedia = await this.forwardMediaFromResponse(await this.getMedia(source.id, sourceInstanceId, { fullWait: true }), source.messageType);
      }
    } else {
      const source = await this.db.promotionSourceMessage.findUnique({
        where: { id: input.source.messageId },
        select: {
          id: true, instanceId: true, groupId: true, providerMessageId: true,
          accountIdentityJid: true, textContent: true, caption: true,
          mediaAvailable: true, hasMedia: true, messageType: true,
        },
      });
      if (!source || source.instanceId !== sourceInstanceId || source.groupId !== input.source.groupId || source.accountIdentityJid !== live.jid) {
        throw new DomainError("A mensagem de grupo não pertence à conta conectada.", "MESSAGE_NOT_CURRENT_ACCOUNT");
      }
      text = source.textContent?.trim() || source.caption?.trim() || "";
      sourceProviderId = source.providerMessageId;
      sourceHasMedia = source.hasMedia || normalizeMessageType(source.messageType) !== "TEXT";
      if (source.mediaAvailable) {
        decodedSourceMedia = await this.forwardMediaFromResponse(await this.getGroupMedia(source.instanceId, source.groupId, source.id, { fullWait: true }), source.messageType);
      }
    }
    // Never forward a photo/audio/video as just its caption: the media must go.
    if (sourceHasMedia && !decodedSourceMedia) {
      throw new DomainError("A mídia desta mensagem não está disponível para encaminhar (abra a conversa para baixá-la e tente de novo).", "SOURCE_MEDIA_UNAVAILABLE");
    }
    if (!text && !decodedSourceMedia) throw new DomainError("A mensagem está vazia e não pode ser encaminhada.", "SOURCE_MEDIA_UNAVAILABLE");

    const results: Array<{ destination: ForwardDestination; status: "SENT" | "FAILED"; messageId?: string; error?: string }> = [];
    for (const destination of input.destinations) {
      try {
        let messageId: string;
        if (destination.kind === "PRIVATE") {
          let conversation: { id: string; instanceId: string; contactId: string | null; contactJid: string; accountIdentityJid: string | null } | null = null;
          let recipientContactId: string | null = null;
          let recipientPhone: string | null = null;
          let sendJid: string | null = null;
          if ("conversationId" in destination) {
            conversation = await this.db.conversation.findUnique({
              where: { id: destination.conversationId },
              select: { id: true, instanceId: true, contactId: true, contactJid: true, accountIdentityJid: true },
            });
            if (!conversation || conversation.instanceId !== sourceInstanceId || conversation.accountIdentityJid !== live.jid) {
              throw new DomainError("Destino privado não pertence à conta de origem.", "FORWARD_DESTINATION_SCOPE");
            }
            recipientContactId = conversation.contactId;
            sendJid = conversation.contactJid;
          } else {
            const list = await this.db.recipientList.findUnique({ where: { instanceId: sourceInstanceId }, select: { id: true } });
            const membership = list ? await this.db.recipientListMember.findFirst({
              where: { listId: list.id, contactId: destination.contactId, sourceAccountJid: live.jid },
              select: { contactId: true, contact: { select: { phoneE164: true } } },
            }) : null;
            if (!membership || !/^\+\d{10,15}$/.test(membership.contact.phoneE164)) {
              throw new DomainError("Contato de destino não pertence à conta atual ou não tem telefone válido.", "FORWARD_DESTINATION_SCOPE");
            }
            recipientContactId = membership.contactId;
            recipientPhone = membership.contact.phoneE164;
          }
          const sent = await this.privateSender.send({
            instanceId: sourceInstanceId,
            ...(recipientContactId ? { contactId: recipientContactId } : {}),
            ...(recipientPhone ? { phoneE164: recipientPhone } : {}),
            ...(sendJid ? { jid: sendJid } : {}),
            text,
            idempotencyKey: `forward-${input.forwardRequestId}-${sourceProviderId}-${"conversationId" in destination ? destination.conversationId : destination.contactId}`,
            ...(decodedSourceMedia ? { media: decodedSourceMedia } : {}),
          });
          if (!sent.result?.messageId) throw new DomainError(sent.resolution.reason ?? "Destino privado não resolvido.", "RECIPIENT_UNRESOLVED");
          messageId = sent.result.messageId;
          if (!conversation) {
            const resolvedJid = sent.resolution.pnJid ?? sent.resolution.sendJid;
            if (!resolvedJid) throw new DomainError("A conversa não pôde ser identificada após o envio.", "RECIPIENT_UNRESOLVED");
            conversation = await ensureCanonicalConversation(this.db, {
              instanceId: sourceInstanceId,
              accountIdentityJid: live.jid!,
              accountIdentityPhone: live.phone,
              remoteJid: resolvedJid,
              contactId: recipientContactId,
            });
          }
          await this.persistOutgoing(sourceInstanceId, conversation.id, recipientContactId, conversation.contactJid, messageId, text || null, decodedSourceMedia);
        } else {
          if (destination.instanceId !== sourceInstanceId) throw new DomainError("Destino de grupo pertence a outra conta.", "FORWARD_DESTINATION_SCOPE");
          const group = (await this.sessions.listPromotionGroups(sourceInstanceId)).find((candidate) => candidate.id === destination.groupId);
          if (!group || !group.canPost) throw new DomainError("A conta não pode publicar neste grupo.", "GROUP_POST_FORBIDDEN");
          const sent = await this.sessions.sendGroupMessage(sourceInstanceId, destination.groupId, text, decodedSourceMedia);
          if (!sent.messageId?.trim()) throw new DomainError("O provedor não retornou uma identificação.", "PROVIDER_MESSAGE_ID_MISSING");
          messageId = sent.messageId;
          const media = decodedSourceMedia;
          const stored = await this.storeOutgoingMedia(sourceInstanceId, messageId, media);
          await this.db.promotionSourceMessage.upsert({
            where: { instanceId_providerMessageId: { instanceId: sourceInstanceId, providerMessageId: messageId } },
            create: {
              instanceId: sourceInstanceId, accountIdentityJid: live.jid, groupId: destination.groupId, groupName: group.name,
              providerMessageId: messageId, messageTimestamp: new Date(), messageType: media ? (media.mediaKind === "STICKER" ? "STICKER" : media.mimeType.startsWith("image/") ? "IMAGE" : media.mimeType.startsWith("video/") ? "VIDEO" : media.mimeType.startsWith("audio/") ? "AUDIO" : "DOCUMENT") : "TEXT",
              preview: (text || mediaPreview(media)).slice(0, 500), textContent: text || null, caption: text || null, hasMedia: Boolean(media), senderJid: live.jid, fromMe: true, direction: "SELF",
              ...(media ? { mediaMimeType: media.mimeType, mediaFileName: media.fileName ?? null, mediaSizeBytes: media.data.length, mediaAvailable: true, ...(stored ? { mediaStorageKey: stored.storageKey } : { mediaData: media.data as unknown as Uint8Array<ArrayBuffer> }) } : {}),
            }, update: {},
          });
        }
        results.push({ destination, status: "SENT", messageId });
        await this.audit.record({ event: "inbox.message_forwarded", instanceId: sourceInstanceId, correlationId: actor, payload: { sourceMessageId: input.source.messageId, destination, providerMessageId: messageId } });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Falha ao encaminhar mensagem.";
        results.push({ destination, status: "FAILED", error: message });
        await this.audit.record({ event: "inbox.message_forward_failed", instanceId: sourceInstanceId, correlationId: actor, payload: { sourceMessageId: input.source.messageId, destination, error: message } });
      }
    }
    return { sourceMessageId: input.source.messageId, results };
  }

  public async startConversation(input: { instanceId: string; contactId?: string; jid?: string; phone?: string; text: string; media?: InboxMediaInput }, actor: string): Promise<{ conversationId: string; messageId: string }> {
    const normalizedText = input.text.trim();
    const media = await decodeMedia(input.media);
    if (!normalizedText && !media) throw new DomainError("A mensagem não pode estar vazia.", "EMPTY_MESSAGE");
    const liveIdentity = this.liveIdentity(input.instanceId);
    const instance = await this.db.instance.findUnique({
      where: { id: input.instanceId },
      select: { id: true, status: true },
    });
    if (!instance || instance.status !== "READY") throw new DomainError("Esta conta está desconectada. Reconecte o WhatsApp para enviar.", "INSTANCE_NOT_READY");

    let contact: { id: string; phoneE164: string } | null = null;
    if (input.contactId) {
      contact = await this.db.contact.findFirst({
        where: {
          id: input.contactId,
          listMemberships: { some: { list: { instanceId: input.instanceId }, sourceAccountJid: liveIdentity.jid } },
        },
        select: { id: true, phoneE164: true },
      });
      if (!contact) throw new DomainError("O contato não pertence à lista desta conta.", "CONTACT_NOT_IN_INSTANCE");
    }
    const phone = contact?.phoneE164 ?? normalizePhone(input.phone);
    if (!phone && !input.jid) throw new DomainError("Informe um contato, JID ou um número válido com DDI.", "INVALID_PHONE");
    const sent = await this.privateSender.send({
      instanceId: input.instanceId,
      ...(contact
        ? { contactId: contact.id, phoneE164: phone }
        : input.jid
          ? { jid: input.jid, ...(phone ? { phoneE164: phone } : {}) }
          : { phoneE164: phone as string }),
      text: normalizedText,
      idempotencyKey: `inbox-start-${input.instanceId}-${contact?.id ?? phone}-${randomUUID()}`,
      ...(media ? { media } : {}),
    });
    if (!sent.result?.messageId || !sent.resolution.sendJid) {
      const reasons: Record<string, string> = {
        RECIPIENT_NOT_ON_WHATSAPP: "Este número não tem WhatsApp. Confira o DDD e o número.",
        RECIPIENT_IDENTITY_MISMATCH: "O número informado não corresponde à conta do WhatsApp encontrada.",
        RECIPIENT_RESOLUTION_ERROR: "O WhatsApp não respondeu a consulta do número. Tente de novo em alguns segundos.",
      };
      throw new DomainError(reasons[sent.resolution.reason ?? ""] ?? "O destinatário não pôde ser resolvido por esta conta.", sent.resolution.reason ?? "RECIPIENT_UNRESOLVED");
    }
    const conversation = await ensureCanonicalConversation(this.db, {
      instanceId: input.instanceId, accountIdentityJid: liveIdentity.jid!, accountIdentityPhone: liveIdentity.phone,
      remoteJid: sent.resolution.pnJid ?? sent.resolution.sendJid, contactId: contact?.id ?? null,
    });
    const contactJid = conversation.contactJid;
    await this.persistOutgoing(input.instanceId, conversation.id, contact?.id ?? null, contactJid, sent.result.messageId, normalizedText || null, media);
    await this.audit.record({ event: "inbox.conversation_started", instanceId: input.instanceId, correlationId: actor, payload: { conversationId: conversation.id, providerMessageId: sent.result.messageId, contactId: contact?.id ?? null, contactJid } });
    return { conversationId: conversation.id, messageId: sent.result.messageId };
  }

  /** Sent media goes to the media storage (files), not into the database row. */
  private async storeOutgoingMedia(instanceId: string, providerMessageId: string, media: GroupMedia | undefined): Promise<{ storageKey: string; sizeBytes: number } | null> {
    if (!media) return null;
    const type: InboundMediaType = media.mediaKind === "STICKER" ? "sticker"
      : media.mimeType.startsWith("image/") ? "image"
        : media.mimeType.startsWith("video/") ? "video"
          : media.mimeType.startsWith("audio/") ? "audio"
            : "document";
    const data = media.data;
    async function* single(): AsyncIterable<Uint8Array> { yield data; }
    return persistInboundMedia(instanceId, "outgoing", providerMessageId, type, single()).catch(() => null);
  }

  private async persistOutgoing(instanceId: string, conversationId: string, contactId: string | null, contactJid: string, providerMessageId: string, text: string | null, media?: GroupMedia): Promise<void> {
    const timestamp = new Date();
    const stored = await this.storeOutgoingMedia(instanceId, providerMessageId, media);
    await this.db.inboundMessage.upsert({
      where: { instanceId_providerMessageId: { instanceId, providerMessageId } },
      create: {
        instanceId,
        conversationId,
        contactId,
        providerMessageId,
        contactJid,
        remoteJid: contactJid,
        senderJid: null,
        fromMe: true,
        direction: "OUTGOING",
        status: "SUBMITTED",
        timestamp,
        messageType: media ? (media.mediaKind === "STICKER" ? "STICKER" : media.mimeType.startsWith("image/") ? "IMAGE" : media.mimeType.startsWith("video/") ? "VIDEO" : media.mimeType.startsWith("audio/") ? (media.audioMode === "PTT" ? "VOICE" : "AUDIO") : "DOCUMENT") : "TEXT",
        text,
        ...(media ? { ...(stored ? { mediaStorageKey: stored.storageKey } : { mediaData: media.data as unknown as Uint8Array<ArrayBuffer> }), mediaMimeType: media.mimeType, mediaSizeBytes: media.data.length, mediaAvailable: true, ...(media.fileName ? { mediaFileName: media.fileName } : {}), mediaMetadata: { mimeType: media.mimeType, fileName: media.fileName ?? null } } : {}),
        readAt: timestamp,
      },
      update: {},
    });
    await this.db.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: timestamp, lastText: text || mediaPreview(media) } });
  }

  public async listQuickReplies(instanceId?: string) {
    return this.db.quickReply.findMany({
      where: { active: true, OR: [{ scope: "GLOBAL" }, ...(instanceId ? [{ scope: "INSTANCE" as const, instanceId }] : [])] },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, text: true, scope: true, instanceId: true, active: true, sortOrder: true },
    });
  }

  public async createQuickReply(input: { name: string; text: string; instanceId?: string | null; scope?: "GLOBAL" | "INSTANCE" }, actor: string) {
    const reply = await this.db.quickReply.create({ data: { name: input.name.trim(), text: input.text.trim(), instanceId: input.scope === "INSTANCE" ? input.instanceId ?? null : null, scope: input.scope ?? "GLOBAL" } });
    await this.audit.record({ event: "quick_reply.created", ...(reply.instanceId ? { instanceId: reply.instanceId } : {}), correlationId: actor, payload: { quickReplyId: reply.id } });
    return reply;
  }

  public async updateQuickReply(id: string, input: { name: string; text: string; active?: boolean; sortOrder?: number }, actor: string) {
    const reply = await this.db.quickReply.update({ where: { id }, data: { name: input.name.trim(), text: input.text.trim(), ...(input.active === undefined ? {} : { active: input.active }), ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }) } });
    await this.audit.record({ event: "quick_reply.updated", ...(reply.instanceId ? { instanceId: reply.instanceId } : {}), correlationId: actor, payload: { quickReplyId: reply.id } });
    return reply;
  }

  public async deleteQuickReply(id: string, actor: string): Promise<void> {
    const reply = await this.db.quickReply.delete({ where: { id } });
    await this.audit.record({ event: "quick_reply.deleted", ...(reply.instanceId ? { instanceId: reply.instanceId } : {}), correlationId: actor, payload: { quickReplyId: id } });
  }
}
