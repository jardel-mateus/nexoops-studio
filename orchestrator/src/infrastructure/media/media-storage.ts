import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export type InboundMediaType = "image" | "video" | "audio" | "document" | "sticker";

export type StoredMediaReference = {
  storageKey: string;
  sizeBytes: number;
};

export type StoredMediaFile = {
  path: string;
  sizeBytes: number;
};

const MEDIA_LIMITS: Record<InboundMediaType, number> = {
  image: 32 * 1024 * 1024,
  video: 512 * 1024 * 1024,
  audio: 128 * 1024 * 1024,
  document: 256 * 1024 * 1024,
  sticker: 16 * 1024 * 1024,
};

function storageRoot(): string {
  return resolve(process.env.MEDIA_STORAGE_DIR || "/app/data/media");
}

export function maxInboundMediaBytes(type: InboundMediaType): number {
  return MEDIA_LIMITS[type];
}

export function inboundMediaStorageKey(instanceId: string, accountIdentityJid: string, providerMessageId: string): string {
  const digest = createHash("sha256").update(instanceId).update("\0").update(accountIdentityJid).update("\0").update(providerMessageId).digest("hex");
  return `${digest.slice(0, 2)}/${digest}.bin`;
}

function resolveStoragePath(storageKey: string): string {
  if (!/^[a-f0-9]{2}\/[a-f0-9]{64}\.bin$/.test(storageKey)) {
    throw new Error("Identificador de mídia inválido.");
  }
  const root = storageRoot();
  const target = resolve(root, storageKey);
  if (!target.startsWith(`${root}${sep}`)) throw new Error("Caminho de mídia fora do storage permitido.");
  return target;
}

/** Stores a provider stream atomically under a deterministic, non-identifying key. */
export async function persistInboundMedia(
  instanceId: string,
  accountIdentityJid: string,
  providerMessageId: string,
  type: InboundMediaType,
  source: AsyncIterable<Uint8Array>,
  maxBytes = MEDIA_LIMITS[type],
): Promise<StoredMediaReference> {
  const storageKey = inboundMediaStorageKey(instanceId, accountIdentityJid, providerMessageId);
  const targetPath = resolveStoragePath(storageKey);
  const temporaryPath = `${targetPath}.${randomUUID()}.part`;
  await mkdir(dirname(targetPath), { recursive: true });
  let sizeBytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer | Uint8Array, _encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += bytes.length;
      if (sizeBytes > maxBytes) {
        callback(new Error(`Mídia excede o limite de ${maxBytes} bytes para ${type}.`));
        return;
      }
      callback(null, bytes);
    },
  });

  try {
    await pipeline(
      Readable.from(source),
      limiter,
      createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 }),
    );
    if (sizeBytes <= 0) throw new Error("O provedor retornou mídia vazia.");
    await rename(temporaryPath, targetPath);
    return { storageKey, sizeBytes };
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

export async function resolveStoredMedia(storageKey: string | null | undefined): Promise<StoredMediaFile | null> {
  if (!storageKey) return null;
  try {
    const path = resolveStoragePath(storageKey);
    const file = await stat(path);
    if (!file.isFile() || file.size <= 0) return null;
    return { path, sizeBytes: file.size };
  } catch {
    return null;
  }
}

export function openStoredMedia(path: string, range?: { start: number; end: number }) {
  return range
    ? createReadStream(path, { start: range.start, end: range.end })
    : createReadStream(path);
}
