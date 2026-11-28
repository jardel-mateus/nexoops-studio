import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Campaign, Instance, MessageLog, PrismaClient } from "@prisma/client";
import type { ClaimedRecipient } from "../../domain/types.js";
import { ContactIdentityService } from "../../application/contact-identity-service.js";
import { asStringRecord } from "./json.js";
import { loadExtraAttachments } from "../../application/message-attachments.js";
import type { GroupMedia } from "../baileys/session-manager.js";

type ClaimedRecipientRow = Omit<ClaimedRecipient, "metadata"> & {
  externalRef: string | null;
  metadata: Prisma.JsonValue | null;
};

export type PreparedMessage = Pick<MessageLog, "id" | "idempotencyKey" | "renderedText" | "transportStatus"> & {
  created: boolean;
};

export class RecipientRepository {
  public constructor(
    private readonly db: PrismaClient,
    private readonly processingTimeoutMs: number,
    private readonly identities: ContactIdentityService,
  ) {}

  /** 2nd, 3rd… attachments of a campaign (message-attachments.ts). */
  public extraAttachments(campaignId: string): Promise<GroupMedia[]> {
    return loadExtraAttachments(this.db, "CAMPAIGN", campaignId);
  }

  public async claimNextBatch(campaignId: string, instanceId: string, batchSize: number, accountIdentityJid: string | null): Promise<ClaimedRecipient[]> {
    const currentAccountJid = accountIdentityJid ?? "__NO_CURRENT_ACCOUNT__";
    const staleBefore = new Date(Date.now() - this.processingTimeoutMs);
    const rows = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE "CampaignRecipient" AS recipient
        SET status = 'SKIPPED'::"RecipientStatus",
            "lockedAt" = NULL,
            "failureCode" = 'CONSENT_REQUIRED',
            "failureDetail" = 'Destinatário bloqueado, excluído ou fora da conta atual.'
        FROM "Contact" AS contact
        WHERE recipient."contactId" = contact.id
          AND recipient."campaignId" = ${campaignId}::uuid
          AND recipient."instanceId" = ${instanceId}::uuid
          AND recipient.status IN ('PENDING'::"RecipientStatus", 'RETRYABLE'::"RecipientStatus")
          AND (contact."consentStatus" = 'OPTED_OUT'::"ConsentStatus"
            OR EXISTS (
              SELECT 1 FROM "Campaign" AS campaign
              JOIN "RecipientListMember" AS member ON member."listId" = campaign."recipientListId" AND member."contactId" = recipient."contactId"
              WHERE campaign.id = recipient."campaignId"
                AND member."campaignStatus" = 'EXCLUDED'::"CampaignContactStatus"
            )
            OR NOT EXISTS (
              SELECT 1 FROM "Campaign" AS campaign
              JOIN "RecipientListMember" AS member ON member."listId" = campaign."recipientListId" AND member."contactId" = recipient."contactId"
              JOIN "Instance" AS instance ON instance.id = recipient."instanceId"
              WHERE campaign.id = recipient."campaignId"
                AND member."sourceAccountJid" = ${currentAccountJid}
            ))
      `;
      await tx.$executeRaw`
        UPDATE "CampaignRecipient"
        SET status = 'RETRYABLE'::"RecipientStatus",
            "lockedAt" = NULL,
            "nextAttemptAt" = NOW()
        WHERE "campaignId" = ${campaignId}::uuid
          AND "instanceId" = ${instanceId}::uuid
          AND status = 'PROCESSING'::"RecipientStatus"
          AND "lockedAt" < ${staleBefore}
      `;

      return tx.$queryRaw<ClaimedRecipientRow[]>(Prisma.sql`
        WITH candidates AS (
          SELECT recipient.id
          FROM "CampaignRecipient" AS recipient
          JOIN "Contact" AS contact ON contact.id = recipient."contactId"
          WHERE recipient."campaignId" = ${campaignId}::uuid
            AND recipient."instanceId" = ${instanceId}::uuid
            AND recipient.status IN ('PENDING'::"RecipientStatus", 'RETRYABLE'::"RecipientStatus")
            AND (recipient."nextAttemptAt" IS NULL OR recipient."nextAttemptAt" <= NOW())
            AND contact."consentStatus" <> 'OPTED_OUT'::"ConsentStatus"
            AND EXISTS (
              SELECT 1 FROM "Campaign" AS campaign
              JOIN "RecipientListMember" AS member ON member."listId" = campaign."recipientListId" AND member."contactId" = recipient."contactId"
              WHERE campaign.id = recipient."campaignId"
                AND member."sourceAccountJid" = ${currentAccountJid}
                AND member."campaignStatus" <> 'EXCLUDED'::"CampaignContactStatus"
            )
          ORDER BY recipient.ordinal ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${batchSize}
        )
        UPDATE "CampaignRecipient" AS recipient
        SET status = 'PROCESSING'::"RecipientStatus",
            "lockedAt" = NOW(),
            attempts = recipient.attempts + 1
        FROM candidates, "Contact" AS contact
        WHERE recipient.id = candidates.id
          AND contact.id = recipient."contactId"
        RETURNING recipient.id,
                  recipient."campaignId",
                  recipient."instanceId",
                  recipient.ordinal,
                  recipient.attempts,
                  recipient."contactId",
                  contact."phoneE164",
                  contact."externalRef",
                  NULL::text AS "firstName",
                  contact.locale,
                  contact.metadata
      `);
    });

    const identities = await this.identities.resolveMany(instanceId, rows.map((row) => ({
      jid: row.externalRef,
      phone: row.phoneE164,
      accountIdentityJid: currentAccountJid === "__NO_CURRENT_ACCOUNT__" ? null : currentAccountJid,
    })));
    return rows.map((row, index) => {
      const identity = identities[index];
      const scopedName = identity && identity.displayName !== identity.formattedPhone
        ? identity.displayName
        : null;
      return { ...row, firstName: scopedName, metadata: asStringRecord(row.metadata) };
    });
  }

  public async prepareMessage(recipient: ClaimedRecipient, renderedText: string): Promise<PreparedMessage> {
    const idempotencyKey = createHash("sha256")
      .update(`${recipient.campaignId}:${recipient.id}`)
      .digest("hex");

    const existing = await this.db.messageLog.findUnique({
      where: { idempotencyKey },
      select: { id: true, idempotencyKey: true, renderedText: true, transportStatus: true },
    });
    if (existing) return { ...existing, created: false };

    try {
      const created = await this.db.messageLog.create({
        data: {
          campaignId: recipient.campaignId,
          recipientId: recipient.id,
          instanceId: recipient.instanceId,
          idempotencyKey,
          renderedText,
          transportStatus: "PREPARED",
        },
        select: { id: true, idempotencyKey: true, renderedText: true, transportStatus: true },
      });
      return { ...created, created: true };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
      const raced = await this.db.messageLog.findUniqueOrThrow({
        where: { idempotencyKey },
        select: { id: true, idempotencyKey: true, renderedText: true, transportStatus: true },
      });
      return { ...raced, created: false };
    }
  }

  public async markSent(recipient: ClaimedRecipient, message: PreparedMessage, providerMessageId: string, latencyMs: number): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await tx.messageLog.update({
        where: { id: message.id },
        data: {
          transportStatus: "SENT",
          providerMessageId,
          latencyMs,
          sentAt: new Date(),
          errorCode: null,
          errorDetail: null,
        },
      });
      await tx.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: "SENT", sentAt: new Date(), lockedAt: null, nextAttemptAt: null },
      });
      const currentCheckpoint = await tx.checkpoint.findUnique({
        where: { campaignId_instanceId: { campaignId: recipient.campaignId, instanceId: recipient.instanceId } },
      });
      if (!currentCheckpoint) {
        await tx.checkpoint.create({
          data: {
            campaignId: recipient.campaignId,
            instanceId: recipient.instanceId,
            lastProcessedOrdinal: recipient.ordinal,
            lastRecipientId: recipient.id,
            lastBatchAt: new Date(),
          },
        });
      } else if (recipient.ordinal > currentCheckpoint.lastProcessedOrdinal) {
        await tx.checkpoint.update({
          where: { id: currentCheckpoint.id },
          data: {
            lastProcessedOrdinal: recipient.ordinal,
            lastRecipientId: recipient.id,
            lastBatchAt: new Date(),
          },
        });
      }
    });
  }

  public async markUnknown(recipient: ClaimedRecipient, message: PreparedMessage, error: unknown): Promise<void> {
    const detail = error instanceof Error ? error.message : "Erro de transporte sem confirmação";
    await this.db.$transaction([
      this.db.messageLog.update({
        where: { id: message.id },
        data: { transportStatus: "UNKNOWN", errorCode: "TRANSPORT_AMBIGUOUS", errorDetail: detail },
      }),
      this.db.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: "UNKNOWN", lockedAt: null, failureCode: "TRANSPORT_AMBIGUOUS", failureDetail: detail },
      }),
    ]);
  }

  /** Marks a deterministic, pre-transport failure without releasing the rest of the batch. */
  public async markFailed(recipient: ClaimedRecipient, error: unknown): Promise<void> {
    const detail = error instanceof Error ? error.message : "Falha determinística no processamento do destinatário.";
    await this.db.campaignRecipient.update({
      where: { id: recipient.id },
      data: {
        status: "FAILED",
        lockedAt: null,
        nextAttemptAt: null,
        failureCode: "RECIPIENT_PROCESSING_FAILED",
        failureDetail: detail,
      },
    });
  }

  /** Records a deterministic recipient resolution miss without implying transport. */
  public async markSkipped(recipient: ClaimedRecipient, code: string, detail: string): Promise<void> {
    await this.db.$transaction([
      this.db.messageLog.updateMany({
        where: { recipientId: recipient.id, transportStatus: "PREPARED" },
        data: { transportStatus: "SKIPPED", errorCode: code, errorDetail: detail },
      }),
      this.db.campaignRecipient.update({
        where: { id: recipient.id },
        data: {
          status: "SKIPPED",
          lockedAt: null,
          nextAttemptAt: null,
          failureCode: code,
          failureDetail: detail,
        },
      }),
    ]);
  }

  public async reconcileAlreadySent(recipient: ClaimedRecipient, message: PreparedMessage): Promise<void> {
    await this.db.campaignRecipient.update({
      where: { id: recipient.id },
      data: { status: "SENT", sentAt: new Date(), lockedAt: null, nextAttemptAt: null },
    });
    await this.db.checkpoint.upsert({
      where: { campaignId_instanceId: { campaignId: recipient.campaignId, instanceId: recipient.instanceId } },
      create: {
        campaignId: recipient.campaignId,
        instanceId: recipient.instanceId,
        lastProcessedOrdinal: recipient.ordinal,
        lastRecipientId: recipient.id,
        lastBatchAt: new Date(),
      },
      update: { lastBatchAt: new Date() },
    });
    void message;
  }

  public async releaseForRetry(recipientIds: readonly string[], delayMs: number, reason: string): Promise<void> {
    if (recipientIds.length === 0) return;
    await this.db.campaignRecipient.updateMany({
      where: { id: { in: [...recipientIds] }, status: "PROCESSING" },
      data: {
        status: "RETRYABLE",
        lockedAt: null,
        nextAttemptAt: new Date(Date.now() + delayMs),
        failureCode: reason,
      },
    });
  }

  /** Releases a claimed batch when its campaign was paused before transport. */
  public async releaseForPause(recipientIds: readonly string[]): Promise<void> {
    if (recipientIds.length === 0) return;
    await this.db.campaignRecipient.updateMany({
      where: { id: { in: [...recipientIds] }, status: "PROCESSING" },
      data: { status: "PENDING", lockedAt: null, nextAttemptAt: null },
    });
  }

  /** Cancels only targets not yet handed to the transport provider. */
  public async cancelClaimed(recipientIds: readonly string[]): Promise<void> {
    if (recipientIds.length === 0) return;
    await this.db.campaignRecipient.updateMany({
      where: { id: { in: [...recipientIds] }, status: "PROCESSING" },
      data: {
        status: "CANCELLED",
        lockedAt: null,
        nextAttemptAt: null,
        failureCode: "CAMPAIGN_STOPPED",
        failureDetail: "Cancelado antes do transporte.",
      },
    });
  }

  public async campaignStatus(campaignId: string): Promise<string | null> {
    const campaign = await this.db.campaign.findUnique({
      where: { id: campaignId },
      select: { status: true },
    });
    return campaign?.status ?? null;
  }

  public async hasUnfinishedWork(campaignId: string, instanceId: string): Promise<boolean> {
    const count = await this.db.campaignRecipient.count({
      where: {
        campaignId,
        instanceId,
        status: { in: ["PENDING", "RETRYABLE", "PROCESSING"] },
      },
    });
    return count > 0;
  }

  public async campaignCounts(campaignId: string, instanceId: string): Promise<{ pending: number; processing: number; sent: number; failed: number; unknown: number; total: number }> {
    const grouped = await this.db.campaignRecipient.groupBy({
      by: ["status"],
      where: { campaignId, instanceId },
      _count: { _all: true },
    });
    const counts = { pending: 0, processing: 0, sent: 0, failed: 0, unknown: 0, total: 0 };
    for (const row of grouped) {
      const value = row._count._all;
      counts.total += value;
      if (row.status === "PENDING" || row.status === "RETRYABLE") counts.pending += value;
      else if (row.status === "PROCESSING") counts.processing += value;
      else if (row.status === "SENT") counts.sent += value;
      else if (row.status === "FAILED" || row.status === "SKIPPED") counts.failed += value;
      else if (row.status === "UNKNOWN") counts.unknown += value;
    }
    return counts;
  }

  public async beginRoundIfDue(campaignId: string): Promise<void> {
    await this.db.campaign.updateMany({
      where: { id: campaignId, nextRoundAt: { lte: new Date() } },
      data: { nextRoundAt: null, roundStartedAt: new Date(), roundFinishedAt: null },
    });
  }

  public async persistRoundProgress(campaignId: string, processedCount: number, hasUnfinishedWork: boolean): Promise<{ completed: boolean; delayMs: number }> {
    return this.db.$transaction(async (tx) => {
      const campaign = await tx.campaign.findUniqueOrThrow({
        where: { id: campaignId },
        select: { batchSize: true, roundCooldownMs: true, processedInRound: true },
      });
      const processedInRound = campaign.processedInRound + processedCount;
      if (!hasUnfinishedWork) {
        await tx.campaign.update({
          where: { id: campaignId },
          data: { processedInRound, roundFinishedAt: new Date(), nextRoundAt: null },
        });
        return { completed: false, delayMs: 0 };
      }
      const completed = campaign.roundCooldownMs > 0 && processedInRound >= campaign.batchSize;
      if (completed) {
        const nextRoundAt = new Date(Date.now() + campaign.roundCooldownMs);
        await tx.campaign.update({
          where: { id: campaignId },
          data: {
            roundNumber: { increment: 1 },
            processedInRound: 0,
            roundFinishedAt: new Date(),
            nextRoundAt,
          },
        });
        return { completed: true, delayMs: campaign.roundCooldownMs };
      }
      await tx.campaign.update({
        where: { id: campaignId },
        data: { processedInRound, roundStartedAt: new Date() },
      });
      return { completed: false, delayMs: 0 };
    });
  }

  public async completeCampaignIfTerminal(campaignId: string): Promise<boolean> {
    const unfinished = await this.db.campaignRecipient.count({
      where: { campaignId, status: { in: ["PENDING", "RETRYABLE", "PROCESSING"] } },
    });
    if (unfinished > 0) return false;

    const result = await this.db.campaign.updateMany({
      where: { id: campaignId, status: { in: ["RUNNING", "PAUSED"] } },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    return result.count === 1;
  }

  public async updateInstanceHealthAfterSuccess(instance: Pick<Instance, "id" | "latencyEwmaMs">, latencyMs: number): Promise<void> {
    const ewma = instance.latencyEwmaMs === null
      ? latencyMs
      : Math.round(instance.latencyEwmaMs * 0.8 + latencyMs * 0.2);
    await this.db.instance.update({
      where: { id: instance.id },
      data: { latencyEwmaMs: ewma, consecutiveFailures: 0, lastActivityAt: new Date() },
    });
  }

  public async getDispatchContext(campaignId: string, instanceId: string): Promise<{ campaign: Campaign; instance: Instance } | null> {
    const campaign = await this.db.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) return null;
    const instance = await this.db.instance.findUnique({ where: { id: instanceId } });
    return instance ? { campaign, instance } : null;
  }
}
