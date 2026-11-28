import assert from "node:assert/strict";
import test from "node:test";
import { queueJobId } from "../src/infrastructure/bullmq/message-queue.js";

test("jobs de rodada e alvo privado permanecem idempotentes", () => {
  const round = queueJobId({ kind: "multi-region-round", campaignId: "campaign-1", instanceId: "instance-1", requestedBy: "test" });
  const target = queueJobId({ kind: "multi-region-contact", campaignId: "campaign-1", targetId: "target-1", instanceId: "instance-1", requestedBy: "test" });
  assert.equal(round, "multi-region-round-campaign-1");
  assert.equal(target, "multi-region-contact-campaign-1-instance-1-target-1");
  assert.notEqual(round, target);
});
