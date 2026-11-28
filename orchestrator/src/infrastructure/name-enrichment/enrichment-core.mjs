import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  contactPhone as wppContactPhone,
  normalizePhone as normalizePhoneValue,
  safeRemoteName as safeRemoteNameValues,
} from "./identity.mjs";

const replaceableSources = new Set(["WHATSAPP_CONTACT", "WHATSAPP_HISTORY", "PRIVATE_CHAT", "WPP_CONNECT"]);
const privateJidSuffixes = ["@s.whatsapp.net", "@c.us"];
export const normalizePhone = normalizePhoneValue;

export function canonicalJid(value) {
  if (typeof value !== "string") return null;
  const jid = value.trim().toLowerCase().replace(/:\d+(?=@)/, "");
  return jid || null;
}

export function safeRemoteName(contact, phone, localNames = []) {
  if (!contact || contact.isMe === true) return null;
  return safeRemoteNameValues(
    [contact.verifiedName, contact.name, contact.pushname, contact.shortName, contact.formattedName],
    phone,
    localNames,
  );
}
function phoneOnly(value, phone) {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  return !value || !digits || digits === (phone ?? "").replace(/\D/g, "");
}

function privateJid(value) {
  const jid = canonicalJid(value);
  return Boolean(jid && privateJidSuffixes.some((suffix) => jid.endsWith(suffix)));
}

function remotePhone(contact) {
  return wppContactPhone(contact);
}

export function buildPreview(input) {
  const remoteByPhone = new Map();
  for (const contact of input.remoteContacts ?? []) {
    if (contact?.isMe === true) continue;
    const phone = remotePhone(contact);
    if (!phone || phone === normalizePhone(input.accountPhone)) continue;
    if (contact?.isMe === true) continue;
    const name = safeRemoteName(contact, phone, input.localAccountNames ?? []);
    if (name && !remoteByPhone.has(phone)) remoteByPhone.set(phone, { name, contact });
  }

  const identityByJid = new Map();
  const identityByPhone = new Map();
  for (const row of input.identities ?? []) {
    const jid = canonicalJid(row.canonicalJid);
    const phone = normalizePhone(row.phoneE164);
    if (jid) identityByJid.set(jid, row);
    if (phone && !identityByPhone.has(phone)) identityByPhone.set(phone, row);
  }

  const candidateByPhone = new Map();
  const addCandidate = (jidValue, phoneValue, currentName, currentSource) => {
    const jid = canonicalJid(jidValue);
    const phone = normalizePhone(phoneValue) ?? normalizePhone(jid);
    if (!jid || !privateJid(jid) || !phone || phone === normalizePhone(input.accountPhone)) return;
    const identity = identityByJid.get(jid) ?? identityByPhone.get(phone) ?? null;
    // Only existing account-scoped identity cache rows are writable. A contact,
    // conversation, or WhatsApp catalog row is never created or modified here.
    if (!identity) return;
    const identityName = identity.displayName ?? null;
    const effectiveName = identityName ?? currentName ?? null;
    const effectiveSource = identity.nameSource ?? currentSource ?? null;
    const existing = candidateByPhone.get(phone);
    if (!existing || !existing.identity) {
      candidateByPhone.set(phone, {
        instanceId: input.instanceId,
        accountIdentityJid: canonicalJid(input.accountJid),
        canonicalJid: canonicalJid(identity.canonicalJid) ?? jid,
        phoneE164: phone,
        identity: {
          id: identity.id,
          displayName: identity.displayName ?? null,
          nameSource: identity.nameSource ?? null,
        },
        currentName: effectiveName,
        currentSource: effectiveSource,
      });
    }
  };

  for (const row of input.identities ?? []) addCandidate(row.canonicalJid, row.phoneE164, row.displayName, row.nameSource);
  for (const row of input.conversations ?? []) {
    if (row.accountIdentityJid && canonicalJid(row.accountIdentityJid) !== canonicalJid(input.accountJid)) continue;
    const contact = row.contact ?? {};
    const source = typeof contact.metadata?.source === "string" ? contact.metadata.source : null;
    addCandidate(row.contactJid, contact.phoneE164, contact.firstName, source);
  }
  for (const row of input.catalog ?? []) {
    if (row.sourceAccountJid && canonicalJid(row.sourceAccountJid) !== canonicalJid(input.accountJid)) continue;
    addCandidate(row.jid, row.phoneE164, row.displayName, row.source);
  }

  const matches = [];
  let ignored = 0;
  let withoutName = 0;
  for (const candidate of candidateByPhone.values()) {
    const remote = remoteByPhone.get(candidate.phoneE164);
    if (!remote) continue;
    const source = candidate.currentSource?.toUpperCase() ?? null;
    const isTrusted = source !== null && !replaceableSources.has(source);
    const hasUnattributedName = source === null && !phoneOnly(candidate.currentName, candidate.phoneE164);
    if (isTrusted || hasUnattributedName) {
      ignored += 1;
      continue;
    }
    if (!remote.name) {
      withoutName += 1;
      continue;
    }
    if ((candidate.currentName ?? "").trim() === remote.name) continue;
    matches.push({
      instanceId: candidate.instanceId,
      accountIdentityJid: candidate.accountIdentityJid,
      canonicalJid: candidate.canonicalJid,
      phoneE164: candidate.phoneE164,
      identityId: candidate.identity?.id ?? null,
      beforeName: candidate.currentName,
      beforeSource: candidate.currentSource,
      afterName: remote.name,
      afterSource: "WPP_CONNECT",
    });
  }
  return {
    instanceId: input.instanceId,
    accountJid: canonicalJid(input.accountJid),
    contactsConsulted: (input.remoteContacts ?? []).length,
    candidates: candidateByPhone.size,
    found: [...remoteByPhone.keys()].filter((phone) => candidateByPhone.has(phone)).length,
    changes: matches,
    namesChanged: matches.length,
    withoutMatch: Math.max(0, candidateByPhone.size - remoteByPhone.size),
    withoutName,
    ignored,
    createdAt: new Date().toISOString(),
  };
}

