import type {
  InstanceStatus,
  Prisma,
  PrismaClient,
  RecipientStatus,
} from "@prisma/client";
import type { InstanceProgress } from "../domain/types.js";
import { CurrentAccountContext } from "./current-account-context.js";
import { filterInboundNotifications } from "./inbound-notification-filter.js";
import { isCampaignSendableMembership } from "./campaign-eligibility.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";

type StatusCounts = Partial<Record<RecipientStatus, number>>;

export type DashboardFilters = {
  campaignId?: string;
  regionNumber?: number;
  city?: string;
  status?: InstanceStatus;
};

export type RegionalDashboard = {
  campaign: {
    id: string;
    name: string;
    status: string;
    batchSize: number;
  } | null;
  sentToday: number;
  queue: {
    pending: number;
    queued: number;
    sending: number;
    total: number;
  };
  regions: Array<{
    regionNumber: number;
    city: string;
    positions: InstanceProgress[];
  }>;
  workspaces: Array<{ id: string; name: string; color: string | null; icon: string | null; sortOrder: number; collapsed: boolean }>;
};

/**
 * Per-chip contact totals change only when lists are imported/edited, but
 * computing them loads every list member (tens of thousands of rows). The
 * dashboard refreshes every few seconds, so they are reused for a short time
 * (same instances and connected accounts only).
 */
const CONTACT_COUNTS_TTL_MS = 30_000;

export class DashboardQueryService {
  private readonly accountContext: CurrentAccountContext;
  private contactCountsCache: { key: string; at: number; value: Map<string, { total: number; eligible: number }> } | null = null;

  public constructor(private readonly db: PrismaClient, sessions: WhatsAppProvider) {
    this.accountContext = new CurrentAccountContext(sessions);
  }

