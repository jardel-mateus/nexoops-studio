import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import Fastify from "fastify";
import { openStoredMedia, persistInboundMedia, resolveStoredMedia } from "../src/infrastructure/media/media-storage.js";
import { sendMedia } from "../src/presentation/media-response.js";

test("persistent inbound media is written atomically and served as a byte range", async () => {
  const originalRoot = process.env.MEDIA_STORAGE_DIR;
  const storageRoot = await mkdtemp(join(tmpdir(), "nexo-media-test-"));
  process.env.MEDIA_STORAGE_DIR = storageRoot;
  const app = Fastify();
  try {
    const stored = await persistInboundMedia(
      "instance-1",
      "5511999999999@s.whatsapp.net",
      "provider-message-1",
      "video",
      Readable.from([Buffer.from("0123"), Buffer.from("456789")]),
      32,
    );
    assert.match(stored.storageKey, /^[a-f0-9]{2}\/[a-f0-9]{64}\.bin$/);
    assert.equal(stored.sizeBytes, 10);

    const file = await resolveStoredMedia(stored.storageKey);
    assert.ok(file);
    assert.equal(await readFile(file.path, "utf8"), "0123456789");

    app.get("/media", (request, reply) => sendMedia(reply, {
      path: file.path,
      sizeBytes: file.sizeBytes,
      mimeType: "video/mp4",
    }, request.headers.range));
    const response = await app.inject({ url: "/media", headers: { range: "bytes=3-6" } });
    assert.equal(response.statusCode, 206);
    assert.equal(response.headers["content-type"], "video/mp4");
    assert.equal(response.headers["content-range"], "bytes 3-6/10");
    assert.equal(response.headers["content-length"], "4");
    assert.equal(response.body, "3456");

    const repeated = await persistInboundMedia(
      "instance-1",
      "5511999999999@s.whatsapp.net",
      "provider-message-1",
      "video",
      Readable.from([Buffer.from("abcdefghij")]),
      32,
    );
    assert.equal(repeated.storageKey, stored.storageKey);
    assert.equal(await readFile(file.path, "utf8"), "abcdefghij");

    const otherAccount = await persistInboundMedia(
      "instance-1",
      "5511888888888@s.whatsapp.net",
      "provider-message-1",
      "video",
      Readable.from([Buffer.from("other")]),
      32,
    );
    assert.notEqual(otherAccount.storageKey, stored.storageKey);
  } finally {
    await app.close();
    if (originalRoot === undefined) delete process.env.MEDIA_STORAGE_DIR;
    else process.env.MEDIA_STORAGE_DIR = originalRoot;
    await rm(storageRoot, { recursive: true, force: true });
  }
});

test("inbound media limit stops the stream and removes the partial file", async () => {
  const originalRoot = process.env.MEDIA_STORAGE_DIR;
  const storageRoot = await mkdtemp(join(tmpdir(), "nexo-media-limit-test-"));
  process.env.MEDIA_STORAGE_DIR = storageRoot;
  try {
    await assert.rejects(
      persistInboundMedia("instance-2", "account-2", "message-2", "video", Readable.from([Buffer.alloc(11)]), 10),
      /excede o limite/,
    );
    const key = (await import("../src/infrastructure/media/media-storage.js")).inboundMediaStorageKey("instance-2", "account-2", "message-2");
    assert.equal(await resolveStoredMedia(key), null);
  } finally {
    if (originalRoot === undefined) delete process.env.MEDIA_STORAGE_DIR;
    else process.env.MEDIA_STORAGE_DIR = originalRoot;
    await rm(storageRoot, { recursive: true, force: true });
  }
});
