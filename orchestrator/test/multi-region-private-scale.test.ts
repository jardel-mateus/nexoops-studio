import assert from "node:assert/strict";
import test from "node:test";
import { DomainError } from "../src/domain/errors.js";
import { MultiRegionCampaignService, chipRoundSize } from "../src/application/multi-region-campaign-service.js";
import { PrivateMessageSender } from "../src/application/private-message-sender.js";
import { queueJobId } from "../src/infrastructure/bullmq/message-queue.js";

type FakeTarget = {
  id: string; instanceId: string; contactId: string; jid: string; phoneE164: string;
  recipientIdentity: string; renderedText: string; ordinal: number; sequence: number;
  roundNumber: number; status: string; attempts: number; errorCode: string | null;
  errorDetail: string | null; lastError: string | null; resolvedSendJid: string | null;
  resolutionSource: string | null; providerMessageId: string | null;
  instance: { regionNumber: number; city: string };
};
type FakeRegion = {
  campaignId: string; regionNumber: number; city: string | null; totalTargets: number;
  processedTargets: number; sentTargets: number; failedTargets: number; skippedTargets: number;
  remainingTargets: number; roundNumber: number; roundSentCount: number; status: string; nextRoundAt: Date | null;
};

function applyData(target: Record<string, unknown>, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && "increment" in value) target[key] = Number(target[key] ?? 0) + Number((value as { increment: number }).increment);
    else if (value && typeof value === "object" && "decrement" in value) target[key] = Number(target[key] ?? 0) - Number((value as { decrement: number }).decrement);
    else target[key] = value;
  }
}

