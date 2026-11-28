import { randomUUID } from "node:crypto";
import type { CampaignStatus, PrismaClient } from "@prisma/client";
import { brazilPhoneVariants } from "../domain/brazil-phone.js";
import { DomainError, SessionUnavailableError } from "../domain/errors.js";
import { invalidGroupTemplateTokens, renderGroupTemplate } from "../domain/template.js";
import type { MultiRegionCampaignJob, MultiRegionContactJob, MultiRegionRoundJob } from "../domain/types.js";
import type { GroupMedia } from "../infrastructure/baileys/session-manager.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { MessageQueue } from "../infrastructure/bullmq/message-queue.js";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import { PrivateMessageSender } from "./private-message-sender.js";
import { isCampaignSendableMembership } from "./campaign-eligibility.js";
import { decodeMediaInput } from "./media-service.js";
import { decodeExtraAttachments, loadExtraAttachments, saveExtraAttachments, sendExtraAttachments } from "./message-attachments.js";
import { CurrentAccountContext } from "./current-account-context.js";
import { CONSENT_POLLS_PER_CHIP, CONSENT_REPEAT_DAYS } from "./consent-poll.js";
import { AUTO_CAMPAIGN_MAX_AGE_MS, audienceSkipReason, autoCampaignShare, autoDailyLimit, autoPacePercent, isOptOutReply } from "./multi-send-auto.js";
import type { CampaignSelectionScope, ContactService } from "./contact-service.js";
import { resolveCampaignAudienceRule } from "./campaign-audience-rule.js";

const MAX_TEMPLATE_LENGTH = 12_000;
const MIN_INTERVAL_MS = 5_000;
const MAX_INTERVAL_MS = 300_000;
const DEFAULT_ACCOUNT_INTERVAL_MS = 10_000;
const MAX_CONTACTS_PER_ROUND = 15;
const DEFAULT_CONTACTS_PER_ROUND = 15;
const DEFAULT_ROUND_COOLDOWN_MS = 1_800_000;
const MIN_ROUND_COOLDOWN_MS = 60_000;
const MAX_ROUND_COOLDOWN_MS = 86_400_000;
/** Chips sending at the same time in a contact campaign (each one keeps its own pace and cooldown). */
const MAX_PARALLEL_CHIPS = 8;
const AUTO_WARM_SENDING_DAYS = 7;
const CONSENT_POLL_GAP_MS = 1_500;
const ACCOUNTS_FRESH_MS = 15_000;
const ACCOUNTS_STALE_MS = 5 * 60_000;
/** Beyond its own pause: covers waiting for a free lane, so a working chip isn't taken as stopped. */
const CHIP_STOPPED_GRACE_MS = 45 * 60_000;
/** Disconnected this long, a chip leaves the campaign's queue. Shorter is a blip: it continues. */
const CHIP_OFFLINE_GRACE_MS = 10 * 60_000;
/** Per-chip pace (Instance.multiSendPacePercent) allowed in the UI. */
export const MULTI_SEND_PACE_OPTIONS = [100, 150, 200, 300] as const;

export function paceFactor(pacePercent: number | null | undefined): number {
  const percent = Number(pacePercent);
  return Number.isFinite(percent) && percent > 100 ? Math.min(percent, 400) / 100 : 1;
}

class DuplicateRecipientError extends Error {}

/** Every address WhatsApp knows this person by, with and without the 9th digit. */
function recipientAddresses(resolved: { lid?: string | null; pnJid?: string | null; canonicalJid?: string | null; sendJid?: string | null }): string[] {
  const addresses = new Set<string>();
  for (const value of [resolved.lid, resolved.pnJid, resolved.canonicalJid, resolved.sendJid]) {
    if (!value) continue;
    if (value.endsWith("@s.whatsapp.net")) for (const phone of brazilPhoneVariants(value.split("@")[0])) addresses.add(`${phone}@s.whatsapp.net`);
    else addresses.add(value);
  }
  return [...addresses];
}

/** Pauses a chip may take and still end around 3h; the rest of that time is spent sending. */
const ROUND_PAUSES_BUDGET_MS = 150 * 60_000;
const ROUND_STRETCH_FROM = 12;
const ROUND_STRETCH_MAX = 15;

/**
 * A chip with a long list sends a bit more per round so it doesn't hold the
 * campaign far past 3h, never above the old 15. A slower pace typed by a person
 * (under 12) is respected.
 */
export function chipRoundSize(perRound: number, listSize: number, cooldownMs: number, pacePercent: number | null | undefined): number {
  if (perRound < ROUND_STRETCH_FROM || perRound >= ROUND_STRETCH_MAX || cooldownMs <= 0) return perRound;
  const rounds = Math.floor(ROUND_PAUSES_BUDGET_MS / (cooldownMs * paceFactor(pacePercent))) + 1;
  return Math.min(ROUND_STRETCH_MAX, Math.max(perRound, Math.ceil(listSize / rounds)));
}

/**
 * Delay between two contacts of one chip. At the normal pace (100%) it is
 * exactly the send's interval, as always. A slowed chip waits that much
 * longer and with ±25% variation, so its sends stop looking machine-timed.
 */
/** WhatsApp restricted this chip: the multi send to contacts skips it (see session-manager). */
export function isMultiSendHeld(instance: { multiSendHoldReason?: string | null; multiSendHoldUntil?: Date | null } | null | undefined, now: Date): boolean {
  if (!instance?.multiSendHoldReason) return false;
  return !instance.multiSendHoldUntil || instance.multiSendHoldUntil.getTime() > now.getTime();
}

export function pacedDelayMs(intervalMs: number, pacePercent: number | null | undefined, random: () => number = Math.random): number {
  const factor = paceFactor(pacePercent);
  if (factor === 1) return intervalMs;
  return Math.round(intervalMs * factor * (0.75 + random() * 0.5));
}

function isPrivateJid(value: string | null): boolean {
  if (!value) return false;
  const jid = value.trim().toLowerCase();
  return (
    jid.endsWith("@s.whatsapp.net") ||
    jid.endsWith("@c.us") ||
    jid.endsWith("@lid")
  ) && !jid.includes("-");
}

export type MultiRegionMediaInput = { dataBase64: string; mimeType: string; fileName?: string | null | undefined; audioMode?: "AUDIO" | "PTT" | undefined };
export type MultiRegionDraftInput = {
  autoAdjust?: boolean | undefined;
  autoRestHours?: number | undefined;
  askConsent?: boolean | undefined;
  template: string;
  link?: string | null | undefined;
  instanceIds: readonly string[];
  mode?: "groups" | "contacts" | undefined;
  contactSelections?: readonly { instanceId: string; contactIds: readonly string[]; selectionScope?: CampaignSelectionScope | undefined }[] | undefined;
  groupSelections?: readonly { instanceId: string; accountIdentityJid: string; groupIds: readonly string[] }[] | undefined;
  expectedTargetCount?: number | undefined;
  expectedGroupCount?: number | undefined;
  intervalMs?: number | undefined;
  accountIntervalMs?: number | undefined;
  contactsPerRound?: number | undefined;
  roundCooldownMs?: number | undefined;
  media?: MultiRegionMediaInput | null | undefined;
  /** 2nd, 3rd… attachments (message-attachments.ts). */
  extraMedia?: readonly MultiRegionMediaInput[] | null | undefined;
};

type InstanceContext = { id: string; code: string | null; city: string | null; regionNumber: number | null; slot: "A" | "B" | null; phoneNumber: string | null; status: string };

export class MultiRegionCampaignService {
  private accountsCache: { at: number; value: Awaited<ReturnType<MultiRegionCampaignService["loadAccounts"]>> } | null = null;
  private accountsRefresh: ReturnType<MultiRegionCampaignService["loadAccounts"]> | null = null;
  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
    private readonly queue: MessageQueue,
    private readonly audit: AuditLogger,
    private readonly defaultGroupIntervalMs = 30_000,
    private readonly defaultPrivateIntervalMs = 5_000,
    private readonly privateSender = new PrivateMessageSender(sessions),
    private readonly defaultRoundCooldownMs = DEFAULT_ROUND_COOLDOWN_MS,
    private readonly contacts?: ContactService,
    /** Injectable clock for the per-chip cooldown decisions (tests). */
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private readonly campaignLocks = new Map<string, Promise<unknown>>();
  private readonly laneWakes = new Map<string, number>();
  /** When a chip with contacts in the queue was first seen disconnected. */
  private readonly offlineSince = new Map<string, number>();
  /** Campaign → address → target that took it, so two chips can't reach one person at once. */
  private readonly recipientClaims = new Map<string, Map<string, string>>();

  private currentAccountContext(): CurrentAccountContext {
    return new CurrentAccountContext(this.sessions);
  }

  private async assertCampaignCurrent(campaignId: string): Promise<"CONTACTS" | "GROUPS"> {
    const campaign = await this.db.multiRegionCampaign.findUnique({
      where: { id: campaignId },
      select: {
        mode: true,
        targets: { select: { instanceId: true, accountIdentityJid: true } },
        contactTargets: { select: { instanceId: true, accountIdentityJid: true } },
      },
    });
    if (!campaign) throw new DomainError("Campanha multi-região não encontrada.", "MULTI_REGION_NOT_FOUND");
    const mode = campaign.mode === "CONTACTS" ? "CONTACTS" : "GROUPS";
    const targets = mode === "CONTACTS" ? campaign.contactTargets : campaign.targets;
    if (targets.length === 0) throw new DomainError("A campanha multi-região não possui alvos.", "MULTI_REGION_NO_TARGETS");
    const contexts = this.currentAccountContext().many([...new Set(targets.map((target) => target.instanceId))]);
    const stale = targets.find((target) => {
      const live = contexts.get(target.instanceId);
      return !target.accountIdentityJid || !live?.ready || live.accountIdentity !== target.accountIdentityJid;
    });
    if (stale) {
      throw new DomainError(
        "A conta WhatsApp atual não corresponde a um dos alvos desta campanha.",
        "ACCOUNT_IDENTITY_CHANGED",
      );
    }
    return mode;
  }

  /**
   * The picker reads every chip's audience (seconds on a slow disk): it answers
   * from memory and refreshes behind, so the screen opens at once.
   */
  public listAccounts(): ReturnType<MultiRegionCampaignService["loadAccounts"]> {
    const cached = this.accountsCache;
    const age = cached ? this.clock().getTime() - cached.at : Infinity;
    if (cached && age < ACCOUNTS_STALE_MS) {
      if (age >= ACCOUNTS_FRESH_MS && !this.accountsRefresh) void this.refreshAccounts().catch(() => undefined);
      return Promise.resolve(cached.value);
    }
    return this.accountsRefresh ?? this.refreshAccounts();
  }

  public invalidateAccounts(): void {
    this.accountsCache = null;
  }

  private refreshAccounts(): ReturnType<MultiRegionCampaignService["loadAccounts"]> {
    const refresh = this.loadAccounts().then((value) => {
      this.accountsCache = { at: this.clock().getTime(), value };
      return value;
    }).finally(() => { this.accountsRefresh = null; });
    this.accountsRefresh = refresh;
    return refresh;
  }

