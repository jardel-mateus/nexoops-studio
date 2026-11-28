import assert from "node:assert/strict";
import test from "node:test";
import { seedRegionalPositions } from "../src/application/regional-position-seed-service.js";
import {
  compareRegionalPositions,
  filterRegionalPositions,
  REGIONAL_POSITIONS,
} from "../src/domain/regional-positions.js";

test("catalog contains exactly 66 unique ordered positions from 1A to 33B", () => {
  assert.equal(REGIONAL_POSITIONS.length, 66);
  assert.equal(new Set(REGIONAL_POSITIONS.map((position) => position.code)).size, 66);
  assert.equal(new Set(REGIONAL_POSITIONS.map((position) => `${position.regionNumber}:${position.slot}`)).size, 66);
  assert.equal(REGIONAL_POSITIONS[0]?.code, "1A");
  assert.equal(REGIONAL_POSITIONS[1]?.code, "1B");
  assert.equal(REGIONAL_POSITIONS.at(-2)?.code, "33A");
  assert.equal(REGIONAL_POSITIONS.at(-1)?.code, "33B");
  assert.deepEqual([...REGIONAL_POSITIONS].sort(compareRegionalPositions), REGIONAL_POSITIONS);
});

test("filters positions by numerical region and normalized city", () => {
  assert.deepEqual(
    filterRegionalPositions(REGIONAL_POSITIONS, { regionNumber: 15 }).map((position) => position.code),
    ["15A", "15B"],
  );
  assert.deepEqual(
    filterRegionalPositions(REGIONAL_POSITIONS, { city: "novo hamburgo" }).map((position) => position.code),
    ["15A", "15B"],
  );
  assert.deepEqual(
    filterRegionalPositions(REGIONAL_POSITIONS, { city: "porto alegre", slot: "B" }).map((position) => position.code),
    ["33B"],
  );
});

test("idempotent seed keeps A and B bound to different instances and lists", async () => {
  const instances = new Map<string, { id: string; code: string }>();
  const lists = new Map<string, string>();
  let nextId = 0;
  const store = {
    upsertPosition: async (position: (typeof REGIONAL_POSITIONS)[number]) => {
      const key = `${position.regionNumber}:${position.slot}`;
      const current = instances.get(key) ?? { id: `instance-${++nextId}`, code: position.code };
      instances.set(key, current);
      return { id: current.id };
    },
    upsertOwnedRecipientList: async ({ instanceId, code }: { instanceId: string; code: string; city: string }) => {
      lists.set(instanceId, code);
    },
  };

  await seedRegionalPositions(store);
  await seedRegionalPositions(store);

  assert.equal(instances.size, 66);
  assert.equal(lists.size, 66);
  const slotA = instances.get("1:A");
  const slotB = instances.get("1:B");
  assert.notEqual(slotA?.id, slotB?.id);
  assert.equal(lists.get(slotA?.id ?? ""), "1A");
  assert.equal(lists.get(slotB?.id ?? ""), "1B");
});
