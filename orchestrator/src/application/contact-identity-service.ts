import type { PrismaClient } from "@prisma/client";

export type ContactIdentityInput = {
  jid?: string | null | undefined;
  phone?: string | null | undefined;
  /** Phone resolved from a confirmed account-scoped PN mapping. */
  trustedPhone?: string | null | undefined;
  /** Current connected WhatsApp account. Identity is never shared across accounts. */
  accountIdentityJid?: string | null | undefined;
  /** Name already persisted by the operator/import/history layer. */
  storedName?: string | null | undefined;
  /** Legacy caller-provided name. Account-scoped Central reads never use a global Contact field. */
  trustedContactName?: string | null | undefined;
  name?: string | null | undefined;
  pushName?: string | null | undefined;
  notify?: string | null | undefined;
  verifiedName?: string | null | undefined;
  businessName?: string | null | undefined;
  source?: string | null | undefined;
  localAccountNames?: readonly string[] | undefined;
  /** Internal audit metadata for the resolved display name. */
  resolvedNameSource?: string | null | undefined;
  resolvedNameSourceInstanceId?: string | null | undefined;
};

export type ContactIdentity = {
  jid: string | null;
  phone: string | null;
  formattedPhone: string;
  displayName: string;
  avatarUrl: string | null;
  initials: string;
  source: string;
  isResolved: boolean;
  nameSource: string;
  nameSourceInstanceId: string | null;
};

function clean(value: string | null | undefined): string | null {
  const normalized = value?.trim().replace(/\s+/g, " ") ?? "";
  return normalized ? normalized.slice(0, 120) : null;
}

function canonicalJid(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

function phoneFrom(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const trimmed = value.trim();
  const source = canonicalJid(trimmed) ?? trimmed;
  const [, server] = source.split("@");
  // A LID is an opaque account-scoped identifier, never an E.164 number.
  // Only PN JIDs (or an explicit bare phone supplied by the operator) may
  // produce a phone candidate.
  if (server && server !== "s.whatsapp.net" && server !== "c.us") return null;
  const local = source.split("@")[0] ?? source;
  const digits = local.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

function isSyntheticLidPhone(jid: string | null | undefined, phone: string | null | undefined): boolean {
  const ref = canonicalJid(jid);
  if (!ref?.endsWith("@lid") || !phone) return false;
  const digits = (value: string) => value.replace(/\D/g, "");
  return digits(ref) === digits(phone);
}

function inputPhone(input: ContactIdentityInput): string | null {
  const mappedPhone = phoneFrom(input.trustedPhone);
  if (mappedPhone) return mappedPhone;
  const jid = canonicalJid(input.jid);
  // A stored phone paired with a LID is not trusted unless a confirmed PN
  // mapping has already been represented as the JID itself/scoped identity.
  if (jid?.endsWith("@lid")) return null;
  return phoneFrom(input.phone) ?? phoneFrom(jid);
}

function scopedPhone(jid: string | null, phone: string | null): string | null {
  if (!phone || isSyntheticLidPhone(jid, phone)) return null;
  return phoneFrom(phone);
}

function isSavedContactSource(source: string | null | undefined): boolean {
  return source === "WHATSAPP_CONTACT" || source === "SAVED_CONTACT" || source === "ADDRESS_BOOK";
}

function identityNamePriority(source: string | null | undefined): number {
  if (source === "MANUAL_NEXO" || source === "MANUAL") return 0;
  if (isSavedContactSource(source)) return 1;
  if (source === "PUSH_NAME" || source === "PROFILE_NAME" || source === "WHATSAPP_HISTORY" || source === "PRIVATE_CHAT") return 2;
  return 3;
}

export function formatContactPhone(phone: string | null): string {
  if (!phone) return "Número não identificado";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("55")) return `+55 ${digits.slice(2, 4)} ${digits.slice(4, 9)}-${digits.slice(9)}`;
  if (digits.length === 12 && digits.startsWith("55")) return `+55 ${digits.slice(2, 4)} ${digits.slice(4, 8)}-${digits.slice(8)}`;
  return `+${digits}`;
}

function initialsFor(name: string | null, phone: string | null): string {
  if (!name) return "•";
  const parts = name.split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? `${parts[0]?.[0] ?? ""}${parts.at(-1)?.[0] ?? ""}` : name.slice(0, 2)).toUpperCase();
}

