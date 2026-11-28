import assert from "node:assert/strict";
import test from "node:test";
import { isDuplicateInboundProviderMessage } from "../src/infrastructure/baileys/inbound-message-idempotency.js";

test("recognizes the compound InboundMessage unique key from Prisma field arrays", () => {
  assert.equal(isDuplicateInboundProviderMessage({ code: "P2002", meta: { target: ["instanceId", "providerMessageId"] } }), true);
});

test("recognizes the named InboundMessage compound key", () => {
  assert.equal(isDuplicateInboundProviderMessage({ code: "P2002", meta: { target: "InboundMessage_instanceId_providerMessageId_key" } }), true);
});

test("does not swallow unrelated P2002 constraints mentioning a provider id", () => {
  assert.equal(isDuplicateInboundProviderMessage({ code: "P2002", meta: { target: ["providerMessageId"] } }), false);
  assert.equal(isDuplicateInboundProviderMessage({ code: "P2002", meta: { target: ["instanceId", "id"] } }), false);
  assert.equal(isDuplicateInboundProviderMessage({ code: "P2028", meta: { target: ["instanceId", "providerMessageId"] } }), false);
  assert.equal(isDuplicateInboundProviderMessage(new Error("unique constraint")), false);
});