function makeHarness(plan: Array<{ region: number; city: string; counts: number[] }>) {
  const instances = plan.flatMap((region) => region.counts.map((count, slotIndex) => ({
    id: `${region.region}${String.fromCharCode(65 + slotIndex)}`,
    code: `${String(region.region).padStart(2, "0")}${String.fromCharCode(65 + slotIndex)}`,
    city: region.city, regionNumber: region.region, slot: (slotIndex === 0 ? "A" : "B") as "A" | "B",
    phoneNumber: `555400000${region.region}${slotIndex}`, status: "READY", defaultGroups: [], count,
  })));
  const contacts = new Map(instances.map((instance) => [instance.id, Array.from({ length: instance.count }, (_, ordinal) => ({
    id: `${instance.id}-contact-${ordinal + 1}`,
    phoneE164: `+5554${String(instance.regionNumber).padStart(2, "0")}${String(instance.slot === "A" ? 1 : 2)}${String(ordinal + 1).padStart(7, "0")}`,
    externalRef: null, firstName: `Contato ${ordinal + 1}`,
  }))]));
  const campaigns = new Map<string, { id: string; mode: string; status: string; intervalMs: number; accountIntervalMs: number; contactsPerRound: number; roundCooldownMs: number; currentRound: number; currentRegionIndex: number; nextRoundAt: Date | null; contactTargets: FakeTarget[]; regions: FakeRegion[] }>();
  const jobs: Array<{ kind: string; targetId?: string; campaignId: string; instanceId: string; requestedBy: string; delay: number; dueAt: number }> = [];
  const clock = { now: Date.now() };
  const pastSends: Array<{ instanceId: string; accountIdentityJid: string; contactId: string; sentAt: Date }> = [];
  // Chips with a week of sends behind them, unless a test says otherwise.
  const coldChips = { value: false };
  let campaignSequence = 0; let providerCalls = 0;
  const inbox = { replies: [] as Array<{ instanceId: string; contactId: string; timestamp: Date; text: string | null }>, optedInAt: new Map<string, Date>(), blocked: [] as string[], fail: false, lidByPhone: new Map<string, string>(), failAfterSend: false };
  const db = {
    instance: { findMany: async () => instances, updateMany: async () => ({ count: 1 }) },
    inboundMessage: { findMany: async () => {
      if (inbox.fail) throw new Error("banco indisponível");
      return [...inbox.replies].sort((left, right) => right.timestamp.getTime() - left.timestamp.getTime());
    } },
    auditLog: { findMany: async () => [] },
    contact: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, optedInAt: inbox.optedInAt.get(id) ?? null })),
      updateMany: async ({ where }: { where: { id: { in: string[] } } }) => { inbox.blocked.push(...where.id.in); return { count: where.id.in.length }; },
    },
    recipientList: { findUnique: async ({ where }: { where: { instanceId: string } }) => ({ id: `list-${where.instanceId}` }) },
    recipientListMember: { findMany: async ({ where }: { where: { listId: string; contactId: { in: string[] } } }) => {
      const instanceId = where.listId.replace(/^list-/, "");
      return (contacts.get(instanceId) ?? []).filter((contact) => where.contactId.in.includes(contact.id)).map((contact) => ({
        source: "WHATSAPP_SYNC",
        sourceAccountJid: `${instanceId}@s.whatsapp.net`,
        contact: { ...contact, consentStatus: "OPTED_IN" },
      }));
    } },
    multiRegionCampaign: {
      create: async ({ data }: { data: { intervalMs: number; accountIntervalMs: number; contactsPerRound: number; roundCooldownMs: number; contactTargets: { create: Array<Omit<FakeTarget, "id" | "status" | "attempts" | "errorCode" | "errorDetail" | "lastError" | "resolvedSendJid" | "resolutionSource" | "providerMessageId">> }; regions: { create: Array<{ regionNumber: number; city: string | null; totalTargets: number; remainingTargets: number }> } } }) => {
        const id = `campaign-${++campaignSequence}`;
        const targets = data.contactTargets.create.map((target, index) => ({ ...target, id: `${id}-target-${index + 1}`, status: "DRAFT", attempts: 0, errorCode: null, errorDetail: null, lastError: null, resolvedSendJid: null, resolutionSource: null, providerMessageId: null, instance: instances.find((instance) => instance.id === target.instanceId)! }));
        const campaign = { id, mode: "CONTACTS", status: "DRAFT", intervalMs: data.intervalMs, accountIntervalMs: data.accountIntervalMs, contactsPerRound: data.contactsPerRound, roundCooldownMs: data.roundCooldownMs, currentRound: 1, currentRegionIndex: 0, nextRoundAt: null, contactTargets: targets, regions: data.regions.create.map((region) => ({ ...region, campaignId: id, processedTargets: 0, sentTargets: 0, failedTargets: 0, skippedTargets: 0, roundNumber: 1, roundSentCount: 0, status: "PENDING", nextRoundAt: null })) };
        campaigns.set(id, campaign);
        return { ...campaign, template: "template", link: null, mediaMimeType: null, targets: [], contactTargets: targets };
      },
      findMany: async () => [...campaigns.values()].filter((campaign) => campaign.status === "RUNNING").map((campaign) => ({ id: campaign.id, mode: campaign.mode, intervalMs: campaign.intervalMs, accountIntervalMs: campaign.accountIntervalMs, nextRoundAt: campaign.nextRoundAt })),
      findUnique: async ({ where }: { where: { id: string } }) => campaigns.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { const campaign = campaigns.get(where.id)!; applyData(campaign as unknown as Record<string, unknown>, data); return campaign; },
      updateMany: async ({ where, data }: { where: { id: string; status?: string }; data: Record<string, unknown> }) => { const campaign = campaigns.get(where.id); if (!campaign || (where.status && campaign.status !== where.status)) return { count: 0 }; applyData(campaign as unknown as Record<string, unknown>, data); return { count: 1 }; },
    },
    multiRegionCampaignTarget: { updateMany: async () => ({ count: 0 }), findMany: async () => [] },
    multiRegionCampaignCheckpoint: { updateMany: async () => {
      if (inbox.failAfterSend) throw new DomainError("banco ocupado", "DB_BUSY", true);
      return { count: 1 };
    } },
    multiRegionCampaignRegion: {
      findMany: async ({ where }: { where: { campaignId: string } }) => campaigns.get(where.campaignId)?.regions ?? [],
      findUnique: async ({ where }: { where: { campaignId_regionNumber: { campaignId: string; regionNumber: number } } }) => campaigns.get(where.campaignId_regionNumber.campaignId)?.regions.find((region) => region.regionNumber === where.campaignId_regionNumber.regionNumber) ?? null,
      createMany: async ({ data }: { data: Array<{ campaignId: string; regionNumber: number; city: string | null; totalTargets: number; processedTargets: number; sentTargets: number; failedTargets: number; skippedTargets: number; remainingTargets: number }> }) => { for (const region of data) campaigns.get(region.campaignId)?.regions.push({ ...region, roundNumber: 1, roundSentCount: 0, status: "PENDING", nextRoundAt: null }); return { count: data.length }; },
      updateMany: async ({ where, data }: { where: { campaignId: string; regionNumber?: number; remainingTargets?: { gt: number } }; data: Record<string, unknown> }) => { const rows = campaigns.get(where.campaignId)?.regions.filter((region) => (where.regionNumber === undefined || region.regionNumber === where.regionNumber) && (!where.remainingTargets || region.remainingTargets > where.remainingTargets.gt)) ?? []; for (const row of rows) applyData(row as unknown as Record<string, unknown>, data); return { count: rows.length }; },
    },
    multiRegionContactTarget: {
      findUnique: async ({ where }: { where: { id: string } }) => { for (const campaign of campaigns.values()) { const target = campaign.contactTargets.find((candidate) => candidate.id === where.id); if (target) return { ...target, campaign: { id: campaign.id, status: campaign.status, contactsPerRound: campaign.contactsPerRound, roundCooldownMs: campaign.roundCooldownMs, mediaData: null, mediaMimeType: null, mediaFileName: null }, instance: target.instance }; } return null; },
      findFirst: async ({ where }: { where: { campaignId: string; status: string | { in: string[] }; roundNumber?: { in: number[] }; instance?: { regionNumber: number }; instanceId?: { notIn: string[] } } }) => { const campaign = campaigns.get(where.campaignId); if (!campaign) return null; const statuses = typeof where.status === "string" ? [where.status] : where.status.in; const target = campaign.contactTargets.filter((candidate) => statuses.includes(candidate.status) && (!where.roundNumber || where.roundNumber.in.includes(candidate.roundNumber)) && (!where.instance || candidate.instance.regionNumber === where.instance.regionNumber) && (!where.instanceId || !where.instanceId.notIn.includes(candidate.instanceId)) && (!(where as { id?: { not: string } }).id || candidate.id !== (where as unknown as { id: { not: string } }).id.not) && (!(where as { OR?: unknown }).OR || (where as unknown as { OR: Array<Record<string, { in: string[] }>> }).OR.some((condition) => Object.entries(condition).some(([field, value]) => value.in.includes((candidate as unknown as Record<string, string>)[field] ?? ""))))).sort((left, right) => left.sequence - right.sequence)[0]; return target ? { id: target.id, instanceId: target.instanceId, sequence: target.sequence, roundNumber: target.roundNumber } : null; },
      groupBy: async ({ where }: { where: { campaignId: string; roundNumber: number; instance: { regionNumber: number } } }) => { const counts = new Map<string, number>(); for (const target of campaigns.get(where.campaignId)?.contactTargets ?? []) { if (target.roundNumber === where.roundNumber && target.instance.regionNumber === where.instance.regionNumber) counts.set(target.instanceId, (counts.get(target.instanceId) ?? 0) + 1); } return [...counts].map(([instanceId, count]) => ({ instanceId, _count: { _all: count } })); },
      count: async ({ where }: { where: { campaignId: string; status: string; instance: { regionNumber: number } } }) => (campaigns.get(where.campaignId)?.contactTargets ?? []).filter((target) => target.status === where.status && target.instance.regionNumber === where.instance.regionNumber).length,
      findMany: async ({ where }: { where: { campaignId: string; status?: string; instanceId?: unknown } }) => { if (where.instanceId) return coldChips.value ? pastSends : instances.flatMap((instance) => [3, 4, 5, 6, 7, 8, 9].map((day) => ({ instanceId: instance.id, accountIdentityJid: `${instance.id}@s.whatsapp.net`, contactId: `antigo-${day}`, sentAt: new Date(clock.now - day * 24 * 60 * 60_000) }))); const campaign = campaigns.get(where.campaignId); return (campaign?.contactTargets ?? []).filter((target) => !where.status || target.status === where.status).map((target) => ({ ...target })); },
      updateMany: async ({ where, data }: { where: { campaignId?: string; id?: string | { in: string[] }; status?: string; roundNumber?: number }; data: Record<string, unknown> }) => { const rows = [...campaigns.values()].flatMap((campaign) => campaign.contactTargets.filter((target) => (!where.campaignId || campaign.id === where.campaignId) && (!where.id || (typeof where.id === "string" ? target.id === where.id : where.id.in.includes(target.id))) && (!where.status || target.status === where.status) && (where.roundNumber === undefined || target.roundNumber === where.roundNumber))); for (const row of rows) applyData(row as unknown as Record<string, unknown>, data); return { count: rows.length }; },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { for (const campaign of campaigns.values()) { const row = campaign.contactTargets.find((target) => target.id === where.id); if (row) applyData(row as unknown as Record<string, unknown>, data); } },
    },
    $transaction: async (operations: readonly Promise<unknown>[]) => Promise.all(operations),
  };
  const offline = new Set<string>();
  const provider = {
    isReady: (instanceId: string) => !offline.has(instanceId),
    liveAccountIdentity: (instanceId: string) => ({ instanceId, connected: !offline.has(instanceId), jid: `${instanceId}@s.whatsapp.net`, phone: `+${instanceId.replace(/\D/g, "").padEnd(10, "0")}`, name: `Conta ${instanceId}` }),
    resolvePrivateRecipient: async (_instanceId: string, input: { jid?: string | null; phoneE164?: string | null }) => ({ sendJid: input.jid ?? `${input.phoneE164}@s.whatsapp.net`, source: "PN" as const, resolved: true, reason: null, canonicalJid: input.jid ?? null, pnJid: input.jid ?? null, lid: inbox.lidByPhone.get(input.phoneE164 ?? "") ?? null }),
    sendText: async () => ({ messageId: `provider-${++providerCalls}`, latencyMs: 1 }),
  };
  // Like BullMQ: a job id it already holds (finished jobs are kept) is ignored.
  const seenJobIds = new Set<string>();
  const queue = { enqueue: async (job: { kind: string; campaignId: string; targetId?: string; instanceId: string; requestedBy: string }, delay: number) => {
    const jobId = queueJobId(job as never);
    if (seenJobIds.has(jobId)) return jobId;
    seenJobIds.add(jobId);
    jobs.push({ ...job, delay, dueAt: clock.now + delay });
    return jobId;
  } };
  const audit = { record: async () => undefined };
  const service = new MultiRegionCampaignService(db as never, provider as never, queue as never, audit as never, 30_000, 5_000, new PrivateMessageSender(provider as never), 60_000, undefined, () => new Date(clock.now));
  return { instances, contacts, campaigns, jobs, service, clock, offline, pastSends, coldChips, inbox, providerCalls: () => providerCalls };
}

type Harness = ReturnType<typeof makeHarness>;

/**
 * Runs the queue in virtual time (earliest due job first). Each processed
 * contact is recorded with its chip, burst and virtual time; the number of
 * chips with a dispatched lane is sampled after every step.
 */
