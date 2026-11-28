const PROVIDER_NAME_SOURCES = new Set([
  "WHATSAPP_CONTACT",
  "WHATSAPP_HISTORY",
  "PRIVATE_CHAT",
  "SAVED_CONTACT",
  "ADDRESS_BOOK",
  "PUSH_NAME",
  "PROFILE_NAME",
]);

function comparableName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]/g, "");
}

function safeProviderName(
  value: string | null | undefined,
  phone: string | null,
  localAccountNames: readonly string[],
): string | null {
  const candidate = value?.trim().replace(/\s+/g, " ") ?? "";
  if (!candidate || !/[A-Za-zÀ-ÿ]/.test(candidate)) return null;
  const candidateDigits = candidate.replace(/\D/g, "");
  const phoneDigits = phone?.replace(/\D/g, "") ?? "";
  if (candidateDigits && phoneDigits && candidateDigits === phoneDigits) return null;
  const key = comparableName(candidate);
  if (localAccountNames.some((name) => comparableName(name) === key)) return null;
  return candidate.slice(0, 120);
}

export function resolveProviderContactName(input: {
  explicitName?: string | null | undefined;
  pushName?: string | null | undefined;
  existingName?: string | null | undefined;
  existingNameSource?: string | null | undefined;
  resolvedName?: string | null | undefined;
  phone: string | null;
  localAccountNames: readonly string[];
  providerSource: string;
}): { displayName: string | null; nameSource: string | null } {
  const previousName = safeProviderName(input.existingName, input.phone, input.localAccountNames);
  // An operator-edited name is authoritative until explicitly changed or
  // cleared in Nexo. A later address-book/profile sync must not replace it.
  if (previousName && (input.existingNameSource === "MANUAL_NEXO" || input.existingNameSource === "MANUAL")) {
    return { displayName: previousName, nameSource: input.existingNameSource };
  }

  const explicitName = safeProviderName(input.explicitName, input.phone, input.localAccountNames);
  if (explicitName) return { displayName: explicitName, nameSource: "SAVED_CONTACT" };

  // A saved address-book label outranks every profile/push update, including
  // partial provider events that no longer carry the `name` field.
  if (previousName && (input.existingNameSource === "WHATSAPP_CONTACT" || input.existingNameSource === "SAVED_CONTACT" || input.existingNameSource === "ADDRESS_BOOK")) {
    return {
      displayName: previousName,
      nameSource: input.existingNameSource === "WHATSAPP_CONTACT" ? "SAVED_CONTACT" : input.existingNameSource,
    };
  }

  const previousNameIsProvider = !input.existingNameSource || PROVIDER_NAME_SOURCES.has(input.existingNameSource);
  const pushName = previousNameIsProvider
    ? safeProviderName(input.pushName, input.phone, input.localAccountNames)
    : null;
  if (pushName) return { displayName: pushName, nameSource: "PUSH_NAME" };

  // Keep manually/imported labels stable unless the connected account supplies
  // an explicit contact name; cached identity data must not resurrect stale names.
  if (previousName) {
    return { displayName: previousName, nameSource: input.existingNameSource ?? input.providerSource };
  }

  const resolvedName = safeProviderName(input.resolvedName, input.phone, input.localAccountNames);
  const nameSource = !resolvedName
    ? null
    : input.providerSource === "WHATSAPP_CONTACT"
      ? "SAVED_CONTACT"
      : "PROFILE_NAME";
  return { displayName: resolvedName, nameSource };
}