  public async read(
    filters: DashboardFilters = {},
  ): Promise<RegionalDashboard> {
    const campaign = filters.campaignId
      ? await this.db.campaign.findUnique({
          where: { id: filters.campaignId },
          select: { id: true, name: true, status: true, batchSize: true },
        })
      : await this.db.campaign.findFirst({
          where: { status: { in: ["RUNNING", "PAUSED"] } },
          orderBy: { updatedAt: "desc" },
          select: { id: true, name: true, status: true, batchSize: true },
        });

    const where: Prisma.InstanceWhereInput = {
      regionNumber: filters.regionNumber ?? { not: null },
      slot: { not: null },
      archivedAt: null,
      ...(filters.city
        ? { city: { contains: filters.city.trim(), mode: "insensitive" } }
        : {}),
      ...(filters.status ? { status: filters.status } : {}),
    };
    const instances = await this.db.instance.findMany({
      where,
      orderBy: [{ regionNumber: "asc" }, { slot: "asc" }],
      select: {
        id: true,
        name: true,
        region: true,
        regionNumber: true,
        slot: true,
        code: true,
        city: true,
        displayName: true,
        workspaceId: true,
        sortOrder: true,
        accentColor: true,
        enabled: true,
        status: true,
        phoneNumber: true,
        accountName: true,
        connectedAccountJid: true,
        connectedAccountPhone: true,
        connectedAccountName: true,
        accountIdentityChangedAt: true,
        connectionQr: true,
        qrUpdatedAt: true,
        lastConnectedAt: true,
        lastConnectionError: true,
        sourceGroupId: true,
        sourceGroupName: true,
        defaultGroups: { select: { id: true, sourceAccountJid: true } },
        latencyEwmaMs: true,
        consecutiveFailures: true,
        lastActivityAt: true,
      },
    });
    const accountContexts = this.accountContext.many(instances.map((instance) => instance.id));

    const todayStart = startOfTodayInSaoPaulo();
    const [counts, checkpoints, sentToday, unreadCounts, queue] = await Promise.all([
      campaign
        ? this.db.campaignRecipient.groupBy({
            by: ["instanceId", "status"],
            where: { campaignId: campaign.id },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      campaign
        ? this.db.checkpoint.findMany({
            where: { campaignId: campaign.id },
            select: { instanceId: true, lastProcessedOrdinal: true },
          })
        : Promise.resolve([]),
      this.countSentToday(todayStart),
      this.db.operationalNotification?.findMany
        ? this.db.operationalNotification.findMany({
            where: {
              instanceId: { in: instances.map((instance) => instance.id) },
              unreadCount: { gt: 0 },
              accountIdentityJid: { not: null },
            },
            select: {
              id: true,
              instanceId: true,
              accountIdentityJid: true,
              sourceType: true,
              conversationKey: true,
              unreadCount: true,
              lastMessageAt: true,
            },
          })
        : Promise.resolve([]),
      this.countQueue(),
    ]);
    const contactCountsKey = instances
      .map((instance) => `${instance.id}=${accountContexts.get(instance.id)?.accountIdentity ?? ""}`)
      .sort()
      .join("|");
    const cachedCounts = this.contactCountsCache;
    let contactCounts: Map<string, { total: number; eligible: number }>;
    if (cachedCounts && cachedCounts.key === contactCountsKey && Date.now() - cachedCounts.at < CONTACT_COUNTS_TTL_MS) {
      contactCounts = cachedCounts.value;
    } else {
      const recipientLists = this.db.recipientList
        ? await this.db.recipientList.findMany({
            where: {
              instanceId: { in: instances.map((instance) => instance.id) },
            },
            select: {
              instanceId: true,
               members: {
                 select: { sourceAccountJid: true, campaignStatus: true, contact: { select: { consentStatus: true, phoneE164: true, externalRef: true } } },
               },
            },
          })
        : [];
      contactCounts = new Map(
        recipientLists
          .filter(
            (list): list is typeof list & { instanceId: string } =>
              list.instanceId !== null,
          )
           .map((list) => {
             const accountJid = accountContexts.get(list.instanceId)?.accountIdentity ?? null;
             const current = list.members.filter((member) => Boolean(accountJid && member.sourceAccountJid === accountJid));
             return [list.instanceId, {
               total: current.length,
               eligible: current.filter((member) => isCampaignSendableMembership(member, accountJid, Boolean(accountJid))).length,
             }] as const;
           }),
      );
      this.contactCountsCache = { key: contactCountsKey, at: Date.now(), value: contactCounts };
    }
    const inboundUnreadCounts = await filterInboundNotifications(this.db, unreadCounts);
    const byInstance = new Map<string, StatusCounts>();
    for (const count of counts) {
      const current = byInstance.get(count.instanceId) ?? {};
      current[count.status] = count._count._all;
      byInstance.set(count.instanceId, current);
    }
    const checkpointByInstance = new Map(
      checkpoints.map((checkpoint) => [
        checkpoint.instanceId,
        checkpoint.lastProcessedOrdinal,
      ]),
    );
    const unreadByInstance = new Map<string, number>();
    for (const row of inboundUnreadCounts) {
      const instance = instances.find((candidate) => candidate.id === row.instanceId);
      if (!instance || row.accountIdentityJid !== accountContexts.get(row.instanceId)?.accountIdentity)
        continue;
      unreadByInstance.set(row.instanceId, (unreadByInstance.get(row.instanceId) ?? 0) + row.unreadCount);
    }

    const positions = instances.flatMap((instance) => {
      if (
        instance.regionNumber === null ||
        instance.slot === null ||
        instance.code === null ||
        instance.city === null ||
        instance.displayName === null
      )
        return [];
      const account = accountContexts.get(instance.id);
      const position = {
        ...instance,
        regionNumber: instance.regionNumber,
        slot: instance.slot,
        code: instance.code,
        city: instance.city,
        displayName: instance.displayName,
        // Never expose a previous account's identity while the live socket is
        // disconnected or belongs to another account.
        phoneNumber: account?.ready ? instance.phoneNumber : null,
        accountName: account?.accountName ?? null,
        connectedAccountJid: account?.accountIdentity ?? null,
        connectedAccountPhone: account?.phone ?? null,
        connectedAccountName: account?.accountName ?? null,
      };
      return [
        this.toProgress(
          position,
          byInstance.get(position.id) ?? {},
          checkpointByInstance.get(position.id) ?? 0,
          campaign,
          contactCounts.get(position.id) ?? { total: 0, eligible: 0 },
          (account?.accountIdentity
            ? instance.defaultGroups?.filter((group) => group.sourceAccountJid === account.accountIdentity).length
            : 0) ?? 0,
          unreadByInstance.get(position.id) ?? 0,
        ),
      ];
    });
    const grouped = new Map<
      number,
      { regionNumber: number; city: string; positions: InstanceProgress[] }
    >();
    for (const position of positions) {
      const current = grouped.get(position.regionNumber) ?? {
        regionNumber: position.regionNumber,
        city: position.city,
        positions: [],
      };
      current.positions.push(position);
      grouped.set(position.regionNumber, current);
    }

    const workspaces = this.db.workspace?.findMany
      ? await this.db.workspace.findMany({
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: { id: true, name: true, color: true, icon: true, sortOrder: true, collapsed: true },
        })
      : [];

    return {
      campaign,
      sentToday,
      queue,
      regions: [...grouped.values()].sort(
        (left, right) => left.regionNumber - right.regionNumber,
      ),
      workspaces,
    };
  }

  private async countSentToday(todayStart: Date): Promise<number> {
    const [contacts, groups, multiRegionContacts, multiRegionGroups] =
      await Promise.all([
        this.db.campaignRecipient?.count
          ? this.db.campaignRecipient.count({
              where: { status: "SENT", sentAt: { gte: todayStart } },
            })
          : Promise.resolve(0),
        this.db.groupPublicationTarget?.count
          ? this.db.groupPublicationTarget.count({
              where: { status: "SENT", sentAt: { gte: todayStart } },
            })
          : Promise.resolve(0),
        this.db.multiRegionContactTarget?.count
          ? this.db.multiRegionContactTarget.count({
              where: { status: "SENT", sentAt: { gte: todayStart } },
            })
          : Promise.resolve(0),
        this.db.multiRegionCampaignTarget?.count
          ? this.db.multiRegionCampaignTarget.count({
              where: { status: "SENT", sentAt: { gte: todayStart } },
            })
          : Promise.resolve(0),
      ]);
    return contacts + groups + multiRegionContacts + multiRegionGroups;
  }

  private async countQueue(): Promise<{ pending: number; queued: number; sending: number; total: number }> {
    const [contacts, groups, multiContacts, multiGroups] = await Promise.all([
      this.db.campaignRecipient?.groupBy
        ? this.db.campaignRecipient.groupBy({ by: ["status"], where: { status: { in: ["PENDING", "RETRYABLE", "PROCESSING"] }, campaign: { status: { in: ["RUNNING", "PAUSED"] } } }, _count: { _all: true } })
        : Promise.resolve([]),
      this.db.groupPublicationTarget?.groupBy
        ? this.db.groupPublicationTarget.groupBy({ by: ["status"], where: { status: { in: ["QUEUED", "PROCESSING"] }, publication: { status: { in: ["QUEUED", "PROCESSING"] } } }, _count: { _all: true } })
        : Promise.resolve([]),
      this.db.multiRegionContactTarget?.groupBy
        ? this.db.multiRegionContactTarget.groupBy({ by: ["status"], where: { status: { in: ["QUEUED", "PROCESSING"] }, campaign: { status: { in: ["RUNNING", "PAUSED"] } } }, _count: { _all: true } })
        : Promise.resolve([]),
      this.db.multiRegionCampaignTarget?.groupBy
        ? this.db.multiRegionCampaignTarget.groupBy({ by: ["status"], where: { status: { in: ["QUEUED", "PROCESSING"] }, campaign: { status: { in: ["RUNNING", "PAUSED"] } } }, _count: { _all: true } })
        : Promise.resolve([]),
    ]);
    const result = { pending: 0, queued: 0, sending: 0, total: 0 };
    for (const row of contacts) {
      if (row.status === "PENDING") result.pending += row._count._all;
      else if (row.status === "PROCESSING") result.sending += row._count._all;
      else result.queued += row._count._all;
    }
    for (const collection of [groups, multiContacts, multiGroups]) for (const row of collection) {
      if (row.status === "PROCESSING") result.sending += row._count._all;
      else result.queued += row._count._all;
    }
    result.total = result.pending + result.queued + result.sending;
    return result;
  }

  private toProgress(
    instance: {
      id: string;
      name: string;
      region: string;
      regionNumber: number;
      slot: "A" | "B";
      code: string;
      city: string;
      displayName: string;
      workspaceId?: string | null;
      sortOrder?: number;
      accentColor?: string | null;
      enabled: boolean;
      status: string;
      phoneNumber: string | null;
      accountName: string | null;
      connectedAccountJid: string | null;
      connectedAccountPhone: string | null;
      connectedAccountName: string | null;
      accountIdentityChangedAt: Date | null;
      connectionQr: string | null;
      qrUpdatedAt: Date | null;
      lastConnectedAt: Date | null;
      lastConnectionError: string | null;
      sourceGroupId: string | null;
      sourceGroupName: string | null;
      latencyEwmaMs: number | null;
      consecutiveFailures: number;
      lastActivityAt: Date | null;
      defaultGroups?: Array<{ id: string }>;
    },
    counts: StatusCounts,
    checkpointOrdinal: number,
    campaign: { id: string; name: string; status: string } | null,
    contacts: { total: number; eligible: number },
    configuredGroupCount: number,
    unreadMessageCount: number,
  ): InstanceProgress {
    // A seeded/empty slot can retain a transient DEGRADED flag after a failed first attempt.
    // Without a paired phone or a previous successful connection it is not a reconnecting account.
    const sessionStatus =
      !instance.phoneNumber &&
      !instance.lastConnectedAt &&
      instance.status === "DEGRADED"
        ? "PROVISIONING"
        : instance.status;
    const total = Object.values(counts).reduce(
      (sum, count) => sum + (count ?? 0),
      0,
    );
    const sent = counts.SENT ?? 0;
    const pending =
      (counts.PENDING ?? 0) +
      (counts.RETRYABLE ?? 0) +
      (counts.PROCESSING ?? 0);
    const failed = counts.FAILED ?? 0;
    const unknown = counts.UNKNOWN ?? 0;
    return {
      instanceId: instance.id,
      name: instance.name,
      region: instance.region,
      regionNumber: instance.regionNumber,
      slot: instance.slot,
      code: instance.code,
      city: instance.city,
      displayName: instance.displayName,
      workspaceId: instance.workspaceId ?? null,
      sortOrder: instance.sortOrder ?? 0,
      accentColor: instance.accentColor ?? null,
      enabled: instance.enabled,
      status: sessionStatus,
      sessionStatus,
      phoneNumber: instance.phoneNumber,
      accountName: instance.accountName,
      connectedAccountJid: instance.connectedAccountJid,
      connectedAccountPhone: instance.connectedAccountPhone,
      connectedAccountName: instance.connectedAccountName,
      accountIdentityChangedAt: instance.accountIdentityChangedAt?.toISOString() ?? null,
      connectionQr: instance.connectionQr,
      qrUpdatedAt: instance.qrUpdatedAt?.toISOString() ?? null,
      lastConnectedAt: instance.lastConnectedAt?.toISOString() ?? null,
      lastConnectionError: instance.lastConnectionError,
      sourceGroupId: instance.sourceGroupId,
      sourceGroupName: instance.sourceGroupName,
      campaign: total > 0 ? campaign : null,
      contactCount: contacts.total,
      eligibleContactCount: contacts.eligible,
      configuredGroupCount,
      unreadMessageCount,
      total,
      sent,
      pending,
      failed,
      unknown,
      progressPercent: total === 0 ? 0 : Math.round((sent / total) * 100),
      checkpointOrdinal,
      latencyEwmaMs: instance.latencyEwmaMs,
      consecutiveFailures: instance.consecutiveFailures,
      lastActivityAt: instance.lastActivityAt?.toISOString() ?? null,
    };
  }
}

function startOfTodayInSaoPaulo(reference = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(reference);
  const values = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const localMidnightAsUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    0,
    0,
    0,
  );
  const probe = new Date(localMidnightAsUtc);
  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    timeZoneName: "longOffset",
  }).formatToParts(probe);
  const offset = offsetParts
    .find((part) => part.type === "timeZoneName")
    ?.value.match(/GMT([+-])(\d{2}):(\d{2})/);
  if (!offset) return probe;
  const offsetMs =
    (Number(offset[2]) * 60 + Number(offset[3])) *
    60 *
    1_000 *
    (offset[1] === "+" ? 1 : -1);
  return new Date(localMidnightAsUtc - offsetMs);
}
