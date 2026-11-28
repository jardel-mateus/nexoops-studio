import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";
import { proto } from "@whiskeysockets/baileys";
import { decodeMediaInput } from "../src/application/media-service.js";
import { secondsFromPcm, voiceDetails, waveformFromPcm } from "../src/infrastructure/media/voice-waveform.js";

const pcm = (values: number[]) => {
  const buffer = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => buffer.writeInt16LE(value, index * 2));
  return buffer;
};
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const toneAndSilence = () => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2", "-filter_complex", "[0][1]concat=n=2:v=0:a=1", "-c:a", "libopus", "-b:a", "24k", "-f", "ogg", "pipe:1"], { maxBuffer: 10_000_000 });

test("a voz vira 64 barras de 0 a 100, com as partes altas maiores", () => {
  const samples = Array.from({ length: 6_400 }, (_, index) => (index < 3_200 ? 1_000 : 8_000) * (index % 2 ? 1 : -1));
  const bars = waveformFromPcm(pcm(samples))!;
  assert.equal(bars.length, 64);
  assert.equal(Math.max(...bars), 100);
  assert.equal(bars[0], 12);
  assert.equal(bars[63], 100);
});

test("áudio mudo fica zerado e áudio curto demais não gera barras", () => {
  assert.deepEqual([...new Set(waveformFromPcm(pcm(new Array(640).fill(0))))], [0]);
  assert.equal(waveformFromPcm(pcm([1, 2, 3])), undefined);
});

test("a duração é arredondada como no celular, nunca zero", () => {
  assert.equal(secondsFromPcm(Buffer.alloc(2 * 8_000 * 4.75)), 5);
  assert.equal(secondsFromPcm(Buffer.alloc(2 * 8_000 * 2.97)), 3);
  assert.equal(secondsFromPcm(Buffer.alloc(100)), 1);
});

test("arquivo que não é áudio não impede o envio: só fica sem barras", { skip: !hasFfmpeg }, async () => {
  assert.equal(await voiceDetails(Buffer.from("isto não é um áudio")), undefined);
});

test("o WhatsApp recebe as barras na mensagem de voz", () => {
  const waveform = Uint8Array.from({ length: 64 }, (_, index) => index);
  const encoded = proto.Message.AudioMessage.encode(proto.Message.AudioMessage.fromObject({ ptt: true, waveform })).finish();
  assert.deepEqual([...proto.Message.AudioMessage.decode(encoded).waveform!], [...waveform]);
});

test("um áudio real com fala e silêncio mostra a diferença", { skip: !hasFfmpeg }, async () => {
  const details = (await voiceDetails(toneAndSilence()))!;
  assert.equal(details.waveform.length, 64);
  assert.ok(details.waveform[10]! > 50);
  assert.ok(details.waveform[55]! < 5);
  assert.equal(details.seconds, 4);
});

test("áudio antigo em qualidade alta, ao ser encaminhado, sai sem barras para continuar tocando", { skip: !hasFfmpeg }, async () => {
  const old = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:r=48000:a=0.5", "-ac", "1", "-c:a", "libopus", "-b:a", "96k", "-application", "voip", "-f", "ogg", "pipe:1"], { maxBuffer: 10_000_000 });
  assert.equal(await voiceDetails(old), undefined);
});

test("a mensagem de voz gravada na plataforma passa na checagem e leva as barras", { skip: !hasFfmpeg }, async () => {
  const decoded = await decodeMediaInput({ dataBase64: toneAndSilence().toString("base64"), mimeType: "audio/ogg", fileName: "gravacao.ogg", audioMode: "PTT" });
  assert.equal((await voiceDetails(decoded.data))?.waveform.length, 64);
});

test("a mensagem de voz sai no padrão do celular: mono, leve, sem etiquetas, sem início negativo", { skip: !hasFfmpeg || spawnSync("ffprobe", ["-version"]).status !== 0 }, async () => {
  const decoded = await decodeMediaInput({ dataBase64: toneAndSilence().toString("base64"), mimeType: "audio/ogg", fileName: "gravacao.ogg", audioMode: "PTT" });
  const report = spawnSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", "pipe:0"], { input: decoded.data, encoding: "utf8" });
  const probe = JSON.parse(report.stdout) as { streams: Array<{ codec_name: string; channels: number; sample_rate: string; start_time: string; tags?: Record<string, string> }>; format: { bit_rate?: string; tags?: Record<string, string> } };
  const stream = probe.streams[0]!;
  assert.equal(stream.codec_name, "opus");
  assert.equal(stream.channels, 1);
  assert.equal(stream.sample_rate, "48000");
  assert.ok(Number(stream.start_time) >= 0, `início ${stream.start_time}`);
  assert.equal(stream.tags?.encoder, undefined);
  assert.equal(probe.format.tags?.encoder, undefined);
  assert.ok(decoded.data.length < 4 * 5_000, `${decoded.data.length} bytes`);
});
