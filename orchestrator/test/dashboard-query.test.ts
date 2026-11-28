import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import pino from "pino";
import { DashboardQueryService } from "../src/application/dashboard-query-service.js";
import { buildHttpApi } from "../src/presentation/http-api.js";

const firstSlot = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "1A",
  region: "1A",
  regionNumber: 1,
  slot: "A" as const,
  code: "1A",
  city: "FREDERICO WESTPHALEN",
  displayName: "1A FREDERICO WESTPHALEN",
  enabled: false,
  status: "PROVISIONING" as const,
  phoneNumber: null,
  accountName: null,
  connectionQr: null,
  qrUpdatedAt: null,
  lastConnectedAt: null,
  lastConnectionError: null,
  sourceGroupId: null,
  sourceGroupName: null,
  latencyEwmaMs: null,
  consecutiveFailures: 0,
  lastActivityAt: null,
  credentials: "must-not-leak",
};

test("dashboard query applies region, city and status filters and omits secret fields", async () => {
  const observedWhere: unknown[] = [];
  const fakeDb = {
    campaign: { findFirst: async () => null },
    instance: {
      findMany: async ({ where }: { where: unknown }) => {
        observedWhere.push(where);
        return [firstSlot];
      },
    },
  } as unknown as PrismaClient;
  const sessions = {
    liveAccountIdentity: (instanceId: string) => ({ instanceId, connected: false, jid: null, phone: null, name: null }),
    isReady: () => false,
  };
  const service = new DashboardQueryService(fakeDb, sessions as never);

  const result = await service.read({ regionNumber: 1, city: "frederico", status: "PROVISIONING" });
  assert.deepEqual(result.regions.map((region) => region.positions.map((position) => position.code)), [["1A"]]);
  assert.match(JSON.stringify(observedWhere[0]), /frederico/);
  assert.match(JSON.stringify(observedWhere[0]), /PROVISIONING/);
  assert.doesNotMatch(JSON.stringify(result), /credentials|authState|authKeys/);
});

test("regions endpoint serializes only the dashboard contract", async () => {
  const api = buildHttpApi({
    db: {} as PrismaClient,
    dashboard: {
      read: async () => ({
        campaign: null,
        regions: [{ regionNumber: 1, city: "FREDERICO WESTPHALEN", positions: [{ ...firstSlot, sessionStatus: "PROVISIONING", campaign: null, total: 0, sent: 0, pending: 0, failed: 0, unknown: 0, progressPercent: 0, checkpointOrdinal: 0, lastActivityAt: null }] }],
      }),
    } as unknown as DashboardQueryService,
    controls: {} as never,
    contacts: {} as never,
    promotions: {} as never,
    sessions: {} as never,
    workflows: {} as never,
    ready: async () => undefined,
    logger: pino({ enabled: false }),
    controlApiToken: "control-token-with-at-least-thirty-two-characters",
  });
  const response = await api.inject({
    method: "GET",
    url: "/v1/regions?regionNumber=1&city=frederico&status=PROVISIONING",
    headers: { authorization: "Bearer control-token-with-at-least-thirty-two-characters" },
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /1A/);
  assert.doesNotMatch(response.body, /credentials|authState|authKeys|leaseOwner/);
  const [live, ready] = await Promise.all([
    api.inject({ method: "GET", url: "/health" }),
    api.inject({ method: "GET", url: "/health/ready" }),
  ]);
  await api.close();
  assert.equal(live.statusCode, 200);
  assert.equal(ready.statusCode, 200);
  assert.match(ready.body, /ready/);
});