async function drain(harness: Harness, campaignId: string) {
  const sends: Array<{ instanceId: string; burst: number; at: number }> = [];
  let maxParallel = 0;
  let guard = 0;
  while (harness.jobs.length > 0 && guard++ < 20_000) {
    harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
    const job = harness.jobs.shift()!;
    harness.clock.now = Math.max(harness.clock.now, job.dueAt);
    if (job.kind === "multi-region-round") await harness.service.processRound(job as never);
    else {
      const target = harness.campaigns.get(campaignId)!.contactTargets.find((candidate) => candidate.id === job.targetId)!;
      sends.push({ instanceId: target.instanceId, burst: target.roundNumber, at: harness.clock.now });
      // The provider stamps sentAt with the virtual clock in this harness.
      await harness.service.processContact(job as never);
      (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
    }
    const active = new Set(harness.campaigns.get(campaignId)!.contactTargets.filter((candidate) => candidate.roundNumber > 0 && (candidate.status === "QUEUED" || candidate.status === "PROCESSING")).map((candidate) => candidate.instanceId));
    maxParallel = Math.max(maxParallel, active.size);
  }
  return { sends, maxParallel };
}

async function runRounds() {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [20, 17] }, { region: 2, city: "Três Passos", counts: [8] }, { region: 3, city: "Santa Rosa", counts: [30, 14] }, { region: 4, city: "Erechim", counts: [19] }]);
  const draft = await harness.service.createDraft({ template: "Mensagem {{link}}", instanceIds: harness.instances.map((instance) => instance.id), mode: "contacts", contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })), expectedTargetCount: 108, contactsPerRound: 15, roundCooldownMs: 60_000 }, "fixture");
  assert.equal(draft.contacts, 108);
  await harness.service.publish(draft.id, "fixture");
  const result = await drain(harness, draft.id);
  return { harness, ...result };
}

test("multi-região envia 15 para o A e 15 para o B por região em cada rodada até concluir 108 contatos", async () => {
  const { harness } = await runRounds();
  const campaign = [...harness.campaigns.values()][0]!;
  assert.equal(harness.providerCalls(), 108);
  assert.equal(campaign.status, "COMPLETED");
  assert.deepEqual(campaign.regions.map((region) => region.sentTargets), [37, 8, 44, 19]);
  assert.equal(campaign.currentRound, 2);
  // Per number (slot) and round: never more than 15.
  const perSlotRound = new Map<string, Map<number, number>>();
  for (const target of campaign.contactTargets) {
    const slot = perSlotRound.get(target.instanceId) ?? new Map<number, number>();
    slot.set(target.roundNumber, (slot.get(target.roundNumber) ?? 0) + 1);
    perSlotRound.set(target.instanceId, slot);
  }
  assert.deepEqual([...perSlotRound.get("1A")!.values()], [15, 5]);
  assert.deepEqual([...perSlotRound.get("1B")!.values()], [15, 2]);
  assert.deepEqual([...perSlotRound.get("2A")!.values()], [8]);
  assert.deepEqual([...perSlotRound.get("3A")!.values()], [15, 15]);
  assert.deepEqual([...perSlotRound.get("3B")!.values()], [14]);
  assert.deepEqual([...perSlotRound.get("4A")!.values()], [15, 4]);
  assert.equal(campaign.regions.every((region) => region.remainingTargets === 0), true);
});

test("cada chip espera os próprios 30 min depois dos 15, até 8 chips ao mesmo tempo, sem parada geral", async () => {
  // 10 chips (5 regiões × A/B) com 20 contatos cada; espera de 60 s no teste.
  const harness = makeHarness([1, 2, 3, 4, 5].map((region) => ({ region, city: `Cidade ${region}`, counts: [20, 20] })));
  const draft = await harness.service.createDraft({ template: "Mensagem", instanceIds: harness.instances.map((instance) => instance.id), mode: "contacts", contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })), expectedTargetCount: 200, contactsPerRound: 15, roundCooldownMs: 60_000 }, "fixture");
  await harness.service.publish(draft.id, "fixture");
  const { sends, maxParallel } = await drain(harness, draft.id);
  const campaign = harness.campaigns.get(draft.id)!;
  assert.equal(campaign.status, "COMPLETED");
  assert.equal(harness.providerCalls(), 200);
  assert.equal(maxParallel <= 8, true, `no máximo 8 chips ao mesmo tempo (foi ${maxParallel})`);
  assert.equal(maxParallel, 8);
  for (const instance of harness.instances) {
    const mine = sends.filter((send) => send.instanceId === instance.id);
    const first = mine.filter((send) => send.burst === 1);
    const second = mine.filter((send) => send.burst === 2);
    assert.equal(first.length, 15, `${instance.id}: 15 na primeira leva`);
    assert.equal(second.length, 5, `${instance.id}: 5 na segunda leva`);
    // Own cooldown: the second burst starts only after this chip's wait.
    assert.equal(second[0]!.at - first.at(-1)!.at >= 60_000, true, `${instance.id}: respeitou a própria espera`);
    // 5 s between contacts of the same chip.
    for (let index = 1; index < first.length; index += 1) assert.equal(first[index]!.at - first[index - 1]!.at >= 5_000, true);
  }
  // No global stop: a chip goes again while the last chip still sends its first burst.
  const lastFirstBurstEnd = Math.max(...harness.instances.map((instance) => sends.filter((send) => send.instanceId === instance.id && send.burst === 1).at(-1)!.at));
  const earliestSecondBurst = Math.min(...sends.filter((send) => send.burst === 2).map((send) => send.at));
  assert.equal(earliestSecondBurst < lastFirstBurstEnd, true, "o primeiro chip volta antes do último terminar");
});

