import assert from "node:assert/strict";
import test from "node:test";
import { extractTemplateTokens, interpolateTemplate } from "../src/domain/template.js";

test("interpolates only known contact values and preserves an absent value as empty", () => {
  const rendered = interpolateTemplate("Olá, {{ firstName }}. Código: {{code}}. {{unknown}}", {
    firstName: "Rita",
    phoneE164: "5511999999999",
    metadata: { code: 42 },
  });
  assert.equal(rendered, "Olá, Rita. Código: 42. ");
});

test("extracts distinct template tokens", () => {
  assert.deepEqual(extractTemplateTokens("{{firstName}} {{firstName}} {{offer_code}}"), ["firstName", "offer_code"]);
});
