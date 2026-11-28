import type { Logger } from "pino";
import { calculateAdaptiveDelay } from "../domain/adaptive-delay.js";
import { DomainError, LeaseUnavailableError, SessionUnavailableError } from "../domain/errors.js";
import { interpolateTemplate } from "../domain/template.js";
import type { ClaimedRecipient, DispatchJob } from "../domain/types.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { MessageQueue } from "../infrastructure/bullmq/message-queue.js";
import { TextRewriteUnavailableError } from "../infrastructure/local-ai/text-rewrite-provider.js";
import type { TextRewriteProvider } from "../infrastructure/local-ai/text-rewrite-provider.js";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import { RecipientRepository } from "../infrastructure/prisma/recipient-repository.js";
import type { GroupMedia } from "../infrastructure/baileys/session-manager.js";
import { PrivateMessageSender } from "./private-message-sender.js";

export class MessageDispatchService {
  public constructor(
    private readonly recipients: RecipientRepository,
    private readonly sessions: WhatsAppProvider,
    private readonly queues: MessageQueue,
    private readonly variations: TextRewriteProvider,
    private readonly audit: AuditLogger,
    private readonly logger: Logger,
    private readonly maxBatchDelayMs: number,
    private readonly privateSender = new PrivateMessageSender(sessions),
  ) {}

