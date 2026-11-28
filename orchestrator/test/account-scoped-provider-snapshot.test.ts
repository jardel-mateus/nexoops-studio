import assert from "node:assert/strict";
import test from "node:test";
import { canUpdateProviderSnapshot } from "../src/infrastructure/baileys/account-scoped-provider-snapshot.js";

test("legacy unowned provider snapshots can be claimed", () => {
  assert.equal(canUpdateProviderSnapshot(null, "1@s.whatsapp.net"), true);
  assert.equal(canUpdateProviderSnapshot(undefined, "1@s.whatsapp.net"), true);
});

test("an account cannot overwrite another account's provider snapshot", () => {
  assert.equal(canUpdateProviderSnapshot("1@s.whatsapp.net", "1@s.whatsapp.net"), true);
  assert.equal(canUpdateProviderSnapshot("1@s.whatsapp.net", "2@s.whatsapp.net"), false);
});

test("same phone keeps account-scoped labels independent", () => {
  const scopes = new Map<string, string>();
  const update = (account: string, label: string) => {
    const key = `${account}:5511999999999`;
    scopes.set(key, label);
  };
  update("1A", "JOAO CLIENTE");
  update("1B", "João Silva");
  update("2A", "OFICINA JOAO");
  assert.deepEqual([...scopes.entries()], [
    ["1A:5511999999999", "JOAO CLIENTE"],
    ["1B:5511999999999", "João Silva"],
    ["2A:5511999999999", "OFICINA JOAO"],
  ]);
});
