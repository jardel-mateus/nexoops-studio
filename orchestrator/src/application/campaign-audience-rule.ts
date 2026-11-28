export const CAMPAIGN_AUDIENCE_MODES = ["AUTO", "ALL_ELIGIBLE", "CUSTOM"] as const;

export type CampaignAudienceMode = (typeof CAMPAIGN_AUDIENCE_MODES)[number];

export type CampaignAudienceRule = {
  mode: CampaignAudienceMode;
  marker: string | null;
  effectiveMarker: string | null;
};

export function normalizeCampaignAudienceText(value: string): string {
  return value
    .normalize("NFKC")
    // WhatsApp names commonly use keycap digits and enclosed-letter emoji.
    .replace(/([0-9])\uFE0F?\u20E3/gu, "$1")
    // An enclosed A/B emoji ends the slot code even when the name follows
    // without a space ("1\uFE0F\u20E3\uD83C\uDD70\uFE0FJardel" is "1A Jardel").
    .replace(/\u{1F170}\uFE0F?/gu, "A ")
    .replace(/\u{1F171}\uFE0F?/gu, "B ")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLocaleUpperCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

export function leadingSlotMarker(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = normalizeCampaignAudienceText(value);
  const match = /^(\d{1,2})\s*([AB])(?=\s|$)/u.exec(normalized);
  if (!match) return null;
  return `${Number(match[1])}${match[2]}`;
}

export function resolveCampaignAudienceRule(input: {
  mode?: string | null | undefined;
  customMarker?: string | null | undefined;
  slotCode?: string | null | undefined;
}): CampaignAudienceRule {
  const mode: CampaignAudienceMode = CAMPAIGN_AUDIENCE_MODES.includes(input.mode as CampaignAudienceMode)
    ? input.mode as CampaignAudienceMode
    : "AUTO";
  if (mode === "ALL_ELIGIBLE") {
    return { mode, marker: null, effectiveMarker: null };
  }
  if (mode === "CUSTOM") {
    const marker = input.customMarker?.trim() || null;
    return { mode, marker, effectiveMarker: marker };
  }
  const marker = input.slotCode?.trim().toUpperCase() || null;
  return { mode, marker, effectiveMarker: marker };
}

export function matchesCampaignAudience(
  value: string | null | undefined,
  rule: CampaignAudienceRule,
): boolean {
  if (rule.mode === "ALL_ELIGIBLE") return true;
  if (!value || !rule.effectiveMarker) return false;

  if (rule.mode === "AUTO") {
    // Compare normalized codes so "01A" and "1A" are the same slot.
    return leadingSlotMarker(value) === (leadingSlotMarker(rule.effectiveMarker) ?? rule.effectiveMarker);
  }

  const configuredSlot = leadingSlotMarker(rule.effectiveMarker);
  if (configuredSlot) return leadingSlotMarker(value) === configuredSlot;

  const name = normalizeCampaignAudienceText(value);
  const marker = normalizeCampaignAudienceText(rule.effectiveMarker);
  return Boolean(marker && (name === marker || name.startsWith(`${marker} `)));
}
