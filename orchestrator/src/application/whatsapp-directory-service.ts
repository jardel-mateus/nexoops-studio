import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { AvailableContact } from "../infrastructure/baileys/session-manager.js";
import { ContactIdentityService, type ContactIdentity } from "./contact-identity-service.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import { normalizeSearchText } from "./search-normalization.js";
import { DomainError } from "../domain/errors.js";

export type DirectoryContact = {
  instanceId: string;
  contactIdentity: string;
  jid: string;
  pnJid: string | null;
  lid: string | null;
  phone: string | null;
  displayName: string;
  avatarUrl: string | null;
  initials: string;
  source: string;
  hasConversation: boolean;
  conversationId: string | null;
  contactId: string | null;
  lastText: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  isPinned: boolean;
  identity: ContactIdentity;
};

export type DirectoryPage = {
  instanceId: string;
  accountIdentity: string | null;
  total: number;
  contacts: DirectoryContact[];
};

function canonicalJid(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

function phoneKey(value: string | null | undefined): string | null {
  const digits = value?.replace(/\D/g, "") ?? "";
  return digits ? digits : null;
}

function identityKey(instanceId: string, accountIdentityJid: string, jid: string | null | undefined, phone: string | null | undefined): string {
  const phoneDigits = phoneKey(phone);
  const localKey = phoneDigits ? `phone:${phoneDigits}` : `jid:${canonicalJid(jid) ?? jid ?? "unknown"}`;
  return `${instanceId}\u0000${accountIdentityJid}\u0000${localKey}`;
}

function belongsToLiveAccount(jid: string | null | undefined, phone: string | null | undefined, liveJid: string | null, livePhone: string | null): boolean {
  const leftJid = canonicalJid(jid);
  const rightJid = canonicalJid(liveJid);
  if (leftJid && rightJid && leftJid === rightJid) return true;
  const leftPhone = phoneKey(phone) ?? (leftJid?.endsWith("@s.whatsapp.net") || leftJid?.endsWith("@c.us") ? phoneKey(leftJid) : null);
  return Boolean(leftPhone && phoneKey(livePhone) && leftPhone === phoneKey(livePhone));
}

function isFormattedPhone(identity: ContactIdentity): boolean {
  return !identity.phone || identity.displayName === identity.formattedPhone;
}

/**
 * The WhatsApp contact catalog of a chip (thousands of contacts + their
 * resolved names) costs seconds to build and barely changes, so it is reused
 * per chip/account: fresh for a minute, then served at once while a
 * background rebuild runs (up to 6 h old). Conversations are never cached.
 * Contact edits call invalidateDirectoryCatalog() so new names show at once.
 */
type ProviderCatalog = { contacts: AvailableContact[]; identities: ContactIdentity[] };
const CATALOG_FRESH_MS = 60_000;
const CATALOG_STALE_MS = 6 * 60 * 60_000;
const catalogCache = new Map<string, { at: number; value: ProviderCatalog; refreshing?: Promise<ProviderCatalog> | undefined }>();

export function invalidateDirectoryCatalog(instanceId?: string): void {
  if (!instanceId) {
    catalogCache.clear();
    return;
  }
  for (const key of catalogCache.keys()) if (key.startsWith(`${instanceId}|`)) catalogCache.delete(key);
}

/**
 * Account-scoped directory used by the Central de Conversas. It deliberately
 * composes the live Baileys snapshot with current-account conversations in
 * one backend response, so the browser never has to merge identities itself.
 */
export class WhatsAppDirectoryService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
    private readonly identities: ContactIdentityService,
    private readonly logger?: Logger,
  ) {}

  public async getGroups(instanceId: string) {
    if (!instanceId?.trim()) throw new DomainError("A conta do diretório é obrigatória.", "INSTANCE_ID_REQUIRED");
    const live = this.sessions.liveAccountIdentity(instanceId);
    if (!live.connected || !live.jid) return [];
    return this.sessions.listPromotionGroups(instanceId);
  }

  /** The chip's WhatsApp contact catalog with resolved names (cached, see above). */
  private async providerCatalog(instanceId: string, accountJid: string, localAccountNames: string[]): Promise<ProviderCatalog> {
    const key = `${instanceId}|${accountJid}|${localAccountNames.join(",")}`;
    const cached = catalogCache.get(key);
    const age = cached ? Date.now() - cached.at : Infinity;
    if (cached && age < CATALOG_FRESH_MS) return cached.value;
    const rebuild = () => this.buildProviderCatalog(instanceId, accountJid, localAccountNames).then((value) => {
      catalogCache.set(key, { at: Date.now(), value });
      return value;
    });
    if (cached && age < CATALOG_STALE_MS) {
      if (!cached.refreshing) {
        cached.refreshing = rebuild().catch((error: unknown) => {
          this.logger?.warn({ error, instanceId }, "falha ao atualizar catálogo de contatos em segundo plano");
          return cached.value;
        }).finally(() => { cached.refreshing = undefined; });
      }
      return cached.value;
    }
    return rebuild();
  }

  private async buildProviderCatalog(instanceId: string, accountJid: string, localAccountNames: string[]): Promise<ProviderCatalog> {
    const [providerPage, manualMembers] = await Promise.all([
      this.sessions.listAvailableContacts(instanceId, { take: 100_000, skip: 0, synchronize: false }),
      this.db.recipientListMember.findMany({
        where: { list: { instanceId }, sourceAccountJid: accountJid, source: { notIn: ["WHATSAPP", "WHATSAPP_SYNC"] } },
        // Contact.firstName is global by phone; the identity resolver below
        // receives the account-scoped Nexo/saved name instead.
        select: { source: true, contact: { select: { externalRef: true, phoneE164: true } } },
      }),
    ]);
    const contacts: AvailableContact[] = [...providerPage.contacts, ...manualMembers.map(({ source, contact }) => ({
      id: contact.externalRef ?? `${contact.phoneE164.replace(/\D/g, "")}@s.whatsapp.net`,
      phone: contact.phoneE164,
      name: null,
      source,
      validPhone: true,
    }))];
    const identities = await this.identities.resolveMany(instanceId, contacts.map((contact) => ({
      jid: contact.id,
      phone: contact.phone,
      accountIdentityJid: accountJid,
      name: contact.name,
      pushName: contact.pushName,
      notify: contact.notify,
      verifiedName: contact.verifiedName,
      businessName: contact.businessName,
      source: contact.source,
      localAccountNames,
    })));
    return { contacts, identities };
  }

  public async getContacts(
    instanceId: string,
    options: { query?: string; take?: number; skip?: number } = {},
  ): Promise<DirectoryPage> {
    if (!instanceId?.trim()) throw new DomainError("A conta do diretório é obrigatória.", "INSTANCE_ID_REQUIRED");
    const live = this.sessions.liveAccountIdentity(instanceId);
    if (!live.connected || !live.jid) return { instanceId, accountIdentity: null, total: 0, contacts: [] };
    const startedAt = Date.now();
    // Another slot's owner can be a legitimate contact of this account.
    // Only the current socket's own identity is excluded from its directory.
    const localAccountNames = live.name?.trim() ? [live.name] : [];
    const accountJid = live.jid;

    const { contacts: providerContacts, identities: providerIdentities } = await this.providerCatalog(instanceId, accountJid, localAccountNames);
    const providerFinishedAt = Date.now();
    const conversations = await this.db.conversation.findMany({
      where: { instanceId, accountIdentityJid: live.jid },
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
      take: 100_000,
      select: {
        id: true,
        contactId: true,
        contactJid: true,
        lastText: true,
        lastMessageAt: true,
        unreadCount: true,
        contact: { select: { phoneE164: true } },
      },
    });

    const conversationsFinishedAt = Date.now();
    const conversationInputs = conversations.map((conversation) => ({
      jid: conversation.contactJid,
      phone: conversation.contact?.phoneE164,
      accountIdentityJid: live.jid,
      source: "PRIVATE_CHAT",
      localAccountNames,
    }));
    const conversationIdentities = await this.identities.resolveMany(instanceId, conversationInputs);
    const identitiesFinishedAt = Date.now();

    const merged = new Map<string, DirectoryContact>();
    providerContacts
      .filter((contact) => !belongsToLiveAccount(contact.id, contact.phone, live.jid, live.phone))
      .forEach((contact) => {
      const index = providerContacts.indexOf(contact);
      const identity = providerIdentities[index]!;
      const key = identityKey(instanceId, live.jid ?? "", contact.id, identity.phone ?? contact.phone);
      merged.set(key, {
        instanceId,
        contactIdentity: key,
        jid: contact.id,
        pnJid: contact.pnJid ?? (contact.id.endsWith("@s.whatsapp.net") ? contact.id : null),
        lid: contact.lid ?? (contact.id.endsWith("@lid") ? contact.id : null),
        phone: identity.phone ?? contact.phone,
        displayName: identity.displayName,
        avatarUrl: identity.avatarUrl,
        initials: identity.initials,
        source: contact.source,
        hasConversation: false,
        conversationId: null,
        contactId: null,
        lastText: null,
        lastMessageAt: null,
        unreadCount: 0,
        isPinned: false,
        identity,
      });
      });

    // Pins are account-scoped and keyed by the chat JID (1.0.2 InboxPin).
    const pinnedJids = new Set(
      (await this.db.inboxPin.findMany({
        where: { instanceId, accountIdentityJid: live.jid, targetKind: "CONVERSATION" },
        select: { targetJid: true },
      }).catch(() => [] as Array<{ targetJid: string }>)).map((pin) => canonicalJid(pin.targetJid)),
    );

    conversations
      .filter((conversation) => !belongsToLiveAccount(conversation.contactJid, conversation.contact?.phoneE164, live.jid, live.phone))
      .forEach((conversation, index) => {
      // conversationIdentities is aligned with the original query, so use
      // the original row index when a self-chat is filtered out.
      const originalIndex = conversations.indexOf(conversation);
      const identity = conversationIdentities[originalIndex]!;
      const key = identityKey(instanceId, live.jid ?? "", conversation.contactJid, identity.phone ?? conversation.contact?.phoneE164);
      const previous = merged.get(key);
      const pinned = pinnedJids.has(canonicalJid(conversation.contactJid));
      // Conversations arrive newest first. When one person has a second
      // (older, LID vs phone) row, keep the newest preview/time and only
      // add its unread count; overwriting made the list show stale data.
      if (previous?.hasConversation) {
        previous.unreadCount += conversation.unreadCount;
        previous.isPinned = previous.isPinned || pinned;
        return;
      }
      const mergedIdentity = previous?.identity && !isFormattedPhone(identity) ? identity : previous?.identity ?? identity;
      merged.set(key, {
        instanceId,
        contactIdentity: key,
        jid: previous?.jid ?? canonicalJid(conversation.contactJid) ?? conversation.contactJid,
        pnJid: previous?.pnJid ?? (conversation.contactJid.endsWith("@s.whatsapp.net") ? canonicalJid(conversation.contactJid) : null),
        lid: previous?.lid ?? (conversation.contactJid.endsWith("@lid") ? canonicalJid(conversation.contactJid) : null),
        phone: mergedIdentity.phone ?? previous?.phone ?? conversation.contact?.phoneE164 ?? null,
        displayName: mergedIdentity.displayName,
        avatarUrl: mergedIdentity.avatarUrl,
        initials: mergedIdentity.initials,
        source: previous?.source ?? "PRIVATE_CHAT",
        hasConversation: true,
        conversationId: conversation.id,
        contactId: conversation.contactId,
        lastText: conversation.lastText,
        lastMessageAt: conversation.lastMessageAt?.toISOString() ?? null,
        unreadCount: conversation.unreadCount,
        isPinned: pinned,
        identity: mergedIdentity,
      });
      });

    const query = normalizeSearchText(options.query);
    const all = [...merged.values()]
      .filter((contact) => !query || normalizeSearchText(`${contact.displayName} ${contact.phone ?? ""} ${contact.jid} ${contact.lastText ?? ""}`).includes(query) || (/^[+\d\s().-]+$/.test(options.query?.trim() ?? "") && Boolean(query.replace(/\D/g, "")) && (contact.phone ?? "").replace(/\D/g, "").includes(query.replace(/\D/g, ""))))
      .sort((left, right) => {
        const pinOrder = Number(right.isPinned) - Number(left.isPinned);
        if (pinOrder) return pinOrder;
        const dateDiff = (Date.parse(right.lastMessageAt ?? "") || 0) - (Date.parse(left.lastMessageAt ?? "") || 0);
        return dateDiff || left.displayName.localeCompare(right.displayName, "pt-BR");
      });
    const skip = Math.max(options.skip ?? 0, 0);
    const take = Math.max(options.take ?? all.length, 1);
    const finishedAt = Date.now();
    if (finishedAt - startedAt > 2_000) this.logger?.warn({
      instanceId,
      providerMs: providerFinishedAt - startedAt,
      conversationsMs: conversationsFinishedAt - providerFinishedAt,
      identitiesMs: identitiesFinishedAt - conversationsFinishedAt,
      mergeMs: finishedAt - identitiesFinishedAt,
      total: all.length,
    }, "consulta de diretório acima do orçamento de latência");
    return { instanceId, accountIdentity: live.jid, total: all.length, contacts: all.slice(skip, skip + take) };
  }
}
