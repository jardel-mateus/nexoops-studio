import assert from "node:assert/strict";
import test from "node:test";
import { resolveProviderContactName } from "../src/infrastructure/baileys/provider-contact-name.js";

test("fresh provider contact name replaces a stale account-scoped name", () => {
  assert.deepEqual(resolveProviderContactName({
    explicitName: "João Matheus Cliente",
    existingName: "João",
    existingNameSource: "WHATSAPP_CONTACT",
    resolvedName: "João",
    phone: "+5554999999999",
    localAccountNames: ["Conta Nexo"],
    providerSource: "WHATSAPP_CONTACT",
  }), { displayName: "João Matheus Cliente", nameSource: "SAVED_CONTACT" });
});

test("partial phone-only provider update preserves a prior provider name", () => {
  assert.deepEqual(resolveProviderContactName({
    explicitName: "+5554999999999",
    existingName: "João Matheus",
    existingNameSource: "WHATSAPP_CONTACT",
    resolvedName: "+5554999999999",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "WHATSAPP_CONTACT",
  }), { displayName: "João Matheus", nameSource: "SAVED_CONTACT" });
});

test("partial profile update cannot replace a known saved WhatsApp contact name", () => {
  assert.deepEqual(resolveProviderContactName({
    pushName: "João do perfil",
    existingName: "JOÃO TRATOR",
    existingNameSource: "WHATSAPP_CONTACT",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "PRIVATE_CHAT",
  }), { displayName: "JOÃO TRATOR", nameSource: "SAVED_CONTACT" });
});

test("explicit saved address-book name is distinct from a push/profile name", () => {
  assert.deepEqual(resolveProviderContactName({
    explicitName: "JOÃO TRATOR",
    pushName: "João Silva",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "WHATSAPP_HISTORY",
  }), { displayName: "JOÃO TRATOR", nameSource: "SAVED_CONTACT" });
  assert.deepEqual(resolveProviderContactName({
    pushName: "João Silva",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "PRIVATE_CHAT",
  }), { displayName: "João Silva", nameSource: "PUSH_NAME" });
});

test("push-name updates do not overwrite manually maintained account labels", () => {
  assert.deepEqual(resolveProviderContactName({
    pushName: "João novo",
    existingName: "João - Cliente VIP",
    existingNameSource: "MANUAL",
    resolvedName: "João antigo",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "PRIVATE_CHAT",
  }), { displayName: "João - Cliente VIP", nameSource: "MANUAL" });
});

test("manual Nexo name remains above a later saved WhatsApp contact name", () => {
  assert.deepEqual(resolveProviderContactName({
    explicitName: "JOÃO TRATOR",
    pushName: "João Silva",
    existingName: "CLIENTE JOÃO",
    existingNameSource: "MANUAL_NEXO",
    resolvedName: "João Silva",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "WHATSAPP_CONTACT",
  }), { displayName: "CLIENTE JOÃO", nameSource: "MANUAL_NEXO" });
});

test("saved WhatsApp name remains above a later private-chat profile event", () => {
  assert.deepEqual(resolveProviderContactName({
    pushName: "João Silva",
    existingName: "JOÃO TRATOR",
    existingNameSource: "SAVED_CONTACT",
    phone: "+5554999999999",
    localAccountNames: [],
    providerSource: "PRIVATE_CHAT",
  }), { displayName: "JOÃO TRATOR", nameSource: "SAVED_CONTACT" });
});