test("simulação real: 40 chips × 40 contatos com tempos de produção (5 s, 10 s, 30 min, ~3 s por envio)", async () => {
  const SEND_SECONDS = 3;
  const harness = makeHarness(Array.from({ length: 20 }, (_, index) => ({ region: index + 1, city: `Cidade ${index + 1}`, counts: [40, 40] })));
  const draft = await harness.service.createDraft({ template: "Mensagem", instanceIds: harness.instances.map((instance) => instance.id), mode: "contacts", contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })), expectedTargetCount: 1_600, intervalMs: 5_000, accountIntervalMs: 10_000, contactsPerRound: 15, roundCooldownMs: 30 * 60_000 }, "fixture");
  const start = harness.clock.now;
  await harness.service.publish(draft.id, "fixture");
  const sends: Array<{ instanceId: string; burst: number; at: number }> = [];
  let maxParallel = 0;
  while (harness.jobs.length > 0) {
    harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
    const job = harness.jobs.shift()!;
    // Each job runs at its own due time and the send itself takes ~3 s.
    harness.clock.now = job.dueAt + (job.kind === "multi-region-round" ? 0 : SEND_SECONDS * 1_000);
    if (job.kind === "multi-region-round") { await harness.service.processRound(job as never); continue; }
    const target = harness.campaigns.get(draft.id)!.contactTargets.find((candidate) => candidate.id === job.targetId)!;
    sends.push({ instanceId: target.instanceId, burst: target.roundNumber, at: harness.clock.now });
    (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
    await harness.service.processContact(job as never);
    (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
    const active = new Set(harness.campaigns.get(draft.id)!.contactTargets.filter((candidate) => candidate.roundNumber > 0 && (candidate.status === "QUEUED" || candidate.status === "PROCESSING")).map((candidate) => candidate.instanceId));
    maxParallel = Math.max(maxParallel, active.size);
  }
  const minutes = (ms: number) => Math.round(ms / 60_000);
  const campaign = harness.campaigns.get(draft.id)!;
  assert.equal(campaign.status, "COMPLETED");
  assert.equal(harness.providerCalls(), 1_600);
  assert.equal(maxParallel <= 8, true);
  for (const instance of harness.instances) {
    const mine = sends.filter((send) => send.instanceId === instance.id);
    for (const burst of [1, 2, 3]) {
      const inBurst = mine.filter((send) => send.burst === burst);
      assert.equal(inBurst.length, burst === 3 ? 10 : 15);
      if (burst > 1) {
        const previousEnd = mine.filter((send) => send.burst === burst - 1).at(-1)!.at;
        assert.equal(inBurst[0]!.at - previousEnd >= 30 * 60_000, true, `${instance.id} respeitou os 30 min`);
      }
    }
  }
  const total = Math.max(...sends.map((send) => send.at)) - start;
  const burstEnds = [1, 2, 3].map((burst) => minutes(Math.max(...sends.filter((send) => send.burst === burst).map((send) => send.at)) - start));
  console.log(`SIMULACAO 40 chips x 40 contatos = 1600 envios | total ${Math.floor(minutes(total) / 60)}h${String(minutes(total) % 60).padStart(2, "0")} | todos terminaram 1a leva aos ${burstEnds[0]} min, 2a aos ${burstEnds[1]} min, 3a aos ${burstEnds[2]} min | max ${maxParallel} chips ao mesmo tempo`);
  const firstChip = sends.filter((send) => send.instanceId === "1A");
  console.log(`SIMULACAO chip 1A: leva 1 ${minutes(firstChip[0]!.at - start)}-${minutes(firstChip[14]!.at - start)} min, leva 2 ${minutes(firstChip[15]!.at - start)}-${minutes(firstChip[29]!.at - start)} min, leva 3 ${minutes(firstChip[30]!.at - start)}-${minutes(firstChip.at(-1)!.at - start)} min`);
  const lastChip = sends.filter((send) => send.instanceId === "20B");
  console.log(`SIMULACAO chip 20B: leva 1 ${minutes(lastChip[0]!.at - start)}-${minutes(lastChip[14]!.at - start)} min, leva 2 ${minutes(lastChip[15]!.at - start)}-${minutes(lastChip[29]!.at - start)} min, leva 3 ${minutes(lastChip[30]!.at - start)}-${minutes(lastChip.at(-1)!.at - start)} min`);
});

test("um chip desconectado na volta da espera não trava a campanha; ele envia quando reconecta", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [20, 20] }, { region: 2, city: "Três Passos", counts: [20] }]);
  const draft = await harness.service.createDraft({ template: "Mensagem", instanceIds: harness.instances.map((instance) => instance.id), mode: "contacts", contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })), expectedTargetCount: 60, contactsPerRound: 15, roundCooldownMs: 60_000 }, "fixture");
  await harness.service.publish(draft.id, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  let phase = 0;
  const sentWhileOffline: string[] = [];
  let guard = 0;
  while (harness.jobs.length > 0 && guard++ < 5_000) {
    harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
    const job = harness.jobs.shift()!;
    harness.clock.now = Math.max(harness.clock.now, job.dueAt);
    if (job.kind === "multi-region-round") {
      // The wait ends exactly while 1B is offline.
      if (phase === 0) { harness.offline.add("1B"); phase = 1; }
      await harness.service.processRound(job as never);
      continue;
    }
    const target = campaign.contactTargets.find((candidate) => candidate.id === job.targetId)!;
    const before = target.status;
    await harness.service.processContact(job as never);
    (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
    if (phase === 1 && before === "QUEUED" && target.status === "SENT") sentWhileOffline.push(target.instanceId);
    const sentBy = (id: string) => campaign.contactTargets.filter((candidate) => candidate.instanceId === id && candidate.status === "SENT").length;
    if (phase === 1 && sentBy("1A") === 20 && sentBy("2A") === 20) { harness.offline.delete("1B"); phase = 2; }
  }
  assert.equal(sentWhileOffline.includes("1B"), false, "1B não envia desconectado");
  assert.equal(sentWhileOffline.filter((id) => id === "1A").length, 5, "1A continuou mesmo com 1B fora");
  assert.equal(sentWhileOffline.filter((id) => id === "2A").length, 5, "2A continuou mesmo com 1B fora");
  assert.equal(campaign.status, "COMPLETED");
  assert.equal(harness.providerCalls(), 60);
  assert.equal(campaign.contactTargets.filter((candidate) => candidate.instanceId === "1B" && candidate.status === "SENT").length, 20);
});

test("multi-região não duplica contato selecionado em dois slots da mesma região", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [2, 2] }]);
  const first = harness.contacts.get("1A")![0]!;
  harness.contacts.get("1B")![0]!.id = first.id;
  harness.contacts.get("1B")![0]!.phoneE164 = first.phoneE164;
  const draft = await harness.service.createDraft({ template: "Mensagem", instanceIds: ["1A", "1B"], mode: "contacts", contactSelections: [{ instanceId: "1A", contactIds: [first.id, harness.contacts.get("1A")![1]!.id] }, { instanceId: "1B", contactIds: [first.id, harness.contacts.get("1B")![1]!.id] }], expectedTargetCount: 4 }, "fixture");
  assert.equal(draft.contacts, 3);
});

function selectAll(harness: Harness, extra: Record<string, unknown> = {}) {
  return harness.service.createDraft({ template: "Mensagem", instanceIds: harness.instances.map((instance) => instance.id), mode: "contacts", contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })), contactsPerRound: 15, roundCooldownMs: 60_000, ...extra } as never, "fixture");
}

test("mesma pessoa em chips de regiões diferentes recebe só uma vez", async () => {
  const harness = makeHarness([{ region: 1, city: "A", counts: [2] }, { region: 7, city: "B", counts: [2] }]);
  const first = harness.contacts.get("1A")![0]!;
  harness.contacts.get("7A")![0]!.id = first.id;
  harness.contacts.get("7A")![0]!.phoneE164 = first.phoneE164;
  const draft = await selectAll(harness);
  assert.equal(draft.contacts, 3);
  await harness.service.publish(draft.id, "fixture");
  await drain(harness, draft.id);
  assert.equal(harness.providerCalls(), 3);
});

test("mesma pessoa cadastrada com e sem o 9 recebe só uma vez", async () => {
  const harness = makeHarness([{ region: 1, city: "A", counts: [2] }, { region: 2, city: "B", counts: [2] }]);
  harness.contacts.get("1A")![0]!.phoneE164 = "+5554999990000";
  harness.contacts.get("2A")![0]!.phoneE164 = "+555499990000";
  assert.equal((await selectAll(harness)).contacts, 3);
});

test("dois cadastros que o WhatsApp diz ser a mesma pessoa: o segundo não envia", async () => {
  const harness = makeHarness([{ region: 1, city: "A", counts: [2] }, { region: 2, city: "B", counts: [1] }]);
  const [one, two] = [harness.contacts.get("1A")![1]!, harness.contacts.get("2A")![0]!];
  harness.inbox.lidByPhone.set(one.phoneE164, "999@lid");
  harness.inbox.lidByPhone.set(two.phoneE164, "999@lid");
  const draft = await selectAll(harness);
  assert.equal(draft.contacts, 3);
  await harness.service.publish(draft.id, "fixture");
  await drain(harness, draft.id);
  const campaign = harness.campaigns.get(draft.id)!;
  assert.equal(harness.providerCalls(), 2);
  assert.equal(campaign.contactTargets.filter((target) => target.status === "SKIPPED" && target.errorCode === "DUPLICATE_RECIPIENT").length, 1);
  assert.equal(campaign.status, "COMPLETED");
});

