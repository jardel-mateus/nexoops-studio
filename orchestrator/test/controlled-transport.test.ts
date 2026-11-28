import assert from "node:assert/strict";
import test from "node:test";
import { GroupPublicationService } from "../src/application/group-publication-service.js";
import { MultiRegionCampaignService } from "../src/application/multi-region-campaign-service.js";

test("campanha multi-região pausada após o claim não chama o provedor", async () => {
  const updates: unknown[] = [];
  let providerCalls = 0;
  const db = {
    multiRegionCampaignTarget: {
      findUnique: async () => ({
        id: "target-1",
        instanceId: "instance-1",
        accountIdentityJid: "55540000000@s.whatsapp.net",
        groupId: "group-1",
        groupName: "Grupo",
        renderedText: "Mensagem",
        status: "QUEUED",
        campaign: {
          id: "campaign-1",
          status: "RUNNING",
          mediaData: null,
          mediaMimeType: null,
        },
      }),
      updateMany: async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      },
    },
    multiRegionCampaign: {
      findUnique: async () => ({ status: "PAUSED" }),
    },
  };
  const service = new MultiRegionCampaignService(
    db as never,
    {
      liveAccountIdentity: () => ({ instanceId: "instance-1", connected: true, jid: "55540000000@s.whatsapp.net", phone: "+55540000000", name: "Conta de teste" }),
      sendGroupMessage: async () => {
        providerCalls += 1;
        return { messageId: "provider-id", latencyMs: 1 };
      },
    } as never,
    {} as never,
    { record: async () => undefined } as never,
  );

  await service.process({
    kind: "multi-region",
    campaignId: "campaign-1",
    targetId: "target-1",
    instanceId: "instance-1",
    requestedBy: "test",
  });

  assert.equal(providerCalls, 0);
  assert.equal(updates.length, 2);
  const controlUpdate = updates[1] as {
    where: { id: string; status: string };
    data: { status: string; queuedAt: Date; processingAt: null };
  };
  assert.deepEqual(controlUpdate.where, {
    id: "target-1",
    status: "PROCESSING",
  });
  assert.equal(controlUpdate.data.status, "QUEUED");
  assert.equal(controlUpdate.data.processingAt, null);
  assert.ok(controlUpdate.data.queuedAt instanceof Date);
});

test("publicação em grupo pausada após o claim não chama o provedor", async () => {
  const updates: Array<{ data?: { status?: string } }> = [];
  let providerCalls = 0;
  const db = {
    groupPublicationTarget: {
      findUnique: async () => ({
        id: "target-1",
        groupId: "group-1",
        groupName: "Grupo",
        status: "QUEUED",
        publication: {
          id: "publication-1",
          accountIdentityJid: "55540000000@s.whatsapp.net",
          status: "QUEUED",
          template: "Mensagem",
          link: null,
          mediaData: null,
          mediaMimeType: null,
          instanceId: "instance-1",
          instance: {
            id: "instance-1",
            code: "1A",
            city: "Cidade",
            regionNumber: 1,
            slot: "A",
            phoneNumber: "55540000000",
            status: "READY",
          },
        },
      }),
      updateMany: async (args: { data?: { status?: string } }) => {
        updates.push(args);
        return { count: 1 };
      },
    },
    groupPublication: {
      findUnique: async () => ({ status: "PAUSED" }),
      updateMany: async () => ({ count: 1 }),
    },
  };
  const service = new GroupPublicationService(
    db as never,
    {
      liveAccountIdentity: () => ({ instanceId: "instance-1", connected: true, jid: "55540000000@s.whatsapp.net", phone: "+55540000000", name: "Conta de teste" }),
      sendGroupMessage: async () => {
        providerCalls += 1;
        return { messageId: "provider-id", latencyMs: 1 };
      },
    } as never,
    {} as never,
    { record: async () => undefined } as never,
  );

  await service.process({
    kind: "group-publication",
    publicationId: "publication-1",
    targetId: "target-1",
    instanceId: "instance-1",
    requestedBy: "test",
  });

  assert.equal(providerCalls, 0);
  assert.deepEqual(updates.map((update) => update.data?.status), ["PROCESSING", "QUEUED"]);
});
