import type { PrismaClient } from "@prisma/client";
import { CurrentAccountContext } from "./current-account-context.js";
import type { ContactIdentityService } from "./contact-identity-service.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";

export type QueueTargetTotals = {
  total: number;
  pending: number;
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
  cancelled: number;
};

export type QueueKind = "CONTACTS" | "GROUPS" | "MULTI_CONTACTS" | "MULTI_GROUPS";

export type QueueItem = {
  id: string;
  kind: QueueKind;
  name: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  round?: {
    current: number;
    contactsPerRegion: number;
    nextRoundAt: string | null;
    cooldown: boolean;
    /** Disconnected chips still holding contacts of this campaign. */
    waitingChips?: Array<{ code: string; pending: number }>;
  };
  totals: QueueTargetTotals;
  instances: Array<QueueTargetTotals & { instanceId: string; code: string; city: string }>;
};

export type QueueSnapshot = {
  summary: Pick<QueueTargetTotals, "pending" | "queued" | "sending"> & { total: number };
  active: QueueItem[];
  recent: QueueItem[];
  history?: QueueItem[];
};

export type QueueHistoryOptions = {
  take: number;
  skip: number;
  status?: string;
  kind?: QueueKind;
  regionNumber?: number;
  slot?: "A" | "B";
};

export type QueueHistoryPage = {
  items: QueueItem[];
  total: number;
  take: number;
  skip: number;
};

export type QueueTarget = {
  id: string;
  instanceId: string;
  code: string;
  city: string;
  recipient: string;
  kind: "CONTACT" | "GROUP";
  status: string;
  updatedAt: string;
  error: string | null;
};

export type QueueTargetPage = {
  targets: QueueTarget[];
  total: number;
  take: number;
  skip: number;
};

const emptyTotals = (): QueueTargetTotals => ({
  total: 0,
  pending: 0,
  queued: 0,
  sending: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
  cancelled: 0,
});

function addStatus(totals: QueueTargetTotals, status: string, amount: number): void {
  totals.total += amount;
  switch (status) {
    case "PENDING": totals.pending += amount; break;
    case "QUEUED":
    case "RETRYABLE": totals.queued += amount; break;
    case "PROCESSING":
    case "SENDING": totals.sending += amount; break;
    case "SENT": totals.sent += amount; break;
    case "SKIPPED": totals.skipped += amount; break;
    case "CANCELLED": totals.cancelled += amount; break;
    default: totals.failed += amount; break;
  }
}

function merge(target: QueueTargetTotals, source: QueueTargetTotals): void {
  for (const key of Object.keys(target) as Array<keyof QueueTargetTotals>) target[key] += source[key];
}

function displayName(value: string, fallback: string): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  return oneLine ? oneLine.slice(0, 120) : fallback;
}

/**
 * Read model for the operational queue. It reads persisted targets only: it
 * never derives progress from BullMQ job completion or frontend state.
 */
export class QueueQueryService {
  private readonly accountContext: CurrentAccountContext;

  public constructor(
    private readonly db: PrismaClient,
    sessions: Pick<WhatsAppProvider, "liveAccountIdentity" | "isReady">,
    private readonly identities: ContactIdentityService,
  ) {
    this.accountContext = new CurrentAccountContext(sessions);
  }

