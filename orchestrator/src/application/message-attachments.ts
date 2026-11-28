import type { PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";
import type { GroupMedia } from "../infrastructure/baileys/session-manager.js";
import { decodeMediaInput } from "./media-service.js";

/**
 * Extra attachments of a send (2nd, 3rd… image/video/file). The first one
 * keeps living in the owner's own media columns, so a send with a single
 * attachment works exactly as before; the extras go out right after the main
 * message, in order, and never change whether that message counted as sent.
 */

export type AttachmentOwner = "CAMPAIGN" | "GROUP_PUBLICATION" | "MULTI_REGION";
export type AttachmentInput = { dataBase64: string; mimeType: string; fileName?: string | null | undefined; audioMode?: "AUDIO" | "PTT" | null | undefined };

export const MAX_EXTRA_ATTACHMENTS = 9;
const MAX_EXTRA_TOTAL_BYTES = 100 * 1024 * 1024;
/** Pause between the messages of one recipient, like sending them by hand. */
export const EXTRA_ATTACHMENT_GAP_MS = 1_500;
const CACHE_TTL_MS = 30 * 60_000;
const CACHE_OWNERS = 6;

const cache = new Map<string, { at: number; media: GroupMedia[] }>();

export async function decodeExtraAttachments(inputs: readonly AttachmentInput[] | null | undefined): Promise<Awaited<ReturnType<typeof decodeMediaInput>>[]> {
  if (!inputs?.length) return [];
  if (inputs.length > MAX_EXTRA_ATTACHMENTS) throw new DomainError(`Envie no máximo ${MAX_EXTRA_ATTACHMENTS + 1} anexos por mensagem.`, "TOO_MANY_ATTACHMENTS");
  const decoded = [];
  for (const input of inputs) {
    try {
      decoded.push(await decodeMediaInput(input));
    } catch (error) {
      throw new DomainError(error instanceof Error ? error.message : "Não foi possível carregar um dos anexos.", "INVALID_ATTACHMENT");
    }
  }
  if (decoded.reduce((total, media) => total + media.data.length, 0) > MAX_EXTRA_TOTAL_BYTES) {
    throw new DomainError("Os anexos juntos passam de 100 MB.", "ATTACHMENTS_TOO_LARGE");
  }
  return decoded;
}

export async function saveExtraAttachments(db: PrismaClient, ownerKind: AttachmentOwner, ownerId: string, media: Awaited<ReturnType<typeof decodeMediaInput>>[]): Promise<void> {
  if (media.length === 0) return;
  await db.messageAttachment.createMany({
    data: media.map((item, position) => ({
      ownerKind,
      ownerId,
      position,
      data: Buffer.from(item.data) as unknown as Uint8Array<ArrayBuffer>,
      mimeType: item.mimeType,
      fileName: item.fileName,
      mediaKind: item.mediaKind,
      audioMode: item.audioMode,
    })),
  });
}

/** Cached per owner: a campaign reuses the same files for every recipient. */
export async function loadExtraAttachments(db: PrismaClient, ownerKind: AttachmentOwner, ownerId: string): Promise<GroupMedia[]> {
  const key = `${ownerKind}:${ownerId}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.media;
  const rows = await db.messageAttachment.findMany({ where: { ownerKind, ownerId }, orderBy: { position: "asc" } });
  const media = rows.map((row) => ({
    data: Buffer.from(row.data),
    mimeType: row.mimeType,
    fileName: row.fileName,
    audioMode: row.audioMode as GroupMedia["audioMode"],
    mediaKind: row.mediaKind as GroupMedia["mediaKind"],
  }));
  cache.set(key, { at: Date.now(), media });
  while (cache.size > CACHE_OWNERS) cache.delete(cache.keys().next().value as string);
  return media;
}

/** Sends each extra after the main message; returns how many failed. */
export async function sendExtraAttachments(extras: readonly GroupMedia[], send: (media: GroupMedia, index: number) => Promise<unknown>): Promise<number> {
  let failed = 0;
  for (const [index, media] of extras.entries()) {
    await new Promise((resolve) => setTimeout(resolve, EXTRA_ATTACHMENT_GAP_MS));
    try {
      await send(media, index);
    } catch {
      failed += 1;
    }
  }
  return failed;
}
