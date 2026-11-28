import type { GroupPublicationStatus, PrismaClient } from "@prisma/client";
import { DomainError, SessionUnavailableError } from "../domain/errors.js";
import {
  invalidGroupTemplateTokens,
  renderGroupTemplate,
} from "../domain/template.js";
import type { GroupPublicationJob } from "../domain/types.js";
import type {
  GroupMedia,
  GroupSummary,
} from "../infrastructure/baileys/session-manager.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { MessageQueue } from "../infrastructure/bullmq/message-queue.js";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import { decodeMediaInput } from "./media-service.js";
import { decodeExtraAttachments, loadExtraAttachments, saveExtraAttachments, sendExtraAttachments } from "./message-attachments.js";

const MAX_TEMPLATE_LENGTH = 12_000;
const MAX_GROUPS_PER_PUBLICATION = 100;

export type GroupPublicationMediaInput = {
  dataBase64: string;
  mimeType: string;
  fileName?: string | null | undefined;
  audioMode?: "AUDIO" | "PTT" | undefined;
};

export type CreateGroupPublicationInput = {
  template: string;
  link?: string | null | undefined;
  groupIds: readonly string[];
  media?: GroupPublicationMediaInput | null | undefined;
  /** 2nd, 3rd… attachments (message-attachments.ts). */
  extraMedia?: readonly GroupPublicationMediaInput[] | null | undefined;
};

type InstanceContext = {
  id: string;
  code: string | null;
  city: string | null;
  regionNumber: number | null;
  slot: "A" | "B" | null;
  phoneNumber: string | null;
  status: string;
};

