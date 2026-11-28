import type { PrismaClient } from "@prisma/client";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { ContactIdentityService } from "./contact-identity-service.js";
import { CurrentAccountContext } from "./current-account-context.js";
import { filterInboundNotifications } from "./inbound-notification-filter.js";
import { conversationAliasJids } from "./conversation-aliases.js";
import { groupReadReceiptKeys, privateReadReceiptKeys, sendReadReceipts } from "./whatsapp-read-sync.js";

type CurrentAccountScope = { instanceId: string; accountIdentityJid: string };

export type NotificationSoundProfile =
  | "soft"
  | "classic"
  | "digital"
  | "double"
  | "crystal"
  | "pop"
  | "bell"
  | "pulse"
  | "ping"
  | "chime"
  | "drop"
  | "radar"
  | "knock"
  | "glass"
  | "disabled";
export type NotificationPreferences = {
  notifyPrivate: boolean;
  notifyMonitoredGroups: boolean;
  notifyToast: boolean;
  notifySound: boolean;
  notificationSound: NotificationSoundProfile;
  notifySoundVolume: number;
};
const notificationSoundProfiles = new Set<NotificationSoundProfile>([
  "soft",
  "classic",
  "digital",
  "double",
  "crystal",
  "pop",
  "bell",
  "pulse",
  "ping",
  "chime",
  "drop",
  "radar",
  "knock",
  "glass",
  "disabled",
]);

function phoneFromJid(value: string | null | undefined): string | null {
  if (!value) return null;
  const [local, server] = value.trim().toLowerCase().replace(/:\d+(?=@)/, "").split("@");
  if (!local || (server && server !== "s.whatsapp.net" && server !== "c.us")) return null;
  const digits = local.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}
function normalizeNotificationPreferences(input: {
  notifyPrivate: boolean;
  notifyMonitoredGroups: boolean;
  notifyToast: boolean;
  notifySound: boolean;
  notificationSound: string;
  notifySoundProfile?: string;
  notifySoundVolume: number;
}): NotificationPreferences {
  const candidate = input.notificationSound || input.notifySoundProfile || "soft";
  return {
    notifyPrivate: input.notifyPrivate,
    notifyMonitoredGroups: input.notifyMonitoredGroups,
    notifyToast: input.notifyToast,
    notifySound: input.notifySound,
    notificationSound: notificationSoundProfiles.has(
      candidate as NotificationSoundProfile,
    )
      ? (candidate as NotificationSoundProfile)
      : "soft",
    notifySoundVolume: Math.min(100, Math.max(0, input.notifySoundVolume)),
  };
}
export type NotificationListOptions = {
  instanceId?: string;
  take?: number;
  skip?: number;
  sourceType?: "PRIVATE" | "GROUP";
  regionNumber?: number;
  slot?: "A" | "B";
  /** Panel history: viewed alerts follow the unread ones. Counters ignore it. */
  includeRead?: boolean;
};

