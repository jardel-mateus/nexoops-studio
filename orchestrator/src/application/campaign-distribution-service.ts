import { createHash } from "node:crypto";
import type { Instance, PrismaClient } from "@prisma/client";
import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from "../domain/types.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { isCampaignSendableMembership } from "./campaign-eligibility.js";
import { DomainError } from "../domain/errors.js";

type EligibleInstance = Pick<Instance, "id" | "region" | "maxDailyMessages">;

function weightedRendezvous(contactId: string, candidates: readonly EligibleInstance[]): EligibleInstance {
  if (candidates.length === 0) throw new Error("Nenhuma instância elegível para distribuição.");

  return candidates.reduce((winner, candidate) => {
    const score = createHash("sha256")
      .update(`${contactId}:${candidate.id}`)
      .digest()
      .readUInt32BE(0);
    const normalized = score / 0xffffffff;
    const weightedScore = normalized ** (1 / Math.max(1, candidate.maxDailyMessages));
    const winnerScore = createHash("sha256")
      .update(`${contactId}:${winner.id}`)
      .digest()
      .readUInt32BE(0) / 0xffffffff;
    const weightedWinnerScore = winnerScore ** (1 / Math.max(1, winner.maxDailyMessages));
    return weightedScore > weightedWinnerScore ? candidate : winner;
  });
}

export class CampaignDistributionService {
  public constructor(private readonly db: PrismaClient, private readonly sessions: WhatsAppProvider) {}

  public liveAccountIdentity(instanceId: string) {
    return this.sessions.liveAccountIdentity(instanceId);
  }

  public async distribute(campaignId: string): Promise<readonly string[]> {
    const campaign = await this.db.campaign.findUniqueOrThrow({
      where: { id: campaignId },
      include: { recipientList: { select: { instanceId: true } } },
    });
    if (![DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE].includes(campaign.batchSize)) {
      throw new DomainError(
        "A configuração de lote deste envio é inválida.",
        "INVALID_BATCH_SIZE",
      );
    }

    if (
      campaign.targetInstanceId &&
      campaign.recipientList.instanceId &&
      campaign.targetInstanceId !== campaign.recipientList.instanceId
    ) {
      throw new DomainError(
        "A lista de contatos não pertence ao slot selecionado.",
        "CAMPAIGN_SCOPE_MISMATCH",
      );
    }
    const targetInstanceId = campaign.targetInstanceId ?? campaign.recipientList.instanceId;
    const instances = await this.db.instance.findMany({
      where: {
        enabled: true,
        phoneNumber: { not: null },
        status: { in: ["READY", "CONNECTING"] },
        ...(targetInstanceId ? { id: targetInstanceId } : {}),
      },
      select: { id: true, region: true, maxDailyMessages: true },
      orderBy: { id: "asc" },
    });
    if (instances.length === 0) {
      throw new DomainError(
        "O WhatsApp deste slot está desconectado.",
        "INSTANCE_NOT_READY",
      );
    }
    const targetLive = targetInstanceId ? this.sessions.liveAccountIdentity(targetInstanceId) : null;
    const targetIdentity = targetLive?.connected && targetLive.jid ? targetLive.jid : null;
    if (targetInstanceId && !targetIdentity) {
      throw new DomainError(
        "O WhatsApp deste slot está desconectado.",
        "INSTANCE_NOT_READY",
      );
    }
    if (targetInstanceId && (!campaign.accountIdentityJid || campaign.accountIdentityJid !== targetIdentity)) {
      throw new DomainError(
        "A conta do slot foi alterada. Reabra o envio.",
        "ACCOUNT_IDENTITY_CHANGED",
      );
    }
    const eligibleMembers = await this.db.recipientListMember.findMany({
      where: { listId: campaign.recipientListId },
      select: { contactId: true, sourceAccountJid: true, contact: { select: { consentStatus: true, phoneE164: true, externalRef: true } } },
    });
    const eligibleContacts = eligibleMembers.filter((member) => isCampaignSendableMembership(member, targetIdentity, Boolean(targetIdentity))).length;
    if (eligibleContacts === 0) {
      throw new DomainError(
        "Nenhum contato disponível foi selecionado.",
        "NO_RECIPIENTS",
      );
    }

    const claimed = await this.db.campaign.updateMany({
      where: { id: campaignId, status: { in: ["DRAFT", "SCHEDULED"] } },
      data: { status: "RUNNING", startedAt: new Date(), completedAt: null },
    });
    const existing = await this.db.campaignRecipient.findMany({
      where: { campaignId },
      distinct: ["instanceId"],
      select: { instanceId: true },
    });
    if (existing.length > 0) {
      // Manual and source campaigns create their explicit targets before start.
      // Re-starting must preserve every target and only rebuild missing checkpoints.
      await this.db.checkpoint.createMany({
        data: existing.map(({ instanceId }) => ({ campaignId, instanceId })),
        skipDuplicates: true,
      });
      return existing.map((recipient) => recipient.instanceId);
    }
    if (claimed.count === 0) {
      throw new DomainError(
        "Este envio já foi iniciado ou não pode mais ser iniciado.",
        "CAMPAIGN_NOT_STARTABLE",
      );
    }

    let cursor: string | undefined;
    let ordinal = 0;
    const assignedInstanceIds = new Set<string>();
    while (true) {
      const contacts = await this.db.contact.findMany({
        where: {
          listMemberships: {
            some: {
              listId: campaign.recipientListId,
              sourceAccountJid: targetIdentity ?? "__NO_CURRENT_ACCOUNT__",
              campaignStatus: { not: "EXCLUDED" },
            },
          },
          consentStatus: { not: "OPTED_OUT" },
        },
        select: { id: true, region: true, preferredInstanceId: true, phoneE164: true, externalRef: true },
        orderBy: { id: "asc" },
        take: 500,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (contacts.length === 0) break;

      const entries = contacts.filter((contact) => isCampaignSendableMembership({ sourceAccountJid: targetIdentity, contact }, targetIdentity, Boolean(targetIdentity))).map((contact) => {
        const byRegion = contact.region
          ? instances.filter((instance) => instance.region === contact.region)
          : instances;
        const preferred = contact.preferredInstanceId
          ? instances.find((instance) => instance.id === contact.preferredInstanceId)
          : undefined;
        const instance = preferred ?? weightedRendezvous(contact.id, byRegion.length > 0 ? byRegion : instances);
        assignedInstanceIds.add(instance.id);
        ordinal += 1;
        return {
          campaignId,
          contactId: contact.id,
          instanceId: instance.id,
          ordinal,
          status: "PENDING" as const,
        };
      });

      await this.db.campaignRecipient.createMany({ data: entries, skipDuplicates: true });
      cursor = contacts.at(-1)?.id;
      if (contacts.length < 500) break;
    }

    if (assignedInstanceIds.size === 0) {
      throw new DomainError(
        "Nenhum contato disponível foi selecionado.",
        "NO_RECIPIENTS",
      );
    }

    await this.db.$transaction([
      this.db.checkpoint.createMany({
        data: [...assignedInstanceIds].map((instanceId) => ({ campaignId, instanceId })),
        skipDuplicates: true,
      }),
    ]);
    return [...assignedInstanceIds];
  }
}
