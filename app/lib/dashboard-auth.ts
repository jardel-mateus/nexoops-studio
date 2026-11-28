import { runtimeValue } from "./runtime-env";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sessionCookie = "nexo_admin_session";
const sessionLifetimeSeconds = 60 * 60 * 12;

/**
 * Local editable/test deployments can opt out of the dashboard login screen
 * while keeping the production default secure.  The flag is intentionally
 * server-side and is never exposed to the browser bundle.
 */
function dashboardAuthDisabled(): boolean {
  const value = runtimeValue("DASHBOARD_AUTH_DISABLED")?.toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

type SessionPayload = { sub: "admin"; exp: number };

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encodeUrl(value: Uint8Array): string {
  return encodeBase64(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeUrl(value: string): Uint8Array {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return decodeBase64(padded);
}

function parsePasswordHash(value: string): { iterations: number; salt: Uint8Array; expected: Uint8Array } | null {
  const [algorithm, iterations, salt, expected] = value.split(":");
  if (algorithm !== "pbkdf2-sha256" || !iterations || !salt || !expected || !/^\d+$/.test(iterations)) return null;
  const parsedIterations = Number(iterations);
  if (!Number.isSafeInteger(parsedIterations) || parsedIterations < 210_000 || parsedIterations > 2_000_000) return null;
  try {
    return { iterations: parsedIterations, salt: decodeBase64(salt), expected: decodeBase64(expected) };
  } catch {
    return null;
  }
}

async function hmac(data: string): Promise<Uint8Array> {
  const secret = runtimeValue("DASHBOARD_SESSION_SECRET");
  if (!secret || secret.length < 32) throw new Error("DASHBOARD_SESSION_SECRET não configurado.");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

export async function verifyDashboardPassword(password: string): Promise<boolean> {
  if (dashboardAuthDisabled()) return true;
  const configured = runtimeValue("DASHBOARD_ADMIN_PASSWORD_HASH");
  const hash = configured ? parsePasswordHash(configured) : null;
  if (!hash || password.length < 1 || password.length > 512) return false;
  const passwordKey = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new Uint8Array(hash.salt), iterations: hash.iterations, hash: "SHA-256" }, passwordKey, hash.expected.length * 8));
  if (derived.length !== hash.expected.length) return false;
  let difference = 0;
  for (let index = 0; index < derived.length; index += 1) difference |= derived[index]! ^ hash.expected[index]!;
  return difference === 0;
}

export async function createDashboardSession(): Promise<string> {
  const payload: SessionPayload = { sub: "admin", exp: Math.floor(Date.now() / 1000) + sessionLifetimeSeconds };
  const encodedPayload = encodeUrl(encoder.encode(JSON.stringify(payload)));
  const signature = encodeUrl(await hmac(encodedPayload));
  return `${encodedPayload}.${signature}`;
}

export async function isDashboardAuthenticated(request: Request): Promise<boolean> {
  if (dashboardAuthDisabled()) return true;
  const cookie = request.headers.get("cookie")?.split(";").map((value) => value.trim()).find((value) => value.startsWith(`${sessionCookie}=`));
  const token = cookie?.slice(sessionCookie.length + 1);
  if (!token) return false;
  const [encodedPayload, encodedSignature, trailing] = token.split(".");
  if (!encodedPayload || !encodedSignature || trailing) return false;
  try {
    const expected = await hmac(encodedPayload);
    const provided = decodeUrl(encodedSignature);
    if (provided.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) difference |= expected[index]! ^ provided[index]!;
    if (difference !== 0) return false;
    const payload = JSON.parse(decoder.decode(decodeUrl(encodedPayload))) as SessionPayload;
    return payload.sub === "admin" && Number.isSafeInteger(payload.exp) && payload.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function sessionCookieHeader(session: string, request: Request, sameSite: "Lax" | "Strict" = "Lax"): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${sessionCookie}=${session}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${sessionLifetimeSeconds}${secure}`;
}

export function clearSessionCookieHeader(): string {
  return `${sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