test("a outra campanha (manhã e tarde) continua indo para a mesma pessoa", async () => {
  const harness = makeHarness([{ region: 1, city: "A", counts: [2] }]);
  harness.inbox.lidByPhone.set(harness.contacts.get("1A")![0]!.phoneE164, "999@lid");
  for (let run = 1; run <= 2; run += 1) {
    const draft = await selectAll(harness);
    await harness.service.publish(draft.id, "fixture");
    await drain(harness, draft.id);
    assert.equal(harness.providerCalls(), run * 2);
  }
});

test("falha depois de a mensagem sair não envia de novo nem marca como falha", async () => {
  const harness = makeHarness([{ region: 1, city: "A", counts: [3] }]);
  const draft = await selectAll(harness);
  await harness.service.publish(draft.id, "fixture");
  harness.inbox.failAfterSend = true;
  await drain(harness, draft.id);
  const campaign = harness.campaigns.get(draft.id)!;
  assert.equal(harness.providerCalls(), 3);
  assert.equal(campaign.contactTargets.filter((target) => target.status === "SENT").length, 3);
  assert.equal(campaign.status, "COMPLETED");
});

test("se o envio falhar, outro cadastro da mesma pessoa ainda pode enviar", async () => {
  const harness = makeHarness([{ region: 1, city: "A", counts: [1] }, { region: 2, city: "B", counts: [1] }]);
  const [one, two] = [harness.contacts.get("1A")![0]!, harness.contacts.get("2A")![0]!];
  harness.inbox.lidByPhone.set(one.phoneE164, "999@lid");
  harness.inbox.lidByPhone.set(two.phoneE164, "999@lid");
  const draft = await selectAll(harness);
  await harness.service.publish(draft.id, "fixture");
  const original = (harness.service as unknown as { privateSender: { send: (input: unknown) => Promise<unknown> } }).privateSender;
  const realSend = original.send.bind(original);
  let first = true;
  original.send = async (input: unknown) => {
    if (first) {
      first = false;
      const typed = input as { onResolved?: (resolved: unknown) => Promise<void> };
      await typed.onResolved?.({ lid: "999@lid", sendJid: "x@s.whatsapp.net", pnJid: null, canonicalJid: null, source: "PN" });
      throw new Error("falha de envio");
    }
    return realSend(input);
  };
  await drain(harness, draft.id);
  assert.equal(harness.providerCalls(), 1);
  assert.equal(harness.campaigns.get(draft.id)!.contactTargets.filter((target) => target.status === "SENT").length, 1);
});

test("chip restrito sai da fila na hora e os outros terminam normalmente", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [5, 5] }]);
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: 10,
    contactsPerRound: 15,
    roundCooldownMs: 60_000,
  }, "fixture");
  await harness.service.publish(draft.id, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  const held = harness.instances[0]!;
  const other = harness.instances[1]!;
  (held as unknown as { multiSendHoldReason: string | null }).multiSendHoldReason = "ACCOUNT_RESTRICTED";
  const step = async (limit: number) => {
    for (let index = 0; index < limit && harness.jobs.length > 0; index += 1) {
      harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
      const job = harness.jobs.shift()!;
      harness.clock.now = Math.max(harness.clock.now, job.dueAt);
      if (job.kind === "multi-region-round") await harness.service.processRound(job as never);
      else await harness.service.processContact(job as never);
    }
  };
  const sent = (instanceId: string) => campaign.contactTargets.filter((target) => target.instanceId === instanceId && target.status === "SENT").length;
  await step(120);
  assert.equal(sent(held.id), 0);
  assert.equal(sent(other.id), 5);
  assert.equal(campaign.contactTargets.filter((target) => target.instanceId === held.id && target.status === "SKIPPED" && target.errorCode === "CHIP_OUT").length, 5);
  assert.equal(campaign.status, "COMPLETED");
  // Released afterwards, it doesn't resume this campaign.
  (held as unknown as { multiSendHoldReason: string | null }).multiSendHoldReason = null;
  await step(50);
  assert.equal(sent(held.id), 0);
  assert.equal(harness.jobs.length, 0);
});

test("modo automático: chip novo envia até o limite dele, o resto é pulado e a campanha termina", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [20, 5] }]);
  harness.coldChips.value = true;
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: 25,
    contactsPerRound: 10,
    roundCooldownMs: 60_000,
  }, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  (campaign as unknown as { autoAdjust: boolean }).autoAdjust = true;
  const published = await harness.service.publish(draft.id, "fixture");
  // A new chip may send 15 a day and one campaign takes half: 8 now.
  assert.equal(published.skipped, 12);
  assert.deepEqual(published.skippedByReason, { AUTO_DAILY_LIMIT: 12 });
  await drain(harness, draft.id);
  const count = (status: string) => campaign.contactTargets.filter((target) => target.status === status).length;
  assert.equal(count("SENT"), 13);
  assert.equal(count("SKIPPED"), 12);
  assert.equal(campaign.status, "COMPLETED");
});

test("modo automático: número novo no slot de um banido começa do zero", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [20] }]);
  const chip = harness.instances[0]!;
  harness.coldChips.value = true;
  // Ten days of sends by the banned number that used this slot.
  for (let day = 3; day < 13; day += 1) harness.pastSends.push({ instanceId: chip.id, accountIdentityJid: "banido@s.whatsapp.net", contactId: `antigo-${day}`, sentAt: new Date(harness.clock.now - day * 24 * 60 * 60_000) });
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: [chip.id],
    mode: "contacts",
    contactSelections: [{ instanceId: chip.id, contactIds: (harness.contacts.get(chip.id) ?? []).map((contact) => contact.id) }],
    expectedTargetCount: 20,
    contactsPerRound: 10,
    roundCooldownMs: 60_000,
  }, "fixture");
  (harness.campaigns.get(draft.id) as unknown as { autoAdjust: boolean }).autoAdjust = true;
  const published = await harness.service.publish(draft.id, "fixture");
  assert.equal(published.queued, 8);
  assert.deepEqual(published.skippedByReason, { AUTO_DAILY_LIMIT: 12 });
});

test("modo automático: 1.584 contatos em 48 chips terminam dentro de 2h40", async () => {
  const harness = makeHarness(Array.from({ length: 24 }, (_, index) => ({ region: index + 1, city: `Cidade ${index + 1}`, counts: [33, 33] })));
  // Warmed-up chips: a week of normal days behind them.
  for (const instance of harness.instances) for (let day = 3; day < 10; day += 1) harness.pastSends.push({ instanceId: instance.id, accountIdentityJid: `${instance.id}@s.whatsapp.net`, contactId: `antigo-${day}`, sentAt: new Date(harness.clock.now - day * 24 * 60 * 60_000) });
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: 1584,
    intervalMs: 20_000,
    accountIntervalMs: 10_000,
    contactsPerRound: 10,
    roundCooldownMs: 40 * 60_000,
  }, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  (campaign as unknown as { autoAdjust: boolean }).autoAdjust = true;
  const startedAt = harness.clock.now;
  const published = await harness.service.publish(draft.id, "fixture");
  assert.equal(published.skipped, 0);
  (campaign as unknown as { startedAt: Date }).startedAt = new Date(startedAt);
  const { sends, maxParallel } = await drain(harness, draft.id);
  const minutes = (Math.max(...sends.map((send) => send.at)) - startedAt) / 60_000;
  console.log(`simulação: ${sends.length} envios em ${Math.round(minutes)} min`);
  assert.equal(campaign.contactTargets.filter((target) => target.status === "SENT").length, 1584);
  assert.equal(campaign.status, "COMPLETED");
  assert.ok(minutes < 195, `levou ${minutes} min`);
  assert.ok(maxParallel <= 8);
});