  private async loadAccounts() {
    const instances = await this.db.instance.findMany({
      where: { regionNumber: { not: null }, slot: { not: null }, archivedAt: null },
      orderBy: [{ regionNumber: "asc" }, { slot: "asc" }],
      select: { id: true, code: true, city: true, displayName: true, workspaceId: true, sortOrder: true, regionNumber: true, slot: true, phoneNumber: true, status: true, campaignAudienceMode: true, campaignAudienceMarker: true, multiSendPacePercent: true, multiSendHoldReason: true, multiSendHoldUntil: true, multiSendHeldAt: true, defaultGroups: { orderBy: { groupName: "asc" }, select: { groupId: true, groupName: true, sourceAccountJid: true } } },
    });
    const contexts = this.currentAccountContext().many(instances.map((instance) => instance.id));
    const liveGroupsByInstance = new Map<string, Awaited<ReturnType<WhatsAppProvider["listPromotionGroups"]>>>();
    const currentAudience = new Map<string, { current: number; available: number; audience: number; audienceAvailable: number; rule: Awaited<ReturnType<ContactService["getCampaignAudienceRule"]>> }>();
    // Read the same directory projection used by contact management. An
    // account picker must not synchronously resynchronize thousands of rows.
    await Promise.all(
      instances
        .filter((instance) => contexts.get(instance.id)?.ready)
        .map(async (instance) => {
          const [contacts, groups] = await Promise.all([
            this.contacts
              ? this.contacts.list(instance.id, { take: 1, currentOnly: true })
              : this.sessions.listAvailableContacts(instance.id, { synchronize: false }).then(() => null),
            this.sessions.listPromotionGroups(instance.id).catch(() => []),
          ]);
          liveGroupsByInstance.set(instance.id, groups);
          if (contacts) currentAudience.set(instance.id, {
            current: contacts.total,
            available: contacts.eligible,
            audience: contacts.audienceCount,
            audienceAvailable: contacts.audienceAvailable,
            rule: contacts.audienceRule,
          });
          return contacts;
        }),
    );
    const lists = await this.db.recipientList.findMany({ where: { instanceId: { in: instances.map((instance) => instance.id) } }, select: { instanceId: true, members: { select: { sourceAccountJid: true, contactId: true, campaignStatus: true, contact: { select: { consentStatus: true, phoneE164: true, externalRef: true } } } } } });
    const sentLast24h = await this.db.multiRegionContactTarget.groupBy({
      by: ["instanceId"],
      where: { status: "SENT", sentAt: { gte: new Date(this.clock().getTime() - 24 * 60 * 60_000) }, instanceId: { in: instances.map((instance) => instance.id) } },
      _count: { _all: true },
    });
    const sentLast24hByInstance = new Map(sentLast24h.map((row) => [row.instanceId, row._count._all]));
    const identityByInstance = new Map(instances.map((instance) => [instance.id, contexts.get(instance.id)?.accountIdentity ?? null]));
    const audienceByInstance = new Map(lists.map((list) => {
      const accountJid = identityByInstance.get(list.instanceId as string) ?? null;
      const current = list.members.filter((member) => Boolean(accountJid && member.sourceAccountJid === accountJid));
      return [list.instanceId as string, { found: current.length, approved: current.filter((member) => isCampaignSendableMembership(member, accountJid, Boolean(accountJid))).length }] as const;
    }));
    return instances.map((instance) => {
      const context = contexts.get(instance.id);
      const favoriteGroupIds = new Set(context?.accountIdentity
        ? instance.defaultGroups.filter((group) => group.sourceAccountJid === context.accountIdentity).map((group) => group.groupId)
        : []);
      const groups = context?.accountIdentity
        ? (liveGroupsByInstance.get(instance.id) ?? []).map((group) => ({
            groupId: group.id,
            groupName: group.name,
            canPost: group.canPost,
            unavailableReason: group.unavailableReason,
            isDefault: favoriteGroupIds.has(group.id),
          }))
        : [];
      return {
        ...instance,
        accountIdentityJid: context?.accountIdentity ?? null,
        connected: Boolean(context?.ready),
        phoneNumber: context?.phone ?? null,
        multiSendHeld: isMultiSendHeld(instance, this.clock()),
        sentContactsLast24h: sentLast24hByInstance.get(instance.id) ?? 0,
        foundContactCount: currentAudience.get(instance.id)?.current ?? audienceByInstance.get(instance.id)?.found ?? 0,
        audienceContactCount: currentAudience.get(instance.id)?.audience ?? 0,
        audienceAvailableContactCount: currentAudience.get(instance.id)?.audienceAvailable ?? 0,
        approvedContactCount: currentAudience.get(instance.id)?.available ?? audienceByInstance.get(instance.id)?.approved ?? 0,
        eligibleContactCount: currentAudience.get(instance.id)?.available ?? audienceByInstance.get(instance.id)?.approved ?? 0,
        campaignAudienceRule: currentAudience.get(instance.id)?.rule ?? resolveCampaignAudienceRule({ mode: instance.campaignAudienceMode, customMarker: instance.campaignAudienceMarker, slotCode: instance.code }),
        groups,
      };
    });
  }

  public async createDraft(input: MultiRegionDraftInput, requestedBy: string) {
    const template = input.template.trim();
    const media = await this.decodeMedia(input.media);
    if ((!template && !media) || template.length > MAX_TEMPLATE_LENGTH) throw new DomainError("Informe uma mensagem ou anexe uma mídia válida.", "INVALID_MULTI_REGION_TEXT");
    const extraMedia = media ? await decodeExtraAttachments(input.extraMedia) : [];
    const invalidTokens = invalidGroupTemplateTokens(template);
    if (invalidTokens.length > 0) throw new DomainError(`Placeholders não permitidos: ${invalidTokens.map((token) => `{{${token}}}`).join(", ")}.`, "UNSUPPORTED_MULTI_REGION_PLACEHOLDER");
    const instanceIds = [...new Set(input.instanceIds.map((id) => id.trim()).filter(Boolean))];
    if (instanceIds.length === 0 || instanceIds.length > 500) throw new DomainError("Selecione ao menos uma conta conectada.", "INVALID_MULTI_REGION_INSTANCES");
    const mode = input.mode ?? "groups";
    const intervalMs = Math.min(
      Math.max(
        Math.round(
          input.intervalMs ??
            (mode === "contacts"
              ? this.defaultPrivateIntervalMs
              : this.defaultGroupIntervalMs),
        ),
        MIN_INTERVAL_MS,
      ),
      MAX_INTERVAL_MS,
    );
    const accountIntervalMs = Math.min(
      Math.max(Math.round(input.accountIntervalMs ?? DEFAULT_ACCOUNT_INTERVAL_MS), MIN_INTERVAL_MS),
      MAX_INTERVAL_MS,
    );
    const contactsPerRound = Math.min(
      Math.max(Math.round(input.contactsPerRound ?? DEFAULT_CONTACTS_PER_ROUND), 1),
      MAX_CONTACTS_PER_ROUND,
    );
    const roundCooldownMs = Math.min(
      Math.max(
        Math.round(input.roundCooldownMs ?? this.defaultRoundCooldownMs),
        MIN_ROUND_COOLDOWN_MS,
      ),
      MAX_ROUND_COOLDOWN_MS,
    );
    const link = this.normalizeLink(input.link);
    const instances = await this.db.instance.findMany({
      where: { id: { in: instanceIds } },
      orderBy: [{ regionNumber: "asc" }, { slot: "asc" }],
      select: { id: true, code: true, city: true, regionNumber: true, slot: true, phoneNumber: true, status: true, defaultGroups: { orderBy: { groupName: "asc" }, select: { groupId: true, groupName: true, sourceAccountJid: true } } },
    });
    const contexts = this.currentAccountContext().many(instances.map((instance) => instance.id));
    if (instances.length !== instanceIds.length || instances.some((instance) => !contexts.get(instance.id)?.ready)) throw new DomainError("Somente contas conectadas podem participar do envio multi-região.", "MULTI_REGION_INSTANCE_NOT_READY");

    const targets: Array<{ instanceId: string; accountIdentityJid: string; groupId: string; groupName: string; renderedText: string }> = [];
    const contactTargets: Array<{ instanceId: string; accountIdentityJid: string; contactId: string; jid: string; phoneE164: string; recipientIdentity: string; renderedText: string; ordinal: number; sequence: number; roundNumber: number }> = [];
    const regionByInstance = new Map(instances.map((instance) => [instance.id, instance.regionNumber]));
    const regionCity = new Map(instances.map((instance) => [instance.regionNumber, instance.city]));
    const contactsByRegion = new Map<number, number>();
    const seenPeople = new Set<string>();
    const audienceSelectionCounts = { audience: 0, allEligible: 0 };
    if (mode === "groups") {
      const submittedSelections = input.groupSelections ?? [];
      const selections = new Map(
        submittedSelections.map((selection) => [
          selection.instanceId,
          { accountIdentityJid: selection.accountIdentityJid, groupIds: [...selection.groupIds] },
        ]),
      );
      const selectedInstanceIds = new Set(instanceIds);
      if (
        selections.size !== submittedSelections.length ||
        selections.size !== instanceIds.length ||
        [...selections.keys()].some((instanceId) => !selectedInstanceIds.has(instanceId)) ||
        instanceIds.some((instanceId) => !selections.has(instanceId))
      ) {
        throw new DomainError("A seleção contém um grupo de uma conta que não foi escolhida.", "MULTI_REGION_SELECTION_INCONSISTENT");
      }
      const requestedGroupCount = submittedSelections.reduce((total, selection) => total + selection.groupIds.length, 0);
      if (
        submittedSelections.some((selection) => new Set(selection.groupIds).size !== selection.groupIds.length || selection.groupIds.length === 0) ||
        (input.expectedGroupCount !== undefined && input.expectedGroupCount !== requestedGroupCount)
      ) {
        throw new DomainError("A quantidade ou identidade dos grupos selecionados mudou antes da confirmação.", "MULTI_REGION_SELECTION_INCONSISTENT");
      }
      for (const instance of instances) {
        const accountJid = contexts.get(instance.id)?.accountIdentity;
        if (!accountJid) continue;
        const selection = selections.get(instance.id);
        if (!selection) continue;
        if (selection.accountIdentityJid !== accountJid) {
          throw new DomainError(`A conta WhatsApp ${instance.code ?? instance.id} mudou desde a seleção dos grupos.`, "ACCOUNT_IDENTITY_CHANGED");
        }
        const groups = await this.sessions.listPromotionGroups(instance.id);
        const byId = new Map(groups.map((group) => [group.id, group]));
        for (const groupId of selection.groupIds) {
          const group = byId.get(groupId);
          if (!group || !group.canPost) {
            throw new DomainError(`O grupo selecionado não está disponível para publicação na conta ${instance.code ?? instance.id}.`, "MULTI_REGION_GROUP_UNAVAILABLE");
          }
          targets.push({ instanceId: instance.id, accountIdentityJid: accountJid, groupId: group.id, groupName: group.name, renderedText: this.render(template, link, instance, group.name) });
        }
      }
      if (targets.length === 0) throw new DomainError("Selecione ao menos um grupo publicável.", "MULTI_REGION_NO_SELECTED_GROUPS");
    } else {
      const submittedSelections = input.contactSelections ?? [];
      const selections = new Map(
        submittedSelections.map((selection) => [
          selection.instanceId,
          { contactIds: new Set(selection.contactIds), selectionScope: selection.selectionScope ?? "AUDIENCE" as const },
        ]),
      );
      const selectedInstanceIds = new Set(instanceIds);
      const invalidSelection = selections.size !== submittedSelections.length || [...selections.keys()].some((instanceId) => !selectedInstanceIds.has(instanceId));
      if (invalidSelection) {
        throw new DomainError(
          "A seleção contém uma conta que não foi escolhida para a campanha.",
          "MULTI_REGION_SELECTION_INCONSISTENT",
        );
      }
      const requestedTargetCount = [...selections.values()].reduce(
        (total, selection) => total + selection.contactIds.size,
        0,
      );
      if (
        input.expectedTargetCount !== undefined &&
        input.expectedTargetCount !== requestedTargetCount
      ) {
        throw new DomainError(
          "A quantidade selecionada mudou antes da confirmação da campanha.",
          "MULTI_REGION_SELECTION_INCONSISTENT",
        );
      }
      for (const instance of instances) {
        const selection = selections.get(instance.id);
        const selectedIds = selection?.contactIds;
        if (!selection || !selectedIds || selectedIds.size === 0) continue;
        const accountJid = contexts.get(instance.id)?.accountIdentity;
        if (!accountJid) throw new DomainError("A conta WhatsApp selecionada mudou ou foi desconectada.", "MULTI_REGION_INSTANCE_NOT_READY");
        await this.contacts?.assertCampaignSelectionAllowed(instance.id, [...selectedIds], selection.selectionScope);
        const list = await this.db.recipientList.findUnique({ where: { instanceId: instance.id }, select: { id: true } });
        if (!list) {
          throw new DomainError(
            `A lista da conta ${instance.code ?? instance.id} não está disponível para o snapshot.`,
            "MULTI_REGION_TARGET_SNAPSHOT_INCONSISTENT",
          );
        }
        const members = await this.db.recipientListMember.findMany({ where: { listId: list.id, contactId: { in: [...selectedIds] } }, select: { source: true, sourceAccountJid: true, campaignStatus: true, contact: { select: { id: true, phoneE164: true, externalRef: true, consentStatus: true } } }, orderBy: { createdAt: "asc" } });
        const sendableMembers = members.filter((member) => isCampaignSendableMembership(member, accountJid, Boolean(accountJid)));
        if (sendableMembers.length !== selectedIds.size) {
          throw new DomainError(
            `A seleção da conta ${instance.code ?? instance.id} mudou ou contém contatos não elegíveis.`,
            "MULTI_REGION_TARGET_SNAPSHOT_INCONSISTENT",
          );
        }
        if (selection.selectionScope === "ALL_ELIGIBLE") audienceSelectionCounts.allEligible += sendableMembers.length;
        else audienceSelectionCounts.audience += sendableMembers.length;
        for (const member of sendableMembers) {
          const regionNumber = regionByInstance.get(instance.id);
          if (regionNumber === null || regionNumber === undefined) continue;
          const candidateJid = member.contact.externalRef?.includes("@") ? member.contact.externalRef : null;
          if (candidateJid && !isPrivateJid(candidateJid)) continue;
          // One person gets one message per campaign, whatever chips or duplicate
          // records (with or without the 9th digit) they are in.
          const personKeys = [`contact:${member.contact.id}`, ...brazilPhoneVariants(member.contact.phoneE164).map((phone) => `phone:${phone}`), ...(candidateJid ? [`jid:${candidateJid}`] : [])];
          if (personKeys.some((key) => seenPeople.has(key))) continue;
          for (const key of personKeys) seenPeople.add(key);
          const jid =candidateJid && isPrivateJid(candidateJid) ? candidateJid : `${member.contact.phoneE164.replace(/\D/g, "")}@s.whatsapp.net`;
          contactsByRegion.set(regionNumber, (contactsByRegion.get(regionNumber) ?? 0) + 1);
          contactTargets.push({ instanceId: instance.id, accountIdentityJid: accountJid, contactId: member.contact.id, jid, phoneE164: member.contact.phoneE164, recipientIdentity: jid, renderedText: this.render(template, link, instance, ""), ordinal: contactTargets.filter((target) => target.instanceId === instance.id).length + 1, sequence: contactTargets.length + 1, roundNumber: 0 });
        }
      }
      if (contactTargets.length === 0) throw new DomainError("As contas selecionadas não possuem contatos privados elegíveis.", "MULTI_REGION_NO_ELIGIBLE_CONTACTS");
      if (input.expectedTargetCount !== undefined && contactTargets.length > input.expectedTargetCount) {
        throw new DomainError(
          "O snapshot de destinatários não corresponde à seleção confirmada.",
          "MULTI_REGION_TARGET_SNAPSHOT_INCONSISTENT",
        );
      }
    }
    const campaign = await this.db.multiRegionCampaign.create({
      data: {
        createdBy: requestedBy,
        mode: mode === "contacts" ? "CONTACTS" : "GROUPS",
        template,
        ...(link ? { link } : {}),
        intervalMs,
        accountIntervalMs,
        ...(mode === "contacts" ? { contactsPerRound, roundCooldownMs, ...(input.askConsent ? { askConsent: true } : {}), ...(input.autoAdjust ? { autoAdjust: true, ...(input.autoRestHours ? { autoRestHours: input.autoRestHours } : {}) } : {}) } : {}),
        ...(media ? { mediaData: Buffer.from(media.data) as unknown as Uint8Array<ArrayBuffer>, mediaMimeType: media.mimeType, mediaKind: media.mediaKind, audioMode: media.audioMode, ...(media.fileName ? { mediaFileName: media.fileName } : {}) } : {}),
        ...(targets.length > 0 ? { targets: { create: targets.map((target) => ({ ...target })) } } : {}),
        ...(contactTargets.length > 0 ? { contactTargets: { create: contactTargets.map((target) => ({ ...target })) } } : {}),
        ...(contactTargets.length > 0 ? { checkpoints: { create: [...new Set(contactTargets.map((target) => target.instanceId))].map((instanceId) => ({ instanceId })) } } : {}),
        ...(contactTargets.length > 0 ? {
          regions: {
            create: [...contactsByRegion.entries()].map(([regionNumber, contactCount]) => ({
              regionNumber,
              city: regionCity.get(regionNumber) ?? null,
              totalTargets: contactCount,
              remainingTargets: contactCount,
            })),
          },
        } : {}),
      },
      select: { id: true, status: true, mode: true, template: true, link: true, intervalMs: true, accountIntervalMs: true, contactsPerRound: true, roundCooldownMs: true, mediaMimeType: true, mediaKind: true, audioMode: true, targets: { orderBy: { createdAt: "asc" }, select: { id: true, instanceId: true, groupId: true, groupName: true, renderedText: true, status: true } }, contactTargets: { orderBy: { sequence: "asc" }, select: { id: true, instanceId: true, contactId: true, jid: true, phoneE164: true, recipientIdentity: true, renderedText: true, status: true, sequence: true, roundNumber: true } } },
    });
    await saveExtraAttachments(this.db, "MULTI_REGION", campaign.id, extraMedia);
    await this.audit.record({ event: "multi_region.draft_created", multiRegionCampaignId: campaign.id, correlationId: requestedBy, payload: { campaignId: campaign.id, mode, instances: instanceIds.length, targets: targets.length + contactTargets.length, audienceScopedTargets: audienceSelectionCounts.audience, allEligibleTargets: audienceSelectionCounts.allEligible, intervalMs, extraAttachments: extraMedia.length } });
    return { ...campaign, accounts: instances.map((instance) => {
      const accountJid = contexts.get(instance.id)?.accountIdentity;
      return { code: instance.code, city: instance.city, regionNumber: instance.regionNumber, slot: instance.slot, groupCount: mode === "groups" ? (input.groupSelections?.find((selection) => selection.instanceId === instance.id)?.groupIds.length ?? 0) : accountJid ? instance.defaultGroups.filter((group) => group.sourceAccountJid === accountJid).length : 0 };
    }), groups: targets.length, contacts: contactTargets.length };
  }

