import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

export type MediaKind = "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "STICKER";
export type AudioMode = "AUDIO" | "PTT";
export type DecodedMedia = {
  data: Buffer;
  mimeType: string;
  fileName: string | null;
  mediaKind: MediaKind;
  audioMode: AudioMode | null;
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
const AUDIO_MIME_TYPES = new Set([
  "audio/aac",
  "audio/flac",
  "audio/m4a",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/opus",
  "audio/wav",
  "audio/wave",
  "audio/webm",
  "audio/x-m4a",
  "audio/x-wav",
]);
const DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/rtf",
  "application/zip",
  "application/vnd.rar",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
]);

export function mediaLimitBytes(mimeType: string): number {
  if (mimeType.startsWith("image/")) return MAX_IMAGE_BYTES;
  if (mimeType.startsWith("video/")) return MAX_VIDEO_BYTES;
  if (mimeType.startsWith("audio/")) return MAX_AUDIO_BYTES;
  if (DOCUMENT_MIME_TYPES.has(mimeType)) return MAX_DOCUMENT_BYTES;
  return 0;
}

export function mediaKindForMime(mimeType: string): MediaKind | null {
  if (mimeType.startsWith("image/")) return "IMAGE";
  if (mimeType.startsWith("video/")) return "VIDEO";
  if (mimeType.startsWith("audio/")) return "AUDIO";
  if (DOCUMENT_MIME_TYPES.has(mimeType)) return "DOCUMENT";
  return null;
}

export async function decodeMediaInput(input: {
  dataBase64: string;
  mimeType: string;
  fileName?: string | null | undefined;
  audioMode?: string | null | undefined;
  mediaKind?: string | undefined;
}): Promise<DecodedMedia> {
  const mimeType = input.mimeType.trim().toLowerCase().split(";")[0] ?? "";
  const mediaKind = mediaKindForMime(mimeType);
  if (!mediaKind) {
    throw new Error("Formato de mídia não suportado.");
  }
  if (mediaKind === "AUDIO" && !AUDIO_MIME_TYPES.has(mimeType)) {
    throw new Error("Formato de áudio não suportado.");
  }
  // The prefix may carry parameters ("data:audio/ogg; codecs=opus;base64,").
  const encoded = input.dataBase64.replace(/^data:[^,]*;base64,/, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new Error("A mídia enviada não possui base64 válido.");
  }
  const data = Buffer.from(encoded, "base64");
  const max = mediaLimitBytes(mimeType);
  if (!data.length || data.length > max) {
    throw new Error(mediaKind === "AUDIO" ? "Este áudio é muito grande para envio." : "Este arquivo excede o limite permitido.");
  }
  const requestedAudioMode: AudioMode | null = mediaKind === "AUDIO"
    ? input.audioMode === "PTT" ? "PTT" : "AUDIO"
    : null;
  if (input.mediaKind === "STICKER") {
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) throw new Error("Figurinhas aceitam PNG, JPEG ou WebP.");
    const converted = await convertToSticker(data);
    return { data: converted, mimeType: "image/webp", fileName: "figurinha.webp", mediaKind: "STICKER", audioMode: null };
  }
  if (requestedAudioMode === "PTT") {
    const converted = await convertToPtt(data, mimeType, input.fileName);
    return { ...converted, mimeType: converted.mimeType as `audio/${string}`, mediaKind: "AUDIO", audioMode: "PTT" };
  }
  return {
    data,
    mimeType,
    fileName: input.fileName?.trim().slice(0, 255) || null,
    mediaKind,
    audioMode: mediaKind === "AUDIO" ? "AUDIO" : null,
  };
}

async function convertToSticker(data: Buffer): Promise<Buffer> {
  const base = join(tmpdir(), `nexo-sticker-${randomUUID()}`);
  const inputPath = `${base}.input`;
  const outputPath = `${base}.webp`;
  try {
    await fs.writeFile(inputPath, data);
    await new Promise<void>((resolve, reject) => {
      const process = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath,
        "-vf", "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=yuva420p",
        "-c:v", "libwebp", "-quality", "80", "-frames:v", "1", "-an", outputPath]);
      const timer = setTimeout(() => { process.kill("SIGKILL"); reject(new Error("Tempo de conversão excedido.")); }, 30_000);
      let stderr = "";
      process.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2_000); });
      process.on("error", (error) => { clearTimeout(timer); reject(error); });
      process.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(stderr || "Não foi possível converter a figurinha.")); });
    });
    const result = await fs.readFile(outputPath);
    if (!result.length || result.length > 1_024 * 1_024) throw new Error("Figurinha excede o limite de 1 MB.");
    return result;
  } finally {
    await Promise.allSettled([fs.unlink(inputPath), fs.unlink(outputPath)]);
  }
}

async function convertToPtt(
  data: Buffer,
  mimeType: string,
  fileName?: string | null,
): Promise<Pick<DecodedMedia, "data" | "mimeType" | "fileName">> {
  const base = join(tmpdir(), `nexo-audio-${randomUUID()}`);
  const inputPath = `${base}.input`;
  const outputPath = `${base}.ogg`;
  await fs.writeFile(inputPath, data);
  try {
    await new Promise<void>((resolve, reject) => {
      const process = spawn("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-vn",
        // Like a voice note recorded on a phone. WhatsApp's voice player refuses
        // what its file player accepts ("há algo errado com o arquivo de áudio").
        "-map_metadata",
        "-1",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "libopus",
        "-b:a",
        "24k",
        "-application",
        "voip",
        "-avoid_negative_ts",
        "make_zero",
        "-fflags",
        "+bitexact",
        "-flags:a",
        "+bitexact",
        "-metadata:s:a:0",
        "encoder=",
        outputPath,
      ]);
      let stderr = "";
      process.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      process.on("error", reject);
      process.on("close", (code) => code === 0 ? resolve() : reject(new Error(stderr || `ffmpeg saiu com código ${code}`)));
    });
    const converted = await fs.readFile(outputPath);
    if (!converted.length || converted.length > MAX_AUDIO_BYTES) throw new Error("Áudio convertido excede o limite permitido.");
    const originalName = fileName?.trim() || "gravacao.ogg";
    return { data: converted, mimeType: "audio/ogg; codecs=opus", fileName: originalName.replace(/\.[^.]+$/, ".ogg") };
  } catch (error) {
    throw new Error(`Não foi possível preparar a mensagem de voz${mimeType ? ` (${mimeType})` : ""}.`);
  } finally {
    await Promise.allSettled([fs.unlink(inputPath), fs.unlink(outputPath)]);
  }
}
