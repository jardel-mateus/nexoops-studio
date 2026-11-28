/**
 * Brazilian mobiles are written with the 9th digit (55 54 9 9943-0950), but
 * many older WhatsApp accounts are registered without it (55 54 9943-0950).
 * Both forms are the same person: returns the digits as given first, then
 * the other form. Non-Brazilian or landline numbers have a single form.
 */
export function brazilPhoneVariants(value: string | null | undefined): string[] {
  const digits = value?.replace(/\D/g, "") ?? "";
  if (!digits) return [];
  if (!digits.startsWith("55")) return [digits];
  // 55 + DDD + 9 + 8 digits → also try without the 9.
  if (digits.length === 13 && digits[4] === "9") return [digits, `${digits.slice(0, 4)}${digits.slice(5)}`];
  // 55 + DDD + 8 digits starting like a mobile (6-9) → also try with the 9.
  if (digits.length === 12 && /[6-9]/.test(digits[4] ?? "")) return [digits, `${digits.slice(0, 4)}9${digits.slice(4)}`];
  return [digits];
}

/** True when both numbers are the same phone, ignoring the Brazilian 9th digit. */
export function sameBrazilPhone(left: string | null | undefined, right: string | null | undefined): boolean {
  const leftVariants = brazilPhoneVariants(left);
  if (!leftVariants.length) return false;
  const rightDigits = right?.replace(/\D/g, "") ?? "";
  return Boolean(rightDigits) && leftVariants.includes(rightDigits);
}
