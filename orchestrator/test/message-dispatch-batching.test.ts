import assert from "node:assert/strict";
import test from "node:test";
import { MessageDispatchService } from "../src/application/message-dispatch-service.js";
import type { ClaimedRecipient, DispatchJob } from "../src/domain/types.js";

async function runCampaign(total: number, options: { batchSize?: number; roundCooldownMs?: number } = {}) {
  const configuredBatchSize = options.batchSize ?? 5;
  const configuredRoundCooldownMs = options.roundCooldownMs ?? 0;
  const recipients: ClaimedRecipient[] = Array.from({ length: total }, (_, index) => ({
    id: `recipient-${index + 1}`,
    campaignId: "campaign-1",
    instanceId: "instance-1",
    ordinal: index + 1,
    attempts: 1,
    contactId: `contact-${index + 1}`,
    phoneE164: `555400000${String(index + 1).padStart(2, "0")}`,
    firstName: `Contact ${index + 1}`,
    locale: null,
    metadata: {},
  }));
  let cursor = 0;
  const claimedBatchSizes: number[] = [];
  const sentIds: string[] = [];
  const queued: DispatchJob[] = [];
  const queuedDelays: number[] = [];
  const repository = {
    getDispatchContext: async () => ({
      campaign: {
        status: "RUNNING",
        accountIdentityJid: "55540000000@s.whatsapp.net",
        batchSize: configuredBatchSize,
        roundCooldownMs: configuredRoundCooldownMs,
        template: "Mensagem de teste",
        enableTextVariation: false,
        minBatchDelayMs: 1,
        maxBatchDelayMs: 1,
        mediaData: null,
        mediaMimeType: null,
        mediaFileName: null,
      },
      instance: {
        id: "instance-1",
        status: "READY",
        latencyEwmaMs: null,
        minBatchDelayMs: 1,
        maxBatchDelayMs: 1,
        consecutiveFailures: 0,
      },
    }),
    campaignStatus: async () => "RUNNING",
    claimNextBatch: async (_campaignId: string, _instanceId: string, batchSize: number) => {
      const batch = recipients.slice(cursor, cursor + batchSize);
      cursor += batch.length;
      claimedBatchSizes.push(batch.length);
      return batch;
    },
    persistRoundProgress: async (_campaignId: string, processedCount: number, hasUnfinishedWork: boolean) => ({
      completed: configuredRoundCooldownMs > 0 && hasUnfinishedWork && processedCount >= configuredBatchSize,
      delayMs: configuredRoundCooldownMs > 0 && hasUnfinishedWork && processedCount >= configuredBatchSize ? configuredRoundCooldownMs : 0,
    }),
    prepareMessage: async (recipient: ClaimedRecipient) => ({
      id: `message-${recipient.id}`,
      idempotencyKey: `key-${recipient.id}`,
      renderedText: "Mensagem de teste",
      transportStatus: "PREPARED",
      created: true,
    }),
    markSent: async (recipient: ClaimedRecipient) => { sentIds.push(recipient.id); },
    updateInstanceHealthAfterSuccess: async () => undefined,
    campaignCounts: async () => ({ pending: Math.max(0, total - cursor), processing: 0, sent: sentIds.length, failed: 0, unknown: 0, total }),
    hasUnfinishedWork: async () => cursor < total,
    completeCampaignIfTerminal: async () => cursor >= total,
    releaseForRetry: async () => undefined,
    releaseForPause: async () => undefined,
    cancelClaimed: async () => undefined,
    reconcileAlreadySent: async () => undefined,
    markUnknown: async () => undefined,
    markFailed: async () => undefined,
  };
  const service = new MessageDispatchService(
    repository as never,
    {
      assertOwner: async () => undefined,
      liveAccountIdentity: () => ({ instanceId: "instance-1", connected: true, jid: "55540000000@s.whatsapp.net", phone: "+55540000000", name: "Conta de teste" }),
      resolvePrivateRecipient: async (_instanceId: string, input: { phoneE164?: string | null }) => ({
        sendJid: `${input.phoneE164}@s.whatsapp.net`,
        source: "PN" as const,
        resolved: true,
        reason: null,
        canonicalJid: `${input.phoneE164}@s.whatsapp.net`,
        pnJid: `${input.phoneE164}@s.whatsapp.net`,
        lid: null,
      }),
      sendText: async () => ({ messageId: `provider-${sentIds.length + 1}`, latencyMs: 1 }),
    } as never,
    { enqueue: async (job: DispatchJob, delayMs = 0) => { queued.push(job); queuedDelays.push(delayMs); return `job-${job.batchNumber}`; } } as never,
    {} as never,
    { record: async () => undefined } as never,
    { error: () => undefined, warn: () => undefined, info: () => undefined } as never,
    1,
  );

  let job: DispatchJob = { campaignId: "campaign-1", instanceId: "instance-1", batchNumber: 0, requestedBy: "test" };
  while (true) {
    await service.process(job);
    const next = queued.find((candidate) => candidate.batchNumber === job.batchNumber + 1);
    if (!next) break;
    job = next;
  }
  return { claimedBatchSizes, sentIds, queued, queuedDelays };
}