  public async process(job: DispatchJob): Promise<void> {
    const context = await this.recipients.getDispatchContext(job.campaignId, job.instanceId);
    if (!context || context.campaign.status !== "RUNNING") return;
    if (context.instance.status === "PAUSED" || context.instance.status === "STOPPED") return;
    if (context.instance.status !== "READY") throw new SessionUnavailableError(job.instanceId);

    if (context.campaign.nextRoundAt) {
      const remainingMs = context.campaign.nextRoundAt.getTime() - Date.now();
      if (remainingMs > 0) {
        await this.queues.enqueue(job, remainingMs);
        return;
      }
      if (typeof this.recipients.beginRoundIfDue === "function") {
        await this.recipients.beginRoundIfDue(job.campaignId);
      }
    }

    await this.sessions.assertOwner(job.instanceId);
    const live = this.sessions.liveAccountIdentity(job.instanceId);
    if (!live.connected || !live.jid) throw new SessionUnavailableError(job.instanceId);
    if (!context.campaign.accountIdentityJid || context.campaign.accountIdentityJid !== live.jid) {
      throw new DomainError("A campanha pertence a uma identidade WhatsApp diferente da sessão atual.", "CAMPAIGN_ACCOUNT_IDENTITY_CHANGED");
    }
    const batch = await this.recipients.claimNextBatch(job.campaignId, job.instanceId, context.campaign.batchSize, live.jid);
    if (batch.length === 0) {
      if (await this.recipients.completeCampaignIfTerminal(job.campaignId)) {
        await this.audit.record({ event: "campaign.completed", campaignId: job.campaignId });
      }
      return;
    }

    await this.audit.record({
      event: "batch.claimed",
      campaignId: job.campaignId,
      instanceId: job.instanceId,
      correlationId: job.requestedBy,
      payload: { batchNumber: job.batchNumber, count: batch.length, targetIds: batch.map((recipient) => recipient.id) },
    });

    for (let index = 0; index < batch.length; index += 1) {
      const recipient = batch[index];
      if (!recipient) continue;
      // A pause/stop may arrive after the batch was claimed.  Check again
      // before each provider call so no additional recipient is transported.
      const currentCampaignStatus = await this.recipients.campaignStatus(
        job.campaignId,
      );
      if (currentCampaignStatus !== "RUNNING") {
        const unstartedIds = batch.slice(index).map((item) => item.id);
        if (currentCampaignStatus === "PAUSED") {
          await this.recipients.releaseForPause(unstartedIds);
        } else {
          await this.recipients.cancelClaimed(unstartedIds);
        }
        await this.audit.record({
          event: "batch.controlled_before_transport",
          level: "WARN",
          campaignId: job.campaignId,
          instanceId: job.instanceId,
          correlationId: job.requestedBy,
          payload: {
            batchNumber: job.batchNumber,
            status: currentCampaignStatus,
            targetIds: unstartedIds,
          },
        });
        return;
      }
      await this.audit.record({
        event: "target.processing",
        campaignId: job.campaignId,
        instanceId: job.instanceId,
        correlationId: job.requestedBy,
        payload: { targetId: recipient.id, ordinal: recipient.ordinal, batchNumber: job.batchNumber },
      });
      try {
        await this.dispatchRecipient(
          recipient,
          context.campaign.template,
          context.campaign.enableTextVariation,
          context.instance.id,
          context.instance.latencyEwmaMs,
          context.campaign.mediaData && context.campaign.mediaMimeType ? { data: Buffer.from(context.campaign.mediaData), mimeType: context.campaign.mediaMimeType as GroupMedia["mimeType"], fileName: context.campaign.mediaFileName, audioMode: context.campaign.audioMode as GroupMedia["audioMode"] } : undefined,
        );
      } catch (error) {
        if (this.isPreTransportRetry(error)) {
          const retryable = batch.slice(index).map((item) => item.id);
          await this.recipients.releaseForRetry(retryable, context.campaign.minBatchDelayMs, error.code);
          await this.audit.record({
            event: "batch.retryable",
            level: "WARN",
            campaignId: job.campaignId,
            instanceId: job.instanceId,
            correlationId: job.requestedBy,
            payload: { batchNumber: job.batchNumber, retryableTargetIds: retryable, errorCode: error.code },
          });
          throw error;
        }

        this.logger.error(
          { error, campaignId: job.campaignId, instanceId: job.instanceId, recipientId: recipient.id },
          "falha não classificada no despacho; destinatário marcado para análise",
        );
        await this.recipients.markFailed(recipient, error);
        await this.audit.record({
          event: "target.failed",
          level: "ERROR",
          campaignId: job.campaignId,
          instanceId: job.instanceId,
          correlationId: job.requestedBy,
          payload: { targetId: recipient.id, ordinal: recipient.ordinal, errorCode: error instanceof DomainError ? error.code : "RECIPIENT_PROCESSING_FAILED" },
        });
      }
    }

    const remaining = await this.recipients.campaignCounts(job.campaignId, job.instanceId);
    await this.audit.record({
      event: "campaign.remaining",
      campaignId: job.campaignId,
      instanceId: job.instanceId,
      correlationId: job.requestedBy,
      payload: { batchNumber: job.batchNumber, ...remaining },
    });

    const campaignStillRunning = (await this.recipients.campaignStatus(job.campaignId)) === "RUNNING";
    const hasUnfinishedWork = await this.recipients.hasUnfinishedWork(job.campaignId, job.instanceId);
    if (campaignStillRunning && hasUnfinishedWork) {
      const round = typeof this.recipients.persistRoundProgress === "function"
        ? await this.recipients.persistRoundProgress(job.campaignId, batch.length, hasUnfinishedWork)
        : { completed: false, delayMs: 0 };
      const delayMs = round.completed
        ? round.delayMs
        : calculateAdaptiveDelay({
        minDelayMs: Math.max(context.campaign.minBatchDelayMs, context.instance.minBatchDelayMs),
        maxDelayMs: Math.min(context.campaign.maxBatchDelayMs, context.instance.maxBatchDelayMs),
        maxAllowedDelayMs: this.maxBatchDelayMs,
        latencyEwmaMs: context.instance.latencyEwmaMs,
        consecutiveFailures: context.instance.consecutiveFailures,
      });
      const nextJobId = await this.queues.enqueue(
        { ...job, batchNumber: job.batchNumber + 1 },
        delayMs,
      );
      await this.audit.record({
        event: "batch.scheduled",
        campaignId: job.campaignId,
        instanceId: job.instanceId,
        payload: { nextBatch: job.batchNumber + 1, delayMs, processed: batch.length, jobId: nextJobId },
      });
      return;
    }

    if (await this.recipients.completeCampaignIfTerminal(job.campaignId)) {
      await this.audit.record({ event: "campaign.completed", campaignId: job.campaignId });
    }
  }