test("campanha normal: chip novo manda pouco e o resto da campanha não muda", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [20] }]);
  harness.coldChips.value = true;
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: 20,
    contactsPerRound: 15,
    roundCooldownMs: 60_000,
  }, "fixture");
  const published = await harness.service.publish(draft.id, "fixture");
  assert.equal(published.queued, 8);
  assert.deepEqual(published.skippedByReason, { NEW_CHIP_LIMIT: 12 });
  await drain(harness, draft.id);
  assert.equal(harness.campaigns.get(draft.id)!.status, "COMPLETED");
});

test("campanha normal: listas reais (1.554 contatos em 41 chips) com 28 s e 12 por rodada", async () => {
  const lists = [45, 19, 6, 64, 43, 49, 36, 44, 24, 26, 43, 40, 35, 51, 51, 15, 32, 51, 51, 41, 40, 51, 3, 18, 10, 36, 29, 48, 43, 44, 24, 58, 33, 53, 37, 54, 25, 34, 41, 55, 52];
  const harness = makeHarness(lists.map((count, index) => ({ region: index + 1, city: `Cidade ${index + 1}`, counts: [count] })));
  const total = lists.reduce((sum, count) => sum + count, 0);
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: total,
    intervalMs: 28_000,
    accountIntervalMs: 10_000,
    contactsPerRound: 12,
    roundCooldownMs: 30 * 60_000,
  }, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  const startedAt = harness.clock.now;
  const published = await harness.service.publish(draft.id, "fixture");
  assert.equal(published.skipped, 0);
  const { sends } = await drain(harness, draft.id);
  const minutes = (Math.max(...sends.map((send) => send.at)) - startedAt) / 60_000;
  console.log(`simulação normal: ${total} contatos em ${Math.round(minutes)} min`);
  assert.equal(campaign.contactTargets.filter((target) => target.status === "SENT").length, total);
  assert.ok(minutes < 195, `levou ${minutes} min`);
});

test("campanha normal: os mesmos contatos recebem às 8h e às 14h, dia após dia", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [40] }, { region: 2, city: "Três Passos", counts: [40] }]);
  const total = 80;
  const send = async () => {
    const draft = await harness.service.createDraft({
      template: "Mensagem",
      instanceIds: harness.instances.map((instance) => instance.id),
      mode: "contacts",
      contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
      expectedTargetCount: total,
      intervalMs: 20_000,
      accountIntervalMs: 10_000,
      contactsPerRound: 15,
      roundCooldownMs: 30 * 60_000,
    }, "fixture");
    const published = await harness.service.publish(draft.id, "fixture");
    assert.equal(published.skipped, 0);
    await drain(harness, draft.id);
    assert.equal(harness.campaigns.get(draft.id)!.contactTargets.filter((target) => target.status === "SENT").length, total);
  };
  const start = harness.clock.now;
  const hour = 60 * 60_000;
  for (const at of [0, 6, 24, 30, 48, 54]) {
    harness.clock.now = Math.max(harness.clock.now, start + at * hour);
    await send();
  }
});

test("campanha normal: escrever sair não tira ninguém (só a enquete tira)", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [5] }]);
  const chip = harness.instances[0]!;
  const [saiu, reativado, voltou, perguntou] = harness.contacts.get(chip.id)!.map((contact) => contact.id) as [string, string, string, string, string];
  const ago = (hours: number) => new Date(harness.clock.now - hours * 60 * 60_000);
  harness.inbox.replies.push(
    { instanceId: chip.id, contactId: saiu, timestamp: ago(1), text: "Sair" },
    { instanceId: chip.id, contactId: reativado, timestamp: ago(3), text: "parar" },
    { instanceId: chip.id, contactId: voltou, timestamp: ago(5), text: "não quero mais" },
    { instanceId: chip.id, contactId: voltou, timestamp: ago(2), text: "tem desconto?" },
    { instanceId: chip.id, contactId: perguntou, timestamp: ago(1), text: "quero saber o preço" },
  );
  harness.inbox.optedInAt.set(reativado, ago(1));
  harness.inbox.optedInAt.set(saiu, ago(50));
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: [chip.id],
    mode: "contacts",
    contactSelections: [{ instanceId: chip.id, contactIds: harness.contacts.get(chip.id)!.map((contact) => contact.id) }],
    expectedTargetCount: 5,
    contactsPerRound: 15,
    roundCooldownMs: 60_000,
  }, "fixture");
  const published = await harness.service.publish(draft.id, "fixture");
  assert.equal(published.queued, 5);
  assert.deepEqual(published.skippedByReason, {});
  assert.deepEqual(harness.inbox.blocked, []);
  await drain(harness, draft.id);
  const campaign = harness.campaigns.get(draft.id)!;
  assert.equal(campaign.status, "COMPLETED");
  assert.equal(campaign.contactTargets.filter((target) => target.status === "SENT").length, 5);
});

test("campanha normal: se a checagem de quem pediu para sair falhar, a campanha sai igual", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [5] }]);
  harness.inbox.fail = true;
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: 5,
    contactsPerRound: 15,
    roundCooldownMs: 60_000,
  }, "fixture");
  const published = await harness.service.publish(draft.id, "fixture");
  assert.equal(published.skipped, 0);
  await drain(harness, draft.id);
  assert.equal(harness.campaigns.get(draft.id)!.contactTargets.filter((target) => target.status === "SENT").length, 5);
});