  public async publish(campaignId: string, requestedBy: string): Promise<{ campaignId: string; queued: number; skipped: number; skippedByReason: Record<string, number> }> {
    await this.assertCampaignCurrent(campaignId);
    const campaign = await this.db.multiRegionCampaign.findUnique({ where: { id: campaignId }, select: { id: true, mode: true, status: true, autoAdjust: true, autoRestHours: true, intervalMs: true, accountIntervalMs: true, contactsPerRound: true, roundCooldownMs: true, targets: { orderBy: { createdAt: "asc" }, select: { id: true, instanceId: true, status: true } }, contactTargets: { orderBy: { sequence: "asc" }, select: { id: true, instanceId: true, status: true, sequence: true } } } });
    if (!campaign) throw new DomainError("Campanha multi-região não encontrada.", "MULTI_REGION_NOT_FOUND");
    if (campaign.status !== "DRAFT") throw new DomainError("Esta campanha multi-região já foi processada.", "MULTI_REGION_NOT_DRAFT");
    await this.db.$transaction([
      this.db.multiRegionCampaign.update({ where: { id: campaignId }, data: { status: "RUNNING", startedAt: this.clock(), completedAt: null, currentRound: 1, currentRegionIndex: 0, roundStartedAt: this.clock(), roundFinishedAt: null, nextRoundAt: null } }),
      this.db.multiRegionCampaignTarget.updateMany({ where: { campaignId, status: "DRAFT" }, data: { status: "QUEUED", queuedAt: new Date(), errorCode: null, errorDetail: null } }),
      // Contacts and groups are separate target tables.  Leaving contacts in
      // DRAFT makes their jobs no-ops because processContact only claims
      // QUEUED targets.
      this.db.multiRegionContactTarget.updateMany({ where: { campaignId, status: "DRAFT" }, data: { status: "QUEUED", queuedAt: new Date(), startedAt: null, errorCode: null, errorDetail: null, lastError: null } }),
    ]);
    const targets = campaign.mode === "CONTACTS" ? campaign.contactTargets : campaign.targets;
    const auto = campaign.mode !== "CONTACTS"
      ? { skipped: 0, skippedByReason: {} }
      : campaign.autoAdjust
        ? await this.applyAutoRules(campaignId, requestedBy, campaign.autoRestHours)
        : await this.applyStandingRules(campaignId, requestedBy);
    if (campaign.mode === "CONTACTS") {
      this.laneWakes.delete(campaignId);
      await this.scheduleContactLanes(campaignId, requestedBy);
    } else {
      const counters = new Map<string, number>();
      for (const target of targets) {
        const ordinal = counters.get(target.instanceId) ?? 0;
        const delay = ordinal * campaign.intervalMs;
        counters.set(target.instanceId, ordinal + 1);
        const jobId = await this.queue.enqueue(
          { kind: "multi-region", campaignId, targetId: target.id, instanceId: target.instanceId, requestedBy },
          delay,
        );
        await this.audit.record({
          event: "multi_region.target.job_queued",
          multiRegionCampaignId: campaignId,
          instanceId: target.instanceId,
          correlationId: requestedBy,
          payload: { targetId: target.id, jobId, mode: campaign.mode, delayMs: delay },
        });
      }
    }
    await this.audit.record({ event: "multi_region.queued", multiRegionCampaignId: campaignId, correlationId: requestedBy, payload: { campaignId, queued: targets.length, mode: campaign.mode, intervalMs: campaign.intervalMs, contactsPerRound: campaign.contactsPerRound, roundCooldownMs: campaign.roundCooldownMs } });
    return { campaignId, queued: targets.length - auto.skipped, ...auto };
  }