async function writeJsonAtomic(filename, value) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = filename + "." + randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2), { encoding: "utf8", flag: "wx" });
  await rename(temporary, filename);
}

export async function applyPreview({ preview, repository, backupRoot, logsRoot, slotCode }) {
  const eligible = [];
  let skipped = 0;
  for (const change of preview.changes) {
    const current = await repository.readIdentity(change);
    const sameBefore = Boolean(current && current.id === change.identityId &&
      current.displayName === change.beforeName && current.nameSource === change.beforeSource);
    if (!sameBefore) {
      skipped += 1;
      continue;
    }
    eligible.push({ change, before: current });
  }
  if (!eligible.length) return { updated: 0, skipped, backupFile: null };

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = path.join(backupRoot, timestamp + "-" + randomUUID().slice(0, 8));
  const backupFile = path.join(directory, "names-" + String(slotCode ?? "slot") + ".json");
  const entries = eligible.map(({ change, before }) => {
    const identityId = before?.id ?? randomUUID();
    change.identityId = identityId;
    return {
    identityId,
    instanceId: change.instanceId,
    accountIdentityJid: change.accountIdentityJid,
    canonicalJid: change.canonicalJid,
    phoneE164: change.phoneE164,
    beforeName: before?.displayName ?? null,
    beforeSource: before?.nameSource ?? null,
    afterName: change.afterName,
    afterSource: "WPP_CONNECT",
    createdForName: false,
    applied: false,
  };});
  await writeJsonAtomic(backupFile, {
    version: 1,
    createdAt: new Date().toISOString(),
    slotCode: slotCode ?? null,
    instanceId: preview.instanceId,
    accountIdentityJid: preview.accountJid,
    entries,
  });

  let updated = 0;
  try {
    for (let index = 0; index < eligible.length; index += 1) {
      const { change, before } = eligible[index];
      entries[index].applied = true;
      await writeJsonAtomic(backupFile, {
        version: 1,
        createdAt: new Date().toISOString(),
        slotCode: slotCode ?? null,
        instanceId: preview.instanceId,
        accountIdentityJid: preview.accountJid,
        entries,
      });
      const row = await repository.applyName(change, before);
      if (!row) {
        entries[index].applied = false;
        skipped += 1;
        await writeJsonAtomic(backupFile, {
          version: 1,
          createdAt: new Date().toISOString(),
          slotCode: slotCode ?? null,
          instanceId: preview.instanceId,
          accountIdentityJid: preview.accountJid,
          entries,
        });
        continue;
      }
      entries[index].identityId = row.id;
      updated += 1;
      await writeJsonAtomic(backupFile, {
        version: 1,
        createdAt: new Date().toISOString(),
        slotCode: slotCode ?? null,
        instanceId: preview.instanceId,
        accountIdentityJid: preview.accountJid,
        entries,
      });
    }
  } catch (error) {
    await repository.rollbackEntries(entries.filter((entry) => entry.applied));
    throw error;
  }

  if (logsRoot) {
    try {
      await mkdir(logsRoot, { recursive: true });
      await writeFile(path.join(logsRoot, "name-enricher.log"),
        JSON.stringify({ at: new Date().toISOString(), event: "names.applied", slot: slotCode ?? null,
          consulted: preview.contactsConsulted, found: preview.found, updated, skipped }) + "\r\n",
        { encoding: "utf8", flag: "a" });
    } catch {}
  }
  return { updated, skipped, backupFile };
}

export async function rollbackBackup({ backupFile, repository, logsRoot }) {
  const backup = JSON.parse(await readFile(backupFile, "utf8"));
  if (backup.version !== 1 || !Array.isArray(backup.entries)) throw new Error("INVALID_BACKUP");
  const result = await repository.rollbackEntries(backup.entries);
  if (logsRoot) {
    try {
      await mkdir(logsRoot, { recursive: true });
      await writeFile(path.join(logsRoot, "name-enricher.log"),
        JSON.stringify({ at: new Date().toISOString(), event: "names.rollback", slot: backup.slotCode ?? null,
          restored: result.restored, skipped: result.skipped }) + "\r\n",
        { encoding: "utf8", flag: "a" });
    } catch {}
  }
  return { ...result, backupFile };
}

export function parseEnv(contents) {
  const values = {};
  for (const rawLine of String(contents ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "").trim();
    values[match[1]] = value.replace(/\\n/g, "\n");
  }
  return values;
}


