import type { CampaignContactStatus, ConsentStatus, PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";
import { brazilPhoneVariants } from "../domain/brazil-phone.js";
import { AuditLogger } from "../infrastructure/prisma/audit-log.js";
import type { AvailableContact, GroupParticipant } from "../infrastructure/baileys/session-manager.js";
import { ContactIdentityService } from "./contact-identity-service.js";
import { isCampaignSendableMembership } from "./campaign-eligibility.js";
import { CurrentAccountContext } from "./current-account-context.js";
import {
  CAMPAIGN_AUDIENCE_MODES,
  matchesCampaignAudience,
  resolveCampaignAudienceRule,
  type CampaignAudienceMode,
  type CampaignAudienceRule,
} from "./campaign-audience-rule.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import type { WhatsAppDirectoryService } from "./whatsapp-directory-service.js";
import { invalidateDirectoryCatalog } from "./whatsapp-directory-service.js";
import { mirrorContactNameToPhoneBook } from "./phone-book-mirror.js";

export type ContactInput = {
  name?: string | null | undefined;
  phone: string;
  consentStatus?: ConsentStatus | undefined;
  externalRef?: string | null | undefined;
  source?: string | null | undefined;
  manualName?: boolean | undefined;
};

export type ContactPage = {
  total: number;
  filteredTotal: number;
  eligible: number;
  available: number;
  audienceCount: number;
  audienceAvailable: number;
  audienceRule: CampaignAudienceRule;
  pending: number;
  blocked: number;
  found: number;
  approved: number;
  candidate: number;
  excluded: number;
  contacts: Array<{
    id: string;
    name: string;
    phone: string;
    externalRef: string | null;
    source: string;
    consentStatus: ConsentStatus;
    campaignStatus: CampaignContactStatus;
    sourceAccountJid: string | null;
    optedInAt: string | null;
    createdAt: string;
    eligible: boolean;
    audienceMatch: boolean;
    registered?: boolean;
    identity: Awaited<ReturnType<ContactIdentityService["fromKnown"]>>;
  }>;
};

export type CampaignSelectionScope = "AUDIENCE" | "ALL_ELIGIBLE";
export type ContactListFilter = "ALL" | "AUDIENCE" | "AVAILABLE" | "PENDING" | "APPROVED" | "EXCLUDED";

function isContactListFilter(value: string | undefined): value is ContactListFilter {
  return value === "ALL" || value === "AUDIENCE" || value === "AVAILABLE" || value === "PENDING" || value === "APPROVED" || value === "EXCLUDED";
}

function matchesContactListFilter(
  contact: { audienceMatch: boolean; eligible: boolean; registered?: boolean; campaignStatus?: CampaignContactStatus; consentStatus: ConsentStatus },
  filter: ContactListFilter,
): boolean {
  switch (filter) {
    case "AUDIENCE": return contact.audienceMatch;
    case "AVAILABLE": return contact.audienceMatch && contact.eligible;
    case "PENDING": return !contact.eligible && contact.campaignStatus !== "EXCLUDED" && contact.consentStatus !== "OPTED_OUT";
    case "APPROVED": return contact.campaignStatus === "APPROVED";
    case "EXCLUDED": return contact.campaignStatus === "EXCLUDED" || contact.consentStatus === "OPTED_OUT";
    default: return true;
  }
}

export type ContactImportRow = { name?: string | null | undefined; phone: string; consentStatus?: ConsentStatus | undefined; externalRef?: string | null | undefined; source?: string | null | undefined };
export type ContactImportStatus = "NEW" | "DUPLICATE" | "UPDATE_NAME" | "INVALID";
export type ContactImportPreviewRow = ContactImportRow & { line: number; normalizedPhone: string | null; status: ContactImportStatus; reason: string | null };
export type ImportResult = { imported: number; duplicates: number; invalid: Array<{ line: number; reason: string }> };

function normalizePhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    throw new DomainError("O telefone deve estar no formato internacional E.164, incluindo DDI.", "INVALID_PHONE");
  }
  return `+${digits}`;
}

function isSyntheticLidPhone(jid: string | null | undefined, phone: string | null | undefined): boolean {
  const canonical = jid?.trim().toLowerCase().replace(/:\d+(?=@)/, "") ?? "";
  if (!canonical.endsWith("@lid") || !phone) return false;
  const digits = (value: string) => value.replace(/\D/g, "");
  return digits(canonical) === digits(phone);
}

function hasUsableContactIdentity(contact: { externalRef?: string | null; phoneE164: string }): boolean {
  return /^\+\d{10,15}$/.test(contact.phoneE164)
    && !isSyntheticLidPhone(contact.externalRef, contact.phoneE164);
}

function normalizeName(value: string | null | undefined): string | null {
  const name = value?.trim().replace(/\s+/g, " ") ?? "";
  if (name.length > 120) throw new DomainError("O nome deve ter no máximo 120 caracteres.", "INVALID_NAME");
  return name || null;
}

function normalizeNameLenient(value: string | null | undefined): string | null {
  const name = value?.trim().replace(/\s+/g, " ") ?? "";
  return name ? name.slice(0, 120) : null;
}

function normalizeSource(value: string | null | undefined): string {
  const source = value?.trim().replace(/\s+/g, " ") ?? "";
  return source ? source.slice(0, 160) : "Importação";
}

