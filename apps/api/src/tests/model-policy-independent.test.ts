import test from "node:test";
import assert from "node:assert/strict";
import {
  CORE_REASONING_EFFORTS,
  DEFAULT_MODEL_ID,
  MODEL_POLICY,
  ModelPolicyError,
  decideReasoningEffort,
  findModelPolicyEntry,
  resolveDirectResponsesModel,
  resolveModelForExecution,
  type ModelPolicyEntry,
} from "../services/modelPolicy";

const NOW = new Date("2026-12-22T15:00:00.000Z");
const AFTER_SHUTDOWN = new Date("2027-01-14T00:00:00.000Z");
const expectPolicyError = (code: string) => (error: unknown) => error instanceof ModelPolicyError && error.code === code;

test("reasoning effort: none/low/medium/high aceitos; ausente => padrão; null => ausente; xhigh/max => erro do contrato do core", () => {
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID) as ModelPolicyEntry;
  for (const effort of CORE_REASONING_EFFORTS) assert.deepEqual(decideReasoningEffort(luna, effort), { status: "accepted", value: effort });
  assert.deepEqual(decideReasoningEffort(luna, undefined), { status: "default_applied", value: "none" });
  assert.deepEqual(decideReasoningEffort(luna, null), { status: "default_applied", value: "none" });
  for (const effort of ["xhigh", "max"]) assert.throws(() => decideReasoningEffort(luna, effort), expectPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_CORE_CONTRACT"));
});

test("reasoning effort: legado ausente => campo ausente (corpo legado inalterado); override incompatível com o modelo => erro", () => {
  const legacy = findModelPolicyEntry("gpt-4.1") as ModelPolicyEntry;
  assert.deepEqual(decideReasoningEffort(legacy, undefined), { status: "not_provided", value: undefined });
  assert.throws(() => decideReasoningEffort(legacy, "low"), expectPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_MODEL"));
});

test("reasoning effort: padrão incompatível e adapter sem suporte => erro controlado", () => {
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID) as ModelPolicyEntry;
  const badDefault: ModelPolicyEntry = { ...luna, id: "openai:sintetico", defaults: { reasoningEffort: "max" } };
  assert.throws(() => decideReasoningEffort(badDefault, undefined), expectPolicyError("REASONING_EFFORT_DEFAULT_INVALID"));
  const otherAdapter: ModelPolicyEntry = { ...luna, id: "anthropic:sintetico", provider: "anthropic", defaults: { reasoningEffort: null } };
  assert.throws(() => decideReasoningEffort(otherAdapter, "low"), expectPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_ADAPTER"));
});

test("modelo descontinuado: permitido com aviso antes do desligamento; recusado a partir da data; desconhecido e vazio recusados", () => {
  const legacy = resolveModelForExecution({ model: "gpt-4o-mini", now: NOW });
  assert.ok(!("unmanaged" in legacy) && legacy.warnings[0].startsWith("model_deprecated"));
  assert.throws(() => resolveModelForExecution({ model: "gpt-4o-mini", now: AFTER_SHUTDOWN }), expectPolicyError("MODEL_SHUTDOWN"));
  assert.throws(() => resolveModelForExecution({ model: "gpt-4.1-nano", now: NOW }), expectPolicyError("MODEL_SHUTDOWN"));
  assert.throws(() => resolveModelForExecution({ model: "openai:gpt-9-inexistente", now: NOW }), expectPolicyError("MODEL_NOT_IN_POLICY"));
  assert.throws(() => resolveModelForExecution({ model: "", now: NOW }), expectPolicyError("MODEL_NOT_IN_POLICY"));
  for (const retired of ["anthropic:claude-3.5-sonnet", "anthropic:claude-3-5-haiku-latest", "gemini:gemini-1.5-pro", "google:gemini-1.5-flash"]) {
    assert.throws(() => resolveModelForExecution({ model: retired, now: NOW }), expectPolicyError("MODEL_SHUTDOWN"), retired);
  }
});

test("escalonamento: sol/astra desabilitados para escalonamento automático; override autorizado é aceito", () => {
  for (const model of ["openai:gpt-6.2-sol", "openai:gpt-6.3-astra"]) {
    assert.equal(findModelPolicyEntry(model)?.automaticEscalationAllowed, false);
    assert.throws(() => resolveModelForExecution({ model, now: NOW }), expectPolicyError("MODEL_ESCALATION_NOT_AUTHORIZED"), model);
    const authorized = resolveModelForExecution({ model, now: NOW, escalationAuthorized: true });
    assert.ok(!("unmanaged" in authorized) && authorized.reasoning.value === "none");
  }
});

test("provider não governado (dublê sintético) não é decidido pela política", () => {
  assert.deepEqual(resolveModelForExecution({ model: "sintetico:qualquer", now: NOW }), { unmanaged: true, id: "sintetico:qualquer" });
});

test("contrato estruturado e chamadas de função: todo modelo ativo declara Structured Outputs; luna com reasoning none (function calling em Chat Completions)", () => {
  for (const entry of MODEL_POLICY.filter((candidate) => candidate.state === "active")) assert.equal(entry.capabilities.structuredOutputs, true, entry.id);
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID);
  assert.equal(luna?.capabilities.functionCalling, true);
  assert.equal(luna?.defaults.reasoningEffort, "none");
});

test("Responses API direta (serviços IMOB): padrão luna com reasoning none; modelo desligado/sem imagem recusado sem envio", () => {
  assert.deepEqual(resolveDirectResponsesModel("gpt-6-luna", NOW, { structuredOutputs: true, imageInput: true }), { ok: true, model: "gpt-6-luna", reasoning: { effort: "none" } });
  assert.deepEqual(resolveDirectResponsesModel("gpt-4o-mini", NOW, { structuredOutputs: true }), { ok: true, model: "gpt-4o-mini" });
  assert.deepEqual(resolveDirectResponsesModel("gpt-4o-mini", AFTER_SHUTDOWN, { structuredOutputs: true }), { ok: false, code: "MODEL_SHUTDOWN" });
});
