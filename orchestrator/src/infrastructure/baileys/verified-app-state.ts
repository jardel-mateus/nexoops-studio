import { hkdfSync } from "node:crypto";
import {
  aesDecrypt,
  chatModificationToAppPatch,
  downloadExternalPatch,
  encodeSyncdPatch,
  extractSyncdPatches,
  hmacSign,
  makeLtHashGenerator,
  newLTHashState,
  proto,
  S_WHATSAPP_NET,
  toNumber,
  type BinaryNode,
  type ChatModification,
  type LTHashState,
  type WASocket,
} from "@whiskeysockets/baileys";

/**
 * App-state writes (contact names, chat read state…) with the check stock
 * Baileys leaves off.
 *
 * Why earlier writes unlinked the account: the app-state sync keys were read
 * back from the database as base64 text (fixed in auth-state-repository.ts),
 * and Baileys ships with `appStateMacVerification` disabled, so its stored
 * LTHash silently drifted from the phone's. The next patch carried a wrong
 * MAC and the phone removed the companion device (device_removed 401).
 *
 * Here the collection is rebuilt from the server's own snapshot plus every
 * later patch, mixing every record (the hash only needs the index/value
 * MACs), and each step is checked against the MAC the server sent. A patch is
 * only encoded on top of a state that matched the server at every step;
 * anything else aborts before sending.
 */

const MAX_ROUNDS = 60;

type SyncKey = { keyData?: Uint8Array | null };
type Socket = Pick<WASocket, "query" | "authState">;
export type AppStateCollection = "critical_block" | "critical_unblock_low" | "regular_high" | "regular_low" | "regular";

export type ActionShape = { indexJidKinds: Record<string, number>; actionFields: Record<string, number>; sampled: number };
export type VerificationReport = {
  ok: boolean;
  collection: AppStateCollection;
  reason?: string;
  version: number;
  snapshotVersion: number | null;
  records: number;
  patches: number;
  storedVersion: number | null;
  storedMatches: boolean | null;
  actionShape?: ActionShape;
  /** Sync keys used by the records of this collection (base64). */
  keyIds?: string[];
};

function expandKeys(keyData: Uint8Array) {
  const expanded = Buffer.from(hkdfSync("sha256", keyData, Buffer.alloc(0), "WhatsApp Mutation Keys", 160));
  return {
    indexKey: expanded.subarray(0, 32),
    valueEncryptionKey: expanded.subarray(32, 64),
    valueMacKey: expanded.subarray(64, 96),
    snapshotMacKey: expanded.subarray(96, 128),
    patchMacKey: expanded.subarray(128, 160),
  };
}

function snapshotMac(hash: Uint8Array, version: number, name: string, key: Uint8Array): Buffer {
  const versionBuffer = Buffer.alloc(8);
  versionBuffer.writeUInt32BE(version, 4);
  return hmacSign(Buffer.concat([Buffer.from(hash), versionBuffer, Buffer.from(name, "utf-8")]), Buffer.from(key));
}

async function syncKey(socket: Socket, keyId: Uint8Array | null | undefined): Promise<SyncKey | null> {
  if (!keyId) return null;
  const id = Buffer.from(keyId).toString("base64");
  const keys = await socket.authState.keys.get("app-state-sync-key", [id]);
  return (keys[id] as SyncKey | undefined) ?? null;
}

function recordMacs(record: proto.ISyncdRecord | null | undefined): { indexMac: Uint8Array; valueMac: Uint8Array } | null {
  const indexMac = record?.index?.blob;
  const blob = record?.value?.blob;
  if (!indexMac || !blob || blob.length < 32) return null;
  return { indexMac, valueMac: Buffer.from(blob).subarray(-32) };
}

/**
 * Reads (never writes) `collection` from the server and checks every MAC.
 * `sampleAction` (e.g. "contact", "markChatAsRead") records which fields the
 * phone itself writes for that action, without any of the values.
 */
