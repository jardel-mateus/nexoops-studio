import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import { MessageQueue } from "../infrastructure/bullmq/message-queue.js";
import { CampaignDistributionService } from "./campaign-distribution-service.js";
import { DomainError } from "../domain/errors.js";

export class CampaignWorkflowService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly distribution: CampaignDistributionService,
    private readonly queue: MessageQueue,
    private readonly audit: AuditLogger,
    private readonly logger: Logger,
  ) {}

  public async start(campaignId: string, requestedBy: string): Promise<{ instanceIds: readonly string[] }> {
    const instanceIds = await this.distribution.distribute(campaignId);
    const roundStartedAt = new Date();
    await this.db.campaign.update({
      where: { id: campaignId },
      data: {
        roundNumber: 1,
        processedInRound: 0,
        roundStartedAt,
        roundFinishedAt: null,
        nextRoundAt: null,
      },
    });
    try {
      await Promise.all(
        instanceIds.map(async (instanceId) => {
          const jobId = await this.queue.enqueue({ campaignId, instanceId, batchNumber: 0, requestedBy });
          await this.audit.record({
            event: "campaign.job_queued",
            campaignId,
            instanceId,
            correlationId: requestedBy,
            payload: { jobId, batchNumber: 0 },
          });
        }),
      );
    } catch (error) {
      this.logger.error({ error, campaignId }, "não foi possível publicar todas as filas iniciais");
      await this.audit.record({
        event: "campaign.queue_publish_failed",
        level: "ERROR",
        campaignId,
        payload: { message: error instanceof Error ? error.message : "erro desconhecido" },
      });
      throw error;
    }

    await this.audit.record({
      event: "campaign.started",
      campaignId,
      correlationId: requestedBy,
      payload: { instanceIds },
    });
    return { instanceIds };
  }

  public async resume(campaignId: string, requestedBy: string): Promise<void> {
    const campaign = await this.db.campaign.findUnique({
      where: { id: campaignId },
      select: { id: true, status: true, targetInstanceId: true, accountIdentityJid: true },
    });
    if (!campaign) throw new DomainError("Campanha não encontrada.", "CAMPAIGN_NOT_FOUND");
    if (campaign.status !== "PAUSED")
      throw new DomainError("Somente campanhas pausadas podem ser retomadas.", "CAMPAIGN_NOT_PAUSED");
    if (!campaign.targetInstanceId || !campaign.accountIdentityJid) {
      throw new DomainError("Esta campanha não possui uma identidade WhatsApp operacional.", "CAMPAIGN_ACCOUNT_IDENTITY_MISSING");
    }
    const live = this.distribution.liveAccountIdentity(campaign.targetInstanceId);
    if (!live.connected || live.jid !== campaign.accountIdentityJid) {
      throw new DomainError("A identidade WhatsApp da campanha não está mais ativa neste slot.", "CAMPAIGN_ACCOUNT_IDENTITY_CHANGED");
    }
    await this.db.campaign.update({
      where: { id: campaignId },
      data: { status: "RUNNING", completedAt: null },
    });
    await this.enqueueOpenRecipients(campaign.id, requestedBy, true);
    await this.audit.record({ event: "campaign.resumed", campaignId, correlationId: requestedBy });
  }

  public async pause(campaignId: string, requestedBy: string): Promise<void> {
    const changed = await this.db.campaign.updateMany({
      where: { id: campaignId, status: "RUNNING" },
      data: { status: "PAUSED" },
    });
    if (changed.count !== 1)
      throw new DomainError("Somente campanhas em execução podem ser pausadas.", "CAMPAIGN_NOT_RUNNING");
    await this.audit.record({ event: "campaign.paused", campaignId, correlationId: requestedBy });
  }

  public async stop(campaignId: string, requestedBy: string): Promise<void> {
    const changed = await this.db.$transaction(async (tx) => {
      const campaign = await tx.campaign.updateMany({
        where: { id: campaignId, status: { in: ["RUNNING", "PAUSED"] } },
        data: { status: "STOPPED", completedAt: new Date() },
      });
      if (campaign.count !== 1) return 0;
      await tx.campaignRecipient.updateMany({
        where: { campaignId, status: { in: ["PENDING", "RETRYABLE"] } },
        data: {
          status: "CANCELLED",
          nextAttemptAt: null,
          lockedAt: null,
          failureCode: "CAMPAIGN_STOPPED",
          failureDetail: "Cancelado antes do transporte.",
        },
      });
      return 1;
    });
    if (changed !== 1)
      throw new DomainError("Somente campanhas em execução ou pausadas podem ser canceladas.", "CAMPAIGN_NOT_ACTIVE");
    await this.audit.record({ event: "campaign.stopped", campaignId, correlationId: requestedBy });
  }

  public async retryFailed(campaignId: string, requestedBy: string): Promise<void> {
    const campaign = await this.db.campaign.findUnique({
      where: { id: campaignId },
      select: { id: true },
    });
    if (!campaign) throw new DomainError("Campanha não encontrada.", "CAMPAIGN_NOT_FOUND");
    const retried = await this.db.campaignRecipient.updateMany({
      where: { campaignId, status: "FAILED" },
      data: { status: "PENDING", nextAttemptAt: null, failureCode: null, failureDetail: null },
    });
    if (retried.count === 0)
      throw new DomainError("Esta campanha não possui falhas determinísticas para repetir.", "CAMPAIGN_NO_FAILED_TARGETS");
    await this.db.campaign.update({
      where: { id: campaignId },
      data: { status: "RUNNING", completedAt: null },
    });
    await this.enqueueOpenRecipients(campaignId, requestedBy, true);
    await this.audit.record({
      event: "campaign.failed_targets_retried",
      campaignId,
      correlationId: requestedBy,
      payload: { targets: retried.count },
    });
  }

  private async enqueueOpenRecipients(
    campaignId: string,
    requestedBy: string,
    resumed = false,
  ): Promise<void> {
    const recipients = await this.db.campaignRecipient.findMany({
      where: { campaignId, status: { in: ["PENDING", "RETRYABLE", "PROCESSING"] } },
      distinct: ["instanceId"],
      select: { instanceId: true },
    });
    await Promise.all(
      recipients.map(async ({ instanceId }) => {
        const jobId = await this.queue.enqueue({ campaignId, instanceId, batchNumber: 0, requestedBy });
        await this.audit.record({
          event: "campaign.job_queued",
          campaignId,
          instanceId,
          correlationId: requestedBy,
          payload: { jobId, batchNumber: 0, resumed },
        });
      }),
    );
  }

  /** Rehydrates queue heads after Redis or process recovery without redistributing existing contacts. */
  public async recover(): Promise<void> {
    const campaigns = await this.db.campaign.findMany({
      where: { status: "RUNNING" },
      select: { id: true, targetInstanceId: true, accountIdentityJid: true },
    });

    for (const campaign of campaigns) {
      try {
        if (!campaign.targetInstanceId || !campaign.accountIdentityJid) {
          await this.db.campaign.updateMany({
            where: { id: campaign.id, status: "RUNNING" },
            data: { status: "PAUSED" },
          });
          await this.audit.record({
            event: "campaign.recovery_skipped_missing_account_identity",
            level: "WARN",
            campaignId: campaign.id,
          });
          continue;
        }
        const live = this.distribution.liveAccountIdentity(campaign.targetInstanceId);
        if (!live.connected || live.jid !== campaign.accountIdentityJid) {
          await this.db.campaign.updateMany({
            where: { id: campaign.id, status: "RUNNING" },
            data: { status: "PAUSED" },
          });
          await this.audit.record({
            event: "campaign.recovery_skipped_account_identity_changed",
            level: "WARN",
            campaignId: campaign.id,
            instanceId: campaign.targetInstanceId,
            payload: { campaignAccountIdentityJid: campaign.accountIdentityJid, liveAccountIdentityJid: live.jid },
          });
          continue;
        }
        const assigned = await this.db.campaignRecipient.findMany({
          where: { campaignId: campaign.id },
          distinct: ["instanceId"],
          select: { instanceId: true },
        });
        if (assigned.length === 0) {
          await this.db.campaign.updateMany({
            where: { id: campaign.id, status: "RUNNING" },
            data: { status: "DRAFT", startedAt: null },
          });
          await this.start(campaign.id, "startup-recovery");
          continue;
        }
        await Promise.all(
          assigned.map(async ({ instanceId }) => {
            const jobId = await this.queue.enqueue({
              campaignId: campaign.id,
              instanceId,
              batchNumber: 0,
              requestedBy: "startup-recovery",
            });
            await this.audit.record({
              event: "campaign.job_queued",
              campaignId: campaign.id,
              instanceId,
              correlationId: "startup-recovery",
              payload: { jobId, batchNumber: 0, recovery: true },
            });
          }),
        );
        await this.audit.record({ event: "campaign.queue_rehydrated", campaignId: campaign.id });
      } catch (error) {
        this.logger.error({ error, campaignId: campaign.id }, "falha ao recuperar campanha no startup");
        await this.audit.record({
          event: "campaign.recovery_failed",
          level: "ERROR",
          campaignId: campaign.id,
          payload: { message: error instanceof Error ? error.message : "erro desconhecido" },
        });
      }
    }
  }
}
