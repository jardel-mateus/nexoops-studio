import type { LogLevel, Prisma, PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import { toPrismaJson } from "./json.js";

export type AuditEvent = {
  event: string;
  level?: LogLevel;
  instanceId?: string;
  campaignId?: string;
  multiRegionCampaignId?: string;
  groupPublicationId?: string;
  correlationId?: string;
  payload?: unknown;
};

export class AuditLogger {
  public constructor(
    private readonly db: PrismaClient,
    private readonly logger: Logger,
  ) {}

  public async record(event: AuditEvent): Promise<void> {
    const data: Prisma.AuditLogCreateInput = {
      event: event.event,
      level: event.level ?? "INFO",
      ...(event.instanceId ? { instance: { connect: { id: event.instanceId } } } : {}),
      ...(event.campaignId ? { campaign: { connect: { id: event.campaignId } } } : {}),
      ...(event.multiRegionCampaignId ? { multiRegionCampaign: { connect: { id: event.multiRegionCampaignId } } } : {}),
      ...(event.groupPublicationId ? { groupPublication: { connect: { id: event.groupPublicationId } } } : {}),
      ...(event.correlationId ? { correlationId: event.correlationId } : {}),
      ...(event.payload === undefined ? {} : { payload: toPrismaJson(event.payload) }),
    };

    try {
      await this.db.auditLog.create({
        data,
      });
    } catch (error) {
      this.logger.error({ error, auditEvent: event.event }, "falha ao persistir log de auditoria");
    }
  }
}
