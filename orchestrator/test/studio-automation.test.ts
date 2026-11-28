import assert from "node:assert/strict";
import test from "node:test";
import { decideBotReply, isWithinBusinessHours, normalizeText } from "../src/application/studio-automation-service.js";
import { accountAttendanceMode, aiConfigPatchSchema, attendanceConfigSchema, configForAccount, studioModulesPatchSchema } from "../src/application/studio-settings-service.js";

const config = attendanceConfigSchema.parse({ enabled: true });
const base = { config, text: "oi", inHours: true, greetingDue: false, menuNode: null, hasPendingQuote: false, aiAvailable: false };

test("primeiro contato recebe boas-vindas e o menu", () => {
  const decision = decideBotReply({ ...base, greetingDue: true });
  assert.equal(decision.menuNode, "root");
  assert.equal(decision.replies.length, 2);
  assert.match(decision.replies[1] ?? "", /\*1\* — Fazer um orçamento/);
});

test("fora do horário inclui a mensagem de ausência", () => {
  const decision = decideBotReply({ ...base, greetingDue: true, inHours: false });
  assert.equal(decision.replies.length, 3);
  assert.match(decision.replies[1] ?? "", /fora do horário/);
});

test("opção do menu responde e pode chamar atendente", () => {
  const decision = decideBotReply({ ...base, text: "4", menuNode: "root" });
  assert.equal(decision.handoff, true);
  assert.equal(decision.menuNode, null);
  const catalog = decideBotReply({ ...base, text: " 2 ", menuNode: "root" });
  assert.deepEqual(catalog.replies, ["{catalogo}"]);
  assert.equal(catalog.handoff, false);
});

test("texto inválido com menu aberto repete as opções", () => {
  const decision = decideBotReply({ ...base, text: "quero saber o preço", menuNode: "root" });
  assert.equal(decision.menuNode, "root");
  assert.match(decision.replies[0] ?? "", /Não entendi/);
});

test("palavra-chave transfere para humano em qualquer momento", () => {
  const decision = decideBotReply({ ...base, text: "Quero falar com um ATENDENTE" });
  assert.equal(decision.handoff, true);
});

test("APROVO só aprova quando há orçamento enviado", () => {
  assert.equal(decideBotReply({ ...base, text: "Aprovo!", hasPendingQuote: true }).approveQuote, true);
  assert.equal(decideBotReply({ ...base, text: "Aprovo!", hasPendingQuote: false }).approveQuote, false);
});

test("conversa já atendida e sem menu não recebe resposta (sem IA)", () => {
  const decision = decideBotReply({ ...base, text: "obrigado" });
  assert.deepEqual(decision.replies, []);
  assert.equal(decision.useAi, false);
});

test("IA só fora do horário quando configurada assim", () => {
  const ai = attendanceConfigSchema.parse({ enabled: true, menu: { ...config.menu, enabled: false }, ai: { enabled: true, when: "OUTSIDE_HOURS" } });
  assert.equal(decideBotReply({ ...base, config: ai, aiAvailable: true, inHours: true }).useAi, false);
  assert.equal(decideBotReply({ ...base, config: ai, aiAvailable: true, inHours: false }).useAi, true);
});

test("horário comercial respeita o fuso de Brasília", () => {
  // 2026-11-16 é segunda-feira. 13:00 UTC = 10:00 em Brasília.
  assert.equal(isWithinBusinessHours(config, new Date("2026-11-16T13:00:00Z")), true);
  // 23:00 UTC = 20:00 em Brasília (fechado).
  assert.equal(isWithinBusinessHours(config, new Date("2026-11-16T23:00:00Z")), false);
  // Domingo fechado por padrão.
  assert.equal(isWithinBusinessHours(config, new Date("2026-11-15T15:00:00Z")), false);
});

test("modo Só IA: sem menu nem boas-vindas, a IA responde sempre", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const account = configForAccount(attendanceConfigSchema.parse({ enabled: true, instanceIds: [id], accountModes: { [id]: "AI" } }), id);
  const first = decideBotReply({ ...base, config: account, greetingDue: true, aiAvailable: true });
  assert.deepEqual(first.replies, []);
  assert.equal(first.useAi, true);
  const later = decideBotReply({ ...base, config: account, text: "qual o preço?", aiAvailable: true, inHours: true });
  assert.equal(later.useAi, true);
  assert.equal(accountAttendanceMode(attendanceConfigSchema.parse({ enabled: true, instanceIds: [] }), id), "OFF");
});

test("ligar um módulo não desliga os outros (atualização parcial sem padrões)", () => {
  assert.deepEqual(studioModulesPatchSchema.parse({ attendance: true }), { attendance: true });
  assert.deepEqual(aiConfigPatchSchema.parse({ knowledge: "x" }), { knowledge: "x" });
});

test("normalização ignora acentos e pontuação", () => {
  assert.equal(normalizeText("Atendênte!!"), "atendente");
});
