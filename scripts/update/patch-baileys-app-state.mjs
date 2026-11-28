import { readFile, writeFile } from "node:fs/promises";

// WhatsApp can occasionally return one damaged action inside an otherwise
// valid app-state snapshot. Stock Baileys lets that one protobuf decode abort
// the whole contact collection, so contact names never arrive. The upstream
// decoder already skips records with bad MACs/decryption; treat a bad action
// payload the same way and keep the rest of the account-scoped snapshot.
const target = process.env.BAILEYS_CHAT_UTILS_PATH
  ?? "/app/node_modules/@whiskeysockets/baileys/lib/Utils/chat-utils.js";
const marker = "NEXOOPS_SKIP_MALFORMED_APP_STATE_ACTION";
const source = await readFile(target, "utf8");

const before = `        const syncAction = proto.SyncActionData.decode(result);
        if (validateMacs) {`;
const after = `        // ${marker}: a malformed server-side action must not discard
        // every other valid contact mutation in this snapshot.
        let syncAction;
        try {
            syncAction = proto.SyncActionData.decode(result);
        }
        catch {
            continue;
        }
        if (validateMacs) {`;

if (source.includes(marker)) {
  console.log("Baileys app-state patch already applied.");
} else {
  if (!source.includes(before)) {
    throw new Error("Baileys app-state decoder layout is not supported by this update.");
  }
  await writeFile(target, source.replace(before, after), "utf8");
  console.log("Baileys app-state patch applied.");
}

// Preserve the dedicated Status V3 message ids in the history event. Stock
// Baileys intentionally omits these from `messages`, which is correct for
// normal chat replay but prevents an installation that previously persisted
// them from quarantining the old rows by their stable provider id.
const historyTarget = process.env.BAILEYS_HISTORY_PATH
  ?? "/app/node_modules/@whiskeysockets/baileys/lib/Utils/history.js";
const historyMarker = "NEXOOPS_PRESERVE_STATUS_V3_MESSAGES";
const historySource = await readFile(historyTarget, "utf8");
if (historySource.includes(historyMarker)) {
  console.log("Baileys Status V3 history patch already applied.");
  process.exit(0);
}
const historyBefore = `        messages,\n        lidPnMappings,`;
const historyAfter = `        messages,\n        // ${historyMarker}: expose ids only for legacy quarantine; callers\n        // must never treat Status V3 rows as ordinary chat messages.\n        statusV3Messages: item.statusV3Messages || [],\n        lidPnMappings,`;
if (!historySource.includes(historyBefore)) {
  throw new Error("Baileys history decoder layout is not supported by this update.");
}
await writeFile(historyTarget, historySource.replace(historyBefore, historyAfter), "utf8");
console.log("Baileys Status V3 history patch applied.");
