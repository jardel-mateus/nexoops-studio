import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { sendMedia } from "../src/presentation/media-response.js";

test("authenticated media response preserves MIME and supports bounded byte ranges", async () => {
  const app = Fastify();
  app.get("/media", (request, reply) => sendMedia(reply, {
    data: Buffer.from("0123456789"), sizeBytes: 10, mimeType: "audio/ogg; codecs=opus", fileName: "voz.ogg",
  }, request.headers.range));
  try {
    const full = await app.inject({ url: "/media" });
    assert.equal(full.statusCode, 200);
    assert.equal(full.body, "0123456789");
    assert.equal(full.headers["content-type"], "audio/ogg; codecs=opus");
    for (const [range, body, contentRange] of [
      ["bytes=2-5", "2345", "bytes 2-5/10"],
      ["bytes=7-", "789", "bytes 7-9/10"],
      ["bytes=-3", "789", "bytes 7-9/10"],
    ]) {
      const result = await app.inject({ url: "/media", headers: { range: range! } });
      assert.equal(result.statusCode, 206);
      assert.equal(result.body, body);
      assert.equal(result.headers["content-range"], contentRange);
    }
    for (const range of ["bytes=20-", "bytes=5-2", "bytes=0-1,3-4", "bytes=-0", "bytes=-"]) {
      const result = await app.inject({ url: "/media", headers: { range } });
      assert.equal(result.statusCode, 416);
      assert.equal(result.headers["content-range"], "bytes */10");
    }
  } finally {
    await app.close();
  }
});