export class NotificationService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditLogger,
    private readonly sessions: WhatsAppProvider,
    private readonly identities: ContactIdentityService,
  ) {}

  private async currentAccountScopes(instanceId?: string): Promise<CurrentAccountScope[]> {
    const instances = await this.db.instance.findMany({
      ...(instanceId ? { where: { id: instanceId } } : {}),
      select: { id: true, connectedAccountJid: true },
    });
    const contexts = new CurrentAccountContext(this.sessions).many(instances.map((instance) => instance.id));
    return instances.flatMap((instance) => {
      const context = contexts.get(instance.id);
      // Live identity first; while a socket is briefly reconnecting keep the
      // persisted owner so alerts/counters don't vanish and reappear.
      const accountIdentityJid = context?.ready && context.accountIdentity
        ? context.accountIdentity
        : instance.connectedAccountJid?.trim() || null;
      return accountIdentityJid ? [{ instanceId: instance.id, accountIdentityJid }] : [];
    });
  }

  public async list(options: NotificationListOptions = {}) {
    const scopes = await this.currentAccountScopes(options.instanceId);
    if (scopes.length === 0) return [];
    const where = {
      unreadCount: { gt: 0 },
      OR: scopes,
      ...(options.instanceId ? { instanceId: options.instanceId } : {}),
      ...(options.sourceType ? { sourceType: options.sourceType } : {}),
      ...((options.regionNumber !== undefined || options.slot)
        ? { instance: { ...(options.regionNumber === undefined ? {} : { regionNumber: options.regionNumber }), ...(options.slot ? { slot: options.slot } : {}) } }
        : {}),
    };
    const pageTake = Math.min(Math.max(options.take ?? 20, 1), 500);
    const pageSkip = Math.max(options.skip ?? 0, 0);
    // Read up to the requested page plus a look-ahead (filtering can drop
    // legacy/outbound rows); the cap must stay above any reachable page so
    // "Carregar mais" can always reach the last alert.
    const rows = await this.db.operationalNotification.findMany({
      where,
      orderBy: [{ lastMessageAt: "desc" }, { updatedAt: "desc" }],
      take: Math.min(pageSkip + pageTake + 50, 10_000),
      include: {
        instance: {
          select: {
            code: true,
            city: true,
            regionNumber: true,
            slot: true,
            phoneNumber: true,
          },
        },
      },
    });
    const unreadRows = await filterInboundNotifications(this.db, rows);
    const { unreadCount: _unreadOnly, ...historyWhere } = where;
    const readRows = options.includeRead
      ? (await this.db.operationalNotification.findMany({
          where: { ...historyWhere, id: { notIn: unreadRows.map((row) => row.id) } },
          orderBy: [{ lastMessageAt: "desc" }, { updatedAt: "desc" }],
          take: Math.min(Math.max(pageSkip + pageTake - unreadRows.length, 0) + 1, 1_000),
          include: { instance: { select: { code: true, city: true, regionNumber: true, slot: true, phoneNumber: true } } },
        })).map((row) => ({ ...row, unreadCount: 0 }))
      : [];
    const inboundRows = [...unreadRows, ...readRows];
    const page = inboundRows.slice(pageSkip, pageSkip + pageTake);
    const privatePairs = page
      .filter((row) => row.sourceType === "PRIVATE")
      .map((row) => ({ instanceId: row.instanceId, contactJid: row.conversationKey }));
    const groupPairs = page
      .filter((row) => row.sourceType === "GROUP")
      .map((row) => ({ instanceId: row.instanceId, groupId: row.conversationKey, accountIdentityJid: row.accountIdentityJid }));
    const [conversations, groupMessages] = await Promise.all([
      privatePairs.length
        ? this.db.conversation.findMany({
            where: { OR: privatePairs },
            select: {
              id: true,
              instanceId: true,
              contactJid: true,
              accountIdentityJid: true,
              contact: { select: { phoneE164: true } },
            },
          })
        : Promise.resolve([]),
      // Only the latest message of each group names its sender; loading the
      // whole history (tens of thousands of rows) made this poll slow.
      Promise.all(
        groupPairs.map((pair) =>
          this.db.promotionSourceMessage.findFirst({
            where: pair,
            orderBy: { messageTimestamp: "desc" },
            select: {
              instanceId: true,
              groupId: true,
              accountIdentityJid: true,
              senderJid: true,
            },
          }),
        ),
      ).then((messages) => messages.filter((message): message is NonNullable<typeof message> => Boolean(message))),
    ]);
    const conversationByKey = new Map(
      conversations
        .filter((conversation) => {
          const live = this.sessions.liveAccountIdentity(conversation.instanceId);
          return Boolean(live.connected && live.jid && conversation.accountIdentityJid === live.jid);
        })
        .map((conversation) => [
        `${conversation.instanceId}:${conversation.contactJid}`,
        conversation.id,
        ]),
    );
    const privateInputs = new Map<string, { instanceId: string; identity: { jid: string; phone: string | null; accountIdentityJid: string | null } }>();
    for (const conversation of conversations) {
      const live = this.sessions.liveAccountIdentity(conversation.instanceId);
      if (live.connected && live.jid && conversation.accountIdentityJid === live.jid)
        privateInputs.set(`${conversation.instanceId}:${conversation.contactJid}`, {
          instanceId: conversation.instanceId,
          identity: { jid: conversation.contactJid, phone: conversation.contact?.phoneE164 ?? null, accountIdentityJid: conversation.accountIdentityJid },
        });
    }
    for (const row of page) {
      if (row.sourceType === "PRIVATE") {
        const key = `${row.instanceId}:${row.conversationKey}`;
        if (!privateInputs.has(key))
          privateInputs.set(key, { instanceId: row.instanceId, identity: { jid: row.conversationKey, phone: phoneFromJid(row.conversationKey), accountIdentityJid: row.accountIdentityJid } });
      }
    }
    const privateResolved = await this.identities.resolveManyForInstances([...privateInputs.values()]);
    const privateIdentityByKey = new Map([...privateInputs.keys()].map((key, index) => [key, privateResolved[index]!]))
    const senderInputs = groupMessages
      .filter((message): message is typeof message & { senderJid: string } => Boolean(message.senderJid))
      .map((message) => ({ instanceId: message.instanceId, identity: { jid: message.senderJid, accountIdentityJid: message.accountIdentityJid } }));
    const senderResolved = await this.identities.resolveManyForInstances(senderInputs);
    const senderByKey = new Map<string, (typeof senderResolved)[number]>();
    groupMessages.forEach((message) => {
      if (message.senderJid) {
        const index = senderInputs.findIndex((input) => input.instanceId === message.instanceId && input.identity.jid === message.senderJid);
        if (index >= 0) senderByKey.set(`${message.instanceId}:${message.senderJid}`, senderResolved[index]!);
      }
    });
    const groupSenderByKey = new Map<string, { name: string | null; phone: string | null }>();
    for (const message of groupMessages) {
      const key = `${message.instanceId}:${message.groupId}`;
      if (!groupSenderByKey.has(key)) {
        const identity = message.senderJid ? senderByKey.get(`${message.instanceId}:${message.senderJid}`) : null;
        groupSenderByKey.set(key, {
          name: identity?.displayName ?? null,
          phone: identity?.phone ?? phoneFromJid(message.senderJid),
        });
      }
    }
    return page.map((row) => ({
      id: row.id,
      instanceId: row.instanceId,
      sourceType: row.sourceType,
      conversationKey: row.conversationKey,
      displayName:
        row.sourceType === "PRIVATE"
          ? privateIdentityByKey.get(`${row.instanceId}:${row.conversationKey}`)?.displayName
            ?? phoneFromJid(row.conversationKey)
            ?? "Contato sem identificação"
          : row.displayName,
      preview: row.preview,
      unreadCount: row.unreadCount,
      lastMessageAt: row.lastMessageAt.toISOString(),
      code: row.instance.code,
      city: row.instance.city,
      regionNumber: row.instance.regionNumber,
      slot: row.instance.slot,
      conversationId: conversationByKey.get(`${row.instanceId}:${row.conversationKey}`) ?? null,
      senderName:
        row.sourceType === "GROUP"
          ? groupSenderByKey.get(`${row.instanceId}:${row.conversationKey}`)?.name ?? null
          : null,
      // A LID key carries no phone; use the account-scoped identity's phone
      // so private alerts show the contact number instead of "não identificado".
      senderPhone:
        row.sourceType === "PRIVATE"
          ? privateIdentityByKey.get(`${row.instanceId}:${row.conversationKey}`)?.phone ?? phoneFromJid(row.conversationKey)
          : groupSenderByKey.get(`${row.instanceId}:${row.conversationKey}`)?.phone ?? null,
      receiverPhone: row.instance.phoneNumber,
    }));
  }

  public async count(options: Omit<NotificationListOptions, "take" | "skip"> = {}): Promise<number> {
    const scopes = await this.currentAccountScopes(options.instanceId);
    if (scopes.length === 0) return 0;
    const rows = await this.db.operationalNotification.findMany({
      where: {
        unreadCount: { gt: 0 },
        OR: scopes,
        ...(options.instanceId ? { instanceId: options.instanceId } : {}),
        ...(options.sourceType ? { sourceType: options.sourceType } : {}),
        ...((options.regionNumber !== undefined || options.slot)
          ? { instance: { ...(options.regionNumber === undefined ? {} : { regionNumber: options.regionNumber }), ...(options.slot ? { slot: options.slot } : {}) } }
          : {}),
      },
      select: { id: true, instanceId: true, accountIdentityJid: true, sourceType: true, conversationKey: true, unreadCount: true, lastMessageAt: true },
    });
    const unread = await filterInboundNotifications(this.db, rows);
    if (!options.includeRead) return unread.length;
    const read = await this.db.operationalNotification.count({
      where: {
        OR: scopes,
        id: { notIn: unread.map((row) => row.id) },
        ...(options.instanceId ? { instanceId: options.instanceId } : {}),
        ...(options.sourceType ? { sourceType: options.sourceType } : {}),
      },
    });
    return unread.length + Math.min(read, 1_000);
  }

  public async summary(options: Omit<NotificationListOptions, "take" | "skip"> = {}): Promise<{ unreadCount: number }> {
    const scopes = await this.currentAccountScopes(options.instanceId);
    if (scopes.length === 0) return { unreadCount: 0 };
    const rows = await this.db.operationalNotification.findMany({
      where: {
        unreadCount: { gt: 0 },
        OR: scopes,
        ...(options.instanceId ? { instanceId: options.instanceId } : {}),
        ...(options.sourceType ? { sourceType: options.sourceType } : {}),
        ...((options.regionNumber !== undefined || options.slot)
          ? { instance: { ...(options.regionNumber === undefined ? {} : { regionNumber: options.regionNumber }), ...(options.slot ? { slot: options.slot } : {}) } }
          : {}),
      },
      select: { id: true, instanceId: true, accountIdentityJid: true, sourceType: true, conversationKey: true, unreadCount: true, lastMessageAt: true },
    });
    const inboundRows = await filterInboundNotifications(this.db, rows);
    return { unreadCount: inboundRows.reduce((total, row) => total + row.unreadCount, 0) };
  }

  public async markRead(notificationId: string, actor: string): Promise<void> {
    const notification = await this.db.operationalNotification.findUniqueOrThrow({
      where: { id: notificationId },
      select: {
        id: true,
        instanceId: true,
        accountIdentityJid: true,
        sourceType: true,
        conversationKey: true,
      },
    });
    // The alert must belong to the account that currently owns the slot
    // (live, or persisted while the socket is briefly reconnecting).
    const scope = (await this.currentAccountScopes(notification.instanceId))[0];
    if (!scope || notification.accountIdentityJid !== scope.accountIdentityJid)
      throw new Error("Esta notificação pertence a uma conta que não está mais conectada neste slot.");
    const accountIdentityJid = scope.accountIdentityJid;
    const seenAt = new Date();
    const aliases = notification.sourceType === "PRIVATE"
      ? await conversationAliasJids(this.db, notification.instanceId, accountIdentityJid, notification.conversationKey).catch(() => [notification.conversationKey])
      : [notification.conversationKey];
    const conversationIds = notification.sourceType === "PRIVATE"
      ? (await this.db.conversation.findMany({
          where: { instanceId: notification.instanceId, accountIdentityJid, contactJid: { in: aliases } },
          select: { id: true },
        })).map((row) => row.id)
      : [];
    // Mirror the read on WhatsApp (receipts) before the local rows flip to read.
    if (notification.sourceType === "PRIVATE") {
      for (const [receiptInstanceId, keys] of await privateReadReceiptKeys(this.db, conversationIds)) {
        sendReadReceipts(this.sessions, receiptInstanceId, keys);
      }
    } else {
      sendReadReceipts(this.sessions, notification.instanceId, await groupReadReceiptKeys(this.db, notification.instanceId, accountIdentityJid, notification.conversationKey));
    }
    // Independent steps (no long interactive transaction). Every alias
    // conversation of the person is read, not only the newest one.
    await this.db.operationalNotification.update({
      where: { id: notification.id },
      data: { unreadCount: 0, seenAt },
    });
    if (conversationIds.length > 0) {
      await this.db.conversation.updateMany({ where: { id: { in: conversationIds } }, data: { unreadCount: 0 } });
      await this.db.inboundMessage.updateMany({
        where: { conversationId: { in: conversationIds }, fromMe: false, readAt: null },
        data: { readAt: seenAt },
      });
    }
    await this.audit.record({
      event: "notification.viewed",
      instanceId: notification.instanceId,
      correlationId: actor,
      payload: { notificationId },
    });
  }

  public async markAllRead(
    instanceId: string | undefined,
    actor: string,
  ): Promise<number> {
    const scopes = await this.currentAccountScopes(instanceId);
    if (scopes.length === 0) return 0;
    const seenAt = new Date();
    // Mirror "mark all" on WhatsApp: receipts for every chat still pending.
    const pendingConversations = await this.db.conversation.findMany({
      where: { OR: scopes, messages: { some: { fromMe: false, readAt: null } } },
      select: { id: true },
      take: 500,
    });
    for (const [receiptInstanceId, keys] of await privateReadReceiptKeys(this.db, pendingConversations.map((row) => row.id))) {
      sendReadReceipts(this.sessions, receiptInstanceId, keys);
    }
    const pendingGroups = await this.db.operationalNotification.findMany({
      where: { OR: scopes, sourceType: "GROUP", unreadCount: { gt: 0 } },
      select: { instanceId: true, accountIdentityJid: true, conversationKey: true },
    });
    const groupKeys = await Promise.all(pendingGroups.map(async (group) => ({
      instanceId: group.instanceId,
      keys: await groupReadReceiptKeys(this.db, group.instanceId, group.accountIdentityJid, group.conversationKey),
    })));
    for (const group of groupKeys) sendReadReceipts(this.sessions, group.instanceId, group.keys);
    // Separate bulk updates: one interactive transaction over a large unread
    // backlog held row locks against ingestion and timed out (P2028).
    const result = await this.db.operationalNotification.updateMany({
      where: { unreadCount: { gt: 0 }, OR: scopes },
      data: { unreadCount: 0, seenAt },
    });
    await this.db.conversation.updateMany({
      where: { OR: scopes, unreadCount: { gt: 0 } },
      data: { unreadCount: 0 },
    });
    await this.db.inboundMessage.updateMany({
      where: {
        fromMe: false,
        readAt: null,
        conversation: { OR: scopes },
      },
      data: { readAt: seenAt },
    });
    await this.audit.record({
      event: "notification.all_viewed",
      ...(instanceId ? { instanceId } : {}),
      correlationId: actor,
      payload: { count: result.count },
    });
    return result.count;
  }

  public async preferences(
    instanceId: string,
  ): Promise<NotificationPreferences> {
    const preferences = await this.db.instance.findUniqueOrThrow({
      where: { id: instanceId },
      select: {
        notifyPrivate: true,
        notifyMonitoredGroups: true,
        notifyToast: true,
        notifySound: true,
        notificationSound: true,
        notifySoundProfile: true,
        notifySoundVolume: true,
      },
    });
    return normalizeNotificationPreferences(preferences);
  }

  public async updatePreferences(
    instanceId: string,
    input: NotificationPreferences,
    actor: string,
  ): Promise<NotificationPreferences> {
    const updated = await this.db.instance.update({
      where: { id: instanceId },
      data: {
        notifyPrivate: input.notifyPrivate,
        notifyMonitoredGroups: input.notifyMonitoredGroups,
        notifyToast: input.notifyToast,
        notifySound: input.notifySound,
        notificationSound: input.notificationSound,
        notifySoundProfile: input.notificationSound,
        notifySoundVolume: input.notifySoundVolume,
      },
      select: {
        notifyPrivate: true,
        notifyMonitoredGroups: true,
        notifyToast: true,
        notifySound: true,
        notificationSound: true,
        notifySoundProfile: true,
        notifySoundVolume: true,
      },
    });
    await this.audit.record({
      event: "notification.preferences_updated",
      instanceId,
      correlationId: actor,
      payload: input,
    });
    return normalizeNotificationPreferences(updated);
  }
}
