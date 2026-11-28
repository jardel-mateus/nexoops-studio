import assert from "node:assert/strict";
import test from "node:test";
import { createSessionScope, scopedDirectoryKey, sessionScopeKey } from "../src/infrastructure/baileys/session-scope.js";

test("legacy phone-only directory reproduces the overwrite bug", () => {
  const legacyDirectory = new Map<string, string>();
  const phone = "+5554999999999";
  legacyDirectory.set(phone, "CLIENTE 1A");
  legacyDirectory.set(phone, "FORNECEDOR 3A");
  assert.equal(legacyDirectory.get(phone), "FORNECEDOR 3A");
  assert.notEqual(legacyDirectory.get(phone), "CLIENTE 1A");
});

test("immutable session scope isolates the same phone across accounts", () => {
  const oneA = createSessionScope("1A", "5554111111111@s.whatsapp.net");
  const threeA = createSessionScope("3A", "5554333333333@s.whatsapp.net");
  const phoneJid = "5554999999999@s.whatsapp.net";
  const directory = new Map<string, string>([
    [scopedDirectoryKey(oneA, phoneJid), "CLIENTE 1A"],
    [scopedDirectoryKey(threeA, phoneJid), "FORNECEDOR 3A"],
  ]);
  assert.equal(directory.get(scopedDirectoryKey(oneA, phoneJid)), "CLIENTE 1A");
  assert.equal(directory.get(scopedDirectoryKey(threeA, phoneJid)), "FORNECEDOR 3A");
  assert.notEqual(sessionScopeKey(oneA), sessionScopeKey(threeA));
  assert.equal(Object.isFrozen(oneA), true);
});

test("scope key remains tied to the socket generation, not the current UI slot", () => {
  const captured = createSessionScope("1A", "5554111111111@s.whatsapp.net");
  let currentUiAccount = "5554333333333@s.whatsapp.net";
  assert.equal(sessionScopeKey(captured), "1A\u00005554111111111@s.whatsapp.net");
  currentUiAccount = "5554111111111@s.whatsapp.net";
  assert.equal(sessionScopeKey(captured), "1A\u00005554111111111@s.whatsapp.net");
  assert.equal(currentUiAccount, "5554111111111@s.whatsapp.net");
});

test("synthetic multi-account central keeps contacts, groups, conversations and notifications in session namespaces", () => {
  type Fixture = { contacts: Map<string, string>; groups: Map<string, string>; conversations: Set<string>; notifications: string[] };
  const store = new Map<string, Fixture>();
  const ensure = (scope: ReturnType<typeof createSessionScope>): Fixture => {
    const key = sessionScopeKey(scope);
    const existing = store.get(key);
    if (existing) return existing;
    const created: Fixture = { contacts: new Map(), groups: new Map(), conversations: new Set(), notifications: [] };
    store.set(key, created);
    return created;
  };
  const emit = (scope: ReturnType<typeof createSessionScope>, phone: string, name: string, group: string, conversation: string, notification: string): void => {
    const target = ensure(scope);
    target.contacts.set(phone, name);
    target.groups.set(group, name);
    target.conversations.add(conversation);
    target.notifications.push(notification);
  };

  const scopes = [
    createSessionScope("1A", "account-a@s.whatsapp.net"),
    createSessionScope("1B", "account-b@s.whatsapp.net"),
    createSessionScope("2A", "account-c@s.whatsapp.net"),
    createSessionScope("2B", "account-d@s.whatsapp.net"),
    createSessionScope("3A", "account-e@s.whatsapp.net"),
  ];
  // Deliberately reconcile in a non-slot order to prove event order is irrelevant.
  const order = [scopes[4]!, scopes[0]!, scopes[3]!, scopes[1]!, scopes[2]!];
  const labels = ["JOÃO 1A", "JOÃO 1B", "OFICINA 2A", "JOÃO 2B", "JOÃO 3A"];
  order.forEach((scope) => {
    const index = scopes.indexOf(scope);
    emit(scope, "5511999999999@s.whatsapp.net", labels[index]!, `grupo-${index}@g.us`, `conv-${index}`, `notif-${index}`);
    emit(scope, `551177777770${index}@s.whatsapp.net`, `EXCLUSIVO ${scope.instanceId}`, `grupo-${index}@g.us`, `conv-${index}-exclusive`, `notif-${index}-exclusive`);
  });

  scopes.forEach((scope, index) => {
    const fixture = ensure(scope);
    assert.equal(fixture.contacts.get("5511999999999@s.whatsapp.net"), labels[index]);
    assert.equal(fixture.groups.has(`grupo-${index}@g.us`), true);
    assert.deepEqual([...fixture.conversations].sort(), [`conv-${index}`, `conv-${index}-exclusive`].sort());
    assert.deepEqual(fixture.notifications, [`notif-${index}`, `notif-${index}-exclusive`]);
    scopes.filter((candidate) => candidate !== scope).forEach((other) => {
      assert.equal(fixture.groups.has(`grupo-${scopes.indexOf(other)}@g.us`), false);
      assert.equal(fixture.contacts.has(`551177777770${scopes.indexOf(other)}@s.whatsapp.net`), false);
    });
  });

  const oneAReconnect = createSessionScope("1A", "account-a@s.whatsapp.net");
  assert.equal(ensure(oneAReconnect).contacts.get("5511999999999@s.whatsapp.net"), "JOÃO 1A");
  const accountC = createSessionScope("1A", "account-new@s.whatsapp.net");
  assert.equal(ensure(accountC).contacts.size, 0);
  assert.equal(ensure(accountC).contacts.has("5511999999999@s.whatsapp.net"), false);
});