export async function rebuildVerifiedState(socket: Socket, collection: AppStateCollection, options: { sampleAction?: string } = {}): Promise<{ report: VerificationReport; state: LTHashState | null }> {
  let state: LTHashState = newLTHashState();
  let snapshotVersion: number | null = null;
  let records = 0;
  let patches = 0;
  const shape: ActionShape = { indexJidKinds: {}, actionFields: {}, sampled: 0 };
  const keyIds = new Set<string>();
  const noteKey = (record: proto.ISyncdRecord | null | undefined) => {
    if (record?.keyId?.id) keyIds.add(Buffer.from(record.keyId.id).toString("base64"));
  };
  const fail =(reason: string) => ({ report: { ok: false, collection, reason, version: state.version, snapshotVersion, records, patches, storedVersion: null, storedMatches: null }, state: null });

  const sample = async (record: proto.ISyncdRecord | null | undefined) => {
    if (!options.sampleAction || shape.sampled >= 40 || !record?.value?.blob) return;
    try {
      const key = await syncKey(socket, record.keyId?.id);
      if (!key?.keyData) return;
      const data = proto.SyncActionData.decode(aesDecrypt(Buffer.from(record.value.blob).subarray(0, -32), expandKeys(key.keyData).valueEncryptionKey));
      const index = JSON.parse(Buffer.from(data.index ?? []).toString()) as string[];
      // "*" only counts which actions the collection holds.
      if (options.sampleAction === "*") {
        shape.actionFields[String(index[0])] = (shape.actionFields[String(index[0])] ?? 0) + 1;
        return;
      }
      if (index[0] !== options.sampleAction) return;
      const kind = String(index[1] ?? "").split("@")[1] ?? "none";
      shape.indexJidKinds[kind] = (shape.indexJidKinds[kind] ?? 0) + 1;
      const describe = (value: unknown, prefix: string) => {
        if (value === null || value === undefined || value === "") return;
        if (typeof value === "object" && !(value instanceof Uint8Array) && !Array.isArray(value)) {
          for (const [field, inner] of Object.entries(value)) describe(inner, `${prefix}.${field}`);
          return;
        }
        if (Array.isArray(value)) {
          shape.actionFields[`${prefix}[]`] = (shape.actionFields[`${prefix}[]`] ?? 0) + 1;
          if (value[0]) describe(value[0], `${prefix}[0]`);
          return;
        }
        shape.actionFields[prefix] = (shape.actionFields[prefix] ?? 0) + 1;
      };
      describe(data.value, "value");
      shape.sampled += 1;
    } catch {
      // Shape sampling is diagnostic only.
    }
  };

  let first = true;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const result = await socket.query({
      tag: "iq",
      attrs: { to: S_WHATSAPP_NET, xmlns: "w:sync:app:state", type: "set" },
      content: [{ tag: "sync", attrs: {}, content: [{ tag: "collection", attrs: { name: collection, version: String(state.version), return_snapshot: String(first) } }] }],
    });
    const decoded = (await extractSyncdPatches(result as BinaryNode, {}))[collection];
    if (!decoded) return fail("o servidor não devolveu a coleção");

    if (first) {
      first = false;
      if (decoded.snapshot) {
        const snapshot = decoded.snapshot;
        const generator = makeLtHashGenerator(newLTHashState());
        for (const record of snapshot.records ?? []) {
          const macs = recordMacs(record);
          if (!macs) return fail("registro sem MAC no snapshot");
          generator.mix({ ...macs, operation: proto.SyncdMutation.SyncdOperation.SET });
          records += 1;
          noteKey(record);
          await sample(record);
        }
        const finished = generator.finish();
        const version = toNumber(snapshot.version?.version ?? 0);
        state = { version, hash: finished.hash, indexValueMap: finished.indexValueMap };
        snapshotVersion = version;
        const key = await syncKey(socket, snapshot.keyId?.id);
        if (!key?.keyData) return fail("chave do snapshot ausente");
        if (!snapshot.mac || Buffer.compare(snapshotMac(state.hash, version, collection, expandKeys(key.keyData).snapshotMacKey), Buffer.from(snapshot.mac)) !== 0) {
          return fail("o código de conferência do snapshot não bate com o do servidor");
        }
      }
    }

    for (const patch of decoded.patches) {
      if (patch.externalMutations) {
        const external = await downloadExternalPatch(patch.externalMutations, {});
        patch.mutations = [...(patch.mutations ?? []), ...(external.mutations ?? [])];
      }
      const generator = makeLtHashGenerator(state);
      for (const mutation of patch.mutations ?? []) {
        const macs = recordMacs(mutation.record);
        if (!macs) return fail("mutação sem MAC");
        const operation = mutation.operation ?? proto.SyncdMutation.SyncdOperation.SET;
        if (operation === proto.SyncdMutation.SyncdOperation.REMOVE && !state.indexValueMap[Buffer.from(macs.indexMac).toString("base64")]) {
          return fail("remoção de um registro desconhecido");
        }
        generator.mix({ ...macs, operation });
        noteKey(mutation.record);
        await sample(mutation.record);
      }
      const finished = generator.finish();
      const version = toNumber(patch.version?.version ?? state.version + 1);
      state = { version, hash: finished.hash, indexValueMap: finished.indexValueMap };
      patches += 1;
      const key = await syncKey(socket, patch.keyId?.id);
      if (!key?.keyData) return fail(`chave do patch v${version} ausente`);
      if (!patch.snapshotMac || Buffer.compare(snapshotMac(state.hash, version, collection, expandKeys(key.keyData).snapshotMacKey), Buffer.from(patch.snapshotMac)) !== 0) {
        return fail(`o código de conferência do patch v${version} não bate com o do servidor`);
      }
    }
    if (!decoded.hasMorePatches) {
      const stored = (await socket.authState.keys.get("app-state-sync-version", [collection]))[collection] as LTHashState | undefined;
      const storedMatches = stored ? stored.version === state.version && Buffer.compare(Buffer.from(stored.hash), Buffer.from(state.hash)) === 0 : null;
      return {
        report: { ok: true, collection, version: state.version, snapshotVersion, records, patches, storedVersion: stored?.version ?? null, storedMatches, keyIds: [...keyIds], ...(options.sampleAction ? { actionShape: shape } : {}) },
        state,
      };
    }
  }
  return fail("a coleção não terminou de sincronizar");
}

