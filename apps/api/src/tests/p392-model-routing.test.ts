import assert from "node:assert/strict";
import test, { before, after } from "node:test";
import { llmRegistry } from "@eiah/core/llm/LLMRegistry";
import type { ChatCompletionRequest } from "@eiah/core/llm/types";
import { REVIEW_AGENT_IDS, reviewAgentProfile } from "../homologation/agentProfileSelection";
import { executeCapability } from "../services/capabilityExecution";
import { executeLlmStep } from "../orchestrator/llmExecutor";
import { DEFAULT_MODEL_ID } from "../services/modelPolicy";

const seen: ChatCompletionRequest[] = [];
const keys = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "GUARDIAN_MODEL"];
const saved = keys.map(k => process.env[k]);
before(() => {
  assert.ok(process.env.NODE_TEST_CONTEXT);
  for (const key of keys) delete process.env[key];
  assert.equal(llmRegistry.has("openai"), false);
  llmRegistry.register({
    name: "openai",
    async chatCompletion(req) {
      seen.push(req);
      return { id: "synthetic", output: "ok", raw: {}, finishReason: "stop", provider: "openai",
        model: req.model, usage: { promptTokens: 1000, cachedTokens: 400, completionTokens: 100, reasoningTokens: 60 } };
    },
  });
});
after(() => keys.forEach((key, i) => {
  if (saved[i] === undefined) delete process.env[key];
  else process.env[key] = saved[i];
}));

const sample = (model: string) => ({ profile: { model, systemPrompt: "offline", maxTokens: 500 }, userPrompt: "x" });
const budget = { inputTokenCeiling: 1000, budgetMicroUsd: 350 };

for (const agent of REVIEW_AGENT_IDS) {
  test("perfil homologado no executor: " + agent, async () => {
    const { profile } = reviewAgentProfile({ agent, now: new Date("2026-12-23T12:00Z"),
      criticalExecution: false, ...budget, outputTokenCeiling: 500 });
    const count = seen.length;
    const result = await executeLlmStep({ profile, userPrompt: "synthetic", retries: 1 });
    assert.equal(seen.length, count + 1);
    assert.equal(seen[count].metadata?.provider, "openai");
    assert.equal(seen[count].model, profile.model);
    assert.equal(seen[count].reasoningEffort, "none");
    assert.equal(seen[count].messages[0].content, profile.systemPrompt);
    assert.equal(result.estimatedCostUsd, 0.000114);
  });
  test("capacidade preserva a rota homologada: " + agent, async () => {
    const { profile } = reviewAgentProfile({ agent, now: new Date("2026-12-23T12:00Z"),
      criticalExecution: false, ...budget, outputTokenCeiling: 500 });
    const count = seen.length;
    const result = await executeCapability({
      request: { capability: "chat_response", vertical: "core", context: {} },
      profile, userPrompt: "synthetic",
    });
    assert.equal(result.status, "ok");
    assert.equal(result.providerUsed, "openai");
    assert.equal(result.estimatedCostUsd, 0.000114);
    assert.deepEqual(result.routeAttempted, [{ provider: "openai", model: DEFAULT_MODEL_ID, reason: "profile_override" }]);
    assert.equal(seen.length, count + 1);
    assert.equal(seen[count].messages[0].content, profile.systemPrompt);
    assert.equal(seen[count].metadata?.capabilityRouteIndex, 0);
    assert.equal(seen[count].reasoningEffort, "none");
  });
}

test("metadados, provedor desconhecido e modelo retirado não autorizam despacho", async () => {
  const count = seen.length;
  await assert.rejects(executeLlmStep({ ...sample(DEFAULT_MODEL_ID), metadata: { provider: "gemini" } }), /PROVIDER_CONFLICT/);
  await assert.rejects(executeLlmStep(sample("external:unknown")), /PROVIDER_NOT_ALLOWED/);
  await assert.rejects(executeLlmStep(sample("openai:unknown")), /MODEL_NOT_IN_POLICY/);
  await assert.rejects(executeLlmStep(sample("openai:gpt-4.1-nano")), /MODEL_SHUTDOWN/);
  const target = "openai:gpt-6.2-sol";
  await assert.rejects(executeLlmStep({ ...sample(target), metadata: { modelEscalationAuthorized: true } }),
    /MODEL_ESCALATION_NOT_AUTHORIZED/);
  await assert.rejects(executeLlmStep(sample(target), { authorizedModelId: "openai:gpt-6.3-astra" }),
    /MODEL_ESCALATION_NOT_AUTHORIZED/);
  assert.equal(seen.length, count);
  await assert.rejects(executeLlmStep(sample(target), { authorizedModelId: target }), /ESCALATION_BUDGET_REQUIRED/);
  await executeLlmStep(sample(target), { authorizedModelId: target, budget: { ...budget, budgetMicroUsd: 7000 } });
  assert.equal(seen[count].model, "gpt-6.2-sol");
});

test("orçamento limita a uma tentativa e rejeita limites inválidos antes da chamada", async () => {
  const count = seen.length;
  const req = sample(DEFAULT_MODEL_ID);
  for (const n of [0, NaN, -1, Infinity, 1.2, 349]) {
    await assert.rejects(executeLlmStep(req, { budget: { ...budget, budgetMicroUsd: n } }), /BUDGET/);
  }
  await assert.rejects(executeLlmStep(req, { budget: { ...budget, inputTokenCeiling: 1 } }), /BUDGET/);
  assert.equal(seen.length, count);
  await executeLlmStep({ ...req, retries: 3 }, { budget });
  assert.equal(seen[count].retries, 1);
});

test("Guardian identificado pelo perfil ou agente impede relaxamento persistido e escalonamento", async () => {
  const count = seen.length;
  const req = sample(DEFAULT_MODEL_ID);
  const profile = { ...req.profile, agent: "guardian", knowledgePolicy: { llmUsageMode: "grounded_reasoning" as const } };
  for (const metadata of [{ criticalExecution: true }, { tier: "critical" }, { riskTier: "high" },
    { requiresConfirmation: true }, { requiresApproval: true }, { txIdRequired: true }]) {
    await assert.rejects(executeLlmStep({ ...req, profile, metadata }), /external LLM disallowed/);
  }
  await assert.rejects(executeLlmStep({ ...req, profile }), /GUARDIAN_POLICY_INVALID/);
  await assert.rejects(executeLlmStep({ ...req, metadata: { agentId: "Guardian" } }), /GUARDIAN_POLICY_INVALID/);
  const target = "openai:gpt-6.2-sol";
  const guardian = reviewAgentProfile({ agent: "guardian", now: new Date("2026-12-23T12:00Z"),
    criticalExecution: false, ...budget, outputTokenCeiling: 500 }).profile;
  await assert.rejects(executeLlmStep({ ...req, profile: { ...guardian, model: target } },
    { authorizedModelId: target }), /MODEL_ESCALATION_NOT_AUTHORIZED/);
  assert.equal(seen.length, count);
});