export class GroupPublicationService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
    private readonly queue: MessageQueue,
    private readonly audit: AuditLogger,
  ) {}

  public async listGroups(
    instanceId: string,
  ): Promise<readonly GroupSummary[]> {
    return this.sessions.listPromotionGroups(instanceId);
  }

  public async listDefaultGroups(instanceId: string) {
    const live = this.sessions.liveAccountIdentity(instanceId);
    if (!live.connected || !live.jid) return [];
    return this.db.instanceDefaultGroup.findMany({
      where: { instanceId, sourceAccountJid: live.jid },
      orderBy: { groupName: "asc" },
      select: { id: true, groupId: true, groupName: true },
    });
  }

  public async updateDefaultGroups(
    instanceId: string,
    groupIds: readonly string[],
    requestedBy: string,
  ) {
    const available = await this.sessions.listPromotionGroups(instanceId);
    const live = this.sessions.liveAccountIdentity(instanceId);
    if (!live.connected || !live.jid) throw new SessionUnavailableError(instanceId);
    const uniqueIds = [
      ...new Set(groupIds.map((id) => id.trim()).filter(Boolean)),
    ];
    const byId = new Map(available.map((group) => [group.id, group]));
    const selected = uniqueIds.map((id) => byId.get(id));
    if (selected.some((group) => !group || !group.canPost)) {
      throw new DomainError(
        "Selecione somente grupos acessíveis e elegíveis para publicação.",
        "INVALID_DEFAULT_GROUPS",
      );
    }
    await this.db.$transaction(async (tx) => {
      const selectedIds = new Set(selected.map((group) => group!.id));
      // Retain the old account's rows as inert history instead of deleting
      // them.  Only the live account can be operationally visible.
      await tx.instanceDefaultGroup.updateMany({
        where: { instanceId, sourceAccountJid: live.jid, ...(selectedIds.size ? { groupId: { notIn: [...selectedIds] } } : {}) },
        data: { sourceAccountJid: null },
      });
      for (const group of selected) {
        await tx.instanceDefaultGroup.upsert({
          where: { instanceId_groupId: { instanceId, groupId: group!.id } },
          update: { groupName: group!.name, sourceAccountJid: live.jid },
          create: { instanceId, groupId: group!.id, groupName: group!.name, sourceAccountJid: live.jid },
        });
      }
      await tx.instance.update({ where: { id: instanceId }, data: { lastActivityAt: new Date() } });
    });
    await this.audit.record({
      event: "instance.default_groups.updated",
      instanceId,
      correlationId: requestedBy,
      payload: { groupIds: selected.map((group) => group!.id) },
    });
    return this.listDefaultGroups(instanceId);
  }

  public async listMonitoredGroups(instanceId: string) {
    if (!this.sessions.isReady(instanceId)) return [];
    // Reading the live catalog also refreshes the automatic monitoring snapshot.
    await this.sessions.listPromotionGroups(instanceId);
    const identity = this.sessions.liveAccountIdentity(instanceId);
    return this.db.instanceMonitoredGroup.findMany({
      where: {
        instanceId,
        ...(identity.connected && identity.jid
          ? { sourceAccountJid: identity.jid }
          : { sourceAccountJid: "__no_live_account__" }),
      },
      orderBy: { groupName: "asc" },
      select: { id: true, groupId: true, groupName: true },
    });
  }

  public async updateMonitoredGroups(
    instanceId: string,
    groupIds: readonly string[],
    requestedBy: string,
  ) {
    // Monitoring is an account-scoped live snapshot, not an operator selection.
    // Keep this endpoint backward-compatible for older dashboards while ignoring
    // the old checkbox payload and retaining every accessible group.
    const available = await this.sessions.listPromotionGroups(instanceId);
    await this.audit.record({
      event: "instance.monitored_groups.updated",
      instanceId,
      correlationId: requestedBy,
      payload: {
        mode: "automatic",
        requestedGroupIds: [...new Set(groupIds.map((id) => id.trim()).filter(Boolean))],
        groupIds: available.map((group) => group.id),
      },
    });
    return this.listMonitoredGroups(instanceId);
  }

  public async createDraft(
    instanceId: string,
    input: CreateGroupPublicationInput,
    requestedBy: string,
  ) {
    const instance = await this.getReadyInstance(instanceId);
    const liveAccount = this.sessions.liveAccountIdentity(instanceId);
    if (!liveAccount.connected || !liveAccount.jid) throw new SessionUnavailableError(instanceId);
    const template = input.template.trim();
    const media = await this.decodeMedia(input.media);
    if ((!template && !media) || template.length > MAX_TEMPLATE_LENGTH) {
      throw new DomainError(
        "O texto da publicação deve ter entre 1 e 12.000 caracteres.",
        "INVALID_GROUP_PUBLICATION_TEXT",
      );
    }
    const extraMedia = media ? await decodeExtraAttachments(input.extraMedia) : [];
    const invalidTokens = invalidGroupTemplateTokens(template);
    if (invalidTokens.length > 0) {
      throw new DomainError(
        `Placeholders não permitidos: ${invalidTokens.map((token) => `{{${token}}}`).join(", ")}.`,
        "UNSUPPORTED_GROUP_PLACEHOLDER",
      );
    }

    const link = this.normalizeLink(input.link);
    const selectedIds = [
      ...new Set(
        input.groupIds.map((groupId) => groupId.trim()).filter(Boolean),
      ),
    ];
    if (
      selectedIds.length === 0 ||
      selectedIds.length > MAX_GROUPS_PER_PUBLICATION
    ) {
      throw new DomainError(
        "Selecione entre 1 e 100 grupos elegíveis.",
        "INVALID_GROUP_SELECTION",
      );
    }

    const groups = await this.sessions.listPromotionGroups(instanceId);
    const groupsById = new Map(groups.map((group) => [group.id, group]));
    const missing = selectedIds.filter((groupId) => !groupsById.has(groupId));
    if (missing.length > 0) {
      throw new DomainError(
        "Um ou mais grupos não pertencem à sessão WhatsApp conectada.",
        "GROUP_NOT_ACCESSIBLE",
      );
    }
    const unavailable = selectedIds
      .map((groupId) => groupsById.get(groupId))
      .filter((group): group is GroupSummary =>
        Boolean(group && !group.canPost),
      );
    if (unavailable.length > 0) {
      throw new DomainError(
        `A conta não pode publicar em: ${unavailable.map((group) => group.name).join(", ")}.`,
        "GROUP_NOT_ELIGIBLE",
      );
    }

    const selectedGroups = selectedIds.map(
      (groupId) => groupsById.get(groupId) as GroupSummary,
    );
    const publication = await this.db.groupPublication.create({
      data: {
        instanceId,
        accountIdentityJid: liveAccount.jid,
        createdBy: requestedBy,
        template,
        ...(link ? { link } : {}),
        ...(media
          ? {
              mediaData: Buffer.from(
                media.data,
              ) as unknown as Uint8Array<ArrayBuffer>,
              mediaMimeType: media.mimeType,
              mediaKind: media.mediaKind,
              audioMode: media.audioMode,
              ...(media.fileName ? { mediaFileName: media.fileName } : {}),
            }
          : {}),
        targets: {
          create: selectedGroups.map((group) => ({
            groupId: group.id,
            groupName: group.name,
            renderedText: this.render(template, link, instance, group),
          })),
        },
      },
      select: {
        id: true,
        status: true,
        template: true,
        link: true,
        mediaMimeType: true,
        mediaKind: true,
        audioMode: true,
        targets: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            groupId: true,
            groupName: true,
            renderedText: true,
            status: true,
          },
        },
      },
    });

    await saveExtraAttachments(this.db, "GROUP_PUBLICATION", publication.id, extraMedia);
    await this.audit.record({
      event: "group_publication.draft_created",
      instanceId,
      groupPublicationId: publication.id,
      correlationId: requestedBy,
      payload: {
        groups: selectedGroups.map((group) => ({
          id: group.id,
          name: group.name,
        })),
        hasMedia: Boolean(media),
        extraAttachments: extraMedia.length,
        hasLink: Boolean(link),
      },
    });
    return {
      ...publication,
      groups: selectedGroups.map((group) => ({
        id: group.id,
        name: group.name,
        renderedText: this.render(template, link, instance, group),
        status: "DRAFT" as const,
      })),
      preview: this.render(
        template,
        link,
        instance,
        selectedGroups[0] as GroupSummary,
      ),
      instance: {
        code: instance.code,
        city: instance.city,
        phoneNumber: instance.phoneNumber,
      },
    };
  }

  public async publish(
    publicationId: string,
    requestedBy: string,
  ): Promise<{ publicationId: string; queued: number }> {
    const publication = await this.db.groupPublication.findUnique({
      where: { id: publicationId },
      select: {
        id: true,
        instanceId: true,
        accountIdentityJid: true,
        status: true,
        targets: {
          select: { id: true, status: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!publication)
      throw new DomainError(
        "Publicação não encontrada.",
        "GROUP_PUBLICATION_NOT_FOUND",
      );
    const liveForPublish = this.sessions.liveAccountIdentity(publication.instanceId);
    if (!liveForPublish.connected || !liveForPublish.jid || publication.accountIdentityJid !== liveForPublish.jid)
      throw new SessionUnavailableError(publication.instanceId);
    if (publication.status !== "DRAFT")
      throw new DomainError(
        "Esta publicação já foi enviada ou está em processamento.",
        "GROUP_PUBLICATION_NOT_DRAFT",
      );
    if (publication.targets.length === 0)
      throw new DomainError(
        "A publicação não possui grupos selecionados.",
        "GROUP_PUBLICATION_EMPTY",
      );

    await this.db.$transaction([
      this.db.groupPublication.update({
        where: { id: publicationId },
        data: { status: "QUEUED", publishedAt: new Date() },
      }),
      this.db.groupPublicationTarget.updateMany({
        where: { publicationId, status: "DRAFT" },
        data: {
          status: "QUEUED",
          queuedAt: new Date(),
          errorCode: null,
          errorDetail: null,
        },
      }),
    ]);

    let queued = 0;
    try {
      for (const target of publication.targets) {
        await this.queue.enqueue({
          kind: "group-publication",
          publicationId,
          targetId: target.id,
          instanceId: publication.instanceId,
          requestedBy,
        });
        queued += 1;
      }
    } catch (error) {
      await this.audit.record({
        event: "group_publication.queue_failed",
        level: "ERROR",
        instanceId: publication.instanceId,
        groupPublicationId: publicationId,
        correlationId: requestedBy,
        payload: {
          queued,
          message: error instanceof Error ? error.message : "erro desconhecido",
        },
      });
      throw error;
    }

    await this.audit.record({
      event: "group_publication.queued",
      instanceId: publication.instanceId,
      groupPublicationId: publicationId,
      correlationId: requestedBy,
      payload: { queued },
    });
    return { publicationId, queued };
  }

  public async control(
    publicationId: string,
    action: "pause" | "resume" | "stop" | "retry-failed",
    requestedBy: string,
  ): Promise<void> {
    const publication = await this.db.groupPublication.findUnique({
      where: { id: publicationId },
      select: { id: true, instanceId: true, accountIdentityJid: true, status: true },
    });
    if (!publication)
      throw new DomainError("Publicação não encontrada.", "GROUP_PUBLICATION_NOT_FOUND");
    const liveForControl = this.sessions.liveAccountIdentity(publication.instanceId);
    if (!liveForControl.connected || !liveForControl.jid || publication.accountIdentityJid !== liveForControl.jid)
      throw new SessionUnavailableError(publication.instanceId);

    if (action === "pause") {
      const changed = await this.db.groupPublication.updateMany({
        where: { id: publicationId, status: { in: ["QUEUED", "PROCESSING"] } },
        data: { status: "PAUSED" },
      });
      if (changed.count !== 1)
        throw new DomainError("Somente publicações em fila ou processamento podem ser pausadas.", "GROUP_PUBLICATION_NOT_ACTIVE");
      await this.audit.record({ event: "group_publication.paused", instanceId: publication.instanceId, groupPublicationId: publicationId, correlationId: requestedBy });
      return;
    }

    if (action === "stop") {
      const changed = await this.db.$transaction(async (tx) => {
        const parent = await tx.groupPublication.updateMany({
          where: { id: publicationId, status: { in: ["QUEUED", "PROCESSING", "PAUSED"] } },
          data: { status: "CANCELLED" },
        });
        if (parent.count !== 1) return 0;
        await tx.groupPublicationTarget.updateMany({
          where: { publicationId, status: { in: ["DRAFT", "QUEUED"] } },
          data: {
            status: "CANCELLED",
            errorCode: "PUBLICATION_STOPPED",
            errorDetail: "Cancelado antes do transporte.",
          },
        });
        return 1;
      });
      if (changed !== 1)
        throw new DomainError("Somente publicações ativas ou pausadas podem ser canceladas.", "GROUP_PUBLICATION_NOT_ACTIVE");
      await this.audit.record({ event: "group_publication.stopped", instanceId: publication.instanceId, groupPublicationId: publicationId, correlationId: requestedBy });
      return;
    }

    if (action === "retry-failed") {
      const retried = await this.db.groupPublicationTarget.updateMany({
        where: { publicationId, status: "FAILED" },
        data: { status: "QUEUED", queuedAt: new Date(), processingAt: null, errorCode: null, errorDetail: null },
      });
      if (retried.count === 0)
        throw new DomainError("Esta publicação não possui falhas determinísticas para repetir.", "GROUP_PUBLICATION_NO_FAILED_TARGETS");
      await this.db.groupPublication.update({
        where: { id: publicationId },
        data: { status: "QUEUED" },
      });
      await this.enqueueQueuedTargets(publicationId, publication.instanceId, requestedBy);
      await this.audit.record({ event: "group_publication.failed_targets_retried", instanceId: publication.instanceId, groupPublicationId: publicationId, correlationId: requestedBy, payload: { targets: retried.count } });
      return;
    }

    if (publication.status !== "PAUSED")
      throw new DomainError("Somente publicações pausadas podem ser retomadas.", "GROUP_PUBLICATION_NOT_PAUSED");
    await this.db.groupPublication.update({
      where: { id: publicationId },
      data: { status: "QUEUED" },
    });
    await this.enqueueQueuedTargets(publicationId, publication.instanceId, requestedBy);
    await this.audit.record({ event: "group_publication.resumed", instanceId: publication.instanceId, groupPublicationId: publicationId, correlationId: requestedBy });
  }

  public async process(job: GroupPublicationJob): Promise<void> {
    const target = await this.db.groupPublicationTarget.findUnique({
      where: { id: job.targetId },
      select: {
        id: true,
        groupId: true,
        groupName: true,
        status: true,
        publication: {
          select: {
            id: true,
            status: true,
            template: true,
            link: true,
            mediaData: true,
            mediaMimeType: true,
            mediaFileName: true,
            mediaKind: true,
            audioMode: true,
            instanceId: true,
            accountIdentityJid: true,
            instance: {
              select: {
                id: true,
                code: true,
                city: true,
                regionNumber: true,
                slot: true,
                phoneNumber: true,
                status: true,
              },
            },
          },
        },
      },
    });
    if (!target || target.publication.instanceId !== job.instanceId) return;
    const liveAccount = this.sessions.liveAccountIdentity(job.instanceId);
    if (!liveAccount.connected || !liveAccount.jid || target.publication.accountIdentityJid !== liveAccount.jid) return;
    if (target.status !== "QUEUED") return;
    if (
      ["CANCELLED", "COMPLETED", "FAILED", "PAUSED"].includes(
        target.publication.status,
      )
    )
      return;

    const claimed = await this.db.groupPublicationTarget.updateMany({
      where: { id: target.id, status: "QUEUED" },
      data: {
        status: "PROCESSING",
        processingAt: new Date(),
        errorCode: null,
        errorDetail: null,
      },
    });
    if (claimed.count === 0) return;
    const currentPublication = await this.db.groupPublication.findUnique({
      where: { id: target.publication.id },
      select: { status: true },
    });
    if (!currentPublication || !["QUEUED", "PROCESSING"].includes(currentPublication.status)) {
      const paused = currentPublication?.status === "PAUSED";
      await this.db.groupPublicationTarget.updateMany({
        where: { id: target.id, status: "PROCESSING" },
        data: paused
          ? { status: "QUEUED", queuedAt: new Date(), processingAt: null }
          : {
              status: "CANCELLED",
              processingAt: null,
              errorCode: "PUBLICATION_STOPPED",
              errorDetail: "Cancelado antes do transporte.",
            },
      });
      await this.audit.record({
        event: "group_publication_target.controlled_before_transport",
        level: "WARN",
        instanceId: job.instanceId,
        groupPublicationId: target.publication.id,
        correlationId: job.requestedBy,
        payload: {
          targetId: target.id,
          groupId: target.groupId,
          status: currentPublication?.status ?? "MISSING",
        },
      });
      return;
    }
    await this.db.groupPublication.updateMany({
      where: { id: target.publication.id, status: "QUEUED" },
      data: { status: "PROCESSING" },
    });
    await this.audit.record({
      event: "group_publication_target.processing",
      instanceId: job.instanceId,
      groupPublicationId: target.publication.id,
      correlationId: job.requestedBy,
      payload: {
        targetId: target.id,
        groupId: target.groupId,
        groupName: target.groupName,
      },
    });

    const media =
      target.publication.mediaData && target.publication.mediaMimeType
        ? {
            data: Buffer.from(target.publication.mediaData),
            mimeType: target.publication
              .mediaMimeType as GroupMedia["mimeType"],
            fileName: target.publication.mediaFileName,
            audioMode: target.publication.audioMode as GroupMedia["audioMode"],
          }
        : undefined;
    try {
      const result = await this.sessions.sendGroupMessage(
        job.instanceId,
        target.groupId,
        target.publication.template
          ? this.render(
              target.publication.template,
              target.publication.link,
              target.publication.instance,
              {
                id: target.groupId,
                name: target.groupName,
                canPost: true,
                unavailableReason: null,
                participantCount: 0,
              },
            )
          : "",
        media,
      );
      if (!result.messageId?.trim()) {
        throw new DomainError(
          "O provedor não retornou uma identificação de mensagem.",
          "PROVIDER_MESSAGE_ID_MISSING",
        );
      }
      await this.db.groupPublicationTarget.update({
        where: { id: target.id },
        data: {
          status: "SENT",
          sentAt: new Date(),
          providerMessageId: result.messageId,
          errorCode: null,
          errorDetail: null,
        },
      });
      const extras = media ? await loadExtraAttachments(this.db, "GROUP_PUBLICATION", target.publication.id) : [];
      await sendExtraAttachments(extras, (extra) => this.sessions.sendGroupMessage(job.instanceId, target.groupId, "", extra));
      await this.audit.record({
        event: "group_publication_target.sent",
        instanceId: job.instanceId,
        groupPublicationId: target.publication.id,
        correlationId: job.requestedBy,
        payload: {
          targetId: target.id,
          groupId: target.groupId,
          groupName: target.groupName,
          providerMessageId: result.messageId,
          latencyMs: result.latencyMs,
        },
      });
      await this.refreshPublicationStatus(
        target.publication.id,
        job.instanceId,
        job.requestedBy,
      );
    } catch (error) {
      if (error instanceof DomainError && error.retryable) {
        await this.db.groupPublicationTarget.update({
          where: { id: target.id },
          data: {
            status: "QUEUED",
            queuedAt: new Date(),
            processingAt: null,
            errorCode: error.code,
            errorDetail: error.message,
          },
        });
        throw error;
      }
      const errorCode =
        error instanceof DomainError ? error.code : "GROUP_PUBLICATION_FAILED";
      const errorDetail =
        error instanceof Error
          ? error.message
          : "Falha desconhecida ao publicar no grupo.";
      await this.db.groupPublicationTarget.update({
        where: { id: target.id },
        data: {
          status: "FAILED",
          failedAt: new Date(),
          errorCode,
          errorDetail,
        },
      });
      await this.audit.record({
        event: "group_publication_target.failed",
        level: "ERROR",
        instanceId: job.instanceId,
        groupPublicationId: target.publication.id,
        correlationId: job.requestedBy,
        payload: {
          targetId: target.id,
          groupId: target.groupId,
          groupName: target.groupName,
          errorCode,
          errorDetail,
        },
      });
      await this.refreshPublicationStatus(
        target.publication.id,
        job.instanceId,
        job.requestedBy,
      );
    }
  }

  public async recover(): Promise<void> {
    const publications = await this.db.groupPublication.findMany({
      where: {
        status: { in: ["QUEUED", "PROCESSING"] },
        targets: {
          some: { status: { in: ["DRAFT", "QUEUED", "PROCESSING"] } },
        },
      },
      select: {
        id: true,
        instanceId: true,
        accountIdentityJid: true,
        targets: {
          where: { status: { in: ["DRAFT", "QUEUED", "PROCESSING"] } },
          select: { id: true, status: true },
        },
      },
    });
    for (const publication of publications) {
      const live = this.sessions.liveAccountIdentity(publication.instanceId);
      if (!live.connected || !live.jid || publication.accountIdentityJid !== live.jid) continue;
      await this.db.groupPublication.updateMany({
        where: { id: publication.id },
        data: { status: "QUEUED" },
      });
      await this.db.groupPublicationTarget.updateMany({
        where: {
          publicationId: publication.id,
          status: { in: ["DRAFT", "PROCESSING"] },
        },
        data: { status: "QUEUED", queuedAt: new Date(), processingAt: null },
      });
      for (const target of publication.targets) {
        await this.queue.enqueue({
          kind: "group-publication",
          publicationId: publication.id,
          targetId: target.id,
          instanceId: publication.instanceId,
          requestedBy: "startup-recovery",
        });
      }
      await this.audit.record({
        event: "group_publication.queue_rehydrated",
        instanceId: publication.instanceId,
        groupPublicationId: publication.id,
      });
    }
  }

  public async history(instanceId: string) {
    const live = this.sessions.liveAccountIdentity(instanceId);
    if (!live.connected || !live.jid) return [];
    return this.db.groupPublication.findMany({
      where: { instanceId, accountIdentityJid: live.jid },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        template: true,
        link: true,
        mediaMimeType: true,
        mediaKind: true,
        audioMode: true,
        status: true,
        createdAt: true,
        publishedAt: true,
        instance: {
          select: {
            code: true,
            city: true,
            regionNumber: true,
            slot: true,
            phoneNumber: true,
          },
        },
        targets: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            groupId: true,
            groupName: true,
            renderedText: true,
            status: true,
            queuedAt: true,
            processingAt: true,
            sentAt: true,
            failedAt: true,
            providerMessageId: true,
            errorCode: true,
            errorDetail: true,
          },
        },
      },
    });
  }

  private async getReadyInstance(instanceId: string): Promise<InstanceContext> {
    const instance = await this.db.instance.findUnique({
      where: { id: instanceId },
      select: {
        id: true,
        code: true,
        city: true,
        regionNumber: true,
        slot: true,
        phoneNumber: true,
        status: true,
      },
    });
    if (
      !instance ||
      instance.status !== "READY" ||
      !instance.phoneNumber ||
      !this.sessions.isReady(instanceId)
    )
      throw new SessionUnavailableError(instanceId);
    return instance;
  }

  private render(
    template: string,
    link: string | null,
    instance: InstanceContext,
    group: GroupSummary,
  ): string {
    return renderGroupTemplate(template, {
      cidade: instance.city ?? "",
      regiao:
        instance.regionNumber === null
          ? ""
          : String(instance.regionNumber).padStart(2, "0"),
      slot: instance.slot ?? "",
      grupo: group.name,
      link: link ?? "",
    });
  }

  private normalizeLink(value: string | null | undefined): string | null {
    const raw = value?.trim();
    if (!raw) return null;
    if (raw.length > 2048)
      throw new DomainError(
        "O link excede o limite de 2.048 caracteres.",
        "INVALID_GROUP_LINK",
      );
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new DomainError(
        "Informe um link HTTP ou HTTPS válido.",
        "INVALID_GROUP_LINK",
      );
    }
    if (!["http:", "https:"].includes(parsed.protocol))
      throw new DomainError(
        "Somente links HTTP ou HTTPS são permitidos.",
        "INVALID_GROUP_LINK",
      );
    return parsed.toString();
  }

  private async decodeMedia(
    input: GroupPublicationMediaInput | null | undefined,
  ): Promise<(GroupMedia & { fileName: string | null; mediaKind: string; audioMode: string | null }) | null> {
    if (!input) return null;
    try {
      return await decodeMediaInput(input);
    } catch (error) {
      throw new DomainError(
        error instanceof Error ? error.message : "Não foi possível carregar esta mídia.",
        "INVALID_GROUP_MEDIA",
      );
    }
  }

  private async refreshPublicationStatus(
    publicationId: string,
    instanceId: string,
    requestedBy: string,
  ): Promise<void> {
    const targets = await this.db.groupPublicationTarget.findMany({
      where: { publicationId },
      select: { status: true },
    });
    const terminal = targets.every((target) =>
      ["SENT", "FAILED", "SKIPPED"].includes(target.status),
    );
    if (!terminal) return;
    const sent = targets.filter((target) => target.status === "SENT").length;
    const status: GroupPublicationStatus =
      sent === targets.length ? "COMPLETED" : sent > 0 ? "PARTIAL" : "FAILED";
    await this.db.groupPublication.updateMany({
      where: { id: publicationId, status: { notIn: ["CANCELLED", "PAUSED"] } },
      data: { status },
    });
    await this.audit.record({
      event: `group_publication.${status.toLowerCase()}`,
      instanceId,
      groupPublicationId: publicationId,
      correlationId: requestedBy,
      payload: { sent, total: targets.length },
    });
  }

  private async enqueueQueuedTargets(
    publicationId: string,
    instanceId: string,
    requestedBy: string,
  ): Promise<void> {
    const targets = await this.db.groupPublicationTarget.findMany({
      where: { publicationId, status: "QUEUED" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    for (const target of targets) {
      await this.queue.enqueue({
        kind: "group-publication",
        publicationId,
        targetId: target.id,
        instanceId,
        requestedBy,
      });
    }
  }
}
