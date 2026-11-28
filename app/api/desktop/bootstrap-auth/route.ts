import { createDashboardSession, sessionCookieHeader } from "../../../lib/dashboard-auth";
import { runtimeValue } from "../../../lib/runtime-env";

function safeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  if (leftBytes.length !== rightBytes.length) return false;
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) difference |= leftBytes[index]! ^ rightBytes[index]!;
  return difference === 0;
}

function isLoopback(value: string | null): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1" || normalized === "::ffff:127.0.0.1";
}

function localRequest(request: Request): { allowed: boolean; reason: string } {
  const host = (request.headers.get("host") ?? "").split(":", 1)[0].toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") return { allowed: false, reason: "non-loopback-host" };
  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded || isLoopback(forwarded.split(",", 1)[0])) return { allowed: true, reason: "loopback" };
  // The published port remains bound to loopback. Docker may expose the
  // host request to Next.js through a bridge/NAT address, so the explicit
  // Electron marker is accepted only together with a loopback Host header.
  if (request.headers.get("x-nexo-desktop") === "electron") return { allowed: true, reason: "electron-loopback-nat" };
  return { allowed: false, reason: "non-loopback-forwarded-address" };
}

async function fingerprint(value: string): Promise<string | null> {
  if (!value) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

function diagnosticFields(fields: Record<string, unknown>): string {
  return JSON.stringify({ scope: "desktop-bootstrap", ...fields });
}

async function diagnosticLog(fields: Record<string, unknown>): Promise<void> {
  console.info(diagnosticFields(fields));
}

export async function POST(request: Request) {
  const desktopMode = runtimeValue("NEXO_DESKTOP_MODE") === "true";
  const configured = runtimeValue("DESKTOP_BOOTSTRAP_SECRET") ?? "";
  const contentType = request.headers.get("content-type") ?? "missing";
  const local = localRequest(request);
  const base = {
    desktopMode,
    configuredSecret: configured ? "present" : "missing",
    receivedSecret: "missing",
    secretMatch: false,
    requestLocal: local.allowed,
    localReason: local.reason,
    method: request.method,
    contentType,
    configuredFingerprint: await fingerprint(configured),
    receivedFingerprint: null as string | null,
  };
  if (!desktopMode || !local.allowed) {
    await diagnosticLog({ ...base, result: "disabled", status: 404 });
    return Response.json({ error: "DESKTOP_BOOTSTRAP_DISABLED" }, { status: 404 });
  }
  if (!configured) {
    await diagnosticLog({ ...base, result: "not-configured", status: 503 });
    return Response.json({ error: "DESKTOP_BOOTSTRAP_NOT_CONFIGURED" }, { status: 503 });
  }
  let supplied = "";
  try {
    const body = await request.json() as { secret?: unknown };
    supplied = typeof body.secret === "string" ? body.secret : "";
  } catch {
    await diagnosticLog({ ...base, result: "invalid-request", status: 400 });
    return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }
  const suppliedFingerprint = await fingerprint(supplied);
  const secretMatch = safeEqual(supplied, configured);
  const checked = { ...base, receivedSecret: supplied ? "present" : "missing", secretMatch, receivedFingerprint: suppliedFingerprint };
  if (!secretMatch) {
    await diagnosticLog({ ...checked, result: "invalid-secret", status: 401 });
    return Response.json({ error: "INVALID_BOOTSTRAP_SECRET" }, { status: 401 });
  }
  const response = Response.json({ authenticated: true });
  response.headers.append("set-cookie", sessionCookieHeader(await createDashboardSession(), request, "Strict"));
  await diagnosticLog({ ...checked, result: "authenticated", status: 200, cookie: "nexo_admin_session" });
  return response;
}