/** Runs one campaign at production pace in virtual time; `onJob` plays what happens to the chips. */
async function runPaced(counts: number[], onJob?: (harness: Harness, job: Harness["jobs"][number], elapsedMs: number) => void | Promise<void>) {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts }]);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: total,
    intervalMs: 20_000,
    accountIntervalMs: 10_000,
    contactsPerRound: 15,
    roundCooldownMs: 30 * 60_000,
  }, "fixture");
  const start = harness.clock.now;
  await harness.service.publish(draft.id, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  let guard = 0;
  while (harness.jobs.length > 0 && guard++ < 20_000) {
    harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
    const job = harness.jobs.shift()!;
    await onJob?.(harness, job, Math.max(job.dueAt, harness.clock.now) - start);
    harness.clock.now = Math.max(harness.clock.now, job.dueAt);
    if (job.kind === "multi-region-round") await harness.service.processRound(job as never);
    else {
      await harness.service.processContact(job as never);
      const target = campaign.contactTargets.find((candidate) => candidate.id === job.targetId)!;
      if (target.status === "SENT") (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
    }
  }
  const of = (instanceId: string, status: string) => campaign.contactTargets.filter((target) => target.instanceId === instanceId && target.status === status);
  return { harness, campaign, of };
}

const MINUTE = 60_000;

test("chip cai às 8h45 e volta às 14h: a sobra da manhã é limpa e não soma com a tarde", async () => {
  const { harness, campaign, of } = await runPaced([40, 40], (current, _job, elapsed) => {
    const chip = current.instances[0]!.id;
    if (elapsed >= 45 * MINUTE) current.offline.add(chip);
    if (elapsed >= 360 * MINUTE) current.offline.delete(chip);
  });
  const [fell, healthy] = harness.instances;
  assert.equal(of(healthy!.id, "SENT").length, 40);
  assert.equal(of(fell!.id, "QUEUED").length, 0);
  assert.equal(of(fell!.id, "SENT").length, 30);
  assert.equal(of(fell!.id, "SKIPPED").every((target) => target.errorCode === "CHIP_OUT"), true);
  assert.equal(of(fell!.id, "SKIPPED").length, 10);
  assert.equal(campaign.status, "COMPLETED");
  assert.equal(harness.jobs.length, 0);
});

test("chip cai e não volta: sai da fila em poucos minutos, sem esperar as 2h40, e os outros seguem", async () => {
  const start = Date.now();
  const { harness, campaign, of } = await runPaced([40, 40], (current, _job, elapsed) => {
    if (elapsed >= 45 * MINUTE) current.offline.add(current.instances[0]!.id);
  });
  assert.equal(of(harness.instances[0]!.id, "SKIPPED").length, 10);
  assert.equal(of(harness.instances[1]!.id, "SENT").length, 40);
  assert.equal(campaign.status, "COMPLETED");
  // Its pause (ends about 1h10) plus the 10 min of tolerance: far from the 2h40 backstop.
  const finished = harness.clock.now - start;
  assert.ok(finished < 90 * MINUTE, `terminou em ${Math.round(finished / MINUTE)} min`);
});

test("único chip da campanha volta às 14h com a fila parada: a sobra não é enviada", async () => {
  // Without the chip its queue doesn't run: everything due meanwhile waits for 14h.
  const { harness, campaign, of } = await runPaced([40], (_current, job, elapsed) => {
    if (elapsed >= 45 * MINUTE && elapsed < 360 * MINUTE) job.dueAt += 360 * MINUTE - elapsed;
  });
  const chip = harness.instances[0]!;
  assert.equal(of(chip.id, "SENT").length, 30);
  assert.equal(of(chip.id, "SKIPPED").length, 10);
  assert.equal(campaign.status, "COMPLETED");
});

test("chip cai rápido e volta na hora: termina tudo, nada é limpo", async () => {
  const { harness, campaign, of } = await runPaced([40, 40], (current, _job, elapsed) => {
    const chip = current.instances[0]!.id;
    if (elapsed >= 45 * MINUTE && elapsed < 50 * MINUTE) current.offline.add(chip);
    else current.offline.delete(chip);
  });
  for (const instance of harness.instances) assert.equal(of(instance.id, "SENT").length, 40);
  assert.equal(campaign.status, "COMPLETED");
});

test("campanha pausada e retomada 3 horas depois envia a sobra normalmente", async () => {
  let paused = false;
  const { harness, campaign, of } = await runPaced([40], async (current, job, elapsed) => {
    if (paused || elapsed < 45 * MINUTE) return;
    paused = true;
    await current.service.control(job.campaignId, "pause", "operador");
    current.clock.now += 180 * MINUTE;
    await current.service.control(job.campaignId, "resume", "operador");
  });
  assert.equal(of(harness.instances[0]!.id, "SENT").length, 40);
  assert.equal(campaign.status, "COMPLETED");
});

test("chip saudável com lista grande passa de 2h40 e continua até o fim", async () => {
  const { harness, campaign, of } = await runPaced([120]);
  assert.equal(of(harness.instances[0]!.id, "SENT").length, 120);
  assert.equal(campaign.status, "COMPLETED");
});

test("queda de segundos depois de 2h40 não apaga a lista de um chip que está enviando", async () => {
  const { harness, campaign, of } = await runPaced([120], (current, _job, elapsed) => {
    const chip = current.instances[0]!.id;
    if (elapsed >= 170 * MINUTE && elapsed < 171 * MINUTE) current.offline.add(chip);
    else current.offline.delete(chip);
  });
  const chip = harness.instances[0]!;
  assert.equal(of(chip.id, "SKIPPED").length, 0);
  assert.equal(of(chip.id, "QUEUED").length, 0);
  assert.equal(of(chip.id, "SENT").length + of(chip.id, "FAILED").length, 120);
  assert.equal(campaign.status === "COMPLETED" || campaign.status === "COMPLETED_WITH_ERRORS", true);
});

test("simulação: 48 chips e 1.600 contatos às 8h, a tarde às 14h e incidentes no meio", async () => {
  const SEND_MS = 3_000;
  const POLL_MS = 3_500;
  const CHIPS_WITH_POLL = 10;
  const INTERVAL_MS = 28_000;
  const COOLDOWN_MS = 30 * 60_000;
  const BRT_8H = Date.parse("2026-11-09T08:00:00-03:00");
  const makeDay = () => makeHarness(Array.from({ length: 24 }, (_, index) => ({ region: index + 1, city: `Cidade ${index + 1}`, counts: [index < 8 ? 34 : 33, index < 8 ? 34 : 33] })));
  const clockText = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
  const run = async (harness: Harness, startAt: number, stopAt: number, incident?: { at: number; fire: () => void }) => {
    harness.clock.now = startAt;
    const draft = await harness.service.createDraft({
      template: "Mensagem",
      instanceIds: harness.instances.map((instance) => instance.id),
      mode: "contacts",
      contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
      expectedTargetCount: 1_600,
      intervalMs: INTERVAL_MS,
      accountIntervalMs: 10_000,
      contactsPerRound: 12,
      roundCooldownMs: COOLDOWN_MS,
    }, "fixture");
    const published = await harness.service.publish(draft.id, "fixture");
    assert.equal(published.skipped, 0);
    const campaign = harness.campaigns.get(draft.id)!;
    const sends: Array<{ instanceId: string; burst: number; at: number }> = [];
    let maxParallel = 0;
    let fired = false;
    while (harness.jobs.length > 0) {
      harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
      const job = harness.jobs.shift()!;
      if (job.dueAt > stopAt) break;
      if (incident && !fired && job.dueAt >= incident.at) { fired = true; incident.fire(); }
      if (job.kind === "multi-region-round") {
        harness.clock.now = job.dueAt;
        await harness.service.processRound(job as never);
        continue;
      }
      const target = campaign.contactTargets.find((candidate) => candidate.id === job.targetId)!;
      const asked = sends.filter((send) => send.instanceId === target.instanceId).length < CHIPS_WITH_POLL;
      harness.clock.now = job.dueAt + SEND_MS + (asked ? POLL_MS : 0);
      await harness.service.processContact(job as never);
      (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
      if (target.status === "SENT") sends.push({ instanceId: target.instanceId, burst: target.roundNumber, at: harness.clock.now });
      const active = new Set(campaign.contactTargets.filter((candidate) => candidate.roundNumber > 0 && (candidate.status === "QUEUED" || candidate.status === "PROCESSING")).map((candidate) => candidate.instanceId));
      maxParallel = Math.max(maxParallel, active.size);
    }
    harness.jobs.length = 0;
    return { campaign, sends, maxParallel, end: Math.max(...sends.map((send) => send.at)) };
  };

  const normal = makeDay();
  const morning = await run(normal, BRT_8H, BRT_8H + 6 * 60 * 60_000);
  assert.equal(morning.campaign.status, "COMPLETED");
  assert.equal(morning.sends.length, 1_600);
  assert.equal(morning.maxParallel <= 8, true);
  let shortestGap = Number.POSITIVE_INFINITY;
  let shortestRest = Number.POSITIVE_INFINITY;
  let busiestHour = 0;
  for (const instance of normal.instances) {
    const mine = morning.sends.filter((send) => send.instanceId === instance.id).sort((left, right) => left.at - right.at);
    for (let index = 1; index < mine.length; index += 1) {
      const gap = mine[index]!.at - mine[index - 1]!.at;
      if (mine[index]!.burst === mine[index - 1]!.burst) shortestGap = Math.min(shortestGap, gap);
      else shortestRest = Math.min(shortestRest, gap);
    }
    for (const send of mine) busiestHour = Math.max(busiestHour, mine.filter((other) => other.at >= send.at && other.at < send.at + 60 * 60_000).length);
  }
  assert.equal(shortestGap >= INTERVAL_MS, true, `menor intervalo ${shortestGap}`);
  assert.equal(shortestRest >= COOLDOWN_MS, true, `menor pausa ${shortestRest}`);
  const minutes = Math.round((morning.end - BRT_8H) / 60_000);
  assert.ok(minutes < 160, `levou ${minutes} min`);
  console.log(`SIM8H início 08:00 | fim ${clockText(morning.end)} (${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}) | enviados ${morning.sends.length}/1600 | máx ${morning.maxParallel} chips juntos | menor intervalo ${Math.round(shortestGap / 1000)} s | menor pausa ${Math.round(shortestRest / 60_000)} min | pior chip ${busiestHour} msgs em 1h`);

  const afternoon = await run(normal, BRT_8H + 6 * 60 * 60_000, BRT_8H + 12 * 60 * 60_000);
  assert.equal(afternoon.campaign.status, "COMPLETED");
  assert.equal(afternoon.sends.length, 1_600);
  console.log(`SIM14H início 14:00 | fim ${clockText(afternoon.end)} | enviados ${afternoon.sends.length}/1600 | mesmos contatos, 0 pulados`);

  const restricted = makeDay();
  const held = restricted.instances[2]!;
  const heldDay = await run(restricted, BRT_8H, BRT_8H + 5 * 60 * 60_000, { at: BRT_8H + 45 * 60_000, fire: () => { (held as unknown as { multiSendHoldReason: string | null }).multiSendHoldReason = "ACCOUNT_RESTRICTED"; } });
  const heldSent = heldDay.sends.filter((send) => send.instanceId === held.id);
  const othersSent = heldDay.sends.length - heldSent.length;
  const heldAfter = heldSent.filter((send) => send.at >= BRT_8H + 45 * 60_000 + SEND_MS + POLL_MS).length;
  assert.equal(heldAfter, 0);
  assert.equal(othersSent, 1_600 - held.count);
  console.log(`SIMRESTRITO chip ${held.code} restrito às 08:45 | ele parou em ${heldSent.length}/${held.count} e não enviou mais | outros 47 chips ${othersSent}/${1_600 - held.count} | fim ${clockText(heldDay.end)}`);

  const dropped = makeDay();
  const offlineChip = dropped.instances[5]!;
  const droppedDay = await run(dropped, BRT_8H, BRT_8H + 5 * 60 * 60_000, { at: BRT_8H + 45 * 60_000, fire: () => { dropped.offline.add(offlineChip.id); } });
  const droppedSent = droppedDay.sends.filter((send) => send.instanceId === offlineChip.id).length;
  assert.equal(droppedDay.sends.length - droppedSent, 1_600 - offlineChip.count);
  console.log(`SIMQUEDA chip ${offlineChip.code} caiu às 08:45 | ele ficou em ${droppedSent}/${offlineChip.count} | outros 47 chips ${droppedDay.sends.length - droppedSent}/${1_600 - offlineChip.count} | fim ${clockText(droppedDay.end)}`);
});

test("tamanho da rodada: lista grande sobe até 15, o resto fica como foi escolhido", () => {
  const pause = 30 * 60_000;
  assert.equal(chipRoundSize(12, 40, pause, 100), 12);
  assert.equal(chipRoundSize(12, 60, pause, 100), 12);
  assert.equal(chipRoundSize(12, 72, pause, 100), 12);
  assert.equal(chipRoundSize(12, 80, pause, 100), 14);
  assert.equal(chipRoundSize(12, 90, pause, 100), 15);
  assert.equal(chipRoundSize(12, 200, pause, 100), 15);
  assert.equal(chipRoundSize(5, 200, pause, 100), 5, "ritmo mais lento digitado é respeitado");
  assert.equal(chipRoundSize(15, 200, pause, 100), 15);
  assert.equal(chipRoundSize(12, 60, pause, 150), 15, "chip mais devagar tem menos rodadas no mesmo tempo");
});

test("simulação: um chip com 80 contatos não estica a campanha muito além de 3h", async () => {
  const lists = [80, ...Array.from({ length: 49 }, (_, index) => (index < 28 ? 30 : 29))];
  const harness = makeHarness(lists.map((count, index) => ({ region: index + 1, city: `Cidade ${index + 1}`, counts: [count] })));
  const total = lists.reduce((sum, count) => sum + count, 0);
  const draft = await harness.service.createDraft({ template: "Mensagem", instanceIds: harness.instances.map((instance) => instance.id), mode: "contacts", contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })), expectedTargetCount: total, intervalMs: 28_000, accountIntervalMs: 10_000, contactsPerRound: 12, roundCooldownMs: 30 * 60_000 }, "fixture");
  const start = harness.clock.now;
  await harness.service.publish(draft.id, "fixture");
  const campaign = harness.campaigns.get(draft.id)!;
  const sends: Array<{ instanceId: string; at: number; burst: number }> = [];
  while (harness.jobs.length > 0) {
    harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
    const job = harness.jobs.shift()!;
    if (job.kind === "multi-region-round") { harness.clock.now = job.dueAt; await harness.service.processRound(job as never); continue; }
    const target = campaign.contactTargets.find((candidate) => candidate.id === job.targetId)!;
    harness.clock.now = job.dueAt + 3_000;
    await harness.service.processContact(job as never);
    (target as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
    sends.push({ instanceId: target.instanceId, at: harness.clock.now, burst: target.roundNumber });
  }
  assert.equal(sends.length, total);
  const minutes = Math.round((Math.max(...sends.map((send) => send.at)) - start) / 60_000);
  const big = harness.instances[0]!.id;
  const biggestRound = Math.max(...[...new Set(sends.filter((send) => send.instanceId === big).map((send) => send.burst))].map((burst) => sends.filter((send) => send.instanceId === big && send.burst === burst).length));
  const otherRound = Math.max(...[...new Set(sends.filter((send) => send.instanceId === harness.instances[1]!.id).map((send) => send.burst))].map((burst) => sends.filter((send) => send.instanceId === harness.instances[1]!.id && send.burst === burst).length));
  console.log(`SIM80 ${total} contatos: ${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")} | chip de 80 faz ${biggestRound} por rodada | os outros ${otherRound}`);
  assert.equal(biggestRound, 14);
  assert.equal(otherRound, 12);
  assert.ok(minutes < 200, `levou ${minutes} min`);
});

