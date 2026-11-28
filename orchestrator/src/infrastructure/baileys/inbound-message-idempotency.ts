/** Match only Prisma's InboundMessage(instanceId, providerMessageId) unique constraint. */
export function isDuplicateInboundProviderMessage(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "P2002") return false;
  const target = "meta" in error && typeof error.meta === "object" && error.meta !== null && "target" in error.meta
    ? error.meta.target
    : null;
  if (Array.isArray(target)) {
    const fields = target.map(String);
    return fields.includes("instanceId") && fields.includes("providerMessageId");
  }
  if (typeof target !== "string") return false;
  const normalized = target.toLowerCase();
  return normalized.includes("inboundmessage")
    && normalized.includes("instanceid")
    && normalized.includes("providermessageid");
}
