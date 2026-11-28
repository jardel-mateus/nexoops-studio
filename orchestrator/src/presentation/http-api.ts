import Fastify from "fastify";
import { sendMedia } from "./media-response.js";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { z } from "zod";
import { CampaignWorkflowService } from "../application/campaign-workflow-service.js";
import { InboxService } from "../application/inbox-service.js";
import { ContactService } from "../application/contact-service.js";
import { ContactIdentityService } from "../application/contact-identity-service.js";
import { WhatsAppDirectoryService } from "../application/whatsapp-directory-service.js";
import { DashboardQueryService } from "../application/dashboard-query-service.js";
import { GroupPublicationService } from "../application/group-publication-service.js";
import { MULTI_SEND_PACE_OPTIONS, MultiRegionCampaignService } from "../application/multi-region-campaign-service.js";
import { NotificationService } from "../application/notification-service.js";
import { UnreadReconciliationService } from "../application/unread-reconciliation-service.js";
import { QueueQueryService } from "../application/queue-query-service.js";
import { InstanceControlService } from "../application/instance-control-service.js";
import { PromotionSourceService } from "../application/promotion-source-service.js";
import { CAMPAIGN_AUDIENCE_MODES } from "../application/campaign-audience-rule.js";
import { AccountManagementService } from "../application/account-management-service.js";
import { registerStudioRoutes, type StudioDependencies } from "./studio-routes.js";
import { DomainError } from "../domain/errors.js";
import type { WhatsAppProvider } from "../application/whatsapp-provider.js";
import { serializeRegionalDashboard } from "./dashboard-serializer.js";
import type { TextRewriteProvider } from "../infrastructure/local-ai/text-rewrite-provider.js";
import { auditSlotOwnership } from "../application/slot-ownership-audit.js";
import type { InboxEvent, InboxEventHub } from "../application/inbox-event-hub.js";

const idSchema = z.string().uuid();
const controlSchema = z.object({ action: z.enum(["pause", "resume", "stop"]) });
const queueControlSchema = z.object({
  action: z.enum(["pause", "resume", "stop", "retry-failed"]),
});
const queueKindSchema = z.enum([
  "CONTACTS",
  "GROUPS",
  "MULTI_CONTACTS",
  "MULTI_GROUPS",
]);
const queueHistorySchema = z.object({
  take: z.coerce.number().int().min(1).max(100).default(10),
  skip: z.coerce.number().int().min(0).max(100_000).default(0),
  status: z.string().trim().max(32).optional(),
  kind: queueKindSchema.optional(),
  regionNumber: z.coerce.number().int().min(1).max(100_000).optional(),
  slot: z.enum(["A", "B"]).optional(),
});
const contactSchema = z.object({
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().min(1).max(40),
  consentStatus: z.enum(["OPTED_IN", "PENDING", "OPTED_OUT"]).optional(),
  externalRef: z.string().trim().max(128).optional().nullable(),
  source: z.string().trim().max(160).optional().nullable(),
  manualName: z.boolean().optional(),
});
const campaignStatusSchema = z.object({
  status: z.enum(["CANDIDATE", "APPROVED", "EXCLUDED"]),
});
const campaignStatusBulkSchema = z.object({
  contactIds: z.array(idSchema).min(1).max(2_000),
  status: z.enum(["CANDIDATE", "APPROVED", "EXCLUDED"]),
});
const importSchema = z.object({ csv: z.string().min(1).max(1_500_000), campaignStatus: z.enum(["CANDIDATE", "APPROVED", "EXCLUDED"]).optional() });
const vcfImportSchema = z.object({ vcf: z.string().min(1).max(3_000_000), campaignStatus: z.enum(["CANDIDATE", "APPROVED", "EXCLUDED"]).optional() });
const contactImportRowSchema = z.object({
  name: z.string().trim().max(120).optional().nullable(),
  phone: z.string().trim().min(1).max(64),
  consentStatus: z.enum(["OPTED_IN", "PENDING", "OPTED_OUT"]).optional(),
  externalRef: z.string().trim().max(128).optional().nullable(),
  source: z.string().trim().max(160).optional().nullable(),
});
const contactImportBatchSchema = z.object({
  contacts: z.array(contactImportRowSchema).min(1).max(2_000),
  campaignStatus: z.enum(["CANDIDATE", "APPROVED", "EXCLUDED"]).optional(),
});
const sourceGroupSchema = z.object({
  groupId: z.string().trim().min(5).max(128),
});
const campaignFromSourceSchema = z.object({
  sourceMessageId: idSchema,
  name: z.string().trim().min(1).max(120),
  contactIds: z.array(idSchema).max(2_000).optional(),
  selectionScope: z.enum(["AUDIENCE", "ALL_ELIGIBLE"]).optional(),
});
const mediaInputSchema = z
  .object({
    dataBase64: z.string().min(32),
    mimeType: z.string().trim().min(1).max(120),
    fileName: z.string().trim().max(255).optional(),
    audioMode: z.enum(["AUDIO", "PTT"]).optional(),
  })
  .nullable()
  .optional();
const extraMediaSchema = z
  .array(
    z.object({
      dataBase64: z.string().min(32).max(36_000_000),
      mimeType: z.string().trim().min(3).max(120),
      fileName: z.string().trim().max(255).optional().nullable(),
      audioMode: z.enum(["AUDIO", "PTT"]).optional(),
    }),
  )
  .max(9)
  .optional()
  .nullable();
