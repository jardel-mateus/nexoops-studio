import type { PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import { decodeMediaInput } from "./media-service.js";
import { decodeExtraAttachments, saveExtraAttachments } from "./message-attachments.js";
import { isCampaignSendableMembership } from "./campaign-eligibility.js";
import { DEFAULT_BATCH_SIZE } from "../domain/types.js";
import type { CampaignSelectionScope, ContactService } from "./contact-service.js";

export type ManualCampaignMediaInput = { dataBase64: string; mimeType: string; fileName?: string | null | undefined; audioMode?: "AUDIO" | "PTT" | undefined };

export class PromotionSourceService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
    private readonly audit: AuditLogger,
    private readonly contacts?: ContactService,
  ) {}

  public async listGroups(instanceId: string) {
    return this.sessions.listPromotionGroups(instanceId);
  }

  public async setGroup(instanceId: string, groupId: string, actor: string): Promise<void> {
    const group = (await this.sessions.listPromotionGroups(instanceId)).find((item) => item.id === groupId);
    if (!group) throw new DomainError("O grupo selecionado não está acessível por esta conta WhatsApp.", "SOURCE_GROUP_NOT_FOUND");
    await this.db.instance.update({
      where: { id: instanceId },
      data: { sourceGroupId: group.id, sourceGroupName: group.name, lastActivityAt: new Date() },
    });
    await this.audit.record({ event: "promotion_source.selected", instanceId, correlationId: actor, payload: { groupId: group.id, groupName: group.name } });
  }

  public async listMessages(instanceId: string, requestedGroupId?: string) {
    const instance = await this.db.instance.findUniqueOrThrow({
      where: { id: instanceId },
      select: { sourceGroupId: true, sourceGroupName: true },
    });
    const live = this.sessions.liveAccountIdentity(instanceId);
    const accountIdentityJid = live.connected && live.jid ? live.jid : null;
    const groupId = requestedGroupId?.trim() || instance.sourceGroupId;
    if (!groupId) return { sourceGroupId: null, sourceGroupName: null, messages: [] };
    let selectedGroup = null as { id: string; name: string } | null;
    try {
      const availableGroups = await this.sessions.listPromotionGroups(instanceId);
      selectedGroup = availableGroups.find((group) => group.id === groupId) ?? null;
    } catch (error) {
      this.audit.record({ event: "promotion_source.group_refresh_failed", level: "WARN", instanceId, payload: { groupId, message: error instanceof Error ? error.message : "falha desconhecida" } }).catch(() => undefined);
    }
    if (!selectedGroup) {
      const persisted = accountIdentityJid
        ? await this.db.promotionSourceMessage.findFirst({ where: { instanceId, groupId, accountIdentityJid }, select: { groupName: true } })
        : null;
      if (persisted) selectedGroup = { id: groupId, name: persisted.groupName ?? groupId };
      // A persisted source group is not enough to make it operationally
      // visible after a disconnect/account switch.
    }
    if (!selectedGroup) throw new DomainError("O grupo selecionado não está acessível por esta conta WhatsApp.", "SOURCE_GROUP_NOT_FOUND");
    const messages = await this.db.promotionSourceMessage.findMany({
      where: { instanceId, groupId, ...(accountIdentityJid ? { accountIdentityJid } : { accountIdentityJid: "__no_live_account__" }) },
      orderBy: { messageTimestamp: "desc" },
      take: 50,
      select: { id: true, messageTimestamp: true, messageType: true, preview: true, hasMedia: true, textContent: true, caption: true, mediaMimeType: true, mediaFileName: true, mediaSizeBytes: true, senderJid: true, fromMe: true, direction: true },
    });
    return {
      sourceGroupId: groupId,
      sourceGroupName: selectedGroup.name,
      messages: messages.map((message) => ({
        id: message.id,
        timestamp: message.messageTimestamp.toISOString(),
        type: message.messageType,
        preview: message.preview,
        hasMedia: message.hasMedia,
        eligible: Boolean(message.textContent) && !message.hasMedia,
        caption: message.caption,
        mediaMimeType: message.mediaMimeType,
        mediaFileName: message.mediaFileName,
        mediaSizeBytes: message.mediaSizeBytes,
        senderJid: message.senderJid,
        fromMe: message.fromMe,
        direction: message.direction,
      })),
    };
  }

  public async createManualCampaign(
    instanceId: string,
    template: string,
    contactIds: readonly string[],
    requestedName: string | undefined,
    actor: string,
    mediaInput?: ManualCampaignMediaInput | null,
    selectionScope: CampaignSelectionScope = "AUDIENCE",
    extraMediaInput?: readonly ManualCampaignMediaInput[] | null,
  ): Promise<{ id: string; eligibleContacts: number; name: string }> {
    const safeTemplate = template.trim();
    let media = null as Awaited<ReturnType<typeof decodeMediaInput>> | null;
    if (mediaInput) {
      try {
        media = await decodeMediaInput(mediaInput);
      } catch (error) {
        throw new DomainError(error instanceof Error ? error.message : "Não foi possível carregar esta mídia.", "INVALID_CAMPAIGN_MEDIA");
      }
    }
    if ((!safeTemplate && !media) || safeTemplate.length > 12_000) throw new DomainError("Informe uma mensagem ou anexe uma mídia válida.", "INVALID_CAMPAIGN_TEMPLATE");
    const extraMedia = media ? await decodeExtraAttachments(extraMediaInput) : [];
    const uniqueIds = [...new Set(contactIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueIds.length === 0 || uniqueIds.length > 2_000) throw new DomainError("Selecione ao menos um contato do slot atual.", "INVALID_CONTACT_SELECTION");
    const instance = await this.db.instance.findUniqueOrThrow({
      where: { id: instanceId },
      select: { recipientList: { select: { id: true } }, code: true, city: true },
    });
    const live = this.sessions.liveAccountIdentity(instanceId);
    const accountIdentityJid = live.connected && live.jid ? live.jid : null;
    if (!accountIdentityJid) throw new DomainError("Esta conta WhatsApp está desconectada.", "INSTANCE_NOT_READY");
    if (!instance.recipientList) throw new DomainError("A posição não tem lista própria configurada.", "RECIPIENT_LIST_NOT_FOUND");
    const members = await this.db.recipientListMember.findMany({
      where: { listId: instance.recipientList.id, contactId: { in: uniqueIds } },
      select: { contactId: true, sourceAccountJid: true, campaignStatus: true, contact: { select: { consentStatus: true, phoneE164: true, externalRef: true } } },
    });
    if (members.length !== uniqueIds.length) throw new DomainError("Selecione somente contatos cadastrados no slot atual.", "INVALID_CONTACT_SELECTION");
    const eligibleMembers = members.filter((member) => isCampaignSendableMembership(member, accountIdentityJid, Boolean(accountIdentityJid)));
    if (eligibleMembers.length !== uniqueIds.length) throw new DomainError("A seleção contém contatos bloqueados ou indisponíveis nesta conta.", "INVALID_CONTACT_SELECTION");
    await this.contacts?.assertCampaignSelectionAllowed(instanceId, uniqueIds, selectionScope);
    if (eligibleMembers.length === 0) throw new DomainError("Nenhum dos contatos selecionados está elegível para envio.", "NO_ELIGIBLE_CONTACTS");
    const now = new Date();
    const generatedName = `${instance.city ?? instance.code ?? "Operação"} - ${now.toLocaleDateString("pt-BR")} ${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
    const name = (requestedName?.trim() || generatedName).slice(0, 120);
    const campaign = await this.db.campaign.create({
      data: {
        recipientListId: instance.recipientList.id,
        targetInstanceId: instanceId,
        accountIdentityJid,
        name,
        template: safeTemplate,
        ...(media ? { mediaData: media.data as unknown as Uint8Array<ArrayBuffer>, mediaMimeType: media.mimeType, mediaKind: media.mediaKind, audioMode: media.audioMode, ...(media.fileName ? { mediaFileName: media.fileName } : {}) } : {}),
        enableTextVariation: false,
        // Regular single-account campaigns use the same sequential batch
        // contract enforced by CampaignDistributionService.
        batchSize: DEFAULT_BATCH_SIZE,
        roundCooldownMs: 1_800_000,
        recipients: {
          create: eligibleMembers.map((member, index) => ({
            contactId: member.contactId,
            instanceId,
            ordinal: index + 1,
            status: "PENDING" as const,
          })),
        },
      },
      select: {
        id: true,
        recipients: { select: { id: true, contactId: true, instanceId: true, ordinal: true, status: true } },
      },
    });
    await saveExtraAttachments(this.db, "CAMPAIGN", campaign.id, extraMedia);
    for (const target of campaign.recipients) {
      await this.audit.record({
        event: "campaign.target_created",
        campaignId: campaign.id,
        instanceId,
        correlationId: actor,
        payload: { targetId: target.id, contactId: target.contactId, ordinal: target.ordinal, status: target.status },
      });
    }
    await this.audit.record({
      event: "campaign.created_manual",
      campaignId: campaign.id,
      instanceId,
      correlationId: actor,
      payload: { selectedContacts: uniqueIds.length, eligibleContacts: eligibleMembers.length, selectionScope, code: instance.code, city: instance.city },
    });
    return { id: campaign.id, eligibleContacts: eligibleMembers.length, name };
  }


  public async createCampaign(instanceId: string, sourceMessageId: string, name: string, actor: string, contactIds?: readonly string[], selectionScope: CampaignSelectionScope = "AUDIENCE"): Promise<{ id: string; eligibleContacts: number; preview: string }> {
    const safeName = name.trim().slice(0, 120);
    if (!safeName) throw new DomainError("Informe um nome para a operação.", "INVALID_CAMPAIGN_NAME");
    const live = this.sessions.liveAccountIdentity(instanceId);
    const accountIdentityJid = live.connected && live.jid ? live.jid : "__no_live_account__";
    if (!live.connected || !live.jid) throw new DomainError("Esta conta WhatsApp está desconectada.", "INSTANCE_NOT_READY");
    const [instance, source] = await Promise.all([
      this.db.instance.findUniqueOrThrow({ where: { id: instanceId }, select: { recipientList: { select: { id: true } }, code: true, city: true } }),
      this.db.promotionSourceMessage.findFirst({ where: { id: sourceMessageId, instanceId, accountIdentityJid }, select: { id: true, preview: true, textContent: true, hasMedia: true } }),
    ]);
    if (!instance.recipientList) throw new DomainError("A posição não tem lista própria configurada.", "RECIPIENT_LIST_NOT_FOUND");
    if (!source) throw new DomainError("A promoção selecionada não pertence a esta posição.", "SOURCE_MESSAGE_NOT_FOUND");
    if (source.hasMedia || !source.textContent) {
      throw new DomainError("Este tipo de mídia ainda não pode ser encaminhado com segurança. Selecione uma promoção somente de texto.", "UNSUPPORTED_SOURCE_MESSAGE");
    }
    const selectedIds = contactIds ? [...new Set(contactIds)] : undefined;
    const selectedMembers = selectedIds && selectedIds.length > 0
      ? await this.db.recipientListMember.findMany({
        where: { listId: instance.recipientList.id, contactId: { in: selectedIds } },
        select: { contactId: true, sourceAccountJid: true, campaignStatus: true, contact: { select: { consentStatus: true, phoneE164: true, externalRef: true } } },
      })
      : [];
    if (selectedIds && (selectedIds.length === 0 || selectedMembers.length !== selectedIds.length)) {
      throw new DomainError("Selecione somente contatos cadastrados no slot atual.", "INVALID_CONTACT_SELECTION");
    }
    const selectedSendableMembers = selectedMembers.filter((member) => isCampaignSendableMembership(member, live.connected && live.jid ? live.jid : null, live.connected));
    if (selectedIds && selectedSendableMembers.length !== selectedIds.length) {
      throw new DomainError("A seleção contém contatos bloqueados ou indisponíveis nesta conta.", "INVALID_CONTACT_SELECTION");
    }
    if (selectedIds) await this.contacts?.assertCampaignSelectionAllowed(instanceId, selectedIds, selectionScope);
    const eligibleContacts = selectedIds
      ? selectedSendableMembers.length
      : this.contacts
        ? (await this.contacts.listEligibleIds(instanceId, undefined, true, selectionScope)).total
        : (await this.db.recipientListMember.findMany({
        where: { listId: instance.recipientList.id, sourceAccountJid: accountIdentityJid, campaignStatus: { not: "EXCLUDED" }, contact: { consentStatus: { not: "OPTED_OUT" } } },
        select: { campaignStatus: true, sourceAccountJid: true, contact: { select: { consentStatus: true, phoneE164: true, externalRef: true } } },
      })).filter((member) => isCampaignSendableMembership(member, live.connected && live.jid ? live.jid : null, live.connected)).length;
    const campaign = await this.db.campaign.create({
      data: {
        recipientListId: instance.recipientList.id,
        targetInstanceId: instanceId,
        accountIdentityJid,
        sourceMessageId: source.id,
        name: safeName,
        template: source.textContent,
        enableTextVariation: false,
        batchSize: 15,
        roundCooldownMs: 1_800_000,
      },
      select: { id: true },
    });
    if (selectedIds) {
      await this.db.campaignRecipient.createMany({
        data: selectedSendableMembers.map((member, index) => ({
          campaignId: campaign.id,
          contactId: member.contactId,
          instanceId,
          ordinal: index + 1,
          status: "PENDING" as const,
        })),
      });
      const createdTargets = await this.db.campaignRecipient.findMany({
        where: { campaignId: campaign.id },
        select: { id: true, contactId: true, instanceId: true, ordinal: true, status: true },
        orderBy: { ordinal: "asc" },
      });
      for (const target of createdTargets) {
        await this.audit.record({
          event: "campaign.target_created",
          campaignId: campaign.id,
          instanceId,
          correlationId: actor,
          payload: { targetId: target.id, contactId: target.contactId, ordinal: target.ordinal, status: target.status },
        });
      }
    }
    await this.audit.record({
      event: "campaign.created_from_promotion",
      campaignId: campaign.id,
      instanceId,
      correlationId: actor,
      payload: { sourceMessageId: source.id, eligibleContacts, selectedContacts: selectedIds?.length ?? null, selectionScope, code: instance.code, city: instance.city },
    });
    return { id: campaign.id, eligibleContacts, preview: source.preview };
  }
}
