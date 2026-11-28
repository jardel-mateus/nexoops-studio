/**
 * The sendable audience is account-scoped and safety-scoped. Automatic
 * WhatsApp discovery creates PENDING/CANDIDATE rows; they are usable when the
 * live account owns the membership and the recipient has a resolvable private
 * identity. Explicit opt-out and campaign exclusion always block delivery.
 */
export type CampaignMembershipLike = {
  sourceAccountJid?: string | null;
  campaignStatus?: string | null;
  contact: {
    consentStatus?: string | null;
    externalRef?: string | null;
    phoneE164?: string | null;
  };
};

export type CampaignContactState = "AVAILABLE" | "EXCLUDED" | "OPTED_OUT" | "PENDING";

function isSyntheticLidPhone(
  jid: string | null | undefined,
  phone: string | null | undefined,
): boolean {
  const canonical = jid?.trim().toLowerCase().replace(/:\d+(?=@)/, "") ?? "";
  if (!canonical.endsWith("@lid") || !phone) return false;
  const digits = (value: string) => value.replace(/\D/g, "");
  return digits(canonical) === digits(phone);
}

export function getCampaignContactState(
  member: CampaignMembershipLike,
  accountJid: string | null | undefined,
  ready = true,
): CampaignContactState {
  const phone = member.contact.phoneE164 ?? "";
  if (member.campaignStatus === "EXCLUDED") return "EXCLUDED";
  if (member.contact.consentStatus === "OPTED_OUT") return "OPTED_OUT";
  if (!ready || !accountJid || member.sourceAccountJid !== accountJid) return "PENDING";
  if (!/^\+\d{10,15}$/.test(phone) || isSyntheticLidPhone(member.contact.externalRef, phone)) return "PENDING";
  return "AVAILABLE";
}

export function isCampaignSendableMembership(
  member: CampaignMembershipLike,
  accountJid: string | null | undefined,
  ready = true,
): boolean {
  return getCampaignContactState(member, accountJid, ready) === "AVAILABLE";
}
