import assert from "node:assert/strict";
import test from "node:test";
import { mediaDownloadPayload } from "../src/infrastructure/baileys/session-manager.js";

const mediaKey = new Uint8Array(32);

test("internal WhatsApp hosts are replaced by the media CDN using the directPath", () => {
  const payload = mediaDownloadPayload({ mediaKey, directPath: "/v/t62.15575-24/abc.enc?oh=1", url: "https://a.whatsapp.net/v/t62.15575-24/abc.enc" });
  assert.equal(payload.url, "https://mmg.whatsapp.net/v/t62.15575-24/abc.enc?oh=1");
});

test("a valid media CDN url is kept", () => {
  const url = "https://mmg.whatsapp.net/v/t62.7114-24/x.enc?ccb=11";
  assert.equal(mediaDownloadPayload({ mediaKey, directPath: "/v/t62.7114-24/x.enc", url }).url, url);
});

test("without directPath the payload is left untouched", () => {
  const payload = { mediaKey, url: "https://a.whatsapp.net/x" };
  assert.equal(mediaDownloadPayload(payload).url, "https://a.whatsapp.net/x");
});