  private async dispatchRecipient(
    recipient: ClaimedRecipient,
    template: string,
    enableTextVariation: boolean,
    instanceId: string,
    latencyEwmaMs: number | null,
    media: GroupMedia | undefined,
  ): Promise<void> {
    // A selected group promotion is dispatched faithfully. Dynamic variation remains opt-in for manual templates.
    let variation = template;
    if (enableTextVariation) {
      try {
        variation = await this.variations.rewrite(template, recipient.id.replaceAll("-", ""));
      } catch (error) {
        if (!(error instanceof TextRewriteUnavailableError)) throw error;
        this.logger.warn({ campaignId: recipient.campaignId, recipientId: recipient.id }, "IA local indisponível; envio interrompido para evitar texto sem variação");
        await this.audit.record({ event: "text_rewrite.unavailable", level: "ERROR", campaignId: recipient.campaignId, payload: { recipientId: recipient.id, errorCode: "AI_UNAVAILABLE" } });
        throw error;
      }
    }
    const templateContext = {
      phoneE164: recipient.phoneE164,
      metadata: recipient.metadata,
      ...(recipient.firstName ? { firstName: recipient.firstName } : {}),
      ...(recipient.locale ? { locale: recipient.locale } : {}),
    };
    const renderedText = interpolateTemplate(variation, templateContext);
    const message = await this.recipients.prepareMessage(recipient, renderedText);

    if (!message.created) {
      if (message.transportStatus === "SENT") {
        await this.recipients.reconcileAlreadySent(recipient, message);
        return;
      }
      if (message.transportStatus === "PREPARED") {
        await this.recipients.markUnknown(
          recipient,
          message,
          new Error("Uma tentativa anterior foi interrompida após preparar o transporte."),
        );
      } else if (message.transportStatus !== "UNKNOWN") {
        await this.recipients.markUnknown(
          recipient,
          message,
          new Error(`Estado de transporte inesperado: ${message.transportStatus}`),
        );
      }
      return;
    }

    try {
      const send = await this.privateSender.send({
        instanceId,
        campaignId: recipient.campaignId,
        targetId: recipient.id,
        contactId: recipient.contactId,
        phoneE164: recipient.phoneE164,
        text: renderedText,
        idempotencyKey: message.idempotencyKey,
        ...(media ? { media } : {}),
        onResolved: async (resolved) => {
          await this.audit.record({
            event: "message.provider_called",
            campaignId: recipient.campaignId,
            instanceId,
            payload: { recipientId: recipient.id, resolvedSendJid: resolved.sendJid, source: resolved.source },
          });
        },
      });
      const resolution = send.resolution;
      await this.audit.record({
        event: "recipient.resolved",
        campaignId: recipient.campaignId,
        instanceId,
        payload: {
          recipientId: recipient.id,
          contactId: recipient.contactId,
          resolved: resolution.resolved,
          source: resolution.source,
          canonicalJid: resolution.canonicalJid,
          pnJid: resolution.pnJid,
          lid: resolution.lid,
          reason: resolution.reason,
        },
      });
      if (!resolution.resolved || !resolution.sendJid) {
        const code = resolution.reason ?? "RECIPIENT_NOT_RESOLVED";
        const detail = "Destinatário não pôde ser resolvido na sessão WhatsApp; nenhuma mensagem foi enviada.";
        await this.recipients.markSkipped(recipient, code, detail);
        await this.audit.record({
          event: "target.skipped",
          level: "WARN",
          campaignId: recipient.campaignId,
          instanceId,
          payload: { recipientId: recipient.id, contactId: recipient.contactId, errorCode: code, detail },
        });
        return;
      }
      const result = send.result;
      if (!result) throw new DomainError("O provedor não retornou um resultado de transporte.", "PROVIDER_RESULT_MISSING");
      await this.audit.record({
        event: "message.provider_returned",
        campaignId: recipient.campaignId,
        instanceId,
        payload: { recipientId: recipient.id, providerMessageId: result.messageId, resolvedSendJid: resolution.sendJid },
      });
      await this.recipients.markSent(recipient, message, result.messageId, result.latencyMs);
      await this.recipients.updateInstanceHealthAfterSuccess({ id: instanceId, latencyEwmaMs }, result.latencyMs);
      await this.audit.record({
        event: "message.sent",
        campaignId: recipient.campaignId,
        instanceId,
        payload: { recipientId: recipient.id, ordinal: recipient.ordinal, latencyMs: result.latencyMs },
      });
      // Extra attachments go out only after the main message is recorded as
      // sent; a failure here never turns it into "unknown".
      const extras = media && typeof this.recipients.extraAttachments === "function" ? await this.recipients.extraAttachments(recipient.campaignId).catch(() => []) : [];
      if (extras.length) {
        const failed = await this.privateSender.sendExtraMedia(instanceId, resolution.sendJid, message.idempotencyKey, extras);
        await this.audit.record({ event: "message.extra_attachments", campaignId: recipient.campaignId, instanceId, payload: { recipientId: recipient.id, sent: extras.length - failed, failed } });
      }
    } catch (error) {
      if (this.isPreTransportRetry(error)) throw error;
      await this.recipients.markUnknown(recipient, message, error);
      await this.audit.record({
        event: "message.transport_unknown",
        level: "WARN",
        campaignId: recipient.campaignId,
        instanceId,
        payload: { recipientId: recipient.id, ordinal: recipient.ordinal },
      });
    }
  }

  private isPreTransportRetry(error: unknown): error is DomainError {
    return (
      error instanceof LeaseUnavailableError ||
      error instanceof SessionUnavailableError
    );
  }
}