test("processa 7 destinatários em 5 + 2, sem repetir transporte", async () => {
  const result = await runCampaign(7);
  assert.deepEqual(result.claimedBatchSizes, [5, 2]);
  assert.equal(result.sentIds.length, 7);
  assert.equal(new Set(result.sentIds).size, 7);
  assert.deepEqual(result.queued.map((job) => job.batchNumber), [1]);
});

test("processa 50 destinatários em dez lotes de no máximo cinco", async () => {
  const result = await runCampaign(50);
  assert.deepEqual(result.claimedBatchSizes, Array(10).fill(5));
  assert.equal(result.sentIds.length, 50);
  assert.equal(new Set(result.sentIds).size, 50);
  assert.deepEqual(result.queued.map((job) => job.batchNumber), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("campanha de slot usa rodadas 15 + 15 + 7 e agenda 30 minutos somente entre rodadas", async () => {
  const result = await runCampaign(37, { batchSize: 15, roundCooldownMs: 1_800_000 });
  assert.deepEqual(result.claimedBatchSizes, [15, 15, 7]);
  assert.equal(result.sentIds.length, 37);
  assert.deepEqual(result.queued.map((job) => job.batchNumber), [1, 2]);
  assert.deepEqual(result.queuedDelays, [1_800_000, 1_800_000]);
});

test("pausa entre destinatários libera o restante do lote sem chamar o provedor", async () => {
  const recipients: ClaimedRecipient[] = [
    {
      id: "recipient-1",
      campaignId: "campaign-1",
      instanceId: "instance-1",
      ordinal: 1,
      attempts: 1,
      contactId: "contact-1",
      phoneE164: "55540000001",
      firstName: "Contact 1",
      locale: null,
      metadata: {},
    },
    {
      id: "recipient-2",
      campaignId: "campaign-1",
      instanceId: "instance-1",
      ordinal: 2,
      attempts: 1,
      contactId: "contact-2",
      phoneE164: "55540000002",
      firstName: "Contact 2",
      locale: null,
      metadata: {},
    },
  ];
  const released: string[][] = [];
  let providerCalls = 0;
  let statusReads = 0;
  const repository = {
    getDispatchContext: async () => ({
      campaign: {
        status: "RUNNING",
        accountIdentityJid: "55540000000@s.whatsapp.net",
        batchSize: 5,
        template: "Mensagem de teste",
        enableTextVariation: false,
        minBatchDelayMs: 1,
        maxBatchDelayMs: 1,
        mediaData: null,
        mediaMimeType: null,
        mediaFileName: null,
      },
      instance: {
        id: "instance-1",
        status: "READY",
        latencyEwmaMs: null,
        minBatchDelayMs: 1,
        maxBatchDelayMs: 1,
        consecutiveFailures: 0,
      },
    }),
    campaignStatus: async () => (statusReads++ === 0 ? "RUNNING" : "PAUSED"),
    claimNextBatch: async () => recipients,
    prepareMessage: async (recipient: ClaimedRecipient) => ({
      id: `message-${recipient.id}`,
      idempotencyKey: `key-${recipient.id}`,
      renderedText: "Mensagem de teste",
      transportStatus: "PREPARED",
      created: true,
    }),
    markSent: async () => undefined,
    updateInstanceHealthAfterSuccess: async () => undefined,
    releaseForPause: async (ids: string[]) => {
      released.push(ids);
    },
    campaignCounts: async () => ({ pending: 0, processing: 0, sent: 1, failed: 0, unknown: 0, total: 2 }),
    hasUnfinishedWork: async () => false,
    completeCampaignIfTerminal: async () => false,
    releaseForRetry: async () => undefined,
    cancelClaimed: async () => undefined,
    reconcileAlreadySent: async () => undefined,
    markUnknown: async () => undefined,
    markFailed: async () => undefined,
  };
  const service = new MessageDispatchService(
    repository as never,
    {
      assertOwner: async () => undefined,
      liveAccountIdentity: () => ({ instanceId: "instance-1", connected: true, jid: "55540000000@s.whatsapp.net", phone: "+55540000000", name: "Conta de teste" }),
      resolvePrivateRecipient: async (_instanceId: string, input: { phoneE164?: string | null }) => ({
        sendJid: `${input.phoneE164}@s.whatsapp.net`,
        source: "PN" as const,
        resolved: true,
        reason: null,
        canonicalJid: `${input.phoneE164}@s.whatsapp.net`,
        pnJid: `${input.phoneE164}@s.whatsapp.net`,
        lid: null,
      }),
      sendText: async () => {
        providerCalls += 1;
        return { messageId: "provider-1", latencyMs: 1 };
      },
    } as never,
    { enqueue: async () => "unused" } as never,
    {} as never,
    { record: async () => undefined } as never,
    { error: () => undefined, warn: () => undefined, info: () => undefined } as never,
    1,
  );

  await service.process({ campaignId: "campaign-1", instanceId: "instance-1", batchNumber: 0, requestedBy: "test" });

  assert.equal(providerCalls, 1);
  assert.deepEqual(released, [["recipient-2"]]);
});