function isPhoneLike(value: string | null, phone: string | null): boolean {
  if (!value) return true;
  const left = value.replace(/\D/g, "");
  const right = phone?.replace(/\D/g, "") ?? "";
  return Boolean(left && right && left === right);
}

function comparableName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]/g, "");
}

function isPlaceholder(value: string | null): boolean {
  if (!value) return true;
  return ["nome não disponível", "sem nome", "número não identificado"].includes(
    value.toLocaleLowerCase("pt-BR"),
  );
}

function isLocalAccountName(value: string, accountNames: readonly string[]): boolean {
  const key = comparableName(value);
  return Boolean(key && accountNames.some((accountName) => comparableName(accountName) === key));
}

/** Central identity resolver. Contact is the durable operator/cache layer; Baileys is enrichment only. */
export class ContactIdentityService {
  public constructor(private readonly db: PrismaClient) {}

  public async resolve(instanceId: string, input: ContactIdentityInput): Promise<ContactIdentity> {
    return (await this.resolveMany(instanceId, [input]))[0] as ContactIdentity;
  }

  public async resolveMany(instanceId: string, inputs: readonly ContactIdentityInput[]): Promise<ContactIdentity[]> {
    if (inputs.length === 0) return [];
    const accountIdentityJids = [...new Set(inputs.map((input) => canonicalJid(input.accountIdentityJid)).filter((value): value is string => Boolean(value)))];
    // Never let one resolver batch share phone/JID maps across two live
    // accounts. Split mixed batches first; each recursive call below then has
    // exactly one account scope (or the explicit unscoped legacy scope).
    if (accountIdentityJids.length > 1) {
      const result = new Array<ContactIdentity>(inputs.length);
      const grouped = new Map<string, Array<{ index: number; input: ContactIdentityInput }>>();
      inputs.forEach((input, index) => {
        const key = canonicalJid(input.accountIdentityJid) ?? "__UNSCOPED__";
        const rows = grouped.get(key) ?? [];
        rows.push({ index, input });
        grouped.set(key, rows);
      });
      await Promise.all([...grouped.values()].map(async (rows) => {
        const resolved = await this.resolveMany(instanceId, rows.map((row) => row.input));
        rows.forEach((row, index) => { result[row.index] = resolved[index]!; });
      }));
      return result;
    }
    // A batch must never combine identities from two live accounts. Callers
    // normally provide one account per batch; mixed input is still handled by
    // selecting only the scoped rows that match each input below.
    // Account labels are scoped to the live session supplied by the caller;
    // never use Instance.accountName from another slot as a contact name or
    // as a global provider-name filter.
    // Each contact usually repeats the same account name. Keeping thousands
    // of identical exclusions makes every name comparison quadratic.
    const localAccountNames = [...new Set(inputs.flatMap((input) => input.localAccountNames ?? []))];
    const phones = [...new Set(inputs.map(inputPhone).filter((value): value is string => Boolean(value)))];
    const refs = [...new Set(inputs.flatMap((input) => [canonicalJid(input.jid), input.jid?.trim().toLowerCase()].filter((value): value is string => Boolean(value))))];
    const [stored, provider, scoped] = await Promise.all([
      phones.length === 0 && refs.length === 0
      ? []
      : this.db.contact.findMany({
          where: {
            OR: [
              ...(phones.length > 0 ? [{ phoneE164: { in: phones } }] : []),
              ...(refs.length > 0 ? [{ externalRef: { in: refs } }] : []),
            ],
            listMemberships: {
              some: {
                list: { instanceId },
                sourceAccountJid: accountIdentityJids.length > 0
                  ? { in: accountIdentityJids }
                  : "__NO_CURRENT_ACCOUNT__",
              },
            },
          },
          select: { phoneE164: true, externalRef: true, metadata: true },
        }),
      phones.length === 0 && refs.length === 0
        ? []
        : this.db.whatsAppContact.findMany({
          where: {
            instanceId,
            enabled: true,
            sourceAccountJid: accountIdentityJids.length > 0
              ? { in: accountIdentityJids }
              : "__NO_CURRENT_ACCOUNT__",
            OR: [
              ...(phones.length > 0 ? [{ phoneE164: { in: phones } }] : []),
              ...(refs.length > 0 ? [{ jid: { in: refs } }] : []),
            ],
          },
          orderBy: { lastSeenAt: "desc" },
          select: { jid: true, phoneE164: true, displayName: true, source: true },
        }),
      accountIdentityJids.length === 0 || (phones.length === 0 && refs.length === 0)
        ? []
        : this.db.accountContactIdentity.findMany({
            where: {
              instanceId,
              accountIdentityJid: { in: accountIdentityJids },
              OR: [
                ...(phones.length > 0 ? [{ phoneE164: { in: phones } }] : []),
                ...(refs.length > 0 ? [{ canonicalJid: { in: refs } }] : []),
              ],
            },
            select: { accountIdentityJid: true, canonicalJid: true, phoneE164: true, displayName: true, avatarUrl: true, nameSource: true, updatedAt: true },
          }),
    ]);
    const byPhone = new Map(stored.map((contact) => [contact.phoneE164, contact]));
    const byRef = new Map<string, (typeof stored)[number]>();
    for (const contact of stored) {
      if (contact.externalRef) {
        byRef.set(contact.externalRef, contact);
        byRef.set(canonicalJid(contact.externalRef) ?? contact.externalRef, contact);
      }
    }
    const providerByPhone = new Map<string, (typeof provider)[number]>();
    const providerByRef = new Map<string, (typeof provider)[number]>();
    for (const contact of provider) {
      const providerName = clean(contact.displayName);
      const ref = canonicalJid(contact.jid);
      const phone = ref?.endsWith("@lid") ? null : phoneFrom(contact.phoneE164) ?? phoneFrom(ref);
      const isUsable = Boolean(providerName && !isPlaceholder(providerName) && !isPhoneLike(providerName, phone) && !isLocalAccountName(providerName, localAccountNames));
      if (phone) {
        const current = providerByPhone.get(phone);
        const currentUsable = isUsableProvider(current, phone, localAccountNames);
        const candidatePriority = isSavedContactSource(contact.source) ? 1 : 2;
        const currentPriority = isSavedContactSource(current?.source) ? 1 : 2;
        if (!current || (isUsable && (!currentUsable || candidatePriority < currentPriority)))
          providerByPhone.set(phone, contact);
      }
      if (ref && (!providerByRef.has(ref) || (isUsable && !isUsableProvider(providerByRef.get(ref), phone, localAccountNames))))
        providerByRef.set(ref, contact);
    }
    const scopedByKey = new Map<string, (typeof scoped)[number]>();
    const scopedByPhone = new Map<string, (typeof scoped)[number]>();
    for (const identity of scoped) {
      const account = canonicalJid(identity.accountIdentityJid) ?? identity.accountIdentityJid;
      const ref = canonicalJid(identity.canonicalJid) ?? identity.canonicalJid;
      const trustedPhone = scopedPhone(identity.canonicalJid, identity.phoneE164);
      // AccountContactIdentity is already scoped by instance + live account.
      // The caller only asks for identities that came from the current
      // directory snapshot (provider, current-account conversation or an
      // explicitly resolved JID), so a valid scoped name remains usable even
      // when the WhatsAppContact catalog row was compacted during restart.
      // Never fall back to the global Contact.firstName for an account-scoped
      // request; that is the cross-slot leakage this resolver prevents.
      if (account && ref) scopedByKey.set(`${account}:${ref}`, identity);
      if (account && trustedPhone) {
        const key = `${account}:${trustedPhone}`;
        const current = scopedByPhone.get(key);
        const candidatePriority = identityNamePriority(identity.nameSource);
        const currentPriority = identityNamePriority(current?.nameSource);
        if (!current || candidatePriority < currentPriority || (candidatePriority === currentPriority && identity.updatedAt > current.updatedAt))
          scopedByPhone.set(key, identity);
      }
    }
    // The account's own chat ("message yourself") must read like WhatsApp:
    // WhatsApp sends a masked "+55∙∙∙50" profile name for it. Show the
    // connected account's name instead.
    const accountPhone = accountIdentityJids.length === 1 && accountIdentityJids[0]!.endsWith("@s.whatsapp.net")
      ? phoneFrom(accountIdentityJids[0]!)
      : null;
    const selfRefs = new Set(scoped
      .filter((identity) => accountPhone && scopedPhone(identity.canonicalJid, identity.phoneE164) === accountPhone)
      .map((identity) => canonicalJid(identity.canonicalJid) ?? identity.canonicalJid));
    const isSelf = (ref: string | null, phone: string | null) => Boolean(
      accountIdentityJids.length === 1 && (
        (ref && (ref === accountIdentityJids[0] || selfRefs.has(ref))) ||
        (accountPhone && phone === accountPhone)
      ),
    );
    const selfAccount = inputs.some((input) => isSelf(canonicalJid(input.jid), inputPhone(input)))
      ? await this.db.instance.findUnique({ where: { id: instanceId }, select: { connectedAccountName: true, accountName: true } }).catch(() => null)
      : null;
    const selfName = `${clean(selfAccount?.connectedAccountName) ?? clean(selfAccount?.accountName) ?? "Você"} (você)`;
    return inputs.map((input) => {
      const phone = inputPhone(input);
      const ref = canonicalJid(input.jid) ?? input.jid?.trim().toLowerCase() ?? null;
      const account = canonicalJid(input.accountIdentityJid) ?? input.accountIdentityJid?.trim().toLowerCase() ?? null;
      if (isSelf(ref, phone)) {
        return this.fromKnown({ ...input, trustedPhone: accountPhone ?? phone, storedName: selfName, resolvedNameSource: "SELF", localAccountNames: [] });
      }
      const contact = (phone ? byPhone.get(phone) : undefined) ?? (ref ? byRef.get(ref) : undefined);
      const known = (phone ? providerByPhone.get(phone) : undefined) ?? (ref ? providerByRef.get(ref) : undefined);
      const scopedCandidates = [
        account && ref ? scopedByKey.get(`${account}:${ref}`) : undefined,
        account && phone ? scopedByPhone.get(`${account}:${phone}`) : undefined,
      ].filter((identity, index, candidates): identity is NonNullable<typeof identity> =>
        Boolean(identity && candidates.indexOf(identity) === index),
      );
      scopedCandidates.sort((left, right) =>
        identityNamePriority(left.nameSource) - identityNamePriority(right.nameSource)
        || (right.updatedAt instanceof Date ? right.updatedAt.getTime() : 0)
          - (left.updatedAt instanceof Date ? left.updatedAt.getTime() : 0),
      );
      const scopedIdentity = scopedCandidates[0];
      const scopedNameSource = scopedIdentity?.nameSource ?? null;
      const manualScopedName = scopedNameSource === "MANUAL_NEXO" || scopedNameSource === "MANUAL"
        ? scopedIdentity?.displayName
        : null;
      const savedScopedName = isSavedContactSource(scopedNameSource)
        ? scopedIdentity?.displayName
        : null;
      const savedProviderName = isSavedContactSource(known?.source) ? known?.displayName ?? null : null;
      const liveSavedContactName = isSavedContactSource(input.source)
        ? input.name ?? savedProviderName
        : savedProviderName;
      const scopedProfileName = scopedIdentity && !manualScopedName && !savedScopedName
        ? scopedIdentity.displayName
        : null;
      const metadataSource = typeof contact?.metadata === "object" && contact.metadata !== null && typeof (contact.metadata as { source?: unknown }).source === "string"
        ? String((contact.metadata as { source: string }).source)
        : null;
      const resolvedPhone = scopedPhone(ref, scopedIdentity?.phoneE164 ?? null)
        ?? (known ? (canonicalJid(known.jid)?.endsWith("@lid") ? null : phoneFrom(known.phoneE164)) : null)
        ?? phone;
      return this.fromKnown({
        ...input,
        trustedPhone: resolvedPhone,
        // AccountContactIdentity is the strongest durable name. Contact is
        // only considered here because the query above already required a
        // membership owned by this exact live account; global contacts from
        // another slot cannot enter this fallback.
        storedName: manualScopedName ?? savedScopedName ?? liveSavedContactName ?? (account ? undefined : input.storedName),
        // Contact.firstName is global by phone and is never a display-name
        // source for the Central. Keep only an explicitly scoped input name.
        trustedContactName: account ? undefined : input.trustedContactName,
        name: liveSavedContactName ? undefined : input.name ?? known?.displayName,
        pushName: input.pushName ?? scopedProfileName ?? undefined,
        source: input.source ?? metadataSource ?? known?.source,
        resolvedNameSource: manualScopedName
          ? "MANUAL_NEXO"
          : savedScopedName
            ? (scopedNameSource ?? "SAVED_CONTACT")
            : liveSavedContactName
              ? (isSavedContactSource(input.source) ? input.source : known?.source ?? "SAVED_CONTACT")
              : scopedProfileName
                ? (scopedNameSource ?? "PUSH_NAME")
                : input.pushName
                  ? "PUSH_NAME"
                  : null,
        resolvedNameSourceInstanceId: account ? instanceId : null,
        localAccountNames,
      });
    });
  }

