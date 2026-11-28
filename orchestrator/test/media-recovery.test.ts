import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { recoverMediaBounded, resetMediaRecovery } from "../src/application/media-recovery.js";

beforeEach(() => resetMediaRecovery());

const later = <T>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test("a quick recovery returns the file", async () => {
  assert.equal(await recoverMediaBounded("chip", "m1", () => later("file", 1), 200), "file");
});

test("a slow phone doesn't hold the request, and the work goes on once", async () => {
  let calls = 0;
  const task = () => { calls += 1; return later("file", 60); };
  assert.equal(await recoverMediaBounded("chip", "m1", task, 5), null);
  assert.equal(await recoverMediaBounded("chip", "m1", task, 200), "file");
  assert.equal(calls, 1);
});

test("a file the phone couldn't deliver isn't requested again for a while", async () => {
  let calls = 0;
  let clock = 1_000;
  const task = async () => { calls += 1; return null; };
  await recoverMediaBounded("chip", "m1", task, 50, () => clock);
  await recoverMediaBounded("chip", "m1", task, 50, () => clock);
  assert.equal(calls, 1);
  clock += 31 * 60_000;
  await recoverMediaBounded("chip", "m1", task, 50, () => clock);
  assert.equal(calls, 2);
});

test("at most 3 recoveries per chip; another chip isn't affected", async () => {
  let calls = 0;
  const task = () => { calls += 1; return later("file", 40); };
  const waits = ["a", "b", "c", "d"].map((id) => recoverMediaBounded("chip", id, task, 1));
  await Promise.all(waits);
  assert.equal(calls, 3);
  await recoverMediaBounded("other", "z", task, 1);
  assert.equal(calls, 4);
});