  /**
   * Automatic mode, when the campaign starts: drops contacts who asked to stop,
   * rest or never answer, and holds each chip to the volume its history allows.
   */
  private async applyAutoRules(campaignId: string, requestedBy: string, restHours: number | undefined): Promise<{ skipped: number; skippedByReason: Record<string, number> }> {
    const now = this.clock();
    const days = (count: number) => new Date(now.getTime() - count * 24 * 60 * 60_000);
    const targets = await this.db.multiRegionContactTarget.findMany({
      where: { campaignId, status: "QUEUED" },
      select: { id: true, instanceId: true, accountIdentityJid: true, contactId: true, sequence: true, instance: { select: { regionNumber: true } } },
    });
    const instanceIds = [...new Set(targets.map((target) => target.instanceId))];
    // The history belongs to the number, not the slot: a new number replacing
    // a banned one starts from zero.
    const accountByInstance = new Map(targets.map((target) => [target.instanceId, target.accountIdentityJid]));
    const contactIds = [...new Set(targets.map((target) => target.contactId).filter((id): id is string => Boolean(id)))];
    const [allSends, replies, holds, slots] = await Promise.all([
      this.db.multiRegionContactTarget.findMany({
        where: { instanceId: { in: instanceIds }, status: "SENT", sentAt: { gte: days(30) }, campaignId: { not: campaignId } },
        select: { instanceId: true, accountIdentityJid: true, contactId: true, sentAt: true },
      }),
      this.db.inboundMessage.findMany({
        where: { instanceId: { in: instanceIds }, contactId: { in: contactIds }, fromMe: false, timestamp: { gte: days(30) } },
        orderBy: { timestamp: "desc" },
        select: { instanceId: true, contactId: true, timestamp: true, text: true },
      }),
      this.db.auditLog.findMany({
        where: { event: "instance.multi_send_held", instanceId: { in: instanceIds }, createdAt: { gte: days(14) } },
        select: { instanceId: true, createdAt: true },
      }),
      this.db.instance.findMany({ where: { id: { in: instanceIds } }, select: { id: true, accountIdentityChangedAt: true } }),
    ]);
    const sends = allSends.filter((send) => send.accountIdentityJid === accountByInstance.get(send.instanceId));
    const numberSince = new Map(slots.map((slot) => [slot.id, slot.accountIdentityChangedAt]));
    const key = (instanceId: string, contactId: string | null) => `${instanceId}:${contactId ?? ""}`;
    const sentAtByContact = new Map<string, Date[]>();
    for (const send of sends) {
      if (!send.sentAt) continue;
      const rows = sentAtByContact.get(key(send.instanceId, send.contactId)) ?? [];
      rows.push(send.sentAt);
      sentAtByContact.set(key(send.instanceId, send.contactId), rows);
    }
    // Newest first, so the first reply seen for a contact is the latest one.
    const lastReply = new Map<string, { timestamp: Date; text: string | null }>();
    for (const reply of replies) if (!lastReply.has(key(reply.instanceId, reply.contactId))) lastReply.set(key(reply.instanceId, reply.contactId), reply);
    const strikes = new Map<string, number>();
    for (const hold of holds) {
      const since = hold.instanceId ? numberSince.get(hold.instanceId) : null;
      if (hold.instanceId && (!since || hold.createdAt >= since)) strikes.set(hold.instanceId, (strikes.get(hold.instanceId) ?? 0) + 1);
    }

    const skips = new Map<string, Array<{ id: string; regionNumber: number | null }>>();
    const optedOut = new Set<string>();
    const skip = (reason: string, target: (typeof targets)[number]) => {
      const rows = skips.get(reason) ?? [];
      rows.push({ id: target.id, regionNumber: target.instance?.regionNumber ?? null });
      skips.set(reason, rows);
    };
    for (const instanceId of instanceIds) {
      const chipSends = sends.filter((send) => send.instanceId === instanceId && send.sentAt);
      const recent = chipSends.filter((send) => send.sentAt! >= days(14));
      const health = {
        sent: recent.length,
        replied: recent.filter((send) => {
          const reply = lastReply.get(key(instanceId, send.contactId));
          return Boolean(reply && reply.timestamp > send.sentAt!);
        }).length,
        sendingDays: new Set(chipSends.map((send) => send.sentAt!.toISOString().slice(0, 10))).size,
        strikes: strikes.get(instanceId) ?? 0,
      };
      const dailyLimit = autoDailyLimit(health);
      let remaining = Math.min(autoCampaignShare(dailyLimit), Math.max(0, dailyLimit - chipSends.filter((send) => send.sentAt! >= days(1)).length));
      await this.db.instance.updateMany({ where: { id: instanceId }, data: { multiSendAutoPacePercent: autoPacePercent(health) } });
      const repliedRank = (target: (typeof targets)[number]) => (lastReply.has(key(instanceId, target.contactId)) ? 0 : 1);
      const lastSentAt = (target: (typeof targets)[number]) => Math.max(0, ...(sentAtByContact.get(key(instanceId, target.contactId)) ?? []).map((date) => date.getTime()));
      // When the limit doesn't reach everyone: first who talks to the chip, then
      // who went longest without a campaign, so a big list rotates by itself.
      const chipTargets = targets.filter((target) => target.instanceId === instanceId).sort((left, right) => repliedRank(left) - repliedRank(right) || lastSentAt(left) - lastSentAt(right) || left.sequence - right.sequence);
      for (const target of chipTargets) {
        const reply = lastReply.get(key(instanceId, target.contactId));
        if (isOptOutReply(reply?.text)) {
          if (target.contactId) optedOut.add(target.contactId);
          skip("OPTED_OUT_BY_REPLY", target);
          continue;
        }
        const reason = audienceSkipReason({ sentAt: sentAtByContact.get(key(instanceId, target.contactId)) ?? [], lastReplyAt: reply?.timestamp ?? null }, now, restHours);
        if (reason) skip(reason, target);
        else if (remaining <= 0) skip("AUTO_DAILY_LIMIT", target);
        else remaining -= 1;
      }
    }
    if (optedOut.size > 0) await this.db.contact.updateMany({ where: { id: { in: [...optedOut] }, consentStatus: { not: "OPTED_OUT" } }, data: { consentStatus: "OPTED_OUT", optedOutAt: now } });
    for (const [reason, rows] of skips) await this.skipContactTargets(campaignId, rows, reason);
    const skippedByReason = Object.fromEntries([...skips].map(([reason, rows]) => [reason, rows.length]));
    const skipped = [...skips.values()].reduce((total, rows) => total + rows.length, 0);
    await this.audit.record({ event: "multi_region.auto_adjusted", multiRegionCampaignId: campaignId, correlationId: requestedBy, payload: { skipped, skippedByReason } });
    return { skipped, skippedByReason };
  }

  /**
   * Writing "sair" no longer removes anyone (client's choice): people leave
   * only by answering "Não" on the optional poll.
   */
  private async applyStandingRules(campaignId: string, requestedBy: string): Promise<{ skipped: number; skippedByReason: Record<string, number> }> {
    return this.applyNewChipLimit(campaignId, requestedBy);
  }

  /** Always on: a number that wasn't sending starts small and grows day by day. */
  private async applyNewChipLimit(campaignId: string, requestedBy: string): Promise<{ skipped: number; skippedByReason: Record<string, number> }> {
    const now = this.clock();
    const days = (count: number) => new Date(now.getTime() - count * 24 * 60 * 60_000);
    const targets = await this.db.multiRegionContactTarget.findMany({
      where: { campaignId, status: "QUEUED" },
      select: { id: true, instanceId: true, accountIdentityJid: true, sequence: true, instance: { select: { regionNumber: true } } },
    });
    const instanceIds = [...new Set(targets.map((target) => target.instanceId))];
    const sends = await this.db.multiRegionContactTarget.findMany({
      where: { instanceId: { in: instanceIds }, status: "SENT", sentAt: { gte: days(30) }, campaignId: { not: campaignId } },
      select: { instanceId: true, accountIdentityJid: true, sentAt: true },
    });
    const rows: Array<{ id: string; regionNumber: number | null }> = [];
    for (const instanceId of instanceIds) {
      const chipTargets = targets.filter((target) => target.instanceId === instanceId).sort((left, right) => left.sequence - right.sequence);
      const chipSends = sends.filter((send) => send.instanceId === instanceId && send.accountIdentityJid === chipTargets[0]?.accountIdentityJid && send.sentAt);
      const sendingDays = new Set(chipSends.map((send) => send.sentAt!.toISOString().slice(0, 10))).size;
      if (sendingDays >= AUTO_WARM_SENDING_DAYS) continue;
      const dailyLimit = autoDailyLimit({ sent: 0, replied: 0, sendingDays, strikes: 0 });
      const allowed = Math.min(autoCampaignShare(dailyLimit), Math.max(0, dailyLimit - chipSends.filter((send) => send.sentAt! >= days(1)).length));
      rows.push(...chipTargets.slice(allowed).map((target) => ({ id: target.id, regionNumber: target.instance?.regionNumber ?? null })));
    }
    if (rows.length === 0) return { skipped: 0, skippedByReason: {} };
    await this.skipContactTargets(campaignId, rows, "NEW_CHIP_LIMIT");
    await this.audit.record({ event: "multi_region.new_chip_limited", multiRegionCampaignId: campaignId, correlationId: requestedBy, payload: { skipped: rows.length } });
    return { skipped: rows.length, skippedByReason: { NEW_CHIP_LIMIT: rows.length } };
  }

  /** After the promotion, never in its place: a failure here doesn't touch the send. */
  private async askConsentIfDue(job: MultiRegionContactJob, contactId: string | null, sendJid: string): Promise<void> {
    if (!contactId || !this.sessions.sendConsentPoll) return;
    try {
      const asked = await this.db.consentPoll.count({ where: { campaignId: job.campaignId, instanceId: job.instanceId } });
      if (asked >= CONSENT_POLLS_PER_CHIP) return;
      const recent = await this.db.consentPoll.findFirst({
        where: { contactId, OR: [{ answer: { not: null } }, { createdAt: { gte: new Date(this.clock().getTime() - CONSENT_REPEAT_DAYS * 24 * 60 * 60_000) } }] },
        select: { id: true },
      });
      if (recent) return;
      await new Promise((resolve) => setTimeout(resolve, CONSENT_POLL_GAP_MS));
      await this.sessions.sendConsentPoll(job.instanceId, { jid: sendJid, contactId, campaignId: job.campaignId });
    } catch (error) {
      await this.audit.record({ event: "multi_region.consent_poll_failed", level: "WARN", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, payload: { message: error instanceof Error ? error.message : "falha" } });
    }
  }

  private async skipContactTargets(campaignId: string, rows: ReadonlyArray<{ id: string; regionNumber: number | null }>, reason: string): Promise<void> {
    const detail = reason === "AUTO_CAMPAIGN_EXPIRED" || reason === "CHIP_OUT"
      ? "O chip caiu e o que faltava foi tirado da fila. Ele volta a enviar na próxima campanha."
      : "Ajuste automático: este contato não foi enviado nesta campanha.";
    await this.db.multiRegionContactTarget.updateMany({
      where: { id: { in: rows.map((row) => row.id) }, status: "QUEUED" },
      data: { status: "SKIPPED", failedAt: new Date(), errorCode: reason, errorDetail: detail, lastError: detail },
    });
    const perRegion = new Map<number, number>();
    for (const row of rows) if (row.regionNumber !== null) perRegion.set(row.regionNumber, (perRegion.get(row.regionNumber) ?? 0) + 1);
    for (const [regionNumber, count] of perRegion) {
      await this.db.multiRegionCampaignRegion.updateMany({
        where: { campaignId, regionNumber },
        data: { processedTargets: { increment: count }, remainingTargets: { decrement: count }, skippedTargets: { increment: count } },
      });
    }
  }