  public async read(options: { includeHistory?: boolean } = {}): Promise<QueueSnapshot> {
    const [campaigns, publications, multi, allInstances] = await Promise.all([
      this.db.campaign.findMany({
        where: { status: { not: "DRAFT" } },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: {
          id: true,
          name: true,
          status: true,
          targetInstanceId: true,
          accountIdentityJid: true,
          createdAt: true,
          updatedAt: true,
          completedAt: true,
          batchSize: true,
          roundNumber: true,
          nextRoundAt: true,
          roundCooldownMs: true,
        },
      }),
      this.db.groupPublication.findMany({
        where: { status: { not: "DRAFT" } },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: { id: true, instanceId: true, accountIdentityJid: true, template: true, status: true, createdAt: true, updatedAt: true, publishedAt: true },
      }),
      this.db.multiRegionCampaign.findMany({
        where: { status: { not: "DRAFT" } },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: { id: true, mode: true, template: true, status: true, createdAt: true, updatedAt: true, completedAt: true, currentRound: true, contactsPerRound: true, nextRoundAt: true },
      }),
      this.db.instance.findMany({ select: { id: true } }),
    ]);
    const accountContexts = this.accountContext.many(allInstances.map((instance) => instance.id));
    const operationalPrivateIds = new Set(
      campaigns
        .filter((campaign) => Boolean(
          campaign.targetInstanceId &&
          campaign.accountIdentityJid &&
          accountContexts.get(campaign.targetInstanceId)?.accountIdentity === campaign.accountIdentityJid,
        ))
        .map((campaign) => campaign.id),
    );
    const operationalPublicationIds = new Set(
      publications
        .filter((publication) => accountContexts.get(publication.instanceId)?.accountIdentity === publication.accountIdentityJid)
        .map((publication) => publication.id),
    );
    const campaignIds = campaigns.map((campaign) => campaign.id);
    const publicationIds = publications.map((publication) => publication.id);
    const multiIds = multi.map((campaign) => campaign.id);
    const [privateRows, groupRows, multiGroupRows, multiContactRows] = await Promise.all([
      campaignIds.length
        ? this.db.campaignRecipient.groupBy({ by: ["campaignId", "instanceId", "status"], where: { campaignId: { in: campaignIds } }, _count: { _all: true } })
        : Promise.resolve([]),
      publicationIds.length
        ? this.db.groupPublicationTarget.groupBy({ by: ["publicationId", "status"], where: { publicationId: { in: publicationIds } }, _count: { _all: true } })
        : Promise.resolve([]),
      multiIds.length
        ? this.db.multiRegionCampaignTarget.groupBy({ by: ["campaignId", "instanceId", "accountIdentityJid", "status"], where: { campaignId: { in: multiIds } }, _count: { _all: true } })
        : Promise.resolve([]),
      multiIds.length
        ? this.db.multiRegionContactTarget.groupBy({ by: ["campaignId", "instanceId", "accountIdentityJid", "status"], where: { campaignId: { in: multiIds } }, _count: { _all: true } })
        : Promise.resolve([]),
    ]);
    const instanceIds = new Set<string>();
    for (const row of privateRows) instanceIds.add(row.instanceId);
    for (const publication of publications) instanceIds.add(publication.instanceId);
    for (const row of multiGroupRows) instanceIds.add(row.instanceId);
    for (const row of multiContactRows) instanceIds.add(row.instanceId);
    const instances = instanceIds.size
      ? await this.db.instance.findMany({ where: { id: { in: [...instanceIds] } }, select: { id: true, code: true, city: true } })
      : [];
    const instanceById = new Map(instances.map((instance) => [instance.id, { code: instance.code ?? "—", city: instance.city ?? "Sem região" }]));
    const items: QueueItem[] = [];

    for (const campaign of campaigns) {
      const counts = this.countByInstance(operationalPrivateIds.has(campaign.id)
        ? privateRows.filter((row) => row.campaignId === campaign.id)
        : []);
      const item = this.item(campaign, "CONTACTS", campaign.name, counts, instanceById);
      item.round = {
        current: campaign.roundNumber,
        contactsPerRegion: campaign.batchSize,
        nextRoundAt: campaign.nextRoundAt?.toISOString() ?? null,
        cooldown: Boolean(campaign.nextRoundAt && campaign.nextRoundAt.getTime() > Date.now()),
      };
      items.push(item);
    }
    for (const publication of publications) {
      const counts = new Map<string, QueueTargetTotals>();
      const targetTotals = emptyTotals();
      if (operationalPublicationIds.has(publication.id)) {
        for (const row of groupRows.filter((candidate) => candidate.publicationId === publication.id)) addStatus(targetTotals, row.status, row._count._all);
      }
      counts.set(publication.instanceId, targetTotals);
      items.push(this.item({ ...publication, completedAt: publication.publishedAt }, "GROUPS", displayName(publication.template, "Publicação em grupos"), counts, instanceById));
    }
    for (const campaign of multi) {
      const rows = campaign.mode === "CONTACTS"
        ? multiContactRows.filter((row) => row.campaignId === campaign.id && this.isCurrentTarget(row, accountContexts))
        : multiGroupRows.filter((row) => row.campaignId === campaign.id && this.isCurrentTarget(row, accountContexts));
      const kind = campaign.mode === "CONTACTS" ? "MULTI_CONTACTS" : "MULTI_GROUPS";
      const item = this.item(campaign, kind, displayName(campaign.template, "Campanha multi-região"), this.countByInstance(rows), instanceById);
      if (campaign.mode === "CONTACTS") {
        // Contacts that only a disconnected chip can send (e.g. a number
        // under review): shown so the operator knows why it does not finish.
        const waiting = new Map<string, number>();
        for (const row of multiContactRows) {
          if (row.campaignId !== campaign.id || !["DRAFT", "QUEUED", "PROCESSING", "RETRYABLE"].includes(row.status)) continue;
          if (accountContexts.get(row.instanceId)?.ready) continue;
          waiting.set(row.instanceId, (waiting.get(row.instanceId) ?? 0) + row._count._all);
        }
        item.round = {
          current: campaign.currentRound,
          contactsPerRegion: campaign.contactsPerRound,
          nextRoundAt: campaign.nextRoundAt?.toISOString() ?? null,
          cooldown: Boolean(campaign.nextRoundAt && campaign.nextRoundAt.getTime() > Date.now()),
          waitingChips: [...waiting].map(([instanceId, pending]) => ({ code: instanceById.get(instanceId)?.code ?? "—", pending }))
            .sort((left, right) => left.code.localeCompare(right.code, "pt-BR")),
        };
      }
      items.push(item);
    }

    items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const operationalItemKeys = new Set([
      ...[...operationalPrivateIds].map((id) => `CONTACTS:${id}`),
      ...[...operationalPublicationIds].map((id) => `GROUPS:${id}`),
      ...multi
        .filter((campaign) => {
          const rows = campaign.mode === "CONTACTS" ? multiContactRows : multiGroupRows;
          return rows.some((row) => row.campaignId === campaign.id && this.isCurrentTarget(row, accountContexts));
        })
        .map((campaign) => `${campaign.mode === "CONTACTS" ? "MULTI_CONTACTS" : "MULTI_GROUPS"}:${campaign.id}`),
    ]);
    // Parent states alone are insufficient: legacy partial campaigns use
    // PAUSED after every target is terminal.  A queue item is active only
    // while persisted targets still have work in front of the provider.
    const active = items.filter(
      (item) =>
        operationalItemKeys.has(`${item.kind}:${item.id}`) &&
        ["RUNNING", "PAUSED", "QUEUED", "PROCESSING", "SCHEDULED"].includes(
          item.status,
        ) &&
        item.totals.pending + item.totals.queued + item.totals.sending > 0,
    );
    const history = items.filter((item) => !active.includes(item));
    const recent = history.slice(0, 10);
    const summary = active.reduce(
      (result, item) => ({
        pending: result.pending + item.totals.pending,
        queued: result.queued + item.totals.queued,
        sending: result.sending + item.totals.sending,
        total: result.total + item.totals.pending + item.totals.queued + item.totals.sending,
      }),
      { pending: 0, queued: 0, sending: 0, total: 0 },
    );
    return options.includeHistory ? { summary, active, recent, history } : { summary, active, recent };
  }