const forwardMessageSchema = z.object({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("PRIVATE"), instanceId: idSchema, messageId: idSchema }),
    z.object({ kind: z.literal("GROUP"), instanceId: idSchema, groupId: z.string().trim().min(5).max(160), messageId: idSchema }),
  ]).optional(),
  sources: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("PRIVATE"), instanceId: idSchema, messageId: idSchema }),
    z.object({ kind: z.literal("GROUP"), instanceId: idSchema, groupId: z.string().trim().min(5).max(160), messageId: idSchema }),
  ])).min(1).max(50).optional(),
  destinations: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("PRIVATE"), conversationId: idSchema.optional(), contactId: idSchema.optional() })
      .refine((destination) => Boolean(destination.conversationId) !== Boolean(destination.contactId), { message: "Informe conversationId ou contactId." }),
    z.object({ kind: z.literal("GROUP"), instanceId: idSchema, groupId: z.string().trim().min(5).max(160) }),
  ])).min(1).max(50),
}).refine((input) => Boolean(input.source) !== Boolean(input.sources?.length), { message: "Informe source ou sources, não ambos." });
const manualCampaignSchema = z.object({
  template: z.string().trim().max(12_000),
  contactIds: z.array(idSchema).min(1).max(2_000),
  selectionScope: z.enum(["AUDIENCE", "ALL_ELIGIBLE"]).optional(),
  name: z.string().trim().max(120).optional(),
  media: mediaInputSchema,
  extraMedia: extraMediaSchema,
});
const campaignAudienceRuleSchema = z.object({
  mode: z.enum(CAMPAIGN_AUDIENCE_MODES),
  marker: z.string().trim().min(1).max(80).nullable().optional(),
}).superRefine((value, context) => {
  if (value.mode === "CUSTOM" && !value.marker?.trim()) {
    context.addIssue({ code: "custom", message: "Informe o marcador personalizado.", path: ["marker"] });
  }
});
const groupPublicationSchema = z.object({
  template: z.string().trim().max(12_000),
  link: z.string().trim().max(2_048).optional().nullable(),
  groupIds: z.array(z.string().trim().min(5).max(128)).min(1).max(100),
  extraMedia: extraMediaSchema,
  media: z
    .object({
      dataBase64: z.string().min(1).max(35_000_000),
      mimeType: z.string().trim().min(3).max(120),
      fileName: z.string().trim().max(255).optional().nullable(),
      audioMode: z.enum(["AUDIO", "PTT"]).optional(),
    })
    .optional()
    .nullable(),
});
const defaultGroupsSchema = z.object({
  groupIds: z.array(z.string().trim().min(5).max(128)).max(100),
});
const multiRegionSchema = z.object({
  template: z.string().trim().max(12_000),
  link: z.string().trim().max(2_048).optional().nullable(),
  instanceIds: z.array(idSchema).min(1).max(500),
  mode: z.enum(["groups", "contacts"]).optional(),
  contactSelections: z
    .array(
      z.object({
        instanceId: idSchema,
        contactIds: z.array(idSchema).min(1),
        selectionScope: z.enum(["AUDIENCE", "ALL_ELIGIBLE"]).optional(),
      }),
    )
    .max(500)
    .optional(),
  groupSelections: z
    .array(
      z.object({
        instanceId: idSchema,
        accountIdentityJid: z.string().trim().min(5).max(160),
        groupIds: z.array(z.string().trim().min(5).max(128)),
      }),
    )
    .max(500)
    .optional(),
  expectedTargetCount: z.coerce.number().int().min(1).optional(),
  expectedGroupCount: z.coerce.number().int().min(1).optional(),
  intervalMs: z.coerce.number().int().min(5_000).max(300_000).optional(),
  accountIntervalMs: z.coerce.number().int().min(5_000).max(300_000).optional(),
  contactsPerRound: z.coerce.number().int().min(1).max(15).optional(),
  roundCooldownMs: z.coerce.number().int().min(60_000).max(86_400_000).optional(),
  autoAdjust: z.boolean().optional(),
  autoRestHours: z.union([z.literal(20), z.literal(6)]).optional(),
  askConsent: z.boolean().optional(),
  extraMedia: extraMediaSchema,
  media: z
    .object({
      dataBase64: z.string().min(1).max(35_000_000),
      mimeType: z.string().trim().min(3).max(120),
      fileName: z.string().trim().max(255).optional().nullable(),
      audioMode: z.enum(["AUDIO", "PTT"]).optional(),
    })
    .optional()
    .nullable(),
});
const rewriteSchema = z.object({
  template: z.string().trim().min(1).max(12_000),
});
const generateSchema = z.object({
  brief: z.string().trim().min(1).max(12_000),
});
const quickReplySchema = z.object({
  name: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(4_000),
  scope: z.enum(["GLOBAL", "INSTANCE"]).optional(),
  instanceId: idSchema.nullable().optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
const inboxQuerySchema = z.object({
  // Inbox reads are always account/slot scoped. An omitted slot used to
  // aggregate every connected account and made stale callers able to leak
  // another slot into the Central.
  instanceId: idSchema,
  regionNumber: z.coerce.number().int().min(1).max(100_000).optional(),
  slot: z.enum(["A", "B"]).optional(),
  city: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(40).optional(),
  search: z.string().trim().max(120).optional(),
  unreadOnly: z.coerce.boolean().optional(),
  take: z.coerce.number().int().min(1).max(500).optional(),
});
const conversationScopeSchema = z.object({ instanceId: idSchema });
const inboxPinSchema = z.object({
  instanceId: idSchema,
  kind: z.enum(["CONVERSATION", "GROUP"]),
  targetId: z.string().trim().min(1).max(160),
  pinned: z.boolean(),
});
const startConversationSchema = z
  .object({
    instanceId: idSchema,
    contactId: idSchema.optional(),
    jid: z.string().trim().min(5).max(160).optional(),
    phone: z.string().trim().max(40).optional(),
    text: z.string().trim().max(4_000),
    media: z.object({
      dataBase64: z.string().min(16).max(36_000_000),
      mimeType: z.string().trim().min(3).max(120),
      fileName: z.string().trim().max(255).optional().nullable(),
      audioMode: z.enum(["AUDIO", "PTT"]).optional().nullable(),
      mediaKind: z.literal("STICKER").optional(),
    }).optional().nullable(),
  })
  .refine((body) => Boolean(body.contactId || body.jid || body.phone), {
    message: "Selecione um contato ou informe um telefone.",
  });
const notificationQuerySchema = z.object({
  instanceId: idSchema.optional(),
  take: z.coerce.number().int().min(1).max(500).optional(),
  skip: z.coerce.number().int().min(0).max(100_000).optional(),
  sourceType: z.enum(["PRIVATE", "GROUP"]).optional(),
  regionNumber: z.coerce.number().int().min(1).max(100_000).optional(),
  slot: z.enum(["A", "B"]).optional(),
  includeRead: z.enum(["1", "true", "0", "false"]).transform((value) => value === "1" || value === "true").optional(),
});
const notificationReadAllSchema = z.object({ instanceId: idSchema.optional() });
const notificationPreferencesSchema = z.object({
  notifyPrivate: z.boolean(),
  notifyMonitoredGroups: z.boolean(),
  notifyToast: z.boolean(),
  notifySound: z.boolean(),
  notificationSound: z.enum([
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
  ]),
  notifySoundVolume: z.coerce.number().int().min(0).max(100),
});
const removalSchema = z.object({
  confirmation: z.string().trim().min(1).max(32),
});
const paginationSchema = z.object({
  query: z.string().trim().max(120).optional(),
  take: z.coerce.number().int().min(1).max(2_000).optional(),
  skip: z.coerce.number().int().min(0).max(100_000).optional(),
  currentOnly: z.coerce.boolean().optional(),
  audienceFilter: z.enum(["ALL", "AUDIENCE", "AVAILABLE", "PENDING", "APPROVED", "EXCLUDED"]).optional(),
});
const directoryPaginationSchema = z.object({
  query: z.string().trim().max(120).optional(),
  take: z.coerce.number().int().min(1).max(100_000).optional(),
  skip: z.coerce.number().int().min(0).max(100_000).optional(),
});
const logsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const dashboardQuerySchema = z.object({
  campaignId: idSchema.optional(),
  regionNumber: z.coerce.number().int().min(1).max(100_000).optional(),
  city: z.string().trim().min(1).max(100).optional(),
  status: z
    .enum([
      "PROVISIONING",
      "CONNECTING",
      "QR_REQUIRED",
      "READY",
      "PAUSED",
      "STOPPED",
      "DEGRADED",
      "LOGGED_OUT",
    ])
    .optional(),
});

function actorFromHeaders(
  headers: Record<string, string | string[] | undefined>,
): string {
  const value = headers["x-actor-id"];
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 128)
    : "dashboard";
}

function dashboardFiltersFromQuery(
  query: z.infer<typeof dashboardQuerySchema>,
) {
  return {
    ...(query.campaignId ? { campaignId: query.campaignId } : {}),
    ...(query.regionNumber === undefined
      ? {}
      : { regionNumber: query.regionNumber }),
    ...(query.city ? { city: query.city } : {}),
    ...(query.status ? { status: query.status } : {}),
  };
}

function isPublicPath(url: string): boolean {
  return (
    url === "/health" ||
    url === "/health/ready" ||
    url === "/v1/health" ||
    url === "/v1/health/ready"
  );
}

function diagnosticCanonicalJid(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

function diagnosticPhone(value: string | null | undefined): string | null {
  const digits = value?.replace(/\D/g, "") ?? "";
  return digits ? `+${digits}` : null;
}

const SLOW_REQUEST_MS = 2_000;

export function buildHttpApi(dependencies: {
  db: PrismaClient;
  dashboard: DashboardQueryService;
  controls: InstanceControlService;
  contacts: ContactService;
  identities?: ContactIdentityService;
  directory?: WhatsAppDirectoryService;
  inbox?: InboxService;
  inboxEvents?: InboxEventHub;
  notifications?: NotificationService;
  unreadReconciliation?: UnreadReconciliationService;
  queue?: QueueQueryService;
  promotions: PromotionSourceService;
  groupPublications?: GroupPublicationService;
  multiRegion?: MultiRegionCampaignService;
  sessions: WhatsAppProvider;
  workflows: CampaignWorkflowService;
  variations?: TextRewriteProvider;
  studio?: StudioDependencies;
  ready: () => Promise<void>;
  logger: Logger;
  controlApiToken: string;
}) {
  const app = Fastify({
    loggerInstance: dependencies.logger,
    // Up to 10 attachments per send (message-attachments.ts) as base64.
    bodyLimit: 160 * 1024 * 1024,
    // The screen polls constantly; a log line per request only loads the disk.
    disableRequestLogging: true,
  });
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode >= 500 || reply.elapsedTime > SLOW_REQUEST_MS) {
      dependencies.logger.warn({ method: request.method, url: request.url.split("?")[0], statusCode: reply.statusCode, responseTime: Math.round(reply.elapsedTime) }, "requisição lenta ou com erro");
    }
  });
  app.addHook("onRequest", async (request, reply) => {
    if (isPublicPath(request.url)) return;
    if (
      request.headers.authorization !== `Bearer ${dependencies.controlApiToken}`
    )
      return reply.code(401).send({ error: "UNAUTHORIZED" });
  });
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header(
      "access-control-allow-origin",
      process.env.DASHBOARD_ORIGIN ?? "http://localhost:3000",
    );
    reply.header(
      "access-control-allow-headers",
      "content-type,x-actor-id,authorization",
    );
    reply.header("access-control-allow-methods", "GET,POST,PUT,DELETE,OPTIONS");
    return payload;
  });
  app.options("/*", async (_request, reply) => reply.code(204).send());

  const liveness = async () => ({
    status: "ok",
    timestamp: new Date().toISOString(),
    build: {
      version: process.env.NEXO_BUILD_VERSION ?? "unknown",
      commit: process.env.NEXO_BUILD_COMMIT ?? "unknown",
      builtAt: process.env.NEXO_BUILD_TIMESTAMP ?? "unknown",
      buildId: process.env.NEXO_BUILD_ID ?? "unknown",
    },
  });
  const readiness = async (
    _request: unknown,
    reply: { code: (status: number) => { send: (body: unknown) => unknown } },
  ) => {
    try {
      await dependencies.ready();
      return {
        status: "ready",
        timestamp: new Date().toISOString(),
        build: {
          version: process.env.NEXO_BUILD_VERSION ?? "unknown",
          commit: process.env.NEXO_BUILD_COMMIT ?? "unknown",
          builtAt: process.env.NEXO_BUILD_TIMESTAMP ?? "unknown",
          buildId: process.env.NEXO_BUILD_ID ?? "unknown",
        },
      };
    } catch (error) {
      dependencies.logger.warn({ error }, "healthcheck de prontidão falhou");
      return reply.code(503).send({ status: "not_ready" });
    }
  };
  app.get("/health", liveness);
  app.get("/v1/health", liveness);
  app.get("/health/ready", readiness);
  app.get("/v1/health/ready", readiness);

  app.get("/v1/dashboard", async (request) =>
    serializeRegionalDashboard(
      await dependencies.dashboard.read(
        dashboardFiltersFromQuery(dashboardQuerySchema.parse(request.query)),
      ),
    ),
  );
  // The administrator WhatsApp is deliberately not a regional slot. It has no
  // regionNumber/slot, so the dashboard and multi-region campaign queries
  // exclude it automatically while the inbox uses the same account-scoped
  // conversation APIs. Creating the row is idempotent and never changes
  // regional instances or session volumes.
  const ensureAdminInstance = async (activate = false) => {
    let instance = await dependencies.db.instance.findFirst({ where: { code: "ADM" } });
    if (!instance) {
      instance = await dependencies.db.instance.create({
        data: {
          name: "administrador-conversas",
          region: "ADMIN",
          regionNumber: null,
          slot: null,
          code: "ADM",
          city: "Administrador",
          displayName: "Administrador",
          enabled: false,
          status: "PROVISIONING",
        },
      });
    }
    // Like every regional slot, the ADM owns an independent contact list so
    // contacts can be added/edited for this account only.
    await dependencies.db.recipientList.upsert({
      where: { instanceId: instance.id },
      create: { instanceId: instance.id, name: "Lista ADM — Administrador", description: "Lista independente da conta Administrador." },
      update: {},
    }).catch(() => undefined);
    if (activate && !instance.enabled) {
      instance = await dependencies.db.instance.update({
        where: { id: instance.id },
        data: { enabled: true, status: instance.status === "STOPPED" || instance.status === "LOGGED_OUT" ? "PROVISIONING" : instance.status },
      });
    }
    const live = dependencies.sessions.liveAccountIdentity(instance.id);
    return {
      instanceId: instance.id,
      code: "ADM",
      city: "Administrador",
      displayName: "Administrador",
      enabled: instance.enabled,
      status: instance.status,
      sessionStatus: live.connected ? "READY" : instance.status,
      phoneNumber: live.phone ?? instance.phoneNumber,
      accountName: live.name ?? instance.accountName,
      connectedAccountJid: live.jid ?? instance.connectedAccountJid,
      connectedAccountPhone: live.phone ?? instance.connectedAccountPhone,
      connectedAccountName: live.name ?? instance.connectedAccountName,
      connectionQr: instance.connectionQr,
      qrUpdatedAt: instance.qrUpdatedAt?.toISOString() ?? null,
      lastConnectionError: instance.lastConnectionError,
    };
  };
  // Name synchronization follows 1.0.2: names come from the connected
  // WhatsApp session itself (no second QR/complementary source). Report the
  // source as not configured so the dashboard syncs directly.
  const nameSourceStatus = (instanceId: string) => ({ instanceId, state: "NOT_CONFIGURED" as const, accountVerified: false, qrText: null, errorCode: null });
  app.get("/v1/instances/:instanceId/contacts/name-sync-status", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    return nameSourceStatus(instanceId);
  });
  app.post("/v1/instances/:instanceId/contacts/name-sync/connect", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    return nameSourceStatus(instanceId);
  });
  app.post("/v1/instances/:instanceId/contacts/sync-names", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const result = await dependencies.sessions.listAvailableContacts(instanceId, { take: 100_000, skip: 0, synchronize: true });
    const named = result.contacts.filter((contact) => Boolean((contact as { name?: string | null }).name?.trim()));
    return {
      scanned: result.total,
      unnamedBefore: result.total - named.length,
      recovered: 0,
      remainingUnnamed: result.total - named.length,
      bySource: {},
      nameSourceContacts: 0,
      nameSourceUnavailable: false,
    };
  });
  app.get("/v1/admin/instance", async () => ensureAdminInstance());
  app.post("/v1/admin/instance", async () => ensureAdminInstance(true));

  // ---- Nexo Studio: free accounts and panels (containers) ----
  const accounts = new AccountManagementService(dependencies.db, dependencies.sessions);
  const colorSchema = z.string().trim().regex(/^#[0-9a-fA-F]{3,8}$/u).nullable().optional();
  const workspaceBodySchema = z.object({
    name: z.string().trim().min(1).max(80),
    color: colorSchema,
    icon: z.string().trim().max(32).nullable().optional(),
  });
  const accountBodySchema = z.object({
    name: z.string().trim().min(1).max(140),
    subtitle: z.string().trim().max(100).nullable().optional(),
    tag: z.string().trim().max(12).nullable().optional(),
    workspaceId: idSchema.nullable().optional(),
    accentColor: colorSchema,
  });
  if (dependencies.studio) registerStudioRoutes(app, dependencies.studio);
  app.get("/v1/workspaces", async () => ({ workspaces: await accounts.listWorkspaces() }));
  app.post("/v1/workspaces", async (request, reply) =>
    reply.code(201).send(await accounts.createWorkspace(workspaceBodySchema.parse(request.body))));
  app.put("/v1/workspaces/order", async (request) => {
    const { ids } = z.object({ ids: z.array(idSchema).max(500) }).parse(request.body);
    return { workspaces: await accounts.reorderWorkspaces(ids) };
  });
  app.put("/v1/workspaces/:workspaceId", async (request) => {
    const { workspaceId } = z.object({ workspaceId: idSchema }).parse(request.params);
    const body = workspaceBodySchema.partial().extend({ collapsed: z.boolean().optional() }).parse(request.body);
    return accounts.updateWorkspace(workspaceId, body);
  });
  app.delete("/v1/workspaces/:workspaceId", async (request) => {
    const { workspaceId } = z.object({ workspaceId: idSchema }).parse(request.params);
    return accounts.deleteWorkspace(workspaceId);
  });
  app.put("/v1/workspaces/:workspaceId/accounts", async (request) => {
    const { workspaceId } = z.object({ workspaceId: z.union([idSchema, z.literal("none")]) }).parse(request.params);
    const { instanceIds } = z.object({ instanceIds: z.array(idSchema).max(500) }).parse(request.body);
    return accounts.arrangeAccounts(workspaceId === "none" ? null : workspaceId, instanceIds);
  });
  app.post("/v1/accounts", async (request, reply) =>
    reply.code(201).send(await accounts.createAccount(accountBodySchema.parse(request.body))));
  app.put("/v1/accounts/:instanceId", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    return accounts.updateAccount(instanceId, accountBodySchema.partial().parse(request.body));
  });
  app.delete("/v1/accounts/:instanceId", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const { confirmation } = z.object({ confirmation: z.string().trim().max(200) }).parse(request.body ?? {});
    const instance = await dependencies.db.instance.findUniqueOrThrow({ where: { id: instanceId }, select: { displayName: true, code: true } });
    const expected = `EXCLUIR ${instance.code ?? ""}`.trim();
    if (confirmation.toUpperCase() !== expected.toUpperCase())
      throw new DomainError(`Digite "${expected}" para confirmar. Nada foi excluído.`, "INVALID_DELETE_CONFIRMATION");
    return accounts.deleteAccount(instanceId);
  });
  app.get("/v1/audit/live-identities", async () => {
    const instances = await dependencies.db.instance.findMany({
      orderBy: [{ regionNumber: "asc" }, { slot: "asc" }],
      select: { id: true, code: true, city: true, status: true, connectedAccountJid: true },
    });
    return {
      generatedAt: new Date().toISOString(),
      instances: instances.map((instance) => ({
        instanceId: instance.id,
        code: instance.code,
        city: instance.city,
        dbStatus: instance.status,
        dbConnectedAccountJid: instance.connectedAccountJid,
        live: dependencies.sessions.liveAccountIdentity(instance.id),
      })),
    };
  });
  app.get("/v1/queue", async (request, reply) => {
    if (!dependencies.queue)
      return reply.code(503).send({ error: "QUEUE_UNAVAILABLE" });
    return dependencies.queue.read();
  });
  app.get("/v1/queue/history", async (request, reply) => {
    if (!dependencies.queue)
      return reply.code(503).send({ error: "QUEUE_UNAVAILABLE" });
    const query = queueHistorySchema.parse(request.query);
    return dependencies.queue.history({
      take: query.take,
      skip: query.skip,
      ...(query.status ? { status: query.status } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.regionNumber === undefined ? {} : { regionNumber: query.regionNumber }),
      ...(query.slot ? { slot: query.slot } : {}),
    });
  });
  app.get("/v1/queue/:kind/:queueId/targets", async (request, reply) => {
    if (!dependencies.queue)
      return reply.code(503).send({ error: "QUEUE_UNAVAILABLE" });
    const { kind, queueId } = z
      .object({ kind: queueKindSchema, queueId: idSchema })
      .parse(request.params);
    const { take, skip } = paginationSchema.parse(request.query);
    return dependencies.queue.targets(kind, queueId, {
      take: take ?? 50,
      skip: skip ?? 0,
    });
  });
  app.post("/v1/queue/:kind/:queueId/control", async (request, reply) => {
    const { kind, queueId } = z
      .object({ kind: queueKindSchema, queueId: idSchema })
      .parse(request.params);
    const { action } = queueControlSchema.parse(request.body);
    const actor = actorFromHeaders(request.headers);
    if (kind === "CONTACTS") {
      if (action === "pause") await dependencies.workflows.pause(queueId, actor);
      else if (action === "resume") await dependencies.workflows.resume(queueId, actor);
      else if (action === "stop") await dependencies.workflows.stop(queueId, actor);
      else await dependencies.workflows.retryFailed(queueId, actor);
    } else if (kind === "GROUPS") {
      if (!dependencies.groupPublications)
        return reply.code(503).send({ error: "GROUP_PUBLICATIONS_UNAVAILABLE" });
      await dependencies.groupPublications.control(queueId, action, actor);
    } else {
      if (!dependencies.multiRegion)
        return reply.code(503).send({ error: "MULTI_REGION_UNAVAILABLE" });
      await dependencies.multiRegion.control(queueId, action, actor);
    }
    return reply.code(202).send({ accepted: true, kind, queueId, action });
  });
  app.get("/v1/regions", async (request) =>
    serializeRegionalDashboard(
      await dependencies.dashboard.read(
        dashboardFiltersFromQuery(dashboardQuerySchema.parse(request.query)),
      ),
    ),
  );
  app.get(
    "/v1/ai/status",
    async () =>
      dependencies.variations?.status() ?? {
        available: false,
        loading: false,
        loaded: false,
        model: "embedded-unavailable",
        error: null,
      },
  );
  app.post("/v1/text-rewrite", async (request) => {
    if (!dependencies.variations)
      throw new DomainError(
        "A IA local está inicializando.",
        "TEXT_REWRITE_UNAVAILABLE",
        true,
      );
    const body = rewriteSchema.parse(request.body);
    return {
      text: await dependencies.variations.rewrite(
        body.template,
        `dashboard-${Date.now()}`,
      ),
    };
  });
  app.post("/v1/text-generate", async (request) => {
    if (!dependencies.variations)
      throw new DomainError(
        "A IA local está inicializando.",
        "TEXT_GENERATE_UNAVAILABLE",
        true,
      );
    const body = generateSchema.parse(request.body);
    return { text: await dependencies.variations.generate(body.brief) };
  });

  app.post("/v1/instances/:instanceId/connect", async (request, reply) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    await dependencies.sessions.beginAuthentication(instanceId);
    return reply
      .code(202)
      .send({ accepted: true, instanceId, status: "CONNECTING" });
  });
  app.post("/v1/instances/:instanceId/disconnect", async (request, reply) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    await dependencies.sessions.disconnect(instanceId);
    return reply
      .code(202)
      .send({ accepted: true, instanceId, status: "DISCONNECTED" });
  });
  app.delete("/v1/instances/:instanceId/account", async (request, reply) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const { confirmation } = removalSchema.parse(request.body);
    const instance = await dependencies.db.instance.findUniqueOrThrow({
      where: { id: instanceId },
      select: { code: true },
    });
    if (confirmation !== `REMOVER ${instance.code ?? instanceId}`)
      throw new DomainError(
        "Confirmação inválida. Nenhuma credencial foi removida.",
        "INVALID_REMOVAL_CONFIRMATION",
      );
    await dependencies.sessions.removeAccount(instanceId);
    return reply.code(202).send({ accepted: true, instanceId });
  });
  app.post("/v1/instances/:instanceId/control", async (request, reply) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const { action } = controlSchema.parse(request.body);
    await dependencies.controls.execute(
      instanceId,
      action,
      actorFromHeaders(request.headers),
    );
    return reply.code(202).send({ accepted: true, instanceId, action });
  });

  app.get("/v1/instances/:instanceId/contacts", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    return dependencies.contacts.list(
      instanceId,
      paginationSchema.parse(request.query),
    );
  });
  app.get(
    "/v1/instances/:instanceId/contacts/eligible-ids",
    async (request) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      const query = z
        .object({ query: z.string().trim().max(120).optional(), currentOnly: z.coerce.boolean().optional(), scope: z.enum(["AUDIENCE", "ALL_ELIGIBLE"]).optional() })
        .parse(request.query);
      return dependencies.contacts.listEligibleIds(instanceId, query.query, query.currentOnly === true, query.scope ?? "AUDIENCE");
    },
  );
  app.get("/v1/instances/:instanceId/campaign-audience-rule", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    return dependencies.contacts.getCampaignAudienceRule(instanceId);
  });
  app.put("/v1/instances/:instanceId/campaign-audience-rule", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const body = campaignAudienceRuleSchema.parse(request.body);
    return dependencies.contacts.updateCampaignAudienceRule(instanceId, body.mode, body.marker ?? null, actorFromHeaders(request.headers));
  });
  // Multi-envios pace of one chip (100 = normal). Read on every scheduling
  // step, so it also applies to a send already running.
  app.put("/v1/instances/:instanceId/multi-send-pace", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const { pacePercent } = z.object({ pacePercent: z.union(MULTI_SEND_PACE_OPTIONS.map((value) => z.literal(value)) as [z.ZodLiteral<100>, z.ZodLiteral<150>, z.ZodLiteral<200>, z.ZodLiteral<300>]) }).parse(request.body);
    const updated = await dependencies.db.instance.update({ where: { id: instanceId }, data: { multiSendPacePercent: pacePercent }, select: { id: true, multiSendPacePercent: true } });
    dependencies.multiRegion?.invalidateAccounts();
    dependencies.logger.info({ instanceId, pacePercent, actor: actorFromHeaders(request.headers) }, "ritmo do multi envios do chip alterado");
    return updated;
  });
  app.post("/v1/instances/:instanceId/multi-send-release", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    await dependencies.db.instance.update({ where: { id: instanceId }, data: { multiSendHoldReason: null, multiSendHoldUntil: null, multiSendHeldAt: null } });
    dependencies.multiRegion?.invalidateAccounts();
    dependencies.logger.info({ instanceId, actor: actorFromHeaders(request.headers) }, "chip liberado para o multi envios");
    return { released: true };
  });
  app.get("/v1/instances/:instanceId/campaign-audience", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    return dependencies.contacts.list(instanceId, { ...paginationSchema.parse(request.query), currentOnly: true });
  });
  app.post("/v1/instances/:instanceId/contacts/campaign-status", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const body = campaignStatusBulkSchema.parse(request.body);
    return dependencies.contacts.setCampaignStatusBulk(instanceId, body.contactIds, body.status, actorFromHeaders(request.headers));
  });
  app.put("/v1/instances/:instanceId/contacts/:contactId/campaign-status", async (request, reply) => {
    const { instanceId, contactId } = z.object({ instanceId: idSchema, contactId: idSchema }).parse(request.params);
    const body = campaignStatusSchema.parse(request.body);
    await dependencies.contacts.setCampaignStatus(instanceId, contactId, body.status, actorFromHeaders(request.headers));
    return reply.code(204).send();
  });
  app.post("/v1/instances/:instanceId/contacts", async (request, reply) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const created = await dependencies.contacts.create(
      instanceId,
      contactSchema.parse(request.body),
      actorFromHeaders(request.headers),
    );
    return reply.code(201).send(created);
  });
  app.put(
    "/v1/instances/:instanceId/contacts/:contactId",
    async (request, reply) => {
      const { instanceId, contactId } = z
        .object({ instanceId: idSchema, contactId: idSchema })
        .parse(request.params);
      await dependencies.contacts.update(
        instanceId,
        contactId,
        contactSchema.parse(request.body),
        actorFromHeaders(request.headers),
      );
      return reply.code(204).send();
    },
  );
  app.delete(
    "/v1/instances/:instanceId/contacts/:contactId",
    async (request, reply) => {
      const { instanceId, contactId } = z
        .object({ instanceId: idSchema, contactId: idSchema })
        .parse(request.params);
      await dependencies.contacts.remove(
        instanceId,
        contactId,
        actorFromHeaders(request.headers),
      );
      return reply.code(204).send();
    },
  );
  app.post("/v1/instances/:instanceId/contacts/import-csv", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const body = importSchema.parse(request.body);
    return dependencies.contacts.importCsv(instanceId, body.csv, actorFromHeaders(request.headers), body.campaignStatus);
  });
  app.post(
    "/v1/instances/:instanceId/contacts/import-preview",
    async (request) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      return dependencies.contacts.previewImport(
        instanceId,
        contactImportBatchSchema.parse(request.body).contacts,
      );
    },
  );
  app.post(
    "/v1/instances/:instanceId/contacts/import-vcf-preview",
    async (request) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      return dependencies.contacts.previewVcf(
        instanceId,
        vcfImportSchema.parse(request.body).vcf,
      );
    },
  );
  app.post("/v1/instances/:instanceId/contacts/import-vcf", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const body = vcfImportSchema.parse(request.body);
    return dependencies.contacts.importVcf(instanceId, body.vcf, actorFromHeaders(request.headers), body.campaignStatus);
  });
  app.post("/v1/instances/:instanceId/contacts/import", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const body = contactImportBatchSchema.parse(request.body);
    return dependencies.contacts.importBatch(instanceId, body.contacts, actorFromHeaders(request.headers), body.campaignStatus);
  });
  app.get("/v1/instances/:instanceId/contact-groups", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    if (!dependencies.sessions.isReady(instanceId)) return { groups: [] };
    return {
      groups: await dependencies.sessions.listPromotionGroups(instanceId),
    };
  });
  app.get(
    "/v1/instances/:instanceId/contact-groups/:groupId/participants",
    async (request) => {
      const { instanceId, groupId } = z
        .object({
          instanceId: idSchema,
          groupId: z.string().trim().min(5).max(128),
        })
        .parse(request.params);
      const query = paginationSchema.parse(request.query);
      if (!dependencies.sessions.isReady(instanceId)) {
        return { participants: [], total: 0 };
      }
      const page = await dependencies.sessions.listGroupParticipants(
        instanceId,
        groupId,
        query,
      );
      const enriched = await dependencies.contacts.enrichGroupParticipants(
        instanceId,
        page.participants,
      );
      return { ...enriched, total: page.total };
    },
  );
  app.get("/v1/instances/:instanceId/whatsapp-contacts", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    if (!dependencies.sessions.isReady(instanceId)) {
      return { instanceId, contacts: [], total: 0 };
    }
    const page = await dependencies.sessions.listAvailableContacts(
      instanceId,
      { ...paginationSchema.parse(request.query), synchronize: false },
    );
    const enriched = await dependencies.contacts.enrichAvailableContacts(
      instanceId,
      page.contacts,
    );
    return { ...enriched, total: page.total };
  });
  app.get("/v1/instances/:instanceId/sync-status", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    return dependencies.sessions.getSyncState?.(instanceId) ?? {
      status: dependencies.sessions.isReady(instanceId) ? "READY" : "DEGRADED",
      generation: null,
      revision: 0,
      lastReconciledAt: null,
    };
  });
  app.post("/v1/instances/:instanceId/sync", async (request, reply) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    if (!dependencies.sessions.isReady(instanceId))
      return reply.code(409).send({ error: "WHATSAPP_SESSION_NOT_READY" });
    // Contact membership projection is deliberately write-enabled only for
    // this explicit operator action. Central reads, polling and startup use
    // synchronize:false and therefore remain read-only.
    await dependencies.sessions.listAvailableContacts(instanceId, {
      take: 100_000,
      skip: 0,
      synchronize: true,
    });
    if (!dependencies.sessions.reconcileLight)
      return reply.code(503).send({ error: "LIGHT_RECONCILIATION_UNAVAILABLE" });
    return dependencies.sessions.reconcileLight(instanceId, "manual");
  });
  app.get("/v1/instances/:instanceId/directory", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    if (!dependencies.directory || !dependencies.sessions.isReady(instanceId)) {
      return { instanceId, accountIdentity: null, contacts: [], total: 0 };
    }
    const query = directoryPaginationSchema.parse(request.query);
    return dependencies.directory.getContacts(instanceId, {
      ...(query.query !== undefined ? { query: query.query } : {}),
      ...(query.take !== undefined ? { take: query.take } : {}),
      ...(query.skip !== undefined ? { skip: query.skip } : {}),
    });
  });
  app.get("/v1/instances/:instanceId/contact-avatar", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const { jid } = z
      .object({ jid: z.string().trim().min(5).max(160) })
      .parse(request.query);
    if (!dependencies.sessions.isReady(instanceId)) return { url: null };
    return {
      url: await dependencies.sessions.profilePictureUrl(instanceId, jid),
    };
  });

  app.get("/v1/notifications", async (request) => {
    if (!dependencies.notifications)
      return { unreadCount: 0, notifications: [] };
    const query = notificationQuerySchema.parse(request.query);
    const [summary, notifications, total] = await Promise.all([
      dependencies.notifications.summary({
        ...(query.instanceId ? { instanceId: query.instanceId } : {}),
        ...(query.sourceType ? { sourceType: query.sourceType } : {}),
        ...(query.regionNumber === undefined ? {} : { regionNumber: query.regionNumber }),
        ...(query.slot ? { slot: query.slot } : {}),
      }),
      dependencies.notifications.list({
        ...(query.instanceId ? { instanceId: query.instanceId } : {}),
        ...(query.take === undefined ? {} : { take: query.take }),
        ...(query.skip === undefined ? {} : { skip: query.skip }),
        ...(query.sourceType ? { sourceType: query.sourceType } : {}),
        ...(query.regionNumber === undefined ? {} : { regionNumber: query.regionNumber }),
        ...(query.slot ? { slot: query.slot } : {}),
        // `includeRead` is intentionally ignored: the panel lists only alerts
        // not yet viewed (1.0.2 behavior), even for a cached older dashboard.
      }),
      dependencies.notifications.count({
        ...(query.instanceId ? { instanceId: query.instanceId } : {}),
        ...(query.sourceType ? { sourceType: query.sourceType } : {}),
        ...(query.regionNumber === undefined ? {} : { regionNumber: query.regionNumber }),
        ...(query.slot ? { slot: query.slot } : {}),
      }),
    ]);
    return { ...summary, notifications, total };
  });
  app.get("/v1/diagnostics/unread", async (request, reply) => {
    if (!dependencies.unreadReconciliation)
      return reply.code(503).send({ error: "UNREAD_RECONCILIATION_UNAVAILABLE" });
    const query = z.object({ instanceId: idSchema.optional() }).parse(request.query);
    return {
      providerUnread: "UNAVAILABLE",
      limitation: "Baileys 7.0.0-rc14 expõe unreadCount somente nos eventos de chat recebidos; sem um snapshot completo do servidor, o Nexo marca o escopo como chat-event e mantém o estado local quando o evento é parcial.",
      accounts: await dependencies.unreadReconciliation.diagnostics(query.instanceId),
    };
  });
  app.get("/v1/diagnostics/final-isolation", async () => {
    const instances = await dependencies.db.instance.findMany({
      orderBy: [{ regionNumber: "asc" }, { slot: "asc" }],
      select: { id: true, code: true, status: true, connectedAccountJid: true },
    });
    const accounts: Array<Record<string, unknown>> = [];
    const violations: Array<Record<string, unknown>> = [];
    for (const instance of instances) {
      const account = {
        instanceId: instance.id,
        code: instance.code,
        status: instance.status,
        conversations: 0,
        checked: 0,
        nameProof: [] as Array<Record<string, unknown>>,
        error: null as string | null,
      };
      const live = dependencies.sessions.liveAccountIdentity(instance.id);
      if (!dependencies.inbox || !live.connected || !live.jid) {
        account.error = "Conta indisponível para leitura do serializer da Central.";
        accounts.push(account);
        continue;
      }
      try {
        // This is the exact account-scoped read model rendered by the Central.
        const summaries = await dependencies.inbox.listConversations({ instanceId: instance.id, take: 500 });
        account.conversations = summaries.length;
        account.checked = summaries.length;
        const ids = summaries.map((summary) => summary.id);
        if (ids.length === 0) {
          accounts.push(account);
          continue;
        }
        const rawRows = await dependencies.db.conversation.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            instanceId: true,
            contactId: true,
            contactJid: true,
            contact: { select: { firstName: true, preferredInstanceId: true, phoneE164: true } },
          },
        });
        const jids = [...new Set(rawRows.map((row) => diagnosticCanonicalJid(row.contactJid)).filter((value): value is string => Boolean(value)))];
        const phones = [...new Set(rawRows.map((row) => diagnosticPhone(row.contact?.phoneE164)).filter((value): value is string => Boolean(value)))];
        const [scopedRows, providerRows] = await Promise.all([
          jids.length || phones.length
            ? dependencies.db.accountContactIdentity.findMany({
                where: {
                  instanceId: instance.id,
                  accountIdentityJid: live.jid,
                  OR: [
                    ...(jids.length ? [{ canonicalJid: { in: jids } }] : []),
                    ...(phones.length ? [{ phoneE164: { in: phones } }] : []),
                  ],
                },
                select: { canonicalJid: true, phoneE164: true, displayName: true },
              })
            : [],
          jids.length || phones.length
            ? dependencies.db.whatsAppContact.findMany({
                where: {
                  instanceId: instance.id,
                  sourceAccountJid: live.jid,
                  enabled: true,
                  OR: [
                    ...(jids.length ? [{ jid: { in: jids } }] : []),
                    ...(phones.length ? [{ phoneE164: { in: phones } }] : []),
                  ],
                },
                select: { jid: true, phoneE164: true, displayName: true },
              })
            : [],
        ]);
        const scopedNames = new Map<string, string>();
        for (const row of scopedRows) {
          const name = row.displayName?.trim();
          if (!name) continue;
          const jid = diagnosticCanonicalJid(row.canonicalJid);
          const phone = diagnosticPhone(row.phoneE164);
          if (jid) scopedNames.set(`jid:${jid}`, name);
          if (phone) scopedNames.set(`phone:${phone}`, name);
        }
        const providerNames = new Map<string, string>();
        for (const row of providerRows) {
          const name = row.displayName?.trim();
          if (!name) continue;
          const jid = diagnosticCanonicalJid(row.jid);
          const phone = diagnosticPhone(row.phoneE164);
          if (jid) providerNames.set(`jid:${jid}`, name);
          if (phone) providerNames.set(`phone:${phone}`, name);
        }
        const rawById = new Map(rawRows.map((row) => [row.id, row]));
        for (const summary of summaries) {
          const raw = rawById.get(summary.id);
          if (!raw) continue;
          account.nameProof.push({
            conversationId: summary.id,
            conversationInstanceId: raw.instanceId,
            contactJid: raw.contactJid,
            resolvedDisplayName: summary.identity.displayName,
            nameSource: summary.identity.nameSource,
            nameSourceInstanceId: summary.identity.nameSourceInstanceId,
          });
          if (raw.instanceId !== instance.id) {
            violations.push({ conversationId: raw.id, conversationInstance: raw.instanceId, selectedInstance: instance.id, field: "instanceId", reason: "conversation fora da conta selecionada" });
            continue;
          }
          const globalName = raw.contact?.firstName?.trim() ?? "";
          const preferred = raw.contact?.preferredInstanceId ?? null;
          if (!globalName || !preferred || preferred === instance.id || summary.identity.displayName !== globalName) continue;
          const jidKey = diagnosticCanonicalJid(raw.contactJid) ? `jid:${diagnosticCanonicalJid(raw.contactJid)}` : null;
          const phoneKey = diagnosticPhone(raw.contact?.phoneE164) ? `phone:${diagnosticPhone(raw.contact?.phoneE164)}` : null;
          const scopedName = (jidKey ? scopedNames.get(jidKey) : undefined) ?? (phoneKey ? scopedNames.get(phoneKey) : undefined);
          const providerName = (jidKey ? providerNames.get(jidKey) : undefined) ?? (phoneKey ? providerNames.get(phoneKey) : undefined);
          if (!scopedName && !providerName) {
            violations.push({ conversationId: raw.id, conversationInstance: raw.instanceId, contactId: raw.contactId, contactPreferredInstance: preferred, field: "displayName", contaminatedValue: globalName });
          }
        }
      } catch (error) {
        account.error = error instanceof Error ? error.message : "Falha desconhecida no diagnóstico.";
      }
      accounts.push(account);
    }
    return {
      generatedAt: new Date().toISOString(),
      status: violations.length === 0 && accounts.every((account) => !account.error) ? "PASS" : "FAIL",
      accounts,
      violations,
      rules: {
        conversationScope: "instanceId + conversationId/contactJid",
        displayNamePriority: ["MANUAL_NEXO", "ACCOUNT_CONTACT_IDENTITY", "WHATSAPP_CONTACT", "PUSH_NAME", "PHONE"],
        globalContactNameAllowed: false,
      },
    };
  });
  app.get("/v1/diagnostics/slot-ownership", async () => {
    return auditSlotOwnership(dependencies.db, dependencies.sessions, dependencies.logger);
  });
  app.post("/v1/notifications/:notificationId/read", async (request) => {
    if (!dependencies.notifications) return { ok: true };
    const { notificationId } = z
      .object({ notificationId: idSchema })
      .parse(request.params);
    await dependencies.notifications.markRead(
      notificationId,
      actorFromHeaders(request.headers),
    );
    return { ok: true };
  });
  app.post("/v1/notifications/read-all", async (request) => {
    if (!dependencies.notifications) return { ok: true, count: 0 };
    const body = notificationReadAllSchema.parse(request.body ?? {});
    return {
      ok: true,
      count: await dependencies.notifications.markAllRead(
        body.instanceId,
        actorFromHeaders(request.headers),
      ),
    };
  });
  app.get(
    "/v1/instances/:instanceId/notification-preferences",
    async (request) => {
      if (!dependencies.notifications)
        return {
          notifyPrivate: true,
          notifyMonitoredGroups: true,
          notifyToast: true,
          notifySound: false,
          notificationSound: "soft",
          notifySoundVolume: 45,
        };
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      return dependencies.notifications.preferences(instanceId);
    },
  );
  app.put(
    "/v1/instances/:instanceId/notification-preferences",
    async (request) => {
      if (!dependencies.notifications)
        return {
          notifyPrivate: true,
          notifyMonitoredGroups: true,
          notifyToast: true,
          notifySound: false,
          notificationSound: "soft",
          notifySoundVolume: 45,
        };
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      return dependencies.notifications.updatePreferences(
        instanceId,
        notificationPreferencesSchema.parse(request.body),
        actorFromHeaders(request.headers),
      );
    },
  );

  app.get("/v1/inbox/conversations", async (request) => {
    if (!dependencies.inbox) return { conversations: [] };
    const query = inboxQuerySchema.parse(request.query);
    return {
      conversations: await dependencies.inbox.listConversations({
        instanceId: query.instanceId,
        ...(query.regionNumber === undefined
          ? {}
          : { regionNumber: query.regionNumber }),
        ...(query.slot ? { slot: query.slot } : {}),
        ...(query.city ? { city: query.city } : {}),
      ...(query.phone ? { phone: query.phone } : {}),
        ...(query.search ? { search: query.search } : {}),
        ...(query.unreadOnly === undefined
          ? {}
          : { unreadOnly: query.unreadOnly }),
        ...(query.take === undefined ? {} : { take: query.take }),
      }),
    };
  });
  app.get("/v1/inbox/events", async (request, reply) => {
    const query = z.object({ instanceId: idSchema.optional() }).parse(request.query);
    const hub = dependencies.inboxEvents;
    if (!hub) return reply.code(503).send({ error: "INBOX_EVENTS_UNAVAILABLE" });
    // Server-sent events: each persisted Baileys event reaches the browser
    // immediately instead of waiting for the next polling interval.
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store, must-revalidate",
      "connection": "keep-alive",
      "x-accel-buffering": "no",
    });
    reply.raw.write(": connected\n\n");
    const write = (event: InboxEvent) => {
      if (query.instanceId && event.instanceId !== query.instanceId) return;
      reply.raw.write(`event: inbox\ndata: ${JSON.stringify(event)}\n\n`);
    };
    const unsubscribe = hub.subscribe(write);
    const heartbeat = setInterval(() => {
      if (!reply.raw.destroyed) reply.raw.write(": keepalive\n\n");
    }, 15_000);
    const close = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    request.raw.once("close", close);
    request.raw.once("error", close);
  });
  app.get("/v1/inbox/groups", async (request) => {
    if (!dependencies.inbox) return { groups: [] };
    const query = z.object({ instanceId: idSchema, search: z.string().trim().max(200).optional(), unreadOnly: z.coerce.boolean().optional(), take: z.coerce.number().int().min(1).max(500).optional() }).parse(request.query);
    return {
      groups: await dependencies.inbox.listGroups({
        instanceId: query.instanceId,
        ...(query.search ? { search: query.search } : {}),
        ...(query.unreadOnly === undefined ? {} : { unreadOnly: query.unreadOnly }),
        ...(query.take === undefined ? {} : { take: query.take }),
      }),
    };
  });
  app.get("/v1/inbox/groups/:instanceId/:groupId", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const params = z.object({ instanceId: idSchema, groupId: z.string().trim().min(5).max(160) }).parse(request.params);
    const paging = z.object({
      before: z.coerce.date().optional(),
      take: z.coerce.number().int().min(50).max(500).optional(),
    }).parse(request.query);
    return dependencies.inbox.getGroup(params.instanceId, params.groupId, {
      ...(paging.before ? { before: paging.before } : {}),
      ...(paging.take ? { take: paging.take } : {}),
    });
  });
  app.get("/v1/inbox/groups/:instanceId/:groupId/messages/:messageId/media", async (request, reply) => {
    if (!dependencies.inbox)
      return reply.code(503).send({ error: "INBOX_UNAVAILABLE" });
    const params = z.object({
      instanceId: idSchema,
      groupId: z.string().trim().min(5).max(160),
      messageId: idSchema,
    }).parse(request.params);
    const media = await dependencies.inbox.getGroupMedia(
      params.instanceId,
      params.groupId,
      params.messageId,
    );
    if (!media) return reply.code(404).send({ error: "MEDIA_NOT_FOUND" });
    return sendMedia(reply, media, request.headers.range);
  });
  app.post("/v1/inbox/groups/:instanceId/:groupId/read", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const params = z.object({ instanceId: idSchema, groupId: z.string().trim().min(5).max(160) }).parse(request.params);
    await dependencies.inbox.markGroupRead(params.instanceId, params.groupId);
    return { ok: true };
  });
  app.post("/v1/inbox/groups/:instanceId/:groupId/reply", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const params = z.object({ instanceId: idSchema, groupId: z.string().trim().min(5).max(160) }).parse(request.params);
    const body = z.object({
      text: z.string().trim().max(4_000),
      quotedMessageId: idSchema.optional(),
      media: z.object({
        dataBase64: z.string().min(16).max(36_000_000),
        mimeType: z.string().trim().min(3).max(120),
        fileName: z.string().trim().max(255).optional().nullable(),
        audioMode: z.enum(["AUDIO", "PTT"]).optional().nullable(),
        mediaKind: z.literal("STICKER").optional(),
      }).optional().nullable(),
    }).parse(request.body);
    return dependencies.inbox.sendGroupReply(
      params.instanceId,
      params.groupId,
      body.text,
      actorFromHeaders(request.headers),
      body.media ?? undefined,
      body.quotedMessageId,
    );
  });
  app.post("/v1/inbox/groups/:instanceId/:groupId/messages/:messageId/delete", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const params = z.object({ instanceId: idSchema, groupId: z.string().trim().min(5).max(160), messageId: idSchema }).parse(request.params);
    return dependencies.inbox.deleteGroupMessage(params.instanceId, params.groupId, params.messageId, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/groups/:instanceId/:groupId/messages/:messageId/reaction", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const params = z.object({ instanceId: idSchema, groupId: z.string().trim().min(5).max(160), messageId: idSchema }).parse(request.params);
    const body = z.object({ emoji: z.string().trim().max(16) }).parse(request.body ?? {});
    return dependencies.inbox.reactGroupMessage(params.instanceId, params.groupId, params.messageId, body.emoji, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/conversations/start", async (request, reply) => {
    if (!dependencies.inbox)
      return reply.code(503).send({ error: "INBOX_UNAVAILABLE" });
    return reply
      .code(201)
      .send(
        await dependencies.inbox.startConversation(
          (() => {
            const body = startConversationSchema.parse(request.body);
            return {
              instanceId: body.instanceId,
              text: body.text,
              ...(body.contactId ? { contactId: body.contactId } : {}),
              ...(body.jid ? { jid: body.jid } : {}),
              ...(body.phone ? { phone: body.phone } : {}),
              ...(body.media ? { media: body.media } : {}),
            };
          })(),
          actorFromHeaders(request.headers),
        ),
      );
  });
  app.get("/v1/inbox/conversations/:conversationId", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const { conversationId } = z
      .object({ conversationId: idSchema })
      .parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const paging = z.object({
      before: z.coerce.date().optional(),
      take: z.coerce.number().int().min(50).max(500).optional(),
    }).parse(request.query);
    return dependencies.inbox.getConversation(conversationId, instanceId, {
      ...(paging.before ? { before: paging.before } : {}),
      ...(paging.take ? { take: paging.take } : {}),
    });
  });
  app.post("/v1/inbox/conversations/:conversationId/read", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const { conversationId } = z
      .object({ conversationId: idSchema })
      .parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    await dependencies.inbox.markRead(
      conversationId,
      instanceId,
      actorFromHeaders(request.headers),
    );
    return { ok: true };
  });
  app.post("/v1/inbox/conversations/:conversationId/reply", async (request) => {
    if (!dependencies.inbox) return { error: "INBOX_UNAVAILABLE" };
    const { conversationId } = z
      .object({ conversationId: idSchema })
      .parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const body = z
      .object({
        text: z.string().trim().max(4_000),
        quotedMessageId: idSchema.optional(),
        media: z.object({
          dataBase64: z.string().min(16).max(36_000_000),
          mimeType: z.string().trim().min(3).max(120),
          fileName: z.string().trim().max(255).optional().nullable(),
          audioMode: z.enum(["AUDIO", "PTT"]).optional().nullable(),
          mediaKind: z.literal("STICKER").optional(),
        }).optional().nullable(),
      })
      .parse(request.body);
    return dependencies.inbox.sendReply(
      conversationId,
      instanceId,
      body.text,
      actorFromHeaders(request.headers),
      body.media ?? undefined,
      body.quotedMessageId,
    );
  });
  app.post("/v1/inbox/conversations/:conversationId/messages/:messageId/reaction", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const params = z.object({ conversationId: idSchema, messageId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const body = z.object({ emoji: z.enum(["", "👍", "❤️", "😂", "😮", "😢", "🙏"]) }).parse(request.body);
    return dependencies.inbox.react(params.conversationId, instanceId, params.messageId, body.emoji, actorFromHeaders(request.headers));
  });
  app.get("/v1/inbox/conversations/:conversationId/search", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const { q } = z.object({ q: z.string().max(100).default("") }).parse(request.query);
    return dependencies.inbox.searchConversation(conversationId, instanceId, q);
  });
  app.get("/v1/inbox/groups/:instanceId/:groupId/search", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const params = z.object({ instanceId: idSchema, groupId: z.string().min(5).max(128) }).parse(request.params);
    const { q } = z.object({ q: z.string().max(100).default("") }).parse(request.query);
    return dependencies.inbox.searchGroup(params.instanceId, params.groupId, q);
  });
  app.post("/v1/inbox/conversations/:conversationId/messages/:messageId/edit", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const params = z.object({ conversationId: idSchema, messageId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const body = z.object({ text: z.string().min(1).max(4096) }).parse(request.body);
    return dependencies.inbox.editMessage(params.conversationId, instanceId, params.messageId, body.text, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/groups/:instanceId/:groupId/messages/:messageId/edit", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const params = z.object({ instanceId: idSchema, groupId: z.string().min(5).max(128), messageId: idSchema }).parse(request.params);
    const body = z.object({ text: z.string().min(1).max(4096) }).parse(request.body);
    return dependencies.inbox.editGroupMessage(params.instanceId, params.groupId, params.messageId, body.text, actorFromHeaders(request.headers));
  });
  app.get("/v1/instances/:instanceId/phone-contacts/verify", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const query = z.object({
      collection: z.enum(["critical_block", "critical_unblock_low", "regular_high", "regular_low", "regular"]).optional(),
      action: z.string().max(60).optional(),
    }).parse(request.query);
    if (!dependencies.sessions.verifyPhoneContactState) throw new DomainError("Provedor sem agenda.", "PHONE_CONTACTS_UNAVAILABLE");
    return dependencies.sessions.verifyPhoneContactState(instanceId, query.collection, query.action);
  });
  app.post("/v1/instances/:instanceId/phone-contacts", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const body = z.object({ phone: z.string().min(10).max(20), name: z.string().trim().min(1).max(100) }).parse(request.body);
    if (!dependencies.sessions.writePhoneContact) throw new DomainError("Provedor sem agenda.", "PHONE_CONTACTS_UNAVAILABLE");
    return dependencies.sessions.writePhoneContact(instanceId, { pnJid: `${body.phone.replace(/\D/g, "")}@s.whatsapp.net`, name: body.name });
  });
  app.post("/v1/instances/:instanceId/phone-contacts/delete", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const body = z.object({ phone: z.string().min(8).max(32), dryRun: z.boolean().optional() }).parse(request.body);
    return dependencies.inbox.deleteContact(instanceId, { phone: body.phone, ...(body.dryRun ? { dryRun: true } : {}) }, actorFromHeaders(request.headers));
  });
  app.put("/v1/inbox/contact-name", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const body = z.object({ instanceId: idSchema, phone: z.string().min(8).max(32), name: z.string().max(200) }).parse(request.body);
    return dependencies.inbox.saveContactName(body.instanceId, { phone: body.phone, name: body.name }, actorFromHeaders(request.headers));
  });
  app.put("/v1/inbox/conversations/:conversationId/contact-name", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const body = z.object({ name: z.string().max(200) }).parse(request.body);
    return dependencies.inbox.renameConversationContact(conversationId, instanceId, body.name, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/conversations/:conversationId/delete", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    return dependencies.inbox.deleteConversation(conversationId, instanceId, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/conversations/:conversationId/messages/:messageId/delete", async (request) => {
    if (!dependencies.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE");
    const params = z.object({ conversationId: idSchema, messageId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    return dependencies.inbox.deleteMessage(params.conversationId, instanceId, params.messageId, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/forward", async (request, reply) => {
    if (!dependencies.inbox) return reply.code(503).send({ error: "INBOX_UNAVAILABLE" });
    const input = forwardMessageSchema.parse(request.body);
    const destinations = input.destinations.map((destination) => {
      if (destination.kind === "GROUP") return destination;
      if (destination.conversationId) return { kind: "PRIVATE" as const, conversationId: destination.conversationId };
      if (destination.contactId) return { kind: "PRIVATE" as const, contactId: destination.contactId };
      throw new DomainError("Destino privado inválido.", "INVALID_FORWARD_DESTINATION");
    });
    return dependencies.inbox.forwardMessage({
      ...(input.source ? { source: input.source } : {}),
      ...(input.sources ? { sources: input.sources } : {}),
      destinations,
    }, actorFromHeaders(request.headers));
  });
  app.post("/v1/inbox/pin", async (request, reply) => {
    if (!dependencies.inbox) return reply.code(503).send({ error: "INBOX_UNAVAILABLE" });
    return dependencies.inbox.setPin(inboxPinSchema.parse(request.body), actorFromHeaders(request.headers));
  });
  app.get("/v1/inbox/messages/:messageId/media", async (request, reply) => {
    if (!dependencies.inbox)
      return reply.code(503).send({ error: "INBOX_UNAVAILABLE" });
    const { messageId } = z.object({ messageId: idSchema }).parse(request.params);
    const { instanceId } = conversationScopeSchema.parse(request.query);
    const media = await dependencies.inbox.getMedia(messageId, instanceId);
    if (!media) return reply.code(404).send({ error: "MEDIA_NOT_FOUND" });
    return sendMedia(reply, media, request.headers.range);
  });
  app.post(
    "/v1/inbox/conversations/:conversationId/notes",
    async (request, reply) => {
      if (!dependencies.inbox)
        return reply.code(503).send({ error: "INBOX_UNAVAILABLE" });
      const { conversationId } = z
        .object({ conversationId: idSchema })
        .parse(request.params);
      const { instanceId } = conversationScopeSchema.parse(request.query);
      const body = z
        .object({ text: z.string().trim().min(1).max(10_000) })
        .parse(request.body);
      return reply
        .code(201)
        .send(
          await dependencies.inbox.addNote(
            conversationId,
            instanceId,
            body.text,
            actorFromHeaders(request.headers),
          ),
        );
    },
  );
  app.get("/v1/quick-replies", async (request) => {
    if (!dependencies.inbox) return { replies: [] };
    const query = z
      .object({ instanceId: idSchema.optional() })
      .parse(request.query);
    return {
      replies: await dependencies.inbox.listQuickReplies(query.instanceId),
    };
  });
  app.post("/v1/quick-replies", async (request, reply) => {
    if (!dependencies.inbox)
      return reply.code(503).send({ error: "QUICK_REPLIES_UNAVAILABLE" });
    const body = quickReplySchema.parse(request.body);
    return reply.code(201).send(
      await dependencies.inbox.createQuickReply(
        {
          name: body.name,
          text: body.text,
          ...(body.scope ? { scope: body.scope } : {}),
          ...(body.instanceId === undefined
            ? {}
            : { instanceId: body.instanceId }),
        },
        actorFromHeaders(request.headers),
      ),
    );
  });
  app.put("/v1/quick-replies/:replyId", async (request) => {
    if (!dependencies.inbox) return { error: "QUICK_REPLIES_UNAVAILABLE" };
    const { replyId } = z.object({ replyId: idSchema }).parse(request.params);
    const body = quickReplySchema.parse(request.body);
    return dependencies.inbox.updateQuickReply(
      replyId,
      {
        name: body.name,
        text: body.text,
        ...(body.active === undefined ? {} : { active: body.active }),
        ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }),
      },
      actorFromHeaders(request.headers),
    );
  });
  app.delete("/v1/quick-replies/:replyId", async (request, reply) => {
    if (!dependencies.inbox)
      return reply.code(503).send({ error: "QUICK_REPLIES_UNAVAILABLE" });
    const { replyId } = z.object({ replyId: idSchema }).parse(request.params);
    await dependencies.inbox.deleteQuickReply(
      replyId,
      actorFromHeaders(request.headers),
    );
    return reply.code(204).send();
  });

  app.get("/v1/instances/:instanceId/promotion-groups", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    if (!dependencies.sessions.isReady(instanceId)) return { groups: [] };
    return { groups: await dependencies.promotions.listGroups(instanceId) };
  });
  app.put(
    "/v1/instances/:instanceId/promotion-source",
    async (request, reply) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      await dependencies.promotions.setGroup(
        instanceId,
        sourceGroupSchema.parse(request.body).groupId,
        actorFromHeaders(request.headers),
      );
      return reply.code(204).send();
    },
  );
  app.get("/v1/instances/:instanceId/promotion-messages", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const query = z
      .object({ groupId: z.string().trim().min(5).max(128).optional() })
      .parse(request.query);
    return dependencies.promotions.listMessages(instanceId, query.groupId);
  });
  app.post("/v1/instances/:instanceId/campaigns", async (request, reply) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const body = campaignFromSourceSchema.parse(request.body);
    const result = await dependencies.promotions.createCampaign(
      instanceId,
      body.sourceMessageId,
      body.name,
      actorFromHeaders(request.headers),
      body.contactIds,
      body.selectionScope,
    );
    return reply.code(201).send(result);
  });
  app.post(
    "/v1/instances/:instanceId/campaigns/manual",
    async (request, reply) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      const body = manualCampaignSchema.parse(request.body);
      const result = await dependencies.promotions.createManualCampaign(
        instanceId,
        body.template,
        body.contactIds,
        body.name,
        actorFromHeaders(request.headers),
        body.media,
        body.selectionScope,
        body.extraMedia,
      );
      return reply.code(201).send(result);
    },
  );
  app.post("/v1/campaigns/:campaignId/start", async (request, reply) => {
    const { campaignId } = z
      .object({ campaignId: idSchema })
      .parse(request.params);
    const result = await dependencies.workflows.start(
      campaignId,
      actorFromHeaders(request.headers),
    );
    return reply.code(202).send({ accepted: true, campaignId, ...result });
  });
  app.post("/v1/campaigns/:campaignId/resume", async (request, reply) => {
    const { campaignId } = z
      .object({ campaignId: idSchema })
      .parse(request.params);
    await dependencies.workflows.resume(
      campaignId,
      actorFromHeaders(request.headers),
    );
    return reply.code(202).send({ accepted: true, campaignId });
  });

  app.get(
    "/v1/instances/:instanceId/group-publication-groups",
    async (request) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      if (!dependencies.sessions.isReady(instanceId)) return { groups: [] };
      return {
        groups: await dependencies.groupPublications!.listGroups(instanceId),
      };
    },
  );
  app.get("/v1/instances/:instanceId/default-groups", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    return {
      groups:
        await dependencies.groupPublications!.listDefaultGroups(instanceId),
    };
  });
  app.put("/v1/instances/:instanceId/default-groups", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    return {
      groups: await dependencies.groupPublications!.updateDefaultGroups(
        instanceId,
        defaultGroupsSchema.parse(request.body).groupIds,
        actorFromHeaders(request.headers),
      ),
    };
  });
  app.get("/v1/instances/:instanceId/monitored-groups", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    if (!dependencies.sessions.isReady(instanceId)) return { groups: [] };
    return {
      groups:
        await dependencies.groupPublications!.listMonitoredGroups(instanceId),
    };
  });
  app.put("/v1/instances/:instanceId/monitored-groups", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    return {
      groups: await dependencies.groupPublications!.updateMonitoredGroups(
        instanceId,
        defaultGroupsSchema.parse(request.body).groupIds,
        actorFromHeaders(request.headers),
      ),
    };
  });
  app.get("/v1/multi-region/accounts", async () => ({
    supportsExplicitGroupSelection: true,
    accounts: dependencies.multiRegion
      ? await dependencies.multiRegion.listAccounts()
      : [],
  }));
  app.post("/v1/multi-region/campaigns", async (request, reply) => {
    if (!dependencies.multiRegion)
      return reply.code(503).send({ error: "MULTI_REGION_UNAVAILABLE" });
    const result = await dependencies.multiRegion.createDraft(
      multiRegionSchema.parse(request.body),
      actorFromHeaders(request.headers),
    );
    return reply.code(201).send(result);
  });
  app.post(
    "/v1/multi-region/campaigns/:campaignId/publish",
    async (request, reply) => {
      if (!dependencies.multiRegion)
        return reply.code(503).send({ error: "MULTI_REGION_UNAVAILABLE" });
      const { campaignId } = z
        .object({ campaignId: idSchema })
        .parse(request.params);
      return reply.code(202).send({
        accepted: true,
        ...(await dependencies.multiRegion.publish(
          campaignId,
          actorFromHeaders(request.headers),
        )),
      });
    },
  );
  app.get("/v1/multi-region/campaigns/:campaignId", async (request) => {
    if (!dependencies.multiRegion) return { error: "MULTI_REGION_UNAVAILABLE" };
    const { campaignId } = z
      .object({ campaignId: idSchema })
      .parse(request.params);
    return dependencies.multiRegion.progress(campaignId);
  });
  app.post(
    "/v1/instances/:instanceId/group-publications",
    async (request, reply) => {
      const { instanceId } = z
        .object({ instanceId: idSchema })
        .parse(request.params);
      const publication = await dependencies.groupPublications!.createDraft(
        instanceId,
        groupPublicationSchema.parse(request.body),
        actorFromHeaders(request.headers),
      );
      return reply.code(201).send(publication);
    },
  );
  app.post(
    "/v1/group-publications/:publicationId/publish",
    async (request, reply) => {
      const { publicationId } = z
        .object({ publicationId: idSchema })
        .parse(request.params);
      const result = await dependencies.groupPublications!.publish(
        publicationId,
        actorFromHeaders(request.headers),
      );
      return reply.code(202).send({ accepted: true, ...result });
    },
  );
  app.get("/v1/instances/:instanceId/group-publications", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    return {
      publications: await dependencies.groupPublications!.history(instanceId),
    };
  });

  app.get("/v1/instances/:instanceId/logs", async (request) => {
    const { instanceId } = z
      .object({ instanceId: idSchema })
      .parse(request.params);
    const { limit } = logsQuerySchema.parse(request.query);
    const [audits, messages] = await Promise.all([
      dependencies.db.auditLog.findMany({
        where: { instanceId },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          id: true,
          level: true,
          event: true,
          createdAt: true,
          campaignId: true,
        },
      }),
      dependencies.db.messageLog.findMany({
        where: { instanceId },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          id: true,
          createdAt: true,
          campaignId: true,
          transportStatus: true,
          errorCode: true,
          errorDetail: true,
          recipient: {
            select: {
              campaign: { select: { accountIdentityJid: true } },
              contact: {
                select: {
                  phoneE164: true,
                  externalRef: true,
                },
              },
            },
          },
        },
      }),
    ]);
    const contactIdentities = dependencies.identities
      ? await dependencies.identities.resolveManyForInstances(messages.map((entry) => ({
          instanceId,
          identity: {
            jid: entry.recipient.contact.externalRef,
            phone: entry.recipient.contact.phoneE164,
            accountIdentityJid: entry.recipient.campaign.accountIdentityJid,
          },
        })))
      : messages.map((entry) => ({
          jid: entry.recipient.contact.externalRef,
          phone: entry.recipient.contact.phoneE164,
          formattedPhone: entry.recipient.contact.phoneE164,
          displayName: entry.recipient.contact.phoneE164,
          avatarUrl: null,
          initials: "•",
          source: "Importação",
          isResolved: Boolean(entry.recipient.contact.phoneE164),
        }));
    const entries = [
      ...audits.map((entry) => ({
        id: `audit:${entry.id}`,
        timestamp: entry.createdAt.toISOString(),
        kind: "AUDIT",
        operation: entry.event,
        result: entry.level,
        campaignId: entry.campaignId,
        contact: null,
        error: null,
      })),
      ...messages.map((entry, index) => ({
        id: `message:${entry.id}`,
        timestamp: entry.createdAt.toISOString(),
        kind: "MESSAGE",
        operation: "message.dispatch",
        result: entry.transportStatus,
        campaignId: entry.campaignId,
        contact: contactIdentities[index] ?? null,
        error: entry.errorCode
          ? `${entry.errorCode}${entry.errorDetail ? `: ${entry.errorDetail.slice(0, 180)}` : ""}`
          : null,
      })),
    ]
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .slice(0, limit);
    return { entries };
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      const field = issue?.path.length ? issue.path.join(".") : "request";
      const message = issue
        ? `Campo inválido: ${field}. ${issue.message}`
        : "Os dados enviados são inválidos.";
      request.log.warn(
        {
          method: request.method,
          url: request.url,
          validation: error.issues.map((item) => ({ path: item.path, code: item.code, message: item.message })),
        },
        "HTTP_VALIDATION_ERROR",
      );
      return reply
        .code(400)
        .send({ error: "VALIDATION_ERROR", message, details: error.flatten() });
    }
    if (error instanceof DomainError)
      return reply
        .code(error.retryable ? 503 : 409)
        .send({ error: error.code, message: error.message });
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2025"
    )
      return reply.code(404).send({ error: "NOT_FOUND" });
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002"
    )
      return reply.code(409).send({ error: "DUPLICATE_RECORD" });
    dependencies.logger.error(
      { error, method: request.method, url: request.url },
      "erro não tratado na API",
    );
    const isCampaignRequest = request.url.includes("/campaigns");
    return reply.code(500).send({
      error: "OPERATION_FAILED",
      message: isCampaignRequest
        ? "Não foi possível criar o envio. Consulte os detalhes."
        : "Não foi possível concluir a operação. Consulte os detalhes.",
    });
  });
  return app;
}
