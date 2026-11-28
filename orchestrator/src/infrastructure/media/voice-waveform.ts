import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

/**
 * The bars a voice note shows on the phone. Without them WhatsApp draws a flat
 * line and the audio looks silent. Baileys only computes them with an optional
 * package we don't ship, so they come from ffmpeg, which converts the audio anyway.
 * A failure here never stops the audio: it goes out as it did before.
 */

const WAVEFORM_BARS = 64;
const SAMPLE_RATE = 8_000;
const FFMPEG_TIMEOUT_MS = 10_000;
const CACHE_SIZE = 8;
const MAX_VOICE_BITS_PER_SECOND = 48_000;

/** Mean loudness of each bar, scaled to 0-100 like WhatsApp. `pcm` is 16-bit little-endian mono. */
export function waveformFromPcm(pcm: Buffer): Uint8Array | undefined {
  const samples = Math.floor(pcm.length / 2);
  if (samples < WAVEFORM_BARS) return undefined;
  const means = Array.from({ length: WAVEFORM_BARS }, (_, bar) => {
    const start = Math.floor((bar * samples) / WAVEFORM_BARS);
    const end = Math.floor(((bar + 1) * samples) / WAVEFORM_BARS);
    let total = 0;
    for (let sample = start; sample < end; sample += 1) total += Math.abs(pcm.readInt16LE(sample * 2));
    return total / Math.max(1, end - start);
  });
  const loudest = Math.max(...means);
  return Uint8Array.from(means, (mean) => (loudest > 0 ? Math.floor((100 * mean) / loudest) : 0));
}

function decodeToPcm(audio: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1"]);
    const timer = setTimeout(() => {
      ffmpeg.kill("SIGKILL");
      reject(new Error("Tempo excedido ao ler o áudio."));
    }, FFMPEG_TIMEOUT_MS);
    const chunks: Buffer[] = [];
    ffmpeg.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    ffmpeg.stderr.resume();
    // ffmpeg may close its input early; the exit code below decides.
    ffmpeg.stdin.on("error", () => undefined);
    ffmpeg.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    ffmpeg.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg saiu com código ${code}`));
    });
    ffmpeg.stdin.end(audio);
  });
}

/** Whole seconds, rounded like the phone does (Baileys would cut 4.7 s down to 4). */
export function secondsFromPcm(pcm: Buffer): number {
  return Math.max(1, Math.round(pcm.length / 2 / SAMPLE_RATE));
}

/**
 * With bars WhatsApp opens the audio in its strict voice player, which refuses
 * our older recordings (about 96 kbps) still stored and forwardable: "há algo
 * errado com o arquivo de áudio". Those go without bars, as they always did, and
 * play. Phones record at about 20 kbps and our conversion at 24.
 */
export function looksLikeVoiceNote(fileBytes: number, pcm: Buffer): boolean {
  const seconds = pcm.length / 2 / SAMPLE_RATE;
  return seconds > 0 && (fileBytes * 8) / seconds <= MAX_VOICE_BITS_PER_SECOND;
}

export type VoiceDetails = { waveform: Uint8Array; seconds: number };

// A campaign sends the same audio to many contacts: it is decoded only once.
const recent = new Map<string, Promise<VoiceDetails | undefined>>();

export function voiceDetails(audio: Buffer): Promise<VoiceDetails | undefined> {
  const key = createHash("sha256").update(audio).digest("hex");
  const known = recent.get(key);
  if (known) return known;
  const computed = decodeToPcm(audio).then((pcm) => {
    if (!looksLikeVoiceNote(audio.length, pcm)) return undefined;
    const waveform = waveformFromPcm(pcm);
    return waveform ? { waveform, seconds: secondsFromPcm(pcm) } : undefined;
  }).catch(() => undefined);
  recent.set(key, computed);
  if (recent.size > CACHE_SIZE) recent.delete(recent.keys().next().value!);
  return computed;
}
