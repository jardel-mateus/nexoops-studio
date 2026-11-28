import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { create, tokenStore } from "@wppconnect-team/wppconnect";
import { safeRemoteName } from "./enrichment-core.mjs";
import { normalizePhone, serializeContact } from "./identity.mjs";

const host = process.env.NAME_ENRICHER_HOST ?? "127.0.0.1";
const port = Number(process.env.NAME_ENRICHER_PORT ?? 3012);
const dataRoot = path.resolve(process.env.NAME_ENRICHER_DATA_DIR ?? "/app/session-cache/name-enrichment");
const token = process.env.NAME_ENRICHER_TOKEN ?? "";
if (token.length < 32) throw new Error("NAME_ENRICHER_TOKEN must contain at least 32 characters");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid NAME_ENRICHER_PORT");

let activeSession = null;

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

function authorized(request) {
  const supplied = request.headers.authorization?.startsWith("Bearer ")
    ? request.headers.authorization.slice(7)
    : "";
  const actual = Buffer.from(supplied);
  const expected = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32_768) throw Object.assign(new Error("BODY_TOO_LARGE"), { statusCode: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("INVALID_JSON"), { statusCode: 400 });
  }
}

function sessionStatus(session = activeSession) {
  if (!session) return { state: "NOT_CONFIGURED", accountVerified: false, qrText: null, qrImage: null };
  return {
    instanceId: session.instanceId,
    slotCode: session.slotCode,
    state: session.state,
    accountVerified: session.accountVerified,
    qrText: session.state === "WAITING_QR" ? session.qrText : null,
    qrImage: session.state === "WAITING_QR" ? session.qrImage : null,
    updatedAt: session.updatedAt,
    errorCode: session.errorCode,
  };
}

function phoneFromWid(wid) {
  if (typeof wid !== "string" || wid.toLowerCase().endsWith("@lid")) return null;
  return normalizePhone(wid);
}

function samePhone(left, right) {
  const a = normalizePhone(left)?.replace(/\D/g, "");
  const b = normalizePhone(right)?.replace(/\D/g, "");
  return Boolean(a && b && a === b);
}

function sanitizedSessionName(instanceId, expectedAccountPhone) {
  return "nexo-names-" + createHash("sha256").update(`${instanceId}:${expectedAccountPhone}`).digest("hex").slice(0, 16);
}

function updateSession(session, state, errorCode = null) {
  session.state = state;
  session.errorCode = errorCode;
  session.updatedAt = new Date().toISOString();
}

async function monitorLogin(session) {
  while (activeSession === session && !session.monitorStopped && session.client) {
    try {
      if (await session.client.isLoggedIn()) {
        const wid = await session.client.getWid();
        const phone = phoneFromWid(wid);
        session.accountPhone = phone;
        session.accountVerified = samePhone(phone, session.expectedAccountPhone);
        session.accountJid = wid;
        if (session.accountVerified) updateSession(session, "CONNECTED");
        else updateSession(session, "ACCOUNT_MISMATCH", "ACCOUNT_MISMATCH");
      } else if (session.state !== "WAITING_QR") {
        updateSession(session, "WAITING_QR");
      }
    } catch {
      if (session.state !== "WAITING_QR") updateSession(session, "WAITING_QR");
    }
    await new Promise((resolve) => setTimeout(resolve, 2_500));
  }
}