  /** Paginated read-model history. It never uses BullMQ state as a source of truth. */
  public async history(options: QueueHistoryOptions): Promise<QueueHistoryPage> {
    const snapshot = await this.read({ includeHistory: true });
    const filtered = (snapshot.history ?? []).filter((item) => {
      if (options.status && item.status !== options.status) return false;
      if (options.kind && item.kind !== options.kind) return false;
      if (options.regionNumber !== undefined && !item.instances.some((instance) => new RegExp(`^${options.regionNumber}[AB]$`).test(instance.code))) return false;
      if (options.slot && !item.instances.some((instance) => instance.code.endsWith(options.slot as string))) return false;
      return true;
    });
    return {
      items: filtered.slice(options.skip, options.skip + options.take),
      total: filtered.length,
      take: options.take,
      skip: options.skip,
    };
  }

  public async targets(
    kind: QueueKind,
    parentId: string,
    page: { take: number; skip: number },
  ): Promise<QueueTargetPage> {
    const { take, skip } = page;
    if (kind === "CONTACTS") {
      const campaign = await this.db.campaign.findUnique({ where: { id: parentId }, select: { targetInstanceId: true, accountIdentityJid: true } });
      if (!campaign?.targetInstanceId || !campaign.accountIdentityJid || this.accountContext.get(campaign.targetInstanceId).accountIdentity !== campaign.accountIdentityJid)
        return { total: 0, take, skip, targets: [] };
      const [total, rows] = await Promise.all([
        this.db.campaignRecipient.count({ where: { campaignId: parentId } }),
        this.db.campaignRecipient.findMany({
          where: { campaignId: parentId }, orderBy: { ordinal: "asc" }, take, skip,
          select: { id: true, instanceId: true, status: true, updatedAt: true, failureCode: true, failureDetail: true, contact: { select: { phoneE164: true, externalRef: true } }, instance: { select: { code: true, city: true } } },
        }),
      ]);
      const identities = await this.identities.resolveMany(campaign.targetInstanceId, rows.map((row) => ({
        jid: row.contact.externalRef,
        phone: row.contact.phoneE164,
        accountIdentityJid: campaign.accountIdentityJid,
      })));
      return { total, take, skip, targets: rows.map((row, index) => this.contactTarget(row, identities[index]?.displayName ?? identities[index]?.formattedPhone ?? row.contact.phoneE164)) };
    }
    if (kind === "GROUPS") {
      const publication = await this.db.groupPublication.findUnique({ where: { id: parentId }, select: { instanceId: true, accountIdentityJid: true } });
      if (!publication?.accountIdentityJid || this.accountContext.get(publication.instanceId).accountIdentity !== publication.accountIdentityJid)
        return { total: 0, take, skip, targets: [] };
      const [total, rows] = await Promise.all([
        this.db.groupPublicationTarget.count({ where: { publicationId: parentId } }),
        this.db.groupPublicationTarget.findMany({
          where: { publicationId: parentId }, orderBy: { createdAt: "asc" }, take, skip,
          select: { id: true, groupName: true, status: true, updatedAt: true, errorCode: true, errorDetail: true, publication: { select: { instanceId: true, instance: { select: { code: true, city: true } } } } },
        }),
      ]);
      return { total, take, skip, targets: rows.map((row) => ({
        id: row.id, instanceId: row.publication.instanceId, code: row.publication.instance.code ?? "—", city: row.publication.instance.city ?? "Sem região", recipient: row.groupName, kind: "GROUP" as const, status: row.status, updatedAt: row.updatedAt.toISOString(), error: row.errorDetail ?? row.errorCode,
      })) };
    }
    const liveScopes = [...this.accountContext.many((await this.db.instance.findMany({ select: { id: true } })).map((instance) => instance.id)).values()]
      .filter((context) => context.accountIdentity)
      .map((context) => ({ instanceId: context.instanceId, accountIdentityJid: context.accountIdentity as string }));
    const scopedTargets = liveScopes.length
      ? { campaignId: parentId, OR: liveScopes }
      : { campaignId: parentId, instanceId: "__NO_LIVE_INSTANCE__" };
    if (kind === "MULTI_CONTACTS") {
      const [total, rows] = await Promise.all([
        this.db.multiRegionContactTarget.count({ where: scopedTargets }),
        this.db.multiRegionContactTarget.findMany({
          where: scopedTargets, orderBy: [{ instanceId: "asc" }, { ordinal: "asc" }], take, skip,
          select: { id: true, instanceId: true, accountIdentityJid: true, status: true, updatedAt: true, errorCode: true, errorDetail: true, contact: { select: { phoneE164: true, externalRef: true } }, instance: { select: { code: true, city: true } } },
        }),
      ]);
      const identities = await this.identities.resolveManyForInstances(rows.map((row) => ({
        instanceId: row.instanceId,
        identity: { jid: row.contact.externalRef, phone: row.contact.phoneE164, accountIdentityJid: row.accountIdentityJid },
      })));
      return { total, take, skip, targets: rows.map((row, index) => ({
        id: row.id, instanceId: row.instanceId, code: row.instance.code ?? "—", city: row.instance.city ?? "Sem região", recipient: identities[index]?.displayName ?? identities[index]?.formattedPhone ?? row.contact.phoneE164, kind: "CONTACT" as const, status: row.status, updatedAt: row.updatedAt.toISOString(), error: row.errorDetail ?? row.errorCode,
      })) };
    }
    const [total, rows] = await Promise.all([
      this.db.multiRegionCampaignTarget.count({ where: scopedTargets }),
      this.db.multiRegionCampaignTarget.findMany({
        where: scopedTargets, orderBy: [{ instanceId: "asc" }, { createdAt: "asc" }], take, skip,
        select: { id: true, instanceId: true, groupName: true, status: true, updatedAt: true, errorCode: true, errorDetail: true, instance: { select: { code: true, city: true } } },
      }),
    ]);
    return { total, take, skip, targets: rows.map((row) => ({
      id: row.id, instanceId: row.instanceId, code: row.instance.code ?? "—", city: row.instance.city ?? "Sem região", recipient: row.groupName, kind: "GROUP" as const, status: row.status, updatedAt: row.updatedAt.toISOString(), error: row.errorDetail ?? row.errorCode,
    })) };
  }

