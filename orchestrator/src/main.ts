import pino from "pino";
import { CampaignDistributionService } from "./application/campaign-distribution-service.js";
import { CampaignWorkflowService } from "./application/campaign-workflow-service.js";
import { ContactService } from "./application/contact-service.js";
import { ContactIdentityService } from "./application/contact-identity-service.js";
import { DashboardQueryService } from "./application/dashboard-query-service.js";
import { GroupPublicationService } from "./application/group-publication-service.js";
import { InboxService } from "./application/inbox-service.js";
import { installPhoneBookMirror } from "./application/phone-book-mirror.js";
import { InstanceControlService } from "./application/instance-control-service.js";
import { MessageDispatchService } from "./application/message-dispatch-service.js";
import { MultiRegionCampaignService } from "./application/multi-region-campaign-service.js";
import { PrivateMessageSender } from "./application/private-message-sender.js";
import { NotificationService } from "./application/notification-service.js";
import { UnreadReconciliationService } from "./application/unread-reconciliation-service.js";
import { InboxEventHub } from "./application/inbox-event-hub.js";
import { PromotionSourceService } from "./application/promotion-source-service.js";
import { QueueQueryService } from "./application/queue-query-service.js";
import { WhatsAppDirectoryService } from "./application/whatsapp-directory-service.js";
import { StudioSettingsService } from "./application/studio-settings-service.js";
import { CrmService } from "./application/crm-service.js";
import { SalesService } from "./application/sales-service.js";
import { StudioAiService } from "./application/studio-ai-service.js";
import { StudioAutomationService } from "./application/studio-automation-service.js";
import { ProductivityService } from "./application/productivity-service.js";
import { CatalogImportService } from "./application/catalog-import-service.js";
import { readEnvironment } from "./config/environment.js";
import { SessionManager } from "./infrastructure/baileys/session-manager.js";
import { createRedisConnection } from "./infrastructure/bullmq/connection.js";
import { MessageQueue } from "./infrastructure/bullmq/message-queue.js";
import { EmbeddedTextRewriteProvider } from "./infrastructure/local-ai/text-rewrite-provider.js";
import { AuditLogger } from "./infrastructure/prisma/audit-log.js";
import { AuthCrypto } from "./infrastructure/prisma/auth-crypto.js";
import { PrismaAuthStateRepository } from "./infrastructure/prisma/auth-state-repository.js";
import { prisma } from "./infrastructure/prisma/client.js";
import { InstanceLeaseRepository } from "./infrastructure/prisma/instance-lease.js";
import { RecipientRepository } from "./infrastructure/prisma/recipient-repository.js";
import { buildHttpApi } from "./presentation/http-api.js";
import { WorkerHost } from "./worker/worker-host.js";
import { existsSync, renameSync, statSync } from "node:fs";

const environment = readEnvironment();
// The log only grows; a huge file slows a mechanical disk for nothing.
if (process.env.LOG_FILE && existsSync(process.env.LOG_FILE) && statSync(process.env.LOG_FILE).size > 100 * 1024 * 1024) {
  renameSync(process.env.LOG_FILE, `${process.env.LOG_FILE}.old`);
}
const logger =
  process.env.NODE_ENV === "development"
    ? pino({
        level: environment.LOG_LEVEL,
        transport: { target: "pino-pretty" },
      })
    : process.env.LOG_FILE
      ? pino(
          { level: environment.LOG_LEVEL },
          pino.multistream([
            { stream: pino.destination(1) },
            { stream: pino.destination(process.env.LOG_FILE) },
          ]),
        )
      : pino({ level: environment.LOG_LEVEL });
