import { Worker } from "bullmq";
import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { MessageDispatchService } from "../application/message-dispatch-service.js";
import { GroupPublicationService } from "../application/group-publication-service.js";
import { MultiRegionCampaignService } from "../application/multi-region-campaign-service.js";
import type { WhatsAppProvider } from "../application/whatsapp-provider.js";
import { queueNameForInstance } from "../infrastructure/bullmq/message-queue.js";
import { createRedisConnection } from "../infrastructure/bullmq/connection.js";
import type { QueueJob } from "../domain/types.js";

class GlobalSemaphore {
  private available: number;
  private readonly waiters: Array<() => void> = [];

  public constructor(limit: number) {
    this.available = Math.max(1, Math.floor(limit));
  }

  public async acquire(): Promise<() => void> {
    if (this.available > 0) {
      this.available -= 1;
      return () => this.release();
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.available -= 1;
    return () => this.release();
  }

  private release(): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter();
      return;
    }
    this.available += 1;
  }
}

export class WorkerHost {
  private readonly workers = new Map<string, Worker<QueueJob>>();
  private refreshTimer: NodeJS.Timeout | undefined;
  private readonly globalSemaphore: GlobalSemaphore;

  public constructor(
    private readonly db: PrismaClient,
    private readonly redisUrl: string,
    private readonly sessions: WhatsAppProvider,
    private readonly dispatcher: MessageDispatchService,
    private readonly groupPublications: GroupPublicationService,
    private readonly multiRegion: MultiRegionCampaignService,
    private readonly logger: Logger,
    globalConcurrency = 4,
  ) {
    this.globalSemaphore = new GlobalSemaphore(globalConcurrency);
  }

  public async start(): Promise<void> {
    await this.refresh();
    this.refreshTimer = setInterval(() => {
      void this.refresh().catch((error: unknown) => {
        this.logger.error({ error }, "falha ao reconciliar workers de instância");
      });
    }, 10_000);
  }

  public async close(): Promise<void> {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    await Promise.all([...this.workers.values()].map((worker) => worker.close()));
    this.workers.clear();
  }

  public isRunning(): boolean {
    return this.refreshTimer !== undefined;
  }

  private async refresh(): Promise<void> {
    const candidates = await this.db.instance.findMany({
      where: {
        enabled: true,
        phoneNumber: { not: null },
        status: { in: ["READY", "CONNECTING", "DEGRADED"] },
      },
      select: { id: true },
    });
    const candidateIds = new Set(candidates.map((instance) => instance.id));

    for (const instanceId of candidateIds) {
      try {
        const owned = this.sessions.isReady(instanceId) || await this.sessions.ensureConnected(instanceId);
        if (owned && this.sessions.isReady(instanceId)) {
          if (!this.workers.has(instanceId)) this.createWorker(instanceId);
        }
      } catch (error) {
        this.logger.warn({ error, instanceId }, "instância ainda não pode iniciar worker");
      }
    }

    for (const [instanceId, worker] of this.workers) {
      const owned = this.sessions.hasLocalSession(instanceId);
      if (!candidateIds.has(instanceId) || !owned) {
        await worker.close();
        this.workers.delete(instanceId);
      }
    }
  }

  private createWorker(instanceId: string): void {
    const connection = createRedisConnection(this.redisUrl);
    const worker = new Worker<QueueJob>(
      queueNameForInstance(instanceId),
      async (job) => {
        const release = await this.globalSemaphore.acquire();
        try {
          if ("publicationId" in job.data) return this.groupPublications.process(job.data);
          if (job.data.kind === "multi-region") return this.multiRegion.process(job.data);
          if (job.data.kind === "multi-region-contact") return this.multiRegion.processContact(job.data);
          if (job.data.kind === "multi-region-round") return this.multiRegion.processRound(job.data);
          return this.dispatcher.process(job.data);
        } finally {
          release();
        }
      },
      { connection, concurrency: 1 },
    );
    worker.on("failed", (job, error) => {
      this.logger.error(
        { error, instanceId, jobId: job?.id, attemptsMade: job?.attemptsMade },
        "job de lote falhou",
      );
    });
    worker.on("error", (error) => {
      this.logger.error({ error, instanceId }, "erro no worker BullMQ");
    });
    this.workers.set(instanceId, worker);
  }
}