  public async control(
    campaignId: string,
    action: "pause" | "resume" | "stop" | "retry-failed",
    requestedBy: string,
  ): Promise<void> {
    // Pause/stop must always work. A contact campaign checks each chip while
    // sending, so resume/retry do not require every chip to be connected;
    // group campaigns keep the full-account check.
    if (action === "resume" || action === "retry-failed") {
      const current = await this.db.multiRegionCampaign.findUnique({ where: { id: campaignId }, select: { mode: true } });
      if (current?.mode !== "CONTACTS") await this.assertCampaignCurrent(campaignId);
    }
    if (action === "pause") {
      const changed = await this.db.multiRegionCampaign.updateMany({
        where: { id: campaignId, status: "RUNNING" },
        data: { status: "PAUSED" },
      });
      if (changed.count !== 1)
        throw new DomainError("Somente campanhas multi-região em execução podem ser pausadas.", "MULTI_REGION_NOT_RUNNING");
      await this.audit.record({ event: "multi_region.paused", multiRegionCampaignId: campaignId, correlationId: requestedBy });
      return;
    }

    if (action === "stop") {
      const changed = await this.db.$transaction(async (tx) => {
        const campaign = await tx.multiRegionCampaign.updateMany({
          where: { id: campaignId, status: { in: ["RUNNING", "PAUSED"] } },
          data: { status: "STOPPED", completedAt: new Date() },
        });
        if (campaign.count !== 1) return 0;
        const data = {
          status: "CANCELLED" as const,
          errorCode: "CAMPAIGN_STOPPED",
          errorDetail: "Cancelado antes do transporte.",
        };
        await tx.multiRegionCampaignTarget.updateMany({
          where: { campaignId, status: { in: ["DRAFT", "QUEUED"] } },
          data,
        });
        await tx.multiRegionContactTarget.updateMany({
          where: { campaignId, status: { in: ["DRAFT", "QUEUED"] } },
          data,
        });
        return 1;
      });
      if (changed !== 1)
        throw new DomainError("Somente campanhas multi-região ativas podem ser canceladas.", "MULTI_REGION_NOT_ACTIVE");
      await this.audit.record({ event: "multi_region.stopped", multiRegionCampaignId: campaignId, correlationId: requestedBy });
      return;
    }

    const campaign = await this.db.multiRegionCampaign.findUnique({
      where: { id: campaignId },
      select: { id: true, status: true, mode: true, intervalMs: true, accountIntervalMs: true, nextRoundAt: true },
    });
    if (!campaign)
      throw new DomainError("Campanha multi-região não encontrada.", "MULTI_REGION_NOT_FOUND");
    const mode = campaign.mode === "CONTACTS" ? "CONTACTS" : "GROUPS";

    if (action === "retry-failed") {
      const failedContactTargets = mode === "CONTACTS"
        ? await this.db.multiRegionContactTarget.findMany({ where: { campaignId, status: "FAILED" }, select: { instance: { select: { regionNumber: true } } } })
        : [];
      const retried = mode === "CONTACTS"
        ? await this.db.multiRegionContactTarget.updateMany({
            where: { campaignId, status: "FAILED" },
        data: { status: "QUEUED", roundNumber: 0, queuedAt: new Date(), startedAt: null, processingAt: null, errorCode: null, errorDetail: null, lastError: null },
          })
        : await this.db.multiRegionCampaignTarget.updateMany({
            where: { campaignId, status: "FAILED" },
            data: { status: "QUEUED", queuedAt: new Date(), processingAt: null, errorCode: null, errorDetail: null },
          });
      if (retried.count === 0)
        throw new DomainError("Esta campanha não possui falhas determinísticas para repetir.", "MULTI_REGION_NO_FAILED_TARGETS");
      await this.db.multiRegionCampaign.update({
        where: { id: campaignId },
        data: { status: "RUNNING", completedAt: null, currentRound: { increment: 1 }, currentRegionIndex: 0, roundStartedAt: new Date(), roundFinishedAt: null, nextRoundAt: null },
      });
      if (mode === "CONTACTS") {
        const byRegion = new Map<number, number>();
        for (const target of failedContactTargets) {
          if (target.instance.regionNumber === null) continue;
          byRegion.set(target.instance.regionNumber, (byRegion.get(target.instance.regionNumber) ?? 0) + 1);
        }
        for (const [regionNumber, amount] of byRegion) {
          await this.db.multiRegionCampaignRegion.updateMany({ where: { campaignId, regionNumber }, data: { remainingTargets: { increment: amount }, roundSentCount: 0, status: "PENDING", nextRoundAt: null } });
        }
      }
      await this.enqueueQueuedTargets(campaignId, mode, campaign.intervalMs, requestedBy);
      await this.audit.record({ event: "multi_region.failed_targets_retried", multiRegionCampaignId: campaignId, correlationId: requestedBy, payload: { targets: retried.count } });
      return;
    }

    if (campaign.status !== "PAUSED")
      throw new DomainError("Somente campanhas multi-região pausadas podem ser retomadas.", "MULTI_REGION_NOT_PAUSED");
    await this.db.multiRegionCampaign.update({
      where: { id: campaignId },
      // A person resumed it: the wait to drop leftovers counts from here.
      data: { status: "RUNNING", completedAt: null, roundStartedAt: this.clock() },
    });
    await this.enqueueQueuedTargets(campaignId, mode, campaign.intervalMs, requestedBy);
    await this.audit.record({ event: "multi_region.resumed", multiRegionCampaignId: campaignId, correlationId: requestedBy });
  }