const redis = createRedisConnection(environment.REDIS_URL);
const queues = new MessageQueue(redis);
const audit = new AuditLogger(prisma, logger);
const identities = new ContactIdentityService(prisma);
const authCrypto = new AuthCrypto(environment.AUTH_ENCRYPTION_KEY);
const sessions = new SessionManager(
  prisma,
  new PrismaAuthStateRepository(prisma, authCrypto),
  new InstanceLeaseRepository(prisma),
  audit,
  logger,
  environment.WORKER_ID,
  environment.INSTANCE_LEASE_TTL_MS,
  environment.INSTANCE_LEASE_RENEW_MS,
  identities,
  authCrypto,
);
const unreadReconciliation = new UnreadReconciliationService(
  prisma,
  sessions,
  audit,
  logger,
);
sessions.setUnreadReconciliationHandler((instanceId, reason) =>
  unreadReconciliation.reconcile(instanceId, reason).then(() => undefined),
);
const inboxEvents = new InboxEventHub();
sessions.setInboxEventHandler((event) => inboxEvents.publish(event));
const recipients = new RecipientRepository(
  prisma,
  environment.PROCESSING_TIMEOUT_MS,
  identities,
);
const variations = new EmbeddedTextRewriteProvider(
  environment.LOCAL_AI_MODEL_ID,
  environment.LOCAL_AI_MODEL_DIR,
  environment.LOCAL_AI_DTYPE,
  environment.LOCAL_AI_MODEL_SHA256,
  logger,
);
void variations.initialize();
const privateSender = new PrivateMessageSender(sessions);
const dispatcher = new MessageDispatchService(
  recipients,
  sessions,
  queues,
  variations,
  audit,
  logger,
  environment.MAX_BATCH_DELAY_MS,
  privateSender,
);
const workflows = new CampaignWorkflowService(
  prisma,
  new CampaignDistributionService(prisma, sessions),
  queues,
  audit,
  logger,
);
const groupPublications = new GroupPublicationService(
  prisma,
  sessions,
  queues,
  audit,
);
const directory = new WhatsAppDirectoryService(prisma, sessions, identities, logger);
const contacts = new ContactService(prisma, audit, identities, sessions, directory);
const multiRegion = new MultiRegionCampaignService(
  prisma,
  sessions,
  queues,
  audit,
  environment.GROUP_SEND_INTERVAL_MS,
  environment.PRIVATE_SEND_INTERVAL_MS,
  privateSender,
  undefined,
  contacts,
);
const inbox = new InboxService(prisma, sessions, audit, privateSender, identities);
const notifications = new NotificationService(prisma, audit, sessions, identities);
// ---- Nexo Studio optional modules (each one can be switched off in the UI) ----
const studioSettings = new StudioSettingsService(prisma);
const crm = new CrmService(prisma);
const sales = new SalesService(prisma);
const studioAi = new StudioAiService(prisma, studioSettings, sales);
const catalogImport = new CatalogImportService(prisma);
const automation = new StudioAutomationService(
  prisma,
  inboxEvents,
  studioSettings,
  crm,
  sales,
  studioAi,
  (conversationId, instanceId, text, actor) => inbox.sendReply(conversationId, instanceId, text, actor),
  logger,
);
installPhoneBookMirror(sessions, logger);
const workerHost = new WorkerHost(
  prisma,
  environment.REDIS_URL,
  sessions,
  dispatcher,
  groupPublications,
  multiRegion,
  logger,
  environment.GLOBAL_CONCURRENCY,
);
let bootstrapped = false;
const api = buildHttpApi({
  db: prisma,
  dashboard: new DashboardQueryService(prisma, sessions),
  controls: new InstanceControlService(prisma, queues, sessions, audit),
  contacts,
  identities,
  inbox,
  inboxEvents,
  directory,
  notifications,
  unreadReconciliation,
  queue: new QueueQueryService(prisma, sessions, identities),
  promotions: new PromotionSourceService(prisma, sessions, audit, contacts),
  groupPublications,
  multiRegion,
  sessions,
  workflows,
  variations,
  studio: {
    settings: studioSettings,
    crm,
    sales,
    ai: studioAi,
    productivity: new ProductivityService(prisma),
    inbox,
    automation,
    catalogImport,
  },
  ready: async () => {
    if (!bootstrapped || !workerHost.isRunning())
      throw new Error("orquestrador ainda está inicializando");
    await prisma.$queryRaw`SELECT 1`;
    await redis.ping();
    await queues.assertReady();
  },
  logger,
  controlApiToken: environment.CONTROL_API_TOKEN,
});

async function bootstrap(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
  await redis.ping();
  await queues.assertReady();
  await workflows.recover();
  await groupPublications.recover();
  await multiRegion.recover();
  await workerHost.start();
  automation.start();
  studioAi.startAutoDownload();
  catalogImport.startAutoSync((error, sourceId) => logger.warn({ err: error, sourceId }, "atualização automática do catálogo falhou"));
  bootstrapped = true;
  await api.listen({ host: environment.API_HOST, port: environment.API_PORT });
  logger.info(
    { workerId: environment.WORKER_ID, port: environment.API_PORT },
    "orquestrador iniciado",
  );
  void prewarmContactCatalogs();
}

/**
 * Builds each connected chip's contact catalog once, slowly (one chip at a
 * time with a pause), so switching chips in the Central opens fast from the
 * first time. Chips still connecting are retried on a later pass.
 */
async function prewarmContactCatalogs(): Promise<void> {
  const warmed = new Set<string>();
  for (let pass = 0; pass < 6; pass += 1) {
    await new Promise((resolve) => setTimeout(resolve, pass === 0 ? 20_000 : 60_000));
    const instances = await prisma.instance.findMany({ where: { enabled: true }, select: { id: true } }).catch(() => []);
    for (const { id } of instances) {
      if (warmed.has(id) || !sessions.isReady(id)) continue;
      try {
        await directory.getContacts(id, { take: 1 });
        warmed.add(id);
      } catch (error) {
        logger.warn({ error, instanceId: id }, "pré-carregamento do catálogo de contatos falhou");
      }
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
  }
}

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "encerrando orquestrador");
  automation.stop();
  studioAi.stopAutoDownload();
  catalogImport.stopAutoSync();
  await api.close();
  await workerHost.close();
  await sessions.close();
  await queues.close();
  await redis.quit();
  await prisma.$disconnect();
}

process.once(
  "SIGINT",
  () => void shutdown("SIGINT").finally(() => process.exit(0)),
);
process.once(
  "SIGTERM",
  () => void shutdown("SIGTERM").finally(() => process.exit(0)),
);

void bootstrap().catch(async (error: unknown) => {
  logger.fatal({ err: error }, "falha fatal de inicialização");
  await shutdown("BOOTSTRAP_FAILURE");
  process.exit(1);
});