  public async resolveManyForInstances(
    inputs: readonly { instanceId: string; identity: ContactIdentityInput }[],
  ): Promise<ContactIdentity[]> {
    if (inputs.length === 0) return [];
    const result = new Array<ContactIdentity>(inputs.length);
    const grouped = new Map<string, Array<{ index: number; identity: ContactIdentityInput }>>();
    inputs.forEach((item, index) => {
      const groupKey = `${item.instanceId}\u0000${canonicalJid(item.identity.accountIdentityJid) ?? "unscoped"}`;
      const rows = grouped.get(groupKey) ?? [];
      rows.push({ index, identity: item.identity });
      grouped.set(groupKey, rows);
    });
    await Promise.all([...grouped].map(async ([groupKey, rows]) => {
      const instanceId = groupKey.slice(0, groupKey.indexOf("\u0000"));
      const identities = await this.resolveMany(instanceId, rows.map((row) => row.identity));
      rows.forEach((row, index) => { result[row.index] = identities[index] as ContactIdentity; });
    }));
    return result;
  }

  public fromKnown(input: ContactIdentityInput): ContactIdentity {
    const jid = canonicalJid(input.jid);
    const phone = input.trustedPhone ?? inputPhone(input);
    const accountNames = input.localAccountNames ?? [];
    const candidates = [input.storedName, input.pushName, input.notify, input.verifiedName, input.businessName, input.name, input.trustedContactName]
      .map(clean)
      .filter((value): value is string => Boolean(value && !isPlaceholder(value) && !isPhoneLike(value, phone) && !isLocalAccountName(value, accountNames)));
    const displayName = candidates[0] ?? formatContactPhone(phone);
    const nameSource = clean(input.resolvedNameSource)
      ?? (candidates.length === 0
        ? "PHONE"
        : input.storedName
          ? "MANUAL_NEXO"
          : input.pushName || input.notify || input.verifiedName || input.businessName
            ? "PUSH_NAME"
            : input.name
              ? "SAVED_CONTACT"
              : "PROFILE_NAME");
    return {
      jid,
      phone,
      formattedPhone: formatContactPhone(phone),
      displayName,
      avatarUrl: null,
      initials: initialsFor(candidates[0] ?? null, phone),
      source: clean(input.source) ?? "WhatsApp",
      isResolved: Boolean(candidates[0] || phone),
      nameSource,
      nameSourceInstanceId: input.resolvedNameSourceInstanceId ?? canonicalJid(input.accountIdentityJid),
    };
  }
}

function isUsableProvider(
  contact: { displayName: string | null; phoneE164: string | null; jid: string } | undefined,
  phone: string | null,
  localAccountNames: readonly string[],
): boolean {
  if (!contact) return false;
  const name = clean(contact.displayName);
  return Boolean(name && !isPlaceholder(name) && !isPhoneLike(name, phone) && !isLocalAccountName(name, localAccountNames));
}
