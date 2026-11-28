import test from "node:test";
import assert from "node:assert/strict";
import { matchesInstanceOwner, normalizeOwnerJid, normalizeOwnerPhone } from "../src/application/current-account-context.js";

const owner = { instanceId: "1A", accountJid: "5511999999999@s.whatsapp.net", accountPhone: "+5511999999999" };

test("ownership accepts the live account JID only for the same instance", () => {
  assert.equal(matchesInstanceOwner(owner, { instanceId: "1A", accountIdentityJid: "5511999999999:7@s.whatsapp.net" }), true);
  assert.equal(matchesInstanceOwner(owner, { instanceId: "1A", accountIdentityJid: "5521999999999@s.whatsapp.net" }), false);
  assert.equal(matchesInstanceOwner(owner, { instanceId: "3A", accountIdentityJid: owner.accountJid }), false);
});

test("legacy account phone is accepted without using global Contact fields", () => {
  assert.equal(matchesInstanceOwner(owner, { instanceId: "1A", accountIdentityPhone: "+55 (11) 99999-9999" }), true);
  assert.equal(matchesInstanceOwner(owner, { instanceId: "1A", sourceAccountJid: "5521999999999@s.whatsapp.net" }), false);
  assert.equal(normalizeOwnerJid("5511999999999:3@s.whatsapp.net"), owner.accountJid);
  assert.equal(normalizeOwnerPhone("+55 (11) 99999-9999"), owner.accountPhone);
});

test("same phone can keep independent names/ownership per slot", () => {
  const other = { instanceId: "3A", accountJid: "5521999999999@s.whatsapp.net", accountPhone: "+5521999999999" };
  assert.equal(matchesInstanceOwner(owner, { instanceId: "1A", accountIdentityJid: owner.accountJid }), true);
  assert.equal(matchesInstanceOwner(other, { instanceId: "3A", accountIdentityJid: other.accountJid }), true);
  assert.equal(matchesInstanceOwner(owner, { instanceId: "1A", accountIdentityJid: other.accountJid }), false);
});
