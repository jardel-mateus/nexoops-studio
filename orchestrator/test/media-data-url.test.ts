import assert from "node:assert/strict";
import test from "node:test";
import { decodeMediaInput } from "../src/application/media-service.js";

const bytes = Buffer.from("OggS fake opus payload");

test("a WhatsApp audio data URL with codec parameters decodes (forwarding audios)", async () => {
  const decoded = await decodeMediaInput({
    dataBase64: `data:audio/ogg; codecs=opus;base64,${bytes.toString("base64")}`,
    mimeType: "audio/ogg; codecs=opus",
    fileName: null,
    audioMode: "AUDIO",
  });
  assert.equal(decoded.mimeType, "audio/ogg");
  assert.equal(decoded.mediaKind, "AUDIO");
  assert.deepEqual(decoded.data, bytes);
});

test("plain data URLs and bare base64 still decode", async () => {
  const plain = await decodeMediaInput({ dataBase64: `data:image/png;base64,${bytes.toString("base64")}`, mimeType: "image/png" });
  assert.deepEqual(plain.data, bytes);
  const bare = await decodeMediaInput({ dataBase64: bytes.toString("base64"), mimeType: "image/jpeg" });
  assert.deepEqual(bare.data, bytes);
});
