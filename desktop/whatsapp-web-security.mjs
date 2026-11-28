const trustedNavigationDomains = ["whatsapp.com", "whatsapp.net"];

export function normalizeWhatsAppSlotCode(value) {
  const match = typeof value === "string" ? /^\s*(\d{1,2})\s*([ab])\s*$/i.exec(value) : null;
  if (!match) throw new TypeError("Código de slot inválido.");

  const regionNumber = Number(match[1]);
  if (!Number.isInteger(regionNumber) || regionNumber < 1 || regionNumber > 33) {
    throw new TypeError("Código de slot inválido.");
  }

  return `${regionNumber}${match[2].toUpperCase()}`;
}

export function isWhatsAppWebNavigationUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || (url.port && url.port !== "443")) return false;
    return trustedNavigationDomains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function isWhatsAppWebPermissionOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === "https://web.whatsapp.com";
  } catch {
    return false;
  }
}

export function isSafeExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function clampWhatsAppViewBounds(bounds, viewport) {
  const values = [bounds?.x, bounds?.y, bounds?.width, bounds?.height, viewport?.width, viewport?.height];
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  if (bounds.width <= 0 || bounds.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return null;

  const left = Math.max(0, Math.min(viewport.width, bounds.x));
  const top = Math.max(0, Math.min(viewport.height, bounds.y));
  const right = Math.max(0, Math.min(viewport.width, bounds.x + bounds.width));
  const bottom = Math.max(0, Math.min(viewport.height, bounds.y + bounds.height));
  if (right - left < 1 || bottom - top < 1) return null;

  const x = Math.floor(left);
  const y = Math.floor(top);
  const farX = Math.min(viewport.width, Math.ceil(right));
  const farY = Math.min(viewport.height, Math.ceil(bottom));
  return { x, y, width: farX - x, height: farY - y };
}
