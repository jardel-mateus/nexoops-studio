import type { PrismaClient } from "@prisma/client";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { MessageQueue } from "../infrastructure/bullmq/message-queue.js";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import type { InstanceControlAction } from "../domain/types.js";

export class InstanceControlService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly queues: MessageQueue,
    private readonly sessions: WhatsAppProvider,
    private readonly audit: AuditLogger,
  ) {}

  public async execute(instanceId: string, action: InstanceControlAction, requestedBy: string): Promise<void> {
    const instance = await this.db.instance.findUniqueOrThrow({
      where: { id: instanceId },
      select: { id: true, enabled: true, phoneNumber: true },
    });

    if (action === "pause") {
      await this.queues.pause(instanceId);
      await this.db.$transaction([
        this.db.instance.update({ where: { id: instanceId }, data: { status: "PAUSED", lastActivityAt: new Date() } }),
        this.db.campaign.updateMany({ where: { targetInstanceId: instanceId, status: "RUNNING" }, data: { status: "PAUSED" } }),
      ]);
    } else if (action === "resume") {
      if (!instance.enabled || !instance.phoneNumber) {
        throw new Error("A posição precisa estar habilitada e possuir um número configurado antes de ativar a sessão.");
      }
      await this.db.instance.update({
        where: { id: instanceId },
        data: { status: "CONNECTING", lastActivityAt: new Date() },
      });
      await this.sessions.ensureConnected(instanceId);
      if (this.sessions.isReady(instanceId)) {
        await this.db.instance.update({
          where: { id: instanceId },
          data: { status: "READY", lastActivityAt: new Date() },
        });
      }
      await this.queues.resume(instanceId);
      await this.db.campaign.updateMany({ where: { targetInstanceId: instanceId, status: "PAUSED" }, data: { status: "RUNNING" } });
    } else {
      await this.queues.pause(instanceId);
      await this.sessions.stop(instanceId);
      await this.db.$transaction([
        this.db.instance.update({ where: { id: instanceId }, data: { status: "STOPPED", lastActivityAt: new Date() } }),
        this.db.campaign.updateMany({
          where: { targetInstanceId: instanceId, status: { in: ["RUNNING", "PAUSED"] } },
          data: { status: "STOPPED", completedAt: new Date() },
        }),
      ]);
    }

    await this.audit.record({
      event: `instance.${action}`,
      instanceId,
      correlationId: requestedBy,
    });
  }
}
