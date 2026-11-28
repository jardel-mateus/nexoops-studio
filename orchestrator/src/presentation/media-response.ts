import type { FastifyReply } from "fastify";
import { openStoredMedia } from "../infrastructure/media/media-storage.js";

type MediaPayload = {
  data?: Buffer;
  path?: string;
  sizeBytes: number;
  mimeType: string;
  fileName?: string | null;
};

export function sendMedia(reply: FastifyReply, media: MediaPayload, range?: string) {
  const size = media.sizeBytes;
  if (!Number.isSafeInteger(size) || size <= 0 || (!media.path && !media.data)) {
    return reply.code(404).send();
  }
  const declared = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[a-z0-9!#$&^_.+-]+=\S+)*$/i.test(media.mimeType)
    ? media.mimeType
    : "application/octet-stream";
  // The MIME type comes from the WhatsApp sender. Only passive media types
  // render inline; anything else (text/html, image/svg+xml, ...) is served
  // as a download so it can never execute on the dashboard origin.
  const baseType = declared.split(";")[0]!.trim().toLowerCase();
  const inlineSafe = /^(image\/(jpeg|png|gif|webp|avif|bmp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+)$/.test(baseType);
  const contentType = inlineSafe ? declared : "application/octet-stream";
  const disposition = inlineSafe ? "inline" : "attachment";
  reply.header("content-type", contentType).header("accept-ranges", "bytes")
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", "sandbox; default-src 'none'")
    // A message's media never changes: let the operator's browser keep it
    // (private: never in shared caches) instead of downloading every image
    // again on each refresh of the chat. Errors (404/416) are never cached.
    .header("cache-control", "private, max-age=604800, immutable")
    .header("content-disposition", media.fileName ? `${disposition}; filename*=UTF-8''${encodeURIComponent(media.fileName.replace(/[\r\n]/g, ""))}` : disposition);
  if (!range) {
    reply.header("content-length", String(size));
    return reply.send(media.path ? openStoredMedia(media.path) : media.data);
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return reply.code(416).header("content-range", `bytes */${size}`).send();
  const suffixLength = match[2] ? Number(match[2]) : 0;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - suffixLength);
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start)
    return reply.code(416).header("content-range", `bytes */${size}`).send();
  const length = end - start + 1;
  reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", String(length));
  return reply.send(media.path ? openStoredMedia(media.path, { start, end }) : media.data?.subarray(start, end + 1));
}