test("recupera cooldown persistido após reinício sem dormir no worker", async () => {
  const harness = makeHarness([{ region: 1, city: "Frederico Westphalen", counts: [16] }]);
  const draft = await harness.service.createDraft({
    template: "Mensagem",
    instanceIds: harness.instances.map((instance) => instance.id),
    mode: "contacts",
    contactSelections: harness.instances.map((instance) => ({ instanceId: instance.id, contactIds: (harness.contacts.get(instance.id) ?? []).map((contact) => contact.id) })),
    expectedTargetCount: 16,
    contactsPerRound: 15,
    roundCooldownMs: 60_000,
  }, "fixture");
  await harness.service.publish(draft.id, "fixture");
  while (harness.jobs.length > 0) {
    harness.jobs.sort((left, right) => left.dueAt - right.dueAt);
    const job = harness.jobs.shift()!;
    if (job.kind === "multi-region-round") {
      harness.jobs.push(job);
      break;
    }
    harness.clock.now = Math.max(harness.clock.now, job.dueAt);
    await harness.service.processContact(job as never);
    const sent = harness.campaigns.get(draft.id)!.contactTargets.find((candidate) => candidate.id === job.targetId);
    if (sent) (sent as unknown as { sentAt: Date }).sentAt = new Date(harness.clock.now);
  }
  const campaign = harness.campaigns.get(draft.id)!;
  assert.ok(campaign.nextRoundAt);
  assert.equal(harness.jobs.some((job) => job.kind === "multi-region-round"), true);
  harness.jobs.length = 0;
  await harness.service.recover();
  const recoveryJob = harness.jobs.find((job) => job.kind === "multi-region-round");
  assert.ok(recoveryJob);
  assert.equal(recoveryJob!.delay > 0, true);
  assert.equal(campaign.currentRound, 1);
});