  private isCurrentTarget(
    row: { instanceId: string; accountIdentityJid: string | null },
    contexts: Map<string, { accountIdentity: string | null }>,
  ): boolean {
    return Boolean(row.accountIdentityJid && contexts.get(row.instanceId)?.accountIdentity === row.accountIdentityJid);
  }

  private countByInstance(rows: ReadonlyArray<{ instanceId: string; status: string; _count: { _all: number } }>): Map<string, QueueTargetTotals> {
    const result = new Map<string, QueueTargetTotals>();
    for (const row of rows) {
      const totals = result.get(row.instanceId) ?? emptyTotals();
      addStatus(totals, row.status, row._count._all);
      result.set(row.instanceId, totals);
    }
    return result;
  }

  private item(
    parent: { id: string; status: string; createdAt: Date; updatedAt: Date; completedAt: Date | null },
    kind: QueueKind,
    name: string,
    byInstance: Map<string, QueueTargetTotals>,
    instanceById: Map<string, { code: string; city: string }>,
  ): QueueItem {
    const totals = emptyTotals();
    const instances = [...byInstance.entries()]
      .map(([instanceId, counts]) => {
        merge(totals, counts);
        const instance = instanceById.get(instanceId) ?? { code: "—", city: "Sem região" };
        return { instanceId, code: instance.code, city: instance.city, ...counts };
      })
      .sort((left, right) => left.code.localeCompare(right.code, "pt-BR"));
    return {
      id: parent.id,
      kind,
      name,
      status: parent.status,
      createdAt: parent.createdAt.toISOString(),
      updatedAt: parent.updatedAt.toISOString(),
      completedAt: parent.completedAt?.toISOString() ?? null,
      totals,
      instances,
    };
  }

  private contactTarget(row: {
    id: string;
    instanceId: string;
    status: string;
    updatedAt: Date;
    failureCode: string | null;
    failureDetail: string | null;
    contact: { phoneE164: string; externalRef: string | null };
    instance: { code: string | null; city: string | null };
  }, recipient: string): QueueTarget {
    return {
      id: row.id,
      instanceId: row.instanceId,
      code: row.instance.code ?? "—",
      city: row.instance.city ?? "Sem região",
      recipient,
      kind: "CONTACT",
      status: row.status,
      updatedAt: row.updatedAt.toISOString(),
      error: row.failureDetail ?? row.failureCode,
    };
  }
}