  public async process(job: MultiRegionCampaignJob): Promise<void> {
    const target = await this.db.multiRegionCampaignTarget.findUnique({ where: { id: job.targetId }, select: { id: true, instanceId: true, accountIdentityJid: true, groupId: true, groupName: true, renderedText: true, status: true, campaign: { select: { id: true, status: true, mediaData: true, mediaMimeType: true, mediaFileName: true, audioMode: true } } } });
    if (!target || target.instanceId !== job.instanceId || target.campaign.id !== job.campaignId || target.status !== "QUEUED") return;
    const liveGroupAccount = this.sessions.liveAccountIdentity(job.instanceId);
    if (!liveGroupAccount.connected || !liveGroupAccount.jid || target.accountIdentityJid !== liveGroupAccount.jid) {
      await this.db.multiRegionCampaignTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { status: "SKIPPED", failedAt: new Date(), errorCode: "ACCOUNT_IDENTITY_CHANGED", errorDetail: "A conta WhatsApp atual não é a conta que criou este alvo." } });
      return;
    }
    if (["CANCELLED", "COMPLETED", "FAILED", "STOPPED", "PAUSED"].includes(target.campaign.status)) return;
    const claimed = await this.db.multiRegionCampaignTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { status: "PROCESSING", processingAt: new Date(), errorCode: null, errorDetail: null } });
    if (claimed.count === 0) return;
    if (!(await this.confirmTransport(job.campaignId, target.id, "group", job))) return;
    const media = target.campaign.mediaData && target.campaign.mediaMimeType ? { data: Buffer.from(target.campaign.mediaData), mimeType: target.campaign.mediaMimeType as GroupMedia["mimeType"], fileName: target.campaign.mediaFileName, audioMode: target.campaign.audioMode as GroupMedia["audioMode"] } : undefined;
    try {
      await this.audit.record({ event: "multi_region.target.provider_called", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "group" } });
      const result = await this.sessions.sendGroupMessage(job.instanceId, target.groupId, target.renderedText, media);
      if (!result.messageId?.trim()) throw new DomainError("O provedor não retornou uma identificação de mensagem.", "PROVIDER_MESSAGE_ID_MISSING");
      await this.audit.record({ event: "multi_region.target.provider_returned", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "group", providerMessageId: result.messageId } });
      await this.db.multiRegionCampaignTarget.update({ where: { id: target.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: result.messageId } });
      const extras = media ? await loadExtraAttachments(this.db, "MULTI_REGION", job.campaignId) : [];
      const extraFailures = await sendExtraAttachments(extras, (extra) => this.sessions.sendGroupMessage(job.instanceId, target.groupId, "", extra));
      await this.audit.record({ event: "multi_region.target.sent", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "group", extraAttachments: extras.length, extraFailures } });
      await this.refreshStatus(job.campaignId);
    } catch (error) {
      if (error instanceof DomainError && error.retryable) {
        await this.db.multiRegionCampaignTarget.update({ where: { id: target.id }, data: { status: "QUEUED", queuedAt: new Date(), processingAt: null, errorCode: error.code, errorDetail: error.message } });
        throw error;
      }
      await this.db.multiRegionCampaignTarget.update({ where: { id: target.id }, data: { status: "FAILED", failedAt: new Date(), errorCode: error instanceof DomainError ? error.code : "MULTI_REGION_FAILED", errorDetail: error instanceof Error ? error.message : "Falha desconhecida" } });
      await this.refreshStatus(job.campaignId);
    }
  }

  public async processContact(job: MultiRegionContactJob): Promise<void> {
    const target = await this.db.multiRegionContactTarget.findUnique({ where: { id: job.targetId }, select: { id: true, instanceId: true, accountIdentityJid: true, contactId: true, ordinal: true, roundNumber: true, jid: true, phoneE164: true, recipientIdentity: true, canonicalJid: true, pnJid: true, lid: true, resolvedSendJid: true, resolutionSource: true, renderedText: true, status: true, instance: { select: { regionNumber: true, multiSendHoldReason: true, multiSendHoldUntil: true } }, campaign: { select: { id: true, status: true, askConsent: true, contactsPerRound: true, roundCooldownMs: true, mediaData: true, mediaMimeType: true, mediaFileName: true, audioMode: true } } } });
    if (!target || target.instanceId !== job.instanceId || target.campaign.id !== job.campaignId || target.status !== "QUEUED") return;
    // Not (or no longer) given to this chip's lane: an old job is a no-op.
    if (target.roundNumber === 0) return;
    // Restricted chip: the scheduler below takes it out of the queue and the others go on.
    if (isMultiSendHeld(target.instance, this.clock())) {
      await this.db.multiRegionContactTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { roundNumber: 0 } });
      await this.scheduleContactLanes(job.campaignId, job.requestedBy);
      return;
    }
    const liveContactAccount = this.sessions.liveAccountIdentity(job.instanceId);
    if (!liveContactAccount.connected || !liveContactAccount.jid || target.accountIdentityJid !== liveContactAccount.jid) {
      if (!liveContactAccount.connected) {
        // Offline chip: the contact goes back to the chip's list (sent if the
        // chip returns in a few minutes) and the other chips' lanes continue.
        await this.db.multiRegionContactTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { roundNumber: 0 } });
        await this.scheduleContactLanes(job.campaignId, job.requestedBy);
        return;
      }
      await this.db.multiRegionContactTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { status: "SKIPPED", failedAt: new Date(), errorCode: "ACCOUNT_IDENTITY_CHANGED", errorDetail: "A conta WhatsApp atual não é a conta que criou este alvo.", lastError: "A conta WhatsApp atual não é a conta que criou este alvo." } });
      await this.advanceContactRound(job.campaignId, target.instance.regionNumber, job.instanceId, job.requestedBy, "SKIPPED");
      return;
    }
    if (["CANCELLED", "COMPLETED", "FAILED", "STOPPED", "PAUSED"].includes(target.campaign.status)) return;
    const startedAt = new Date();
    const claimed = await this.db.multiRegionContactTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { status: "PROCESSING", startedAt, processingAt: startedAt, attempts: { increment: 1 }, errorCode: null, errorDetail: null, lastError: null } });
    if (claimed.count === 0) return;
    if (!(await this.confirmTransport(job.campaignId, target.id, "contact", job))) return;
    let delivered = false;
    try {
      const media = target.campaign.mediaData && target.campaign.mediaMimeType ? { data: Buffer.from(target.campaign.mediaData), mimeType: target.campaign.mediaMimeType as GroupMedia["mimeType"], fileName: target.campaign.mediaFileName, audioMode: target.campaign.audioMode as GroupMedia["audioMode"] } : undefined;
      const extraMedia = media ? await loadExtraAttachments(this.db, "MULTI_REGION", job.campaignId) : [];
      const send = await this.privateSender.send({
        instanceId: job.instanceId,
        campaignId: job.campaignId,
        targetId: target.id,
        contactId: target.contactId,
        phoneE164: target.phoneE164,
        text: target.renderedText,
        idempotencyKey: `multi-region:${job.campaignId}:${job.instanceId}:${target.id}`,
        ...(media ? { media } : {}),
        onResolved: async (resolved) => {
          await this.assertFirstMessageToPerson(job.campaignId, target.id, recipientAddresses(resolved));
          await this.audit.record({
            event: "multi_region.target.provider_called",
            multiRegionCampaignId: job.campaignId,
            instanceId: job.instanceId,
            correlationId: job.requestedBy,
            payload: {
              targetId: target.id,
              kind: "contact",
              resolvedSendJid: resolved.sendJid,
              source: resolved.source,
            },
          });
        },
      });
      const resolution = send.resolution;
      await this.db.multiRegionContactTarget.update({
        where: { id: target.id },
        data: {
          recipientIdentity: resolution.canonicalJid ?? target.jid,
          canonicalJid: resolution.canonicalJid,
          pnJid: resolution.pnJid,
          lid: resolution.lid,
          resolvedSendJid: resolution.sendJid,
          resolutionSource: resolution.source,
          resolvedAt: new Date(),
        },
      });
      await this.audit.record({
        event: "multi_region.target.recipient_resolved",
        multiRegionCampaignId: job.campaignId,
        instanceId: job.instanceId,
        correlationId: job.requestedBy,
        payload: {
          targetId: target.id,
          kind: "contact",
          resolved: resolution.resolved,
          source: resolution.source,
          canonicalJid: resolution.canonicalJid,
          pnJid: resolution.pnJid,
          lid: resolution.lid,
          reason: resolution.reason,
        },
      });
      if (!resolution.resolved || !resolution.sendJid) {
        const reason = resolution.reason ?? "RECIPIENT_NOT_RESOLVED";
        await this.db.multiRegionContactTarget.update({
          where: { id: target.id },
          data: {
            status: "SKIPPED",
            processingAt: null,
            failedAt: new Date(),
            errorCode: reason,
            errorDetail: "Destinatário não pôde ser resolvido na sessão WhatsApp; nenhuma mensagem foi enviada.",
            lastError: "Destinatário não pôde ser resolvido na sessão WhatsApp; nenhuma mensagem foi enviada.",
          },
        });
        await this.audit.record({
          event: "multi_region.target.skipped",
          level: "WARN",
          multiRegionCampaignId: job.campaignId,
          instanceId: job.instanceId,
          correlationId: job.requestedBy,
          payload: { targetId: target.id, kind: "contact", errorCode: reason },
        });
        await this.advanceContactRound(job.campaignId, target.instance.regionNumber, job.instanceId, job.requestedBy, "SKIPPED");
        await this.refreshStatus(job.campaignId);
        return;
      }
      const result = send.result;
      if (!result) throw new DomainError("O provedor não retornou um resultado de transporte.", "PROVIDER_RESULT_MISSING");
      await this.audit.record({ event: "multi_region.target.provider_returned", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "contact", providerMessageId: result.messageId, resolvedSendJid: resolution.sendJid, source: resolution.source } });
      await this.db.multiRegionContactTarget.update({ where: { id: target.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: result.messageId, errorCode: null, errorDetail: null, lastError: null } });
      delivered = true;
      if (extraMedia.length) {
        const extraFailures = await this.privateSender.sendExtraMedia(job.instanceId, resolution.sendJid, `multi-region:${job.campaignId}:${job.instanceId}:${target.id}`, extraMedia);
        await this.audit.record({ event: "multi_region.target.extra_attachments", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, sent: extraMedia.length - extraFailures, failed: extraFailures } });
      }
      if (target.campaign.askConsent) await this.askConsentIfDue(job, target.contactId, resolution.sendJid);
      await this.db.multiRegionCampaignCheckpoint.updateMany({ where: { campaignId: job.campaignId, instanceId: job.instanceId, lastProcessedOrdinal: { lt: target.ordinal } }, data: { lastProcessedOrdinal: target.ordinal, lastBatchAt: new Date() } });
      await this.audit.record({ event: "multi_region.target.sent", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "contact" } });
      await this.advanceContactRound(job.campaignId, target.instance.regionNumber, job.instanceId, job.requestedBy, "SENT");
      await this.refreshStatus(job.campaignId);
    } catch (error) {
      // The message already left: anything failing now must never send it again.
      if (delivered) {
        await this.audit.record({ event: "multi_region.target.after_send_failed", level: "WARN", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, message: error instanceof Error ? error.message : "falha" } }).catch(() => undefined);
        await this.scheduleContactLanes(job.campaignId, job.requestedBy, job.instanceId).catch(() => undefined);
        return;
      }
      if (error instanceof DuplicateRecipientError) {
        const errorDetail = "Esta pessoa já recebeu esta campanha por outro cadastro ou outro chip.";
        await this.db.multiRegionContactTarget.update({ where: { id: target.id }, data: { status: "SKIPPED", failedAt: new Date(), processingAt: null, errorCode: "DUPLICATE_RECIPIENT", errorDetail, lastError: errorDetail } });
        await this.audit.record({ event: "multi_region.target.skipped", level: "WARN", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "contact", errorCode: "DUPLICATE_RECIPIENT" } });
        await this.advanceContactRound(job.campaignId, target.instance.regionNumber, job.instanceId, job.requestedBy, "SKIPPED");
        await this.refreshStatus(job.campaignId);
        return;
      }
      this.releaseRecipient(job.campaignId, target.id);
      if (error instanceof SessionUnavailableError) {
        const errorDetail = "A conta desconectou antes do transporte; os demais slots da campanha continuarão conforme a fila.";
        const failedAt = new Date();
        await this.db.multiRegionContactTarget.update({
          where: { id: target.id },
          data: {
            status: "FAILED",
            processingAt: null,
            failedAt,
            errorCode: error.code,
            errorDetail,
            lastError: errorDetail,
          },
        });
        await this.audit.record({
          event: "multi_region.target.failed",
          level: "ERROR",
          multiRegionCampaignId: job.campaignId,
          instanceId: job.instanceId,
          correlationId: job.requestedBy,
          payload: {
            targetId: target.id,
            kind: "contact",
            errorCode: error.code,
            scope: "instance",
          },
        });
        await this.advanceContactRound(job.campaignId, target.instance.regionNumber, job.instanceId, job.requestedBy, "FAILED");
        await this.refreshStatus(job.campaignId);
        return;
      }
      if (error instanceof DomainError && error.retryable) {
        await this.db.multiRegionContactTarget.update({ where: { id: target.id }, data: { status: "QUEUED", queuedAt: new Date(), startedAt: null, processingAt: null, errorCode: error.code, errorDetail: error.message, lastError: error.message } });
        throw error;
      }
      const errorDetail = error instanceof Error ? error.message : "Falha desconhecida";
      await this.db.multiRegionContactTarget.update({ where: { id: target.id }, data: { status: "FAILED", failedAt: new Date(), errorCode: "MULTI_REGION_CONTACT_FAILED", errorDetail, lastError: errorDetail } });
      await this.audit.record({ event: "multi_region.target.failed", level: "ERROR", multiRegionCampaignId: job.campaignId, instanceId: job.instanceId, correlationId: job.requestedBy, payload: { targetId: target.id, kind: "contact", errorCode: error instanceof DomainError ? error.code : "MULTI_REGION_CONTACT_FAILED" } });
      await this.advanceContactRound(job.campaignId, target.instance.regionNumber, job.instanceId, job.requestedBy, "FAILED");
      await this.refreshStatus(job.campaignId);
    }
  }

  /**
   * Last check, with the real WhatsApp address in hand (two records can turn out
   * to be one person). The claim is taken before any wait, so two chips can't both pass.
   */
  private async assertFirstMessageToPerson(campaignId: string, targetId: string, addresses: string[]): Promise<void> {
    const claims = this.recipientClaims.get(campaignId) ?? new Map<string, string>();
    if (addresses.some((address) => (claims.get(address) ?? targetId) !== targetId)) throw new DuplicateRecipientError();
    for (const address of addresses) claims.set(address, targetId);
    this.recipientClaims.set(campaignId, claims);
    // After a restart the claims are gone; what was sent is in the database.
    const alreadySent = await this.db.multiRegionContactTarget.findFirst({
      where: { campaignId, status: "SENT", id: { not: targetId }, OR: [{ lid: { in: addresses } }, { pnJid: { in: addresses } }, { canonicalJid: { in: addresses } }, { resolvedSendJid: { in: addresses } }] },
      select: { id: true },
    });
    if (alreadySent) throw new DuplicateRecipientError();
  }

  private releaseRecipient(campaignId: string, targetId: string): void {
    const claims = this.recipientClaims.get(campaignId);
    if (!claims) return;
    for (const [address, owner] of claims) if (owner === targetId) claims.delete(address);
  }

  public async recover(): Promise<void> {
    const campaigns = await this.db.multiRegionCampaign.findMany({ where: { status: "RUNNING", OR: [{ targets: { some: { status: { in: ["DRAFT", "QUEUED", "PROCESSING"] } } } }, { contactTargets: { some: { status: { in: ["DRAFT", "QUEUED", "PROCESSING"] } } } }] }, select: { id: true, mode: true, intervalMs: true, accountIntervalMs: true, nextRoundAt: true } });
    for (const campaign of campaigns) {
      await this.db.multiRegionCampaignTarget.updateMany({ where: { campaignId: campaign.id, status: { in: ["DRAFT", "PROCESSING"] } }, data: { status: "QUEUED", queuedAt: new Date(), processingAt: null } });
      await this.db.multiRegionContactTarget.updateMany({ where: { campaignId: campaign.id, status: { in: ["DRAFT", "PROCESSING"] } }, data: { status: "QUEUED", queuedAt: new Date(), processingAt: null } });
      if (campaign.mode === "CONTACTS") await this.ensureContactRegions(campaign.id);
      {
        await this.enqueueQueuedTargets(
          campaign.id,
          campaign.mode === "CONTACTS" ? "CONTACTS" : "GROUPS",
          campaign.intervalMs,
          "startup-recovery",
        );
      }
    }
  }

  public async progress(campaignId: string) {
    const campaign = await this.db.multiRegionCampaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        status: true,
        mode: true,
        template: true,
        intervalMs: true,
        accountIntervalMs: true,
        contactsPerRound: true,
        roundCooldownMs: true,
        currentRound: true,
        currentRegionIndex: true,
        roundStartedAt: true,
        roundFinishedAt: true,
        nextRoundAt: true,
        targets: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            instanceId: true,
            groupId: true,
            groupName: true,
            renderedText: true,
            status: true,
            queuedAt: true,
            processingAt: true,
            sentAt: true,
            failedAt: true,
            errorCode: true,
            errorDetail: true,
            instance: { select: { code: true, city: true, regionNumber: true, slot: true } },
          },
        },
        contactTargets: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            instanceId: true,
            contactId: true,
            jid: true,
            phoneE164: true,
            recipientIdentity: true,
            canonicalJid: true,
            pnJid: true,
            lid: true,
            resolvedSendJid: true,
            resolutionSource: true,
            resolvedAt: true,
            renderedText: true,
            status: true,
            roundNumber: true,
            attempts: true,
            queuedAt: true,
            startedAt: true,
            processingAt: true,
            sentAt: true,
            failedAt: true,
            errorCode: true,
            errorDetail: true,
            lastError: true,
            instance: { select: { code: true, city: true, regionNumber: true, slot: true } },
          },
        },
        checkpoints: {
          select: { instanceId: true, lastProcessedOrdinal: true, lastBatchAt: true },
        },
        regions: {
          orderBy: { regionNumber: "asc" },
          select: {
            regionNumber: true,
            city: true,
            totalTargets: true,
            processedTargets: true,
            sentTargets: true,
            failedTargets: true,
            skippedTargets: true,
            remainingTargets: true,
            roundNumber: true,
            roundSentCount: true,
            status: true,
            nextRoundAt: true,
            lastRoundStartedAt: true,
            lastRoundFinishedAt: true,
          },
        },
      },
    });
    if (!campaign) throw new DomainError("Campanha multi-região não encontrada.", "MULTI_REGION_NOT_FOUND");
    const allTargets = [...campaign.targets, ...campaign.contactTargets];
    const sent = allTargets.filter((target) => target.status === "SENT").length;
    const failed = allTargets.filter((target) => target.status === "FAILED").length;
    const skipped = allTargets.filter((target) => target.status === "SKIPPED").length;
    const cancelled = allTargets.filter((target) => target.status === "CANCELLED").length;
    return {
      ...campaign,
      totals: {
        sent,
        failed,
        skipped,
        cancelled,
        pending: allTargets.length - sent - failed - skipped - cancelled,
        total: allTargets.length,
      },
    };
  }

  private async refreshStatus(campaignId: string): Promise<void> {
    const [groupTargets, contactTargets] = await Promise.all([
      this.db.multiRegionCampaignTarget.findMany({ where: { campaignId }, select: { status: true } }),
      this.db.multiRegionContactTarget.findMany({ where: { campaignId }, select: { status: true } }),
    ]);
    const targets = [...groupTargets, ...contactTargets];
    if (!targets.length || !targets.every((target) => ["SENT", "FAILED", "SKIPPED", "CANCELLED"].includes(target.status))) return;
    const sent = targets.filter((target) => target.status === "SENT").length;
    const cancelled = targets.some((target) => target.status === "CANCELLED");
    const status: CampaignStatus = sent === targets.length
      ? "COMPLETED"
      : cancelled
        ? "STOPPED"
        : targets.some((target) => target.status === "FAILED") || targets.some((target) => target.status === "SKIPPED")
          ? "PARTIAL"
          : "PAUSED";
    await this.db.multiRegionCampaign.updateMany({ where: { id: campaignId, status: { not: "STOPPED" } }, data: { status, completedAt: new Date() } });
  }

  /**
   * The parent can be paused or stopped after a Bull job claims a target.
   * Re-read immediately before the provider boundary and put that claimed
   * target back into a truthful state instead of transporting it.
   */
  private async confirmTransport(
    campaignId: string,
    targetId: string,
    kind: "group" | "contact",
    job: MultiRegionCampaignJob | MultiRegionContactJob,
  ): Promise<boolean> {
    const campaign = await this.db.multiRegionCampaign.findUnique({
      where: { id: campaignId },
      select: { status: true },
    });
    if (campaign?.status === "RUNNING") return true;

    const paused = campaign?.status === "PAUSED";
    const data = paused
      ? { status: "QUEUED" as const, queuedAt: new Date(), processingAt: null }
      : {
          status: "CANCELLED" as const,
          processingAt: null,
          errorCode: "CAMPAIGN_STOPPED",
          errorDetail: "Cancelado antes do transporte.",
        };
    if (kind === "group") {
      await this.db.multiRegionCampaignTarget.updateMany({
        where: { id: targetId, status: "PROCESSING" },
        data,
      });
    } else {
      await this.db.multiRegionContactTarget.updateMany({
        where: { id: targetId, status: "PROCESSING" },
        data,
      });
    }
    await this.audit.record({
      event: "multi_region.target.controlled_before_transport",
      level: "WARN",
      multiRegionCampaignId: campaignId,
      instanceId: job.instanceId,
      correlationId: job.requestedBy,
      payload: { targetId, kind, status: campaign?.status ?? "MISSING" },
    });
    return false;
  }

  private async enqueueQueuedTargets(
    campaignId: string,
    mode: "CONTACTS" | "GROUPS",
    intervalMs: number,
    requestedBy: string,
    delayMs = 0,
  ): Promise<void> {
    if (mode === "CONTACTS") {
      await this.resumeContactLanes(campaignId, requestedBy);
      return;
    }
    const targets = await this.db.multiRegionCampaignTarget.findMany({
      where: { campaignId, status: "QUEUED" },
      orderBy: [{ instanceId: "asc" }, { createdAt: "asc" }],
      select: { id: true, instanceId: true },
    });
    const counters = new Map<string, number>();
    for (const target of targets) {
      const ordinal = counters.get(target.instanceId) ?? 0;
      counters.set(target.instanceId, ordinal + 1);
      const delay = ordinal * intervalMs;
      await this.queue.enqueue(
        { kind: "multi-region", campaignId, targetId: target.id, instanceId: target.instanceId, requestedBy },
        delay,
      );
    }
  }

  /** Serializes lane decisions per campaign (all workers run in this process). */
  private async withCampaignLock<T>(campaignId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.campaignLocks.get(campaignId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(run);
    const tail = current.catch(() => undefined);
    this.campaignLocks.set(campaignId, tail);
    try {
      return await current;
    } finally {
      if (this.campaignLocks.get(campaignId) === tail) this.campaignLocks.delete(campaignId);
    }
  }

  /**
   * Contact campaigns run in per-chip "lanes": each chip (1A, 1B, …) sends
   * its burst of `contactsPerRound` contacts (intervalMs apart) and then waits
   * its OWN cooldown (roundCooldownMs) counted from its last send, while the
   * other chips keep sending. Up to MAX_PARALLEL_CHIPS chips send at the same
   * time; a freed lane starts the next ready chip in region/slot order after
   * accountIntervalMs. Everything is derived from the persisted targets:
   *   - a target's roundNumber is the burst number of its own chip (0 = not
   *     dispatched yet), so a chip never exceeds the quota inside a window;
   *   - a QUEUED/PROCESSING target with roundNumber > 0 means the chip's lane
   *     is active (a job exists or is running).
   * `finishedInstanceId` is the chip whose target was just processed.
   */
  private async scheduleContactLanes(campaignId: string, requestedBy: string, finishedInstanceId?: string): Promise<void> {
    const dispatches: Array<{ targetId: string; instanceId: string; delayMs: number; burst: number; sequence: number; regionNumber: number | null }> = [];
    let wakeAt: Date | null = null;
    await this.withCampaignLock(campaignId, async () => {
      const campaign = await this.db.multiRegionCampaign.findUnique({
        where: { id: campaignId },
        select: { id: true, mode: true, status: true, autoAdjust: true, startedAt: true, roundStartedAt: true, intervalMs: true, accountIntervalMs: true, contactsPerRound: true, roundCooldownMs: true },
      });
      if (!campaign || campaign.mode !== "CONTACTS" || campaign.status !== "RUNNING") return;
      const perChip = Math.max(1, campaign.contactsPerRound || DEFAULT_CONTACTS_PER_ROUND);
      const cooldownMs = Math.max(0, campaign.roundCooldownMs ?? DEFAULT_ROUND_COOLDOWN_MS);
      const now = this.clock();
      const loadTargets = () => this.db.multiRegionContactTarget.findMany({
        where: { campaignId },
        select: { id: true, instanceId: true, status: true, roundNumber: true, sequence: true, sentAt: true, failedAt: true, processingAt: true, instance: { select: { regionNumber: true, multiSendPacePercent: true, multiSendAutoPacePercent: true, multiSendHoldReason: true, multiSendHoldUntil: true } } },
      });
      let targets = await loadTargets();
      const heldChips = new Set(targets.filter((target) => isMultiSendHeld(target.instance, now)).map((target) => target.instanceId));
      // A chip that went offline with a dispatched contact would hold a lane
      // forever (its queue has no worker): the contact goes back to its list.
      const offlineDispatched = targets.filter((target) => target.status === "QUEUED" && target.roundNumber > 0 && (heldChips.has(target.instanceId) || !this.sessions.liveAccountIdentity(target.instanceId).connected));
      if (offlineDispatched.length > 0) {
        for (const target of offlineDispatched) {
          await this.db.multiRegionContactTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { roundNumber: 0 } });
        }
        targets = await loadTargets();
      }
      // A chip that fell leaves the queue and the others go on: it gets the next
      // campaign. WhatsApp's pause counts at once; a disconnection after a few
      // minutes, so a network blip costs nothing.
      const instanceIds = new Set(targets.filter((target) => target.status === "QUEUED" && target.roundNumber === 0).map((target) => target.instanceId));
      const outChips = new Set<string>();
      for (const instanceId of instanceIds) {
        if (heldChips.has(instanceId)) {
          outChips.add(instanceId);
        } else if (this.sessions.liveAccountIdentity(instanceId).connected) {
          this.offlineSince.delete(instanceId);
        } else {
          const since = this.offlineSince.get(instanceId) ?? now.getTime();
          this.offlineSince.set(instanceId, since);
          if (now.getTime() - since >= CHIP_OFFLINE_GRACE_MS) outChips.add(instanceId);
        }
      }
      if (outChips.size > 0) {
        const dropped = targets.filter((target) => target.status === "QUEUED" && target.roundNumber === 0 && outChips.has(target.instanceId));
        await this.skipContactTargets(campaignId, dropped.map((target) => ({ id: target.id, regionNumber: target.instance?.regionNumber ?? null })), "CHIP_OUT");
        await this.audit.record({ event: "multi_region.chip_out_of_queue", level: "WARN", multiRegionCampaignId: campaignId, correlationId: requestedBy, payload: { skipped: dropped.length, instanceIds: [...outChips] } });
        for (const instanceId of outChips) this.offlineSince.delete(instanceId);
        targets = await loadTargets();
      }
      // Backstop for what the check above can't see (a chip whose queue only ran
      // again when it came back): it doesn't add the morning to the afternoon.
      // A chip still sending keeps going, however long its list.
      const lastStart = campaign.roundStartedAt ?? campaign.startedAt;
      if (lastStart && now.getTime() - lastStart.getTime() > AUTO_CAMPAIGN_MAX_AGE_MS) {
        const lastSend = new Map<string, number>();
        for (const target of targets) lastSend.set(target.instanceId, Math.max(lastSend.get(target.instanceId) ?? 0, (target.sentAt ?? target.failedAt ?? target.processingAt)?.getTime() ?? 0));
        const stoppedSending = (target: (typeof targets)[number]) => now.getTime() - (lastSend.get(target.instanceId) ?? 0) > Math.round(cooldownMs * paceFactor(target.instance?.multiSendPacePercent ?? 100)) + CHIP_STOPPED_GRACE_MS;
        const stale = targets.filter((target) => target.status === "QUEUED" && target.roundNumber === 0 && (campaign.autoAdjust || stoppedSending(target)));
        if (stale.length > 0) {
          await this.skipContactTargets(campaignId, stale.map((target) => ({ id: target.id, regionNumber: target.instance?.regionNumber ?? null })), "AUTO_CAMPAIGN_EXPIRED");
          await this.audit.record({ event: "multi_region.leftovers_dropped", multiRegionCampaignId: campaignId, correlationId: requestedBy, payload: { skipped: stale.length, instanceIds: [...new Set(stale.map((target) => target.instanceId))] } });
          targets = await loadTargets();
        }
      }
      type Lane = { instanceId: string; burst: number; used: number; active: boolean; lastActivity: number; pending: typeof targets; regionNumber: number | null; pacePercent: number; listSize: number };
      const lanes = new Map<string, Lane>();
      for (const target of targets) {
        const lane = lanes.get(target.instanceId) ?? { instanceId: target.instanceId, burst: 0, used: 0, active: false, lastActivity: 0, pending: [], regionNumber: target.instance?.regionNumber ?? null, pacePercent: Math.max(target.instance?.multiSendPacePercent ?? 100, campaign.autoAdjust ? target.instance?.multiSendAutoPacePercent ?? 100 : 100), listSize: 0 };
        if (target.status !== "SKIPPED") lane.listSize += 1;
        lane.burst = Math.max(lane.burst, target.roundNumber);
        if (target.status === "QUEUED" && target.roundNumber === 0) lane.pending.push(target);
        if (target.roundNumber > 0 && (target.status === "QUEUED" || target.status === "PROCESSING")) lane.active = true;
        lanes.set(target.instanceId, lane);
      }
      for (const target of targets) {
        const lane = lanes.get(target.instanceId)!;
        if (lane.burst === 0 || target.roundNumber !== lane.burst) continue;
        lane.used += 1;
        const at = (target.sentAt ?? target.failedAt ?? target.processingAt)?.getTime() ?? 0;
        lane.lastActivity = Math.max(lane.lastActivity, at);
      }
      for (const lane of lanes.values()) lane.pending.sort((left, right) => left.sequence - right.sequence);

      const dispatch = async (lane: Lane, burst: number, delayMs: number): Promise<boolean> => {
        const next = lane.pending.shift();
        if (!next) return false;
        const assigned = await this.db.multiRegionContactTarget.updateMany({
          where: { id: next.id, status: "QUEUED", roundNumber: 0 },
          data: { roundNumber: burst, queuedAt: new Date() },
        });
        if (assigned.count !== 1) return false;
        lane.active = true;
        lane.used = burst === lane.burst ? lane.used + 1 : 1;
        lane.burst = burst;
        dispatches.push({ targetId: next.id, instanceId: lane.instanceId, delayMs: Math.max(0, delayMs), burst, sequence: next.sequence, regionNumber: lane.regionNumber });
        return true;
      };

      // A chip that is not connected keeps its contacts and is retried soon;
      // the other chips go on meanwhile.
      const connected = (instanceId: string) => !heldChips.has(instanceId) && this.sessions.liveAccountIdentity(instanceId).connected;
      const recheckOffline = (lane: Lane) => {
        const retryAt = now.getTime() + 60_000;
        if (lane.pending.length > 0 && (!wakeAt || retryAt < wakeAt.getTime())) wakeAt = new Date(retryAt);
      };

      // 1) The chip that just sent keeps its lane until its burst is done.
      const finished = finishedInstanceId ? lanes.get(finishedInstanceId) : undefined;
      const roundSize = (lane: Lane) => chipRoundSize(perChip, lane.listSize, cooldownMs, lane.pacePercent);
      if (finished && !finished.active && finished.burst > 0 && finished.used < roundSize(finished) && finished.pending.length > 0 && connected(finished.instanceId)) {
        await dispatch(finished, finished.burst, pacedDelayMs(campaign.intervalMs, finished.pacePercent));
      }

      // 2) Fill free lanes with the next ready chips (region/slot order).
      let activeLanes = [...lanes.values()].filter((lane) => lane.active).length;
      let started = 0;
      const baseDelay = finishedInstanceId ? campaign.accountIntervalMs : 0;
      const candidates = [...lanes.values()]
        .filter((lane) => !lane.active && lane.pending.length > 0)
        .sort((left, right) => (left.pending[0]?.sequence ?? 0) - (right.pending[0]?.sequence ?? 0));
      for (const lane of candidates) {
        let burst: number;
        if (lane.burst === 0) burst = 1;
        else if (lane.used < roundSize(lane)) burst = lane.burst;
        else {
          const readyAt = lane.lastActivity + Math.round(cooldownMs * paceFactor(lane.pacePercent));
          if (readyAt > now.getTime()) {
            if (!wakeAt || readyAt < wakeAt.getTime()) wakeAt = new Date(readyAt);
            continue;
          }
          burst = lane.burst + 1;
        }
        if (activeLanes >= MAX_PARALLEL_CHIPS) continue;
        if (!connected(lane.instanceId)) {
          recheckOffline(lane);
          continue;
        }
        if (await dispatch(lane, burst, baseDelay + started * campaign.accountIntervalMs)) {
          activeLanes += 1;
          started += 1;
        }
      }

      const anyPending = [...lanes.values()].some((lane) => lane.pending.length > 0);
      if (activeLanes === 0 && !anyPending) {
        await this.db.multiRegionCampaign.updateMany({ where: { id: campaignId, status: "RUNNING" }, data: { status: "COMPLETED", completedAt: new Date(), nextRoundAt: null } });
        this.recipientClaims.delete(campaignId);
        wakeAt = null;
        return;
      }
      const currentRound = Math.max(1, ...[...lanes.values()].map((lane) => lane.burst));
      // "Pausa entre rodadas" is shown only while every remaining chip waits.
      await this.db.multiRegionCampaign.update({
        where: { id: campaignId },
        data: {
          currentRound,
          nextRoundAt: activeLanes === 0 ? wakeAt : null,
          ...(activeLanes === 0 && wakeAt ? { roundFinishedAt: new Date() } : {}),
        },
      });
    });

    for (const item of dispatches) {
      const jobId = await this.queue.enqueue(
        { kind: "multi-region-contact", campaignId, targetId: item.targetId, instanceId: item.instanceId, requestedBy, dispatchId: `${item.burst}-${randomUUID()}` },
        item.delayMs,
      );
      if (item.regionNumber !== null) {
        await this.db.multiRegionCampaignRegion.updateMany({ where: { campaignId, regionNumber: item.regionNumber }, data: { status: "PROCESSING", roundNumber: item.burst, nextRoundAt: null } });
      }
      await this.audit.record({
        event: "multi_region.target.job_queued",
        multiRegionCampaignId: campaignId,
        instanceId: item.instanceId,
        correlationId: requestedBy,
        payload: { targetId: item.targetId, jobId, mode: "CONTACTS", delayMs: item.delayMs, sequence: item.sequence, regionNumber: item.regionNumber, roundNumber: item.burst },
      });
    }
    if (wakeAt) await this.scheduleLaneWake(campaignId, requestedBy, wakeAt);
  }

  /** One pending wake-up per campaign: the moment the first waiting chip is ready. */
  private async scheduleLaneWake(campaignId: string, requestedBy: string, wakeAt: Date): Promise<void> {
    const scheduled = this.laneWakes.get(campaignId);
    if (scheduled && scheduled <= wakeAt.getTime() && scheduled > this.clock().getTime()) return;
    this.laneWakes.set(campaignId, wakeAt.getTime());
    await this.enqueueRoundJob(campaignId, requestedBy, Math.max(0, wakeAt.getTime() - this.clock().getTime()) + 500);
  }

  /**
   * After a pause or a restart, targets already given to a chip (roundNumber
   * > 0) may have lost their job: queue them again. processContact only claims
   * QUEUED targets, so a duplicate job is a no-op.
   */
  private async resumeContactLanes(campaignId: string, requestedBy: string): Promise<void> {
    this.laneWakes.delete(campaignId);
    const campaign = await this.db.multiRegionCampaign.findUnique({ where: { id: campaignId }, select: { intervalMs: true, accountIntervalMs: true } });
    const targets = await this.db.multiRegionContactTarget.findMany({
      where: { campaignId },
      select: { id: true, instanceId: true, status: true, roundNumber: true, sequence: true },
    });
    const stale = targets
      .filter((target) => target.status === "QUEUED" && target.roundNumber > 0)
      .sort((left, right) => left.sequence - right.sequence);
    const seenChips = new Map<string, number>();
    for (const target of stale) {
      // One target per chip is resumed; its lane then continues by itself.
      if (seenChips.has(target.instanceId)) continue;
      seenChips.set(target.instanceId, seenChips.size);
      await this.queue.enqueue(
        { kind: "multi-region-contact", campaignId, targetId: target.id, instanceId: target.instanceId, requestedBy, dispatchId: `resume-${randomUUID()}` },
        (seenChips.get(target.instanceId) ?? 0) * (campaign?.accountIntervalMs ?? 0),
      );
    }
    // Extra dispatched targets of the same chip go back to its pending list.
    const extra = stale.filter((target, index) => stale.findIndex((other) => other.instanceId === target.instanceId) !== index);
    for (const target of extra) {
      await this.db.multiRegionContactTarget.updateMany({ where: { id: target.id, status: "QUEUED" }, data: { roundNumber: 0 } });
    }
    await this.scheduleContactLanes(campaignId, requestedBy);
  }

  /**
   * Wake-up job: the first waiting chip finished its own cooldown. It never
   * requires every chip of the campaign to be connected (one offline chip
   * stalled the whole campaign): each chip is checked by the scheduler.
   */
  public async processRound(job: MultiRegionRoundJob): Promise<void> {
    const scheduled = this.laneWakes.get(job.campaignId);
    if (scheduled !== undefined && scheduled <= this.clock().getTime() + 1_000) this.laneWakes.delete(job.campaignId);
    await this.scheduleContactLanes(job.campaignId, job.requestedBy);
  }

  /** The wake-up runs on the queue of a connected chip (an offline chip has no worker). */
  private async enqueueRoundJob(campaignId: string, requestedBy: string, delayMs: number): Promise<void> {
    const targets = await this.db.multiRegionContactTarget.findMany({
      where: { campaignId },
      select: { instanceId: true, status: true, sequence: true },
    });
    const candidates = targets
      .filter((target) => target.status === "QUEUED" || target.status === "PROCESSING")
      .sort((left, right) => left.sequence - right.sequence)
      .map((target) => target.instanceId);
    const instanceId = candidates.find((id) => this.sessions.isReady(id)) ?? candidates[0];
    if (!instanceId) return;
    const jobId = await this.queue.enqueue({ kind: "multi-region-round", campaignId, instanceId, requestedBy, dispatchId: randomUUID() }, Math.max(0, delayMs));
    await this.audit.record({ event: "multi_region.round.scheduled", multiRegionCampaignId: campaignId, instanceId, correlationId: requestedBy, payload: { jobId, delayMs } });
  }

  /** Region counters for one processed contact, then the chip's lane goes on. */
  private async advanceContactRound(campaignId: string, regionNumber: number | null, instanceId: string, requestedBy: string, outcome: "SENT" | "FAILED" | "SKIPPED" = "SENT"): Promise<void> {
    if (regionNumber !== null && regionNumber !== undefined) {
      const data = {
        processedTargets: { increment: 1 },
        remainingTargets: { decrement: 1 },
        roundSentCount: { increment: 1 },
        ...(outcome === "SENT" ? { sentTargets: { increment: 1 } } : {}),
        ...(outcome === "FAILED" ? { failedTargets: { increment: 1 } } : {}),
        ...(outcome === "SKIPPED" ? { skippedTargets: { increment: 1 } } : {}),
      };
      await this.db.multiRegionCampaignRegion.updateMany({ where: { campaignId, regionNumber }, data: { ...data, status: "PROCESSING" } });
      const region = await this.db.multiRegionCampaignRegion.findUnique({ where: { campaignId_regionNumber: { campaignId, regionNumber } }, select: { remainingTargets: true } });
      if (region && region.remainingTargets <= 0) {
        await this.db.multiRegionCampaignRegion.updateMany({ where: { campaignId, regionNumber }, data: { status: "COMPLETED", remainingTargets: 0 } });
      }
    }
    await this.scheduleContactLanes(campaignId, requestedBy, instanceId);
  }

  private async ensureContactRegions(campaignId: string): Promise<void> {
    const existing = await this.db.multiRegionCampaignRegion.findMany({ where: { campaignId }, select: { regionNumber: true } });
    if (existing.length > 0) return;
    const targets = await this.db.multiRegionContactTarget.findMany({ where: { campaignId }, select: { status: true, instance: { select: { regionNumber: true, city: true } } } });
    const grouped = new Map<number, { city: string | null; total: number; terminal: number; sent: number; failed: number; skipped: number }>();
    for (const target of targets) {
      const regionNumber = target.instance.regionNumber;
      if (regionNumber === null) continue;
      const current = grouped.get(regionNumber) ?? { city: target.instance.city, total: 0, terminal: 0, sent: 0, failed: 0, skipped: 0 };
      current.total += 1;
      if (["SENT", "FAILED", "SKIPPED", "CANCELLED"].includes(target.status)) current.terminal += 1;
      if (target.status === "SENT") current.sent += 1;
      if (target.status === "FAILED") current.failed += 1;
      if (target.status === "SKIPPED") current.skipped += 1;
      grouped.set(regionNumber, current);
    }
    if (grouped.size === 0) return;
    await this.db.multiRegionCampaignRegion.createMany({ data: [...grouped].map(([regionNumber, value]) => ({ campaignId, regionNumber, city: value.city, totalTargets: value.total, processedTargets: value.terminal, sentTargets: value.sent, failedTargets: value.failed, skippedTargets: value.skipped, remainingTargets: value.total - value.terminal })) , skipDuplicates: true });
  }

  private render(template: string, link: string | null, instance: InstanceContext, groupName: string): string {
    return renderGroupTemplate(template, { cidade: instance.city ?? "", regiao: instance.regionNumber === null ? "" : String(instance.regionNumber).padStart(2, "0"), slot: instance.slot ?? "", grupo: groupName, link: link ?? "" });
  }

  private normalizeLink(value: string | null | undefined): string | null {
    const raw = value?.trim();
    if (!raw) return null;
    if (raw.length > 2_048) throw new DomainError("O link excede o limite de 2.048 caracteres.", "INVALID_MULTI_REGION_LINK");
    try { const parsed = new URL(raw); if (!["http:", "https:"].includes(parsed.protocol)) throw new Error(); return parsed.toString(); } catch { throw new DomainError("Informe um link HTTP ou HTTPS válido.", "INVALID_MULTI_REGION_LINK"); }
  }

  private async decodeMedia(input: MultiRegionMediaInput | null | undefined): Promise<(GroupMedia & { fileName: string | null; mediaKind: string; audioMode: string | null }) | null> {
    if (!input) return null;
    try {
      return await decodeMediaInput(input);
    } catch (error) {
      throw new DomainError(error instanceof Error ? error.message : "Não foi possível carregar esta mídia.", "INVALID_MULTI_REGION_MEDIA");
    }
  }
}