function metadataSource(value: unknown): string {
  if (typeof value !== "object" || value === null) return "Importação";
  const source = (value as { source?: unknown }).source;
  return typeof source === "string" && source.trim() ? source.trim().slice(0, 160) : "Importação";
}

function parseCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? "";
    const next = source[index + 1] ?? "";
    if (character === '"' && quoted && next === '"') {
      field += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(field.trim());
      field = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && next === "\n") index += 1;
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new DomainError("CSV inválido: aspas não foram fechadas.", "INVALID_CSV");
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function csvConsent(value: string | undefined): ConsentStatus {
  const normalized = value?.trim().toLocaleLowerCase("pt-BR") ?? "";
  return ["1", "true", "sim", "yes", "opted_in", "opt-in"].includes(normalized) ? "OPTED_IN" : "PENDING";
}

function unescapeVcf(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\").trim();
}

function parseVcf(source: string): ContactImportRow[] {
  const unfolded = source.replace(/^\uFEFF/, "").replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const cards: ContactImportRow[] = [];
  let current: Record<string, string[]> | null = null;
  for (const rawLine of unfolded) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.toUpperCase() === "BEGIN:VCARD") { current = {}; continue; }
    if (line.toUpperCase() === "END:VCARD") {
      if (current) {
        const phone = current.TEL?.find(Boolean);
        const name = current.FN?.[0] || current.N?.[0]?.replace(/;/g, " ");
        if (phone) cards.push({ name: unescapeVcf(name ?? "") || null, phone: unescapeVcf(phone), source: "VCF" });
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    const property = line.slice(0, separator).split(";")[0]?.toUpperCase() ?? "";
    const value = line.slice(separator + 1);
    if (property === "TEL" || property === "FN" || property === "N") (current[property] ??= []).push(value);
  }
  if (cards.length === 0) throw new DomainError("O VCF não contém cartões de contato com telefone.", "INVALID_VCF");
  if (cards.length > 2_000) throw new DomainError("O VCF suporta no máximo 2.000 contatos por importação.", "VCF_TOO_LARGE");
  return cards;
}

export class ContactService {
  private readonly accountContext: CurrentAccountContext;

  public constructor(
    private readonly db: PrismaClient,
    private readonly audit: AuditLogger,
    private readonly identities: ContactIdentityService,
    sessions: WhatsAppProvider,
    private readonly directory?: WhatsAppDirectoryService,
  ) {
    this.accountContext = new CurrentAccountContext(sessions);
  }

  private async currentAccount(instanceId: string): Promise<{ ready: boolean; jid: string | null; name: string | null }> {
    const context = this.accountContext.get(instanceId);
    return {
      ready: context.ready,
      jid: context.accountIdentity,
      name: context.accountName,
    };
  }

  public async getCampaignAudienceRule(instanceId: string): Promise<CampaignAudienceRule> {
    const instance = await this.db.instance.findUnique({
      where: { id: instanceId },
      select: { code: true, campaignAudienceMode: true, campaignAudienceMarker: true },
    });
    if (!instance) throw new DomainError("Slot não encontrado.", "INSTANCE_NOT_FOUND");
    return resolveCampaignAudienceRule({
      mode: instance.campaignAudienceMode,
      customMarker: instance.campaignAudienceMarker,
      slotCode: instance.code,
    });
  }

  public async updateCampaignAudienceRule(
    instanceId: string,
    mode: CampaignAudienceMode,
    marker: string | null,
    actor: string,
  ): Promise<CampaignAudienceRule> {
    if (!CAMPAIGN_AUDIENCE_MODES.includes(mode)) {
      throw new DomainError("Modo de público inválido.", "INVALID_CAMPAIGN_AUDIENCE_MODE");
    }
    const safeMarker = marker?.trim() || null;
    if (mode === "CUSTOM" && (!safeMarker || safeMarker.length > 80)) {
      throw new DomainError("Informe um marcador personalizado de até 80 caracteres.", "INVALID_CAMPAIGN_AUDIENCE_MARKER");
    }
    const instance = await this.db.instance.update({
      where: { id: instanceId },
      data: {
        campaignAudienceMode: mode,
        campaignAudienceMarker: mode === "CUSTOM" ? safeMarker : null,
      },
      select: { id: true, code: true, campaignAudienceMode: true, campaignAudienceMarker: true },
    });
    const rule = resolveCampaignAudienceRule({
      mode: instance.campaignAudienceMode,
      customMarker: instance.campaignAudienceMarker,
      slotCode: instance.code,
    });
    await this.audit.record({
      event: "campaign.audience_rule_changed",
      instanceId,
      correlationId: actor,
      payload: { mode: rule.mode, marker: rule.marker },
    });
    return rule;
  }

  public async assertCampaignSelectionAllowed(
    instanceId: string,
    contactIds: readonly string[],
    selectionScope: CampaignSelectionScope = "AUDIENCE",
  ): Promise<void> {
    const uniqueIds = [...new Set(contactIds)];
    if (uniqueIds.length === 0) return;
    const allowed = await this.listEligibleIds(instanceId, undefined, true, selectionScope);
    const allowedIds = new Set(allowed.ids);
    if (uniqueIds.some((id) => !allowedIds.has(id))) {
      throw new DomainError(
        selectionScope === "AUDIENCE"
          ? "A seleção contém contatos fora do público configurado ou indisponíveis para envio."
          : "A seleção contém contatos indisponíveis para envio nesta conta.",
        "INVALID_CAMPAIGN_AUDIENCE_SELECTION",
      );
    }
  }

