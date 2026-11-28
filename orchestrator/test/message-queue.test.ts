import test from "node:test";
import assert from "node:assert/strict";
import { queueJobId } from "../src/infrastructure/bullmq/message-queue.js";

test("gera um job BullMQ distinto para cada target multi-região", () => {
  const jobs = ["target-a", "target-b", "target-c"].map((targetId) => queueJobId({
    kind: "multi-region-contact",
    campaignId: "campaign-1",
    instanceId: "instance-1",
    targetId,
    requestedBy: "test",
  }));

  assert.equal(new Set(jobs).size, 3);
  assert.deepEqual(jobs, [
    "multi-region-contact-campaign-1-instance-1-target-a",
    "multi-region-contact-campaign-1-instance-1-target-b",
    "multi-region-contact-campaign-1-instance-1-target-c",
  ]);
});

test("mantém idempotência por campanha, instância e lote do worker privado", () => {
  const first = queueJobId({ campaignId: "campaign-1", instanceId: "instance-a", batchNumber: 0, requestedBy: "test" });
  const retry = queueJobId({ campaignId: "campaign-1", instanceId: "instance-a", batchNumber: 0, requestedBy: "retry" });
  const nextBatch = queueJobId({ campaignId: "campaign-1", instanceId: "instance-a", batchNumber: 1, requestedBy: "test" });
  const otherInstance = queueJobId({ campaignId: "campaign-1", instanceId: "instance-b", batchNumber: 0, requestedBy: "test" });

  assert.equal(first, retry);
  assert.notEqual(first, nextBatch);
  assert.notEqual(first, otherInstance);
});