async function startSession(session) {
  try {
    const profileDir = path.join(dataRoot, "profiles", sanitizedSessionName(session.instanceId, session.expectedAccountPhone));
    const tokenDir = path.join(dataRoot, "tokens");
    await Promise.all([mkdir(profileDir, { recursive: true }), mkdir(tokenDir, { recursive: true })]);
    const wppSession = sanitizedSessionName(session.instanceId, session.expectedAccountPhone);
    const client = await create({
      session: wppSession,
      headless: true,
      useChrome: true,
      waitForLogin: false,
      autoClose: 0,
      deviceSyncTimeout: 0,
      disableWelcome: true,
      disableGoogleAnalytics: true,
      logQR: false,
      updatesLog: false,
      deviceName: "Nexo Ops — resolvedor de nomes",
      tokenStore: new tokenStore.FileTokenStore({ path: tokenDir }),
      puppeteerOptions: {
        executablePath: process.env.PUPPETEER_EXECUTABLE_PATH ?? "/usr/bin/google-chrome-stable",
        headless: true,
        userDataDir: profileDir,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
      },
      catchQR: (qrImage, _ascii, _attempt, urlCode) => {
        session.qrImage = typeof qrImage === "string" ? qrImage.replace(/^data:image\/png;base64,/, "") : null;
        session.qrText = typeof urlCode === "string" ? urlCode : null;
        if (!session.accountVerified) updateSession(session, "WAITING_QR");
      },
      statusFind: (status) => {
        const normalized = String(status).toLowerCase();
        if (normalized.includes("logout") || normalized.includes("disconnect")) {
          session.accountVerified = false;
          updateSession(session, "DISCONNECTED");
        }
      },
    });
    if (activeSession !== session) {
      try {
        await client.close?.();
      } catch {
        // Preserve the profile even if Chromium is already closing.
      }
      return;
    }
    session.client = client;
    updateSession(session, "WAITING_QR");
    void monitorLogin(session);
  } catch {
    session.client = null;
    updateSession(session, "ERROR", "WPP_START_FAILED");
    console.error(JSON.stringify({ event: "name_enricher.start_failed", instanceId: session.instanceId }));
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://name-enricher.internal");
  if (request.method === "GET" && url.pathname === "/health") {
    return sendJson(response, 200, { status: "ok" });
  }
  if (!authorized(request)) return sendJson(response, 401, { error: "UNAUTHORIZED" });

  try {
    if (request.method === "GET" && url.pathname === "/v1/session") {
      const instanceId = url.searchParams.get("instanceId");
      const expectedAccountPhone = normalizePhone(url.searchParams.get("expectedAccountPhone"));
      if (!activeSession) return sendJson(response, 200, sessionStatus(null));
      if (instanceId && instanceId !== activeSession.instanceId)
        return sendJson(response, 200, { state: "BUSY", accountVerified: false, qrText: null, qrImage: null, errorCode: "ANOTHER_SLOT_ACTIVE" });
      if (expectedAccountPhone && !samePhone(expectedAccountPhone, activeSession.expectedAccountPhone))
        return sendJson(response, 200, { state: "ACCOUNT_MISMATCH", accountVerified: false, qrText: null, qrImage: null, errorCode: "ACCOUNT_MISMATCH" });
      return sendJson(response, 200, sessionStatus());
    }
    if (request.method === "POST" && url.pathname === "/v1/session/connect") {
      const body = await readJson(request);
      if (typeof body.instanceId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.instanceId))
        return sendJson(response, 400, { error: "INVALID_INSTANCE" });
      const expectedAccountPhone = normalizePhone(body.expectedAccountPhone);
      if (!expectedAccountPhone) return sendJson(response, 400, { error: "ACCOUNT_PHONE_REQUIRED" });
      if (activeSession?.instanceId === body.instanceId && samePhone(activeSession.expectedAccountPhone, expectedAccountPhone) && activeSession.state !== "ERROR")
        return sendJson(response, 200, sessionStatus());
      if (activeSession) await closeSession(activeSession);
      const localAccountNames = Array.isArray(body.localAccountNames)
        ? body.localAccountNames.filter((value) => typeof value === "string").map((value) => value.trim().replace(/\s+/g, " ").slice(0, 120)).filter(Boolean).slice(0, 6)
        : [];
      activeSession = {
        instanceId: body.instanceId,
        slotCode: typeof body.slotCode === "string" ? body.slotCode.slice(0, 8) : null,
        expectedAccountPhone,
        localAccountNames,
        accountPhone: null,
        accountJid: null,
        accountVerified: false,
        client: null,
        state: "STARTING",
        errorCode: null,
        qrText: null,
        qrImage: null,
        updatedAt: new Date().toISOString(),
        monitorStopped: false,
      };
      const session = activeSession;
      void startSession(session);
      return sendJson(response, 202, sessionStatus(session));
    }
    if (request.method === "GET" && url.pathname === "/v1/session/contacts") {
      const instanceId = url.searchParams.get("instanceId");
      const expectedAccountPhone = normalizePhone(url.searchParams.get("expectedAccountPhone"));
      const session = activeSession;
      if (!session || (instanceId && instanceId !== session.instanceId) || !expectedAccountPhone || !samePhone(expectedAccountPhone, session.expectedAccountPhone))
        return sendJson(response, 409, { error: "SESSION_SCOPE_MISMATCH" });
      if (session.state !== "CONNECTED" || !session.accountVerified || !session.client)
        return sendJson(response, 409, { error: "SESSION_NOT_VERIFIED" });
      const [wid, contacts] = await Promise.all([
        session.client.getWid(),
        session.client.getAllContacts(),
      ]);
      const accountPhone = phoneFromWid(wid);
      if (!samePhone(accountPhone, session.expectedAccountPhone))
        return sendJson(response, 409, { error: "ACCOUNT_MISMATCH" });
      return sendJson(response, 200, {
        accountVerified: true,
        accountPhone,
        contacts: contacts.map((contact) => {
          const identity = serializeContact(contact);
          return {
            id: identity.id,
            phone: identity.phone,
            jid: identity.jid,
            pn: identity.pn,
            lid: identity.lid,
            resolvedName: safeRemoteName(contact, identity.phone, session.localAccountNames),
          };
        }),
      });
    }
    return sendJson(response, 404, { error: "NOT_FOUND" });
  } catch (error) {
    const status = Number(error?.statusCode) || 500;
    return sendJson(response, status, { error: status < 500 ? String(error.message) : "NAME_ENRICHER_FAILED" });
  }
});

async function closeSession(session = activeSession) {
  if (!session) return;
  session.monitorStopped = true;
  try {
    if (typeof session.client?.close === "function") await session.client.close();
    else if (session.client?.page?.browser) await session.client.page.browser().close();
  } catch {
    // Closing Chromium preserves the separate WPP profile; it never invokes logout.
  }
  if (activeSession === session) activeSession = null;
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    void closeSession().finally(() => server.close(() => process.exit(0)));
  });
}

await mkdir(dataRoot, { recursive: true });
server.listen(port, host, () => {
  console.log(JSON.stringify({ event: "name_enricher.ready", host, port }));
});