  public async list(instanceId: string, options: { query?: string | undefined; take?: number | undefined; skip?: number | undefined; currentOnly?: boolean | undefined; audienceFilter?: string | undefined } = {}): Promise<ContactPage> {
    const list = await this.requireList(instanceId);
    const query = options.query?.trim();
    const phoneNeedle = query?.replace(/\D/g, "");
    const audienceRule = await this.getCampaignAudienceRule(instanceId);
    const audienceFilter = isContactListFilter(options.audienceFilter) ? options.audienceFilter : "ALL";
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) {
      return { total: 0, filteredTotal: 0, eligible: 0, available: 0, audienceCount: 0, audienceAvailable: 0, audienceRule, pending: 0, blocked: 0, found: 0, approved: 0, candidate: 0, excluded: 0, contacts: [] };
    }
    const currentOnly = options.currentOnly === true;
    const currentJid = account.ready && account.jid ? account.jid : null;
    const currentAccountFilter = currentOnly
      ? { sourceAccountJid: currentJid ?? "__NO_CURRENT_ACCOUNT__" }
      : currentJid
        ? { sourceAccountJid: currentJid }
        : {};
    const where = {
      listId: list.id,
      ...currentAccountFilter,
    };
    const members = await this.db.recipientListMember.findMany({
        where,
        orderBy: { contact: { createdAt: "desc" } },
        select: { source: true, sourceAccountJid: true, campaignStatus: true, contact: { select: { id: true, phoneE164: true, externalRef: true, metadata: true, consentStatus: true, optedInAt: true, createdAt: true } } },
      });
    if (this.directory) {
      // All operational screens read the same live, account-scoped snapshot.
      // Unresolved identities remain visible but never become invented DB
      // contacts, consent records or campaign targets.
      const snapshot = await this.directory.getContacts(instanceId, { ...(query ? { query } : {}), take: 100_000 });
      if (snapshot.accountIdentity !== account.jid) {
        return { total: 0, filteredTotal: 0, eligible: 0, available: 0, audienceCount: 0, audienceAvailable: 0, audienceRule, pending: 0, blocked: 0, found: 0, approved: 0, candidate: 0, excluded: 0, contacts: [] };
      }
      const memberByPhone = new Map(members.map((member) => [member.contact.phoneE164, member]));
      const rows = snapshot.contacts.map((entry) => {
        const member = entry.phone ? memberByPhone.get(entry.phone) : undefined;
        const contact = member?.contact;
        return {
          id: contact?.id ?? `provider:${entry.jid}`,
          registered: Boolean(contact),
          name: entry.displayName,
          phone: entry.phone ?? "",
          externalRef: entry.jid,
          source: entry.source,
          consentStatus: contact?.consentStatus ?? "PENDING" as const,
          campaignStatus: member?.campaignStatus ?? "CANDIDATE" as const,
          sourceAccountJid: account.jid,
          optedInAt: contact?.optedInAt?.toISOString() ?? null,
          createdAt: contact?.createdAt.toISOString() ?? "",
          eligible: Boolean(member && isCampaignSendableMembership(member, account.jid, account.ready)),
          audienceMatch: matchesCampaignAudience(entry.displayName, audienceRule),
          identity: entry.identity,
        };
      });
      const eligibleCount = rows.filter((row) => row.eligible).length;
      const audienceCount = rows.filter((row) => row.audienceMatch).length;
      const audienceAvailable = rows.filter((row) => row.audienceMatch && row.eligible).length;
      const blockedCount = rows.filter((row) => row.campaignStatus === "EXCLUDED" || row.consentStatus === "OPTED_OUT").length;
      const skip = Math.max(options.skip ?? 0, 0);
      const take = Math.min(Math.max(options.take ?? 100, 1), 2_000);
      const filteredRows = rows.filter((row) => matchesContactListFilter(row, audienceFilter));
      return {
        total: rows.length, filteredTotal: filteredRows.length, found: rows.length,
        eligible: eligibleCount, available: eligibleCount,
        audienceCount, audienceAvailable, audienceRule,
        pending: rows.length - eligibleCount - blockedCount, blocked: blockedCount,
        approved: rows.filter((row) => row.campaignStatus === "APPROVED").length,
        candidate: rows.filter((row) => row.campaignStatus === "CANDIDATE").length,
        excluded: rows.filter((row) => row.campaignStatus === "EXCLUDED").length,
        contacts: filteredRows.slice(skip, skip + take),
      };
    }
    const eligible = members.filter((member) => isCampaignSendableMembership(member, account.jid, account.ready));
    const pendingMemberships = members.filter((member) => !isCampaignSendableMembership(member, account.jid, account.ready) && member.campaignStatus !== "EXCLUDED" && member.contact.consentStatus !== "OPTED_OUT").length;
    // The provider snapshot also contains account-owned contacts that still
    // lack a resolvable private identity (for example an unresolved LID).
    // Keep those in the operational "current" total without fabricating a
    // Contact/phone; they are pending validation, never campaign targets.
    const snapshotTotal = await this.db.whatsAppContact.count({
      where: { instanceId, enabled: true, sourceAccountJid: account.jid },
    });
    const total = Math.max(members.length, snapshotTotal);
    const pending = pendingMemberships + Math.max(snapshotTotal - members.length, 0);
    const blocked = Math.max(0, members.length - eligible.length - pendingMemberships);
    const statusCounts = {
      APPROVED: members.filter((member) => member.campaignStatus === "APPROVED").length,
      CANDIDATE: members.filter((member) => member.campaignStatus === "CANDIDATE").length,
      EXCLUDED: members.filter((member) => member.campaignStatus === "EXCLUDED").length,
    };
    const take = Math.min(Math.max(options.take ?? 100, 1), 2_000);
    const skip = Math.max(options.skip ?? 0, 0);
    const identities = await this.identities.resolveMany(instanceId, members.map(({ contact, source: membershipSource }) => ({
      jid: contact.externalRef,
      phone: contact.phoneE164,
      accountIdentityJid: currentJid,
      source: metadataSource(contact.metadata) || membershipSource,
    })));
    const rows = members.map(({ contact, source: membershipSource, sourceAccountJid, campaignStatus }, index) => {
      const identity = identities[index]!;
      return {
        id: contact.id,
        name: identity.displayName,
        phone: identity.phone ?? (hasUsableContactIdentity(contact) ? contact.phoneE164 : ""),
        externalRef: contact.externalRef,
        source: metadataSource(contact.metadata),
        consentStatus: contact.consentStatus,
        campaignStatus,
        sourceAccountJid,
        optedInAt: contact.optedInAt?.toISOString() ?? null,
        createdAt: contact.createdAt.toISOString(),
        eligible: isCampaignSendableMembership({ sourceAccountJid, contact }, account.jid, account.ready),
        audienceMatch: matchesCampaignAudience(identity.displayName, audienceRule),
        identity,
      };
    });
    const searchNeedle = query?.trim().toLocaleLowerCase("pt-BR") ?? "";
    const filteredRows = rows.filter((row) => matchesContactListFilter(row, audienceFilter) && (
      !searchNeedle || row.name.toLocaleLowerCase("pt-BR").includes(searchNeedle) || Boolean(phoneNeedle && row.phone.includes(phoneNeedle))
    ));
    const audienceCount = rows.filter((row) => row.audienceMatch).length;
    const audienceAvailable = rows.filter((row) => row.audienceMatch && row.eligible).length;
    return {
      total,
      filteredTotal: filteredRows.length,
      eligible: eligible.length,
      available: eligible.length,
      audienceCount,
      audienceAvailable,
      audienceRule,
      pending,
      blocked,
      found: total,
      approved: statusCounts.APPROVED,
      candidate: statusCounts.CANDIDATE,
      excluded: statusCounts.EXCLUDED,
      contacts: filteredRows.slice(skip, skip + take),
    };
  }

  public async listEligibleIds(instanceId: string, query?: string, currentOnly = false, selectionScope: CampaignSelectionScope = "AUDIENCE"): Promise<{ ids: string[]; total: number }> {
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) return { ids: [], total: 0 };
    const normalizedQuery = query?.trim();
    const phoneNeedle = normalizedQuery?.replace(/\D/g, "");
    const where = {
      listId: list.id,
      ...(currentOnly
        ? { sourceAccountJid: account.ready && account.jid ? account.jid : "__NO_CURRENT_ACCOUNT__" }
        : account.ready && account.jid
          ? { sourceAccountJid: account.jid }
          : {}),
    };
    const members = await this.db.recipientListMember.findMany({ where, orderBy: { contact: { createdAt: "asc" } }, select: { contactId: true, source: true, sourceAccountJid: true, campaignStatus: true, contact: { select: { metadata: true, consentStatus: true, phoneE164: true, externalRef: true } } } });
    const snapshot = this.directory
      ? await this.directory.getContacts(instanceId, { ...(normalizedQuery ? { query: normalizedQuery } : {}), take: 100_000 })
      : null;
    if (snapshot && snapshot.accountIdentity !== account.jid) return { ids: [], total: 0 };
    const audienceRule = await this.getCampaignAudienceRule(instanceId);
    const audiencePhones = snapshot && selectionScope === "AUDIENCE"
      ? new Set(snapshot.contacts.filter((entry) => matchesCampaignAudience(entry.displayName, audienceRule)).map((entry) => entry.phone).filter((phone): phone is string => Boolean(phone)))
      : null;
    const visiblePhones = snapshot ? new Set(snapshot.contacts.map((entry) => entry.phone).filter((phone): phone is string => Boolean(phone))) : null;
    const resolvedNames = snapshot ? null : await this.identities.resolveMany(instanceId, members.map((member) => ({
      jid: member.contact.externalRef,
      phone: member.contact.phoneE164,
      accountIdentityJid: account.jid,
      source: metadataSource(member.contact.metadata) || member.source,
    })));
    const sendable = members.filter((member, index) => {
      if (!isCampaignSendableMembership(member, account.jid, account.ready)) return false;
      if (visiblePhones && !visiblePhones.has(member.contact.phoneE164)) return false;
      if (normalizedQuery && !snapshot && !resolvedNames?.[index]?.displayName.toLocaleLowerCase("pt-BR").includes(normalizedQuery) && !(phoneNeedle && member.contact.phoneE164.includes(phoneNeedle))) return false;
      return selectionScope === "ALL_ELIGIBLE"
        || (audiencePhones
          ? audiencePhones.has(member.contact.phoneE164)
          : matchesCampaignAudience(resolvedNames?.[index]?.displayName, audienceRule));
    });
    return { ids: sendable.map((member) => member.contactId), total: sendable.length };
  }

  public async previewImport(instanceId: string, rows: readonly ContactImportRow[]): Promise<{ rows: ContactImportPreviewRow[] }> {
    if (rows.length === 0 || rows.length > 2_000) throw new DomainError("A importação deve conter entre 1 e 2.000 contatos.", "IMPORT_TOO_LARGE");
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) throw new DomainError("A conta WhatsApp atual está desconectada.", "INSTANCE_NOT_READY");
    const normalized = rows.map((row, index) => {
      try {
        return { index, phone: normalizePhone(row.phone), name: normalizeName(row.name ?? undefined), error: null };
      } catch (error) {
        return { index, phone: null, name: normalizeNameLenient(row.name), error: error instanceof Error ? error.message : "Telefone inválido" };
      }
    });
    const phones = [...new Set(normalized.flatMap((row) => row.phone ? [row.phone] : []))];
    const [existing, scopedNames] = await Promise.all([
      this.db.contact.findMany({ where: { phoneE164: { in: phones } }, select: { id: true, phoneE164: true } }),
      this.db.accountContactIdentity.findMany({
        where: { instanceId, accountIdentityJid: account.jid, phoneE164: { in: phones } },
        select: { phoneE164: true, displayName: true },
      }),
    ]);
    const existingIds = new Set(existing.map((contact) => contact.id));
    const existingByPhone = new Map(existing.map((contact) => [contact.phoneE164, contact.id]));
    const members = existingIds.size === 0
      ? []
      : await this.db.recipientListMember.findMany({ where: { listId: list.id, contactId: { in: [...existingIds] }, sourceAccountJid: account.jid }, select: { contactId: true } });
    const memberIds = new Set(members.map((member) => member.contactId));
    const scopedNameByPhone = new Map(scopedNames.filter((row) => row.displayName?.trim()).map((row) => [row.phoneE164, row.displayName]));
    const seen = new Set<string>();
    return {
      rows: normalized.map((row) => {
        const source = rows[row.index];
        if (row.error || !row.phone) return { line: row.index + 1, name: row.name, phone: source?.phone ?? "", normalizedPhone: null, status: "INVALID", reason: row.error ?? "Telefone inválido" };
        const duplicate = seen.has(row.phone) || memberIds.has(existingByPhone.get(row.phone) ?? "");
        seen.add(row.phone);
        const existingName = row.phone ? scopedNameByPhone.get(row.phone) : null;
        const status = duplicate ? (source?.source === "VCF" && source.name && !existingName ? "UPDATE_NAME" : "DUPLICATE") : "NEW";
        return { line: row.index + 1, name: row.name, phone: source?.phone ?? row.phone, normalizedPhone: row.phone, status, reason: null };
      }),
    };
  }

  public async enrichGroupParticipants(instanceId: string, participants: readonly GroupParticipant[]): Promise<{
    participants: Array<GroupParticipant & { status: ContactImportStatus; consentStatus: ConsentStatus | null }>;
  }> {
    const list = await this.requireList(instanceId);
    const phones = [...new Set(participants.flatMap((participant) => participant.phone ? [participant.phone] : []))];
    const contacts = await this.db.contact.findMany({ where: { phoneE164: { in: phones } }, select: { id: true, phoneE164: true, consentStatus: true } });
    const byPhone = new Map(contacts.map((contact) => [contact.phoneE164, contact]));
    const memberIds = contacts.length === 0 ? new Set<string>() : new Set((await this.db.recipientListMember.findMany({ where: { listId: list.id, contactId: { in: contacts.map((contact) => contact.id) } }, select: { contactId: true } })).map((member) => member.contactId));
    const account = await this.currentAccount(instanceId);
    const identities = await this.identities.resolveMany(instanceId, participants.map((participant) => ({
      ...participant,
      accountIdentityJid: account.ready ? account.jid : null,
    })));
    return {
      participants: participants.map((participant, index) => {
        if (!participant.validPhone || !participant.phone) return { ...participant, status: "INVALID", consentStatus: null };
        const contact = byPhone.get(participant.phone);
        const identity = identities[index];
        return { ...participant, name: identity?.displayName ?? participant.name, phone: identity?.phone ?? participant.phone, source: identity?.source ?? participant.source, identity, status: contact && memberIds.has(contact.id) ? "DUPLICATE" : "NEW", consentStatus: contact?.consentStatus ?? null };
      }),
    };
  }

  public async enrichAvailableContacts(instanceId: string, contacts: readonly AvailableContact[]): Promise<{
    contacts: Array<AvailableContact & { status: ContactImportStatus; consentStatus: ConsentStatus | null }>;
  }> {
    const rows = await this.enrichGroupParticipants(instanceId, contacts.map((contact) => ({ ...contact, validPhone: contact.validPhone })));
    return { contacts: rows.participants.map((participant) => ({ ...participant, status: participant.status, consentStatus: participant.consentStatus })) };
  }

  public async importBatch(instanceId: string, rows: readonly ContactImportRow[], actor: string, campaignStatus: CampaignContactStatus = "CANDIDATE"): Promise<ImportResult> {
    if (rows.length === 0 || rows.length > 2_000) throw new DomainError("A importação deve conter entre 1 e 2.000 contatos.", "IMPORT_TOO_LARGE");
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) throw new DomainError("A conta WhatsApp atual está desconectada.", "INSTANCE_NOT_READY");
    const result: ImportResult = { imported: 0, duplicates: 0, invalid: [] };
    for (const [offset, row] of rows.entries()) {
      try {
        const contact = await this.getOrCreate({ ...row, source: row.source ?? "CSV_XLSX" });
        const existing = await this.db.recipientListMember.findUnique({ where: { listId_contactId: { listId: list.id, contactId: contact.id } } });
        if (existing) {
          result.duplicates += 1;
          if (row.name?.trim()) await this.persistImportedNameIfMissing(instanceId, account.jid, contact.phoneE164, row.name);
          if (campaignStatus === "APPROVED" && account.jid && (!existing.sourceAccountJid || existing.sourceAccountJid === account.jid)) {
            await this.db.recipientListMember.update({ where: { listId_contactId: { listId: list.id, contactId: contact.id } }, data: { sourceAccountJid: account.jid, campaignStatus } });
          }
          continue;
        }
        await this.db.recipientListMember.create({ data: { listId: list.id, contactId: contact.id, source: row.source ?? "VCF", sourceAccountJid: account.jid, campaignStatus } });
        if (row.name?.trim()) await this.persistImportedNameIfMissing(instanceId, account.jid, contact.phoneE164, row.name);
        result.imported += 1;
      } catch (error) {
        result.invalid.push({ line: offset + 1, reason: error instanceof Error ? error.message : "Registro inválido" });
      }
    }
    await this.audit.record({ event: "contact.batch_imported", instanceId, correlationId: actor, payload: { imported: result.imported, duplicates: result.duplicates, invalid: result.invalid.length, campaignStatus, accountIdentityJid: account.jid } });
    return result;
  }

  public async create(instanceId: string, input: ContactInput, actor: string): Promise<{ id: string }> {
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) throw new DomainError("A conta WhatsApp atual está desconectada.", "INSTANCE_NOT_READY");
    const contact = await this.getOrCreate({ ...input, source: input.source ?? "MANUAL" });
    const existing = await this.db.recipientListMember.findUnique({ where: { listId_contactId: { listId: list.id, contactId: contact.id } } });
    if (existing) throw new DomainError("Este telefone já está nesta lista regional.", "DUPLICATE_CONTACT");
    await this.db.recipientListMember.create({ data: { listId: list.id, contactId: contact.id, source: input.source ?? "MANUAL", sourceAccountJid: account.jid, campaignStatus: "CANDIDATE" } });
    if ((input.source ?? "MANUAL") === "MANUAL" && input.name?.trim()) {
      await this.persistManualName(instanceId, account.jid, contact.phoneE164, input.name);
    }
    await this.audit.record({ event: "contact.added", instanceId, correlationId: actor, payload: { contactId: contact.id, consentStatus: contact.consentStatus } });
    return { id: contact.id };
  }

  public async update(instanceId: string, contactId: string, input: ContactInput, actor: string): Promise<void> {
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) throw new DomainError("A conta WhatsApp atual está desconectada.", "INSTANCE_NOT_READY");
    const membership = await this.db.recipientListMember.findUniqueOrThrow({ where: { listId_contactId: { listId: list.id, contactId } }, select: { sourceAccountJid: true, contact: { select: { phoneE164: true } } } });
    if (membership.sourceAccountJid && account.jid && membership.sourceAccountJid !== account.jid) throw new DomainError("Este contato pertence a outra conta WhatsApp.", "CONTACT_ACCOUNT_MISMATCH");
    const phoneE164 = normalizePhone(input.phone);
    const oldPhone = membership.contact.phoneE164;
    if (oldPhone !== phoneE164) {
      const conflictingContact = await this.db.contact.findUnique({ where: { phoneE164 }, select: { id: true } });
      if (conflictingContact && conflictingContact.id !== contactId) throw new DomainError("Este telefone já está cadastrado em outra ficha.", "DUPLICATE_CONTACT");
      const relatedMemberships = await this.db.recipientListMember.findMany({
        where: { contactId },
        select: { sourceAccountJid: true, list: { select: { instanceId: true } } },
      });
      if (relatedMemberships.some((row) => row.list.instanceId !== instanceId || row.sourceAccountJid !== account.jid)) {
        throw new DomainError("Este telefone também está vinculado a outro slot/conta. Edite somente o nome para preservar o isolamento.", "CONTACT_PHONE_SHARED_ACROSS_SLOTS");
      }
    }
    const consentStatus = input.consentStatus ?? "PENDING";
    await this.db.contact.update({
      where: { id: contactId },
      data: {
        phoneE164,
        consentStatus,
        optedInAt: consentStatus === "OPTED_IN" ? new Date() : null,
        optedOutAt: consentStatus === "OPTED_OUT" ? new Date() : null,
      },
    });
    if (input.manualName) {
      if (oldPhone !== phoneE164) await this.clearManualName(instanceId, account.jid, oldPhone);
      await this.persistManualName(instanceId, account.jid, phoneE164, input.name);
    }
    await this.audit.record({ event: "contact.updated", instanceId, correlationId: actor, payload: { contactId, consentStatus } });
  }

  private async persistManualName(instanceId: string, accountIdentityJid: string, phoneE164: string, value: string | null | undefined, mirrorToPhone = true): Promise<void> {
    const displayName = normalizeName(value);
    if (!displayName) {
      await this.clearManualName(instanceId, accountIdentityJid, phoneE164);
      return;
    }
    // Both forms of a Brazilian mobile (with/without the 9th digit) get the
    // name, so it shows on whichever one the WhatsApp chat uses.
    const phones = brazilPhoneVariants(phoneE164).map((digits) => `+${digits}`);
    await this.db.accountContactIdentity.updateMany({
      where: { instanceId, accountIdentityJid, phoneE164: { in: phones }, nameSource: "MANUAL_NEXO" },
      data: { displayName, nameSource: "MANUAL_NEXO" },
    });
    for (const phone of phones) {
      const canonicalJid = `${phone.slice(1)}@s.whatsapp.net`;
      await this.db.accountContactIdentity.upsert({
        where: { instanceId_accountIdentityJid_canonicalJid: { instanceId, accountIdentityJid, canonicalJid } },
        create: { instanceId, accountIdentityJid, canonicalJid, phoneE164: phone, displayName, nameSource: "MANUAL_NEXO" },
        update: { phoneE164: phone, displayName, nameSource: "MANUAL_NEXO" },
      });
    }
    invalidateDirectoryCatalog(instanceId);
    if (mirrorToPhone) mirrorContactNameToPhoneBook({ instanceId, accountIdentityJid, phoneE164, name: displayName });
  }

  private async persistImportedNameIfMissing(instanceId: string, accountIdentityJid: string, phoneE164: string, value: string): Promise<void> {
    const canonicalJid = `${phoneE164.replace(/\D/g, "")}@s.whatsapp.net`;
    const existing = await this.db.accountContactIdentity.findUnique({
      where: { instanceId_accountIdentityJid_canonicalJid: { instanceId, accountIdentityJid, canonicalJid } },
      select: { displayName: true },
    });
    // Bulk imports stay in Nexo: one address-book write per row would be a
    // burst of app-state patches on the account.
    if (!existing?.displayName?.trim()) await this.persistManualName(instanceId, accountIdentityJid, phoneE164, value, false);
  }

  private async clearManualName(instanceId: string, accountIdentityJid: string, phoneE164: string): Promise<void> {
    const phones = brazilPhoneVariants(phoneE164).map((digits) => `+${digits}`);
    await this.db.accountContactIdentity.updateMany({
      where: { instanceId, accountIdentityJid, phoneE164: { in: phones }, nameSource: "MANUAL_NEXO" },
      data: { displayName: null, nameSource: null },
    });
    invalidateDirectoryCatalog(instanceId);
  }

  public async remove(instanceId: string, contactId: string, actor: string): Promise<void> {
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) throw new DomainError("A conta WhatsApp atual está desconectada.", "INSTANCE_NOT_READY");
    await this.db.recipientListMember.delete({ where: { listId_contactId: { listId: list.id, contactId } } });
    invalidateDirectoryCatalog(instanceId);
    await this.audit.record({ event: "contact.removed_from_list", instanceId, correlationId: actor, payload: { contactId } });
  }

  public async importCsv(instanceId: string, csv: string, actor: string, campaignStatus: CampaignContactStatus = "CANDIDATE"): Promise<ImportResult> {
    if (csv.length > 1_500_000) throw new DomainError("O CSV excede o limite de 1,5 MB.", "CSV_TOO_LARGE");
    const rows = parseCsv(csv.replace(/^\uFEFF/, ""));
    if (rows.length < 2) throw new DomainError("O CSV deve ter cabeçalho e ao menos um contato.", "INVALID_CSV");
    if (rows.length > 2_001) throw new DomainError("O CSV suporta no máximo 2.000 contatos por importação.", "CSV_TOO_LARGE");
    const headers = rows[0]?.map((header) => header.trim().toLocaleLowerCase("pt-BR")) ?? [];
    const phoneIndex = headers.findIndex((header) => ["phone", "telefone", "celular"].includes(header));
    const nameIndex = headers.findIndex((header) => ["name", "nome"].includes(header));
    const consentIndex = headers.findIndex((header) => ["optin", "opt-in", "opt_in", "consent", "consentimento"].includes(header));
    if (phoneIndex < 0) throw new DomainError("O CSV precisa ter a coluna phone ou telefone.", "INVALID_CSV");

    const result: ImportResult = { imported: 0, duplicates: 0, invalid: [] };
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.ready || !account.jid) throw new DomainError("A conta WhatsApp atual está desconectada.", "INSTANCE_NOT_READY");
    for (const [offset, row] of rows.slice(1).entries()) {
      const line = offset + 2;
      try {
        const phone = row[phoneIndex] ?? "";
        const name = nameIndex >= 0 ? row[nameIndex] : undefined;
        const consentStatus = csvConsent(consentIndex >= 0 ? row[consentIndex] : undefined);
        const contact = await this.getOrCreate({ phone, name, consentStatus, source: "CSV_XLSX" });
        const existing = await this.db.recipientListMember.findUnique({ where: { listId_contactId: { listId: list.id, contactId: contact.id } } });
        if (existing) {
          result.duplicates += 1;
          if (name?.trim()) await this.persistImportedNameIfMissing(instanceId, account.jid, contact.phoneE164, name);
          if (campaignStatus === "APPROVED" && account.jid && (!existing.sourceAccountJid || existing.sourceAccountJid === account.jid)) {
            await this.db.recipientListMember.update({ where: { listId_contactId: { listId: list.id, contactId: contact.id } }, data: { sourceAccountJid: account.jid, campaignStatus } });
          }
        }
        else {
          await this.db.recipientListMember.create({ data: { listId: list.id, contactId: contact.id, source: "CSV_XLSX", sourceAccountJid: account.jid, campaignStatus } });
          if (name?.trim()) await this.persistImportedNameIfMissing(instanceId, account.jid, contact.phoneE164, name);
          result.imported += 1;
        }
      } catch (error) {
        result.invalid.push({ line, reason: error instanceof Error ? error.message : "Registro inválido" });
      }
    }
    await this.audit.record({ event: "contact.csv_imported", instanceId, correlationId: actor, payload: { imported: result.imported, duplicates: result.duplicates, invalid: result.invalid.length, campaignStatus, accountIdentityJid: account.jid } });
    return result;
  }

  public async previewVcf(instanceId: string, vcf: string): Promise<{ rows: ContactImportPreviewRow[] }> {
    if (vcf.length > 3_000_000) throw new DomainError("O VCF excede o limite de 3 MB.", "VCF_TOO_LARGE");
    return this.previewImport(instanceId, parseVcf(vcf));
  }

  public async importVcf(instanceId: string, vcf: string, actor: string, campaignStatus: CampaignContactStatus = "CANDIDATE"): Promise<ImportResult> {
    if (vcf.length > 3_000_000) throw new DomainError("O VCF excede o limite de 3 MB.", "VCF_TOO_LARGE");
    return this.importBatch(instanceId, parseVcf(vcf), actor, campaignStatus);
  }

  private async requireList(instanceId: string): Promise<{ id: string }> {
    return this.db.recipientList.findUniqueOrThrow({ where: { instanceId }, select: { id: true } });
  }

  public async setCampaignStatus(instanceId: string, contactId: string, status: CampaignContactStatus, actor: string): Promise<void> {
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.jid) throw new DomainError("A conta WhatsApp atual não está identificada.", "ACCOUNT_IDENTITY_REQUIRED");
    const result = await this.db.recipientListMember.updateMany({
      where: { listId: list.id, contactId, sourceAccountJid: account.jid },
      data: { campaignStatus: status },
    });
    if (result.count !== 1) throw new DomainError("O contato não pertence à conta WhatsApp atual.", "CONTACT_ACCOUNT_MISMATCH");
    await this.audit.record({ event: "contact.campaign_status_changed", instanceId, correlationId: actor, payload: { contactId, status, accountIdentityJid: account.jid } });
  }

  public async setCampaignStatusBulk(instanceId: string, contactIds: readonly string[], status: CampaignContactStatus, actor: string): Promise<{ updated: number }> {
    const list = await this.requireList(instanceId);
    const account = await this.currentAccount(instanceId);
    if (!account.jid) throw new DomainError("A conta WhatsApp atual não está identificada.", "ACCOUNT_IDENTITY_REQUIRED");
    const result = await this.db.recipientListMember.updateMany({ where: { listId: list.id, contactId: { in: [...new Set(contactIds)] }, sourceAccountJid: account.jid }, data: { campaignStatus: status } });
    await this.audit.record({ event: "contact.campaign_status_bulk_changed", instanceId, correlationId: actor, payload: { status, updated: result.count, accountIdentityJid: account.jid } });
    return { updated: result.count };
  }

  private async getOrCreate(input: ContactInput) {
    const phoneE164 = normalizePhone(input.phone);
    const consentStatus = input.consentStatus ?? "PENDING";
    const source = normalizeSource(input.source);
    const externalRef = input.externalRef?.trim().slice(0, 128) || null;
    const contact = await this.db.contact.upsert({
      where: { phoneE164 },
      create: {
        phoneE164,
        // Names are persisted only in AccountContactIdentity, never as a
        // global phone -> name mapping that could leak into another slot.
        firstName: null,
        externalRef,
        metadata: { source },
        consentStatus,
        optedInAt: consentStatus === "OPTED_IN" ? new Date() : null,
        optedOutAt: consentStatus === "OPTED_OUT" ? new Date() : null,
      },
      update: {
        ...(externalRef ? { externalRef } : {}),
        ...(input.source ? { metadata: { source } } : {}),
      },
      select: { id: true, phoneE164: true, consentStatus: true },
    });
    return contact;
  }
}