/**
 * Sends one app-state modification (same encoding as Baileys' chatModify).
 * Throws without sending anything unless the collection was verified against
 * the server a moment ago. Callers serialize writes per account.
 */
export async function writeVerifiedPatch(socket: Socket, modification: ChatModification, jid: string): Promise<VerificationReport> {
  const patchCreate = chatModificationToAppPatch(modification, jid);
  const collection = patchCreate.type as AppStateCollection;
  const { report, state } = await rebuildVerifiedState(socket, collection);
  if (!report.ok || !state) throw new Error(`gravação cancelada antes de enviar: ${report.reason}`);
  const myAppStateKeyId = socket.authState.creds.myAppStateKeyId;
  if (!myAppStateKeyId) throw new Error("gravação cancelada: chave de app-state ausente");
  return sendVerifiedPatch(socket, patchCreate, collection, report, state, myAppStateKeyId);
}

async function sendVerifiedPatch(socket: Socket, patchCreate: ReturnType<typeof chatModificationToAppPatch>, collection: AppStateCollection, report: VerificationReport, state: LTHashState, keyId: string): Promise<VerificationReport> {
  const getKey = async (id: string) => (await socket.authState.keys.get("app-state-sync-key", [id]))[id];
  const { patch, state: next } = await encodeSyncdPatch(patchCreate, keyId, state, getKey);
  const response = await socket.query({
    tag: "iq",
    attrs: { to: S_WHATSAPP_NET, type: "set", xmlns: "w:sync:app:state" },
    content: [{ tag: "sync", attrs: {}, content: [{ tag: "collection", attrs: { name: collection, version: String(next.version - 1), return_snapshot: "false" }, content: [{ tag: "patch", attrs: {}, content: proto.SyncdPatch.encode(patch).finish() }] }] }],
  });
  const collectionNode = (((response as BinaryNode).content as BinaryNode[] | undefined)
    ?.find((node) => node.tag === "sync")
    ?.content as BinaryNode[] | undefined)
    ?.find((node) => node.tag === "collection");
  if (collectionNode?.attrs.type === "error") throw new Error("o servidor recusou a gravação (nada foi aplicado)");
  await socket.authState.keys.set({ "app-state-sync-version": { [collection]: next } });
  return { ...report, version: next.version };
}

/**
 * Saves `name` for `pnJid` in the phone's address book with the same fields
 * the phone itself writes (sampled from this account): phone JID as index,
 * fullName, lidJid and saveOnPrimaryAddressbook; no pnJid.
 */
export function writeVerifiedContact(socket: Socket, input: { pnJid: string; lidJid?: string | null; name: string }): Promise<VerificationReport> {
  const contact = { fullName: input.name, ...(input.lidJid ? { lidJid: input.lidJid } : {}), saveOnPrimaryAddressbook: true };
  return writeVerifiedPatch(socket, { contact } as ChatModification, input.pnJid);
}

/** Pure lookup: which sync key's index MAC of ["contact", jid] exists in the collection. */
export function findContactRecordKey(indexValueMap: LTHashState["indexValueMap"], jid: string, keys: ReadonlyArray<{ id: string; keyData: Uint8Array }>): string | null {
  const index = Buffer.from(JSON.stringify(["contact", jid]));
  return keys.find((key) => indexValueMap[hmacSign(index, expandKeys(key.keyData).indexKey).toString("base64")])?.id ?? null;
}

/**
 * Removes a contact from the phone's address book. Baileys encodes a REMOVE
 * of an unknown record without complaining and the hash then disagrees with
 * the phone's, so the record is looked up first in the verified state (with
 * the sync key it was written with) and nothing is sent when it isn't there.
 * `dryRun` stops right before sending.
 */
export async function removeVerifiedContact(socket: Socket, jids: readonly string[], options: { dryRun?: boolean } = {}): Promise<{ report: VerificationReport; removed: string | null; found: string | null }> {
  const collection: AppStateCollection = "critical_unblock_low";
  const { report, state } = await rebuildVerifiedState(socket, collection);
  if (!report.ok || !state) throw new Error(`exclusão cancelada antes de enviar: ${report.reason}`);
  const stored = await socket.authState.keys.get("app-state-sync-key", report.keyIds ?? []);
  const keys = Object.entries(stored).flatMap(([id, value]) => {
    const keyData = (value as SyncKey | undefined)?.keyData;
    return keyData ? [{ id, keyData }] : [];
  });
  for (const jid of jids) {
    const keyId = findContactRecordKey(state.indexValueMap, jid, keys);
    if (!keyId) continue;
    if (options.dryRun) return { report, removed: null, found: jid };
    const patchCreate = chatModificationToAppPatch({ contact: null } as ChatModification, jid);
    return { report: await sendVerifiedPatch(socket, patchCreate, collection, report, state, keyId), removed: jid, found: jid };
  }
  return { report, removed: null, found: null };
}
