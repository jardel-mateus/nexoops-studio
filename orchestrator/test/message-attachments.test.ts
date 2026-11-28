import assert from "node:assert/strict";
import test from "node:test";
import { decodeExtraAttachments, MAX_EXTRA_ATTACHMENTS, sendExtraAttachments } from "../src/application/message-attachments.js";

const png = { dataBase64: Buffer.from("fake-png-bytes-for-test").toString("base64"), mimeType: "image/png", fileName: "a.png" };

test("extra attachments: a failed extra is counted and the next ones still go out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: number[] = [];
  const run = sendExtraAttachments(
    [{ data: Buffer.from("1"), mimeType: "image/png" }, { data: Buffer.from("2"), mimeType: "image/png" }, { data: Buffer.from("3"), mimeType: "image/png" }],
    async (_media, index) => {
      if (index === 1) throw new Error("falhou");
      sent.push(index);
    },
  );
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1_500);
  }
  assert.equal(await run, 1);
  assert.deepEqual(sent, [0, 2]);
});

test("extra attachments: decodes in order and enforces the count limit", async () => {
  assert.deepEqual(await decodeExtraAttachments(null), []);
  const decoded = await decodeExtraAttachments([png, { ...png, fileName: "b.png" }]);
  assert.deepEqual(decoded.map((media) => media.fileName), ["a.png", "b.png"]);
  await assert.rejects(decodeExtraAttachments(Array.from({ length: MAX_EXTRA_ATTACHMENTS + 1 }, () => png)), /no máximo/);
});
