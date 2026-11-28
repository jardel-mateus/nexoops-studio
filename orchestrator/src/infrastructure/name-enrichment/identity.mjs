const PHONE_JID_SUFFIXES = ["@s.whatsapp.net", "@c.us"];

export function normalizePhone(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase().endsWith("@lid")) return null;
  const match = trimmed.match(/^(\d{10,15})@(?:s\.whatsapp\.net|c\.us)$/i);
  const digits = (match?.[1] ?? trimmed).replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? "+" + digits : null;
}

function idString(value) {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return null;
  const object = value;
  for (const key of ["_serialized", "serialized", "id", "user"]) {
    const candidate = object[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

export function contactPhone(contact) {
  const row = contact && typeof contact === "object" ? contact : {};
  const id = idString(row.id);
  const candidates = [
    row.phone,
    row.phoneNumber,
    row.number,
    row.pn,
    row.user,
    id,
  ];
  for (const candidate of candidates) {
    const phone = normalizePhone(typeof candidate === "string" ? candidate : idString(candidate));
    if (phone) return phone;
  }
  return null;
}

export function safeRemoteName(values, phone, localAccountNames = []) {
  const phoneDigits = phone?.replace(/\D/g, "") ?? "";
  const localNames = new Set(localAccountNames.map(comparableName).filter(Boolean));
  for (const value of values) {
    if (typeof value !== "string") continue;
    const name = value.trim().replace(/\s+/g, " ").slice(0, 120);
    if (!name || !/[A-Za-zÀ-ÿ]/.test(name)) continue;
    const lower = name.toLocaleLowerCase("pt-BR");
    if (["sem nome", "nome não disponível", "unknown", "undefined"].includes(lower)) continue;
    if (/@(?:s\.whatsapp\.net|c\.us|lid|g\.us|broadcast)$/i.test(name)) continue;
    const digits = name.replace(/\D/g, "");
    if (digits.length >= 10 && (!phoneDigits || digits === phoneDigits)) continue;
    if (localNames.has(comparableName(name))) continue;
    return name;
  }
  return null;
}

function comparableName(value) {
  return value.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]/g, "");
}

export function serializeContact(contact) {
  const row = contact && typeof contact === "object" ? contact : {};
  const id = idString(row.id);
  const pn = id && PHONE_JID_SUFFIXES.some((suffix) => id.toLowerCase().endsWith(suffix))
    ? id
    : idString(row.pn) ?? idString(row.phoneNumber);
  const lidValue = idString(row.lid);
  const lid = (lidValue?.toLowerCase().endsWith("@lid") ? lidValue : null)
    ?? (id?.toLowerCase().endsWith("@lid") ? id : null);
  const phone = contactPhone(row);
  return {
    id: id?.slice(0, 160) ?? null,
    phone,
    jid: id?.includes("@") ? id.slice(0, 160) : null,
    pn: pn?.slice(0, 160) ?? null,
    lid: lid?.slice(0, 160) ?? null,
    name: typeof row.name === "string" ? row.name.slice(0, 120) : null,
    shortName: typeof row.shortName === "string" ? row.shortName.slice(0, 120) : null,
    pushname: typeof row.pushname === "string" ? row.pushname.slice(0, 120) : null,
    verifiedName: typeof row.verifiedName === "string" ? row.verifiedName.slice(0, 120) : null,
    formattedName: typeof row.formattedName === "string" ? row.formattedName.slice(0, 120) : null,
    isMe: row.isMe === true,
  };
}


