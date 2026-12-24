import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MODEL_ID } from "../services/modelPolicy";
import { REVIEW_AGENT_IDS, reviewAgentProfile, type ProfileReview } from "../homologation/agentProfileSelection";
import { executeLlmStep } from "../orchestrator/llmExecutor";
import { aadvProfile } from "@eiah/core/actions/agents/aadvAction";
import { defiOneProfile } from "@eiah/core/actions/agents/defiOneAction";
import { diariasProfile } from "@eiah/core/actions/agents/diariasAction";
import { eiahProfile } from "@eiah/core/actions/agents/eiahAction";
import { finNexusProfile } from "@eiah/core/actions/agents/finNexusAction";
import { flowOrchestratorProfile } from "@eiah/core/actions/agents/flowOrchestratorAction";
import { guardianProfile } from "@eiah/core/actions/agents/guardianAction";
import { iBcProfile } from "@eiah/core/actions/agents/iBCAction";
import { imageNftDiariasProfile } from "@eiah/core/actions/agents/imageNftDiariasAction";
import { j360Profile } from "@eiah/core/actions/agents/j360Action";
import { marketingProfile } from "@eiah/core/actions/agents/mktAction";
import { nftPyProfile } from "@eiah/core/actions/agents/nftPyAction";
import { onchainMonitorProfile } from "@eiah/core/actions/agents/onchainMonitorAction";
import { pitchProfileThinking } from "@eiah/core/actions/agents/pitchAction";
import { riskAnalyzerProfile } from "@eiah/core/actions/agents/riskAnalyzerAction";

const originalGuardianModel = process.env.GUARDIAN_MODEL;
before(() => { delete process.env.GUARDIAN_MODEL; });
after(() => {
  if (originalGuardianModel === undefined) delete process.env.GUARDIAN_MODEL;
  else process.env.GUARDIAN_MODEL = originalGuardianModel;
});

const seeds = [aadvProfile, defiOneProfile, diariasProfile, eiahProfile, finNexusProfile, flowOrchestratorProfile, guardianProfile, iBcProfile, imageNftDiariasProfile, j360Profile, marketingProfile, nftPyProfile, onchainMonitorProfile, pitchProfileThinking, riskAnalyzerProfile];
const sample: ProfileReview = {
  agent: "EIAH", now: new Date("2026-12-23T12:00:00Z"), criticalExecution: false,
  inputTokenCeiling: 1000, outputTokenCeiling: 500, budgetMicroUsd: 350,
};
const review = (patch: Partial<ProfileReview> = {}) => reviewAgentProfile({ ...sample, ...patch });

test("catálogo fechado, sem duplicidade nem substituição de agente desconhecido", () => {
  assert.equal(REVIEW_AGENT_IDS.length, 15);
  assert.equal(new Set(REVIEW_AGENT_IDS).size, 15);
  assert.deepEqual([...REVIEW_AGENT_IDS].sort(), ["AADV","DeFi_1","Diarias","EIAH","I_BC","ImageNFTDiarias","MKT","NFT_PY","Pitch","fin-nexus","flow-orchestrator","guardian","j360","onchain-monitor","risk-analyzer"]);
  assert.throws(() => review({ agent: "unknown" }), /UNKNOWN_PROFILE/);
});

for (const seed of seeds) test(seed.agent + " preserva o contrato e a especialização", () => {
  const original = structuredClone(seed);
  const result = review({ agent: seed.agent });
  const { model, models, ...rest } = result.profile;
  const { model: _previous, models: previousModels, ...previous } = original;
  assert.deepEqual(rest, previous);
  assert.ok(rest.systemPrompt.trim().length);
  assert.equal(result.provider + ":" + model, DEFAULT_MODEL_ID);
  assert.equal(result.reasoningEffort, "none");
  assert.equal(result.fallbackEnabled, false);
  assert.equal(result.automaticEscalation, false);
  assert.equal(result.mode, "offline_review");
  if (seed.agent !== "fin-nexus") assert.deepEqual(models, previousModels);
  result.profile.tools.length = 0;
  assert.notEqual(result.profile.tools, seed.tools);
  assert.deepEqual(seed, original);
});

test("FinNexus mantém as seis finalidades declaradas sem roteamento", () => {
  const models = review({ agent: "fin-nexus" }).profile.models!;
  assert.deepEqual(Object.keys(models).sort(), Object.keys(finNexusProfile.models!).sort());
  for (const key of ["analysis", "operations", "classification"]) assert.equal((models[key] as { status: string }).status, "not_routed");
  for (const key of ["documents", "largeContext", "localFallback"]) {
    const entry = models[key] as { status: string; provider: unknown; model: unknown };
    assert.equal(entry.status, "disabled");
    assert.equal(entry.provider, null);
    assert.equal(entry.model, null);
  }
});

test("sem troca de provedor, legado, modelo desconhecido ou escalonamento", () => {
  assert.throws(() => review({ provider: "gemini" }), /PROVIDER_NOT_ALLOWED/);
  assert.throws(() => review({ model: "unknown:model" }), /PROVIDER_NOT_ALLOWED/);
  assert.throws(() => review({ model: "openai:unknown" }), /MODEL_NOT_IN_POLICY/);
  assert.throws(() => review({ model: "gpt-4.1" }), /MODEL_NOT_ELIGIBLE/);
  assert.throws(() => review({ model: "gpt-4.1-nano" }), /MODEL_SHUTDOWN/);
  for (const model of ["gpt-6.2-sol", "openai:gpt-6.3-astra"]) {
    assert.throws(() => review({ model }), /MODEL_ESCALATION_NOT_AUTHORIZED/);
  }
});

test("orçamento em microdólares bloqueia o excesso e arredonda frações para cima", () => {
  assert.equal(review().estimatedMicroUsd, 350);
  assert.throws(() => review({ budgetMicroUsd: 349 }), /PROFILE_BUDGET_EXCEEDED/);
  assert.equal(review({ inputTokenCeiling: 1, outputTokenCeiling: 1 }).estimatedMicroUsd, 1);
});

test("limites de tokens e orçamento rejeitam valores inválidos", () => {
  for (const n of [-1, 0, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    for (const key of ["inputTokenCeiling", "outputTokenCeiling", "budgetMicroUsd"]) {
      assert.throws(() => review({ [key]: n }), /INVALID_REVIEW_LIMIT/);
    }
  }
  assert.throws(() => review({ agent: "MKT", outputTokenCeiling: 2201 }), /PROFILE_TOKEN_LIMIT/);
  assert.throws(() => review({ inputTokenCeiling: 1_050_000 }), /PROFILE_TOKEN_LIMIT/);
  assert.throws(() => review({ outputTokenCeiling: 128001 }), /PROFILE_TOKEN_LIMIT/);
  assert.throws(() => review({ now: new Date(NaN) }), /INVALID_REVIEW_DATE/);
});

test("Guardian recusa relaxamento persistido e exige classificação explícita", () => {
  assert.throws(() => review({ agent: "guardian", persistedPolicy: { llmUsageMode: "grounded_reasoning" } }), /PERSISTED_POLICY_REQUIRES_REVIEW/);
  assert.throws(() => review({ agent: "guardian", criticalExecution: undefined }), /EXECUTION_CLASS_REQUIRED/);
  assert.throws(() => review({ agent: "guardian", criticalExecution: true }), /GUARDIAN_CRITICAL_LLM_BLOCKED/);
});

test("Guardian preserva override para revisão sem autorizar modelo diferente", () => {
  const old = process.env.GUARDIAN_MODEL;
  try {
    process.env.GUARDIAN_MODEL = "gpt-6.2-sol";
    assert.throws(() => review({ agent: "guardian" }), /GUARDIAN_OVERRIDE_REQUIRES_REVIEW/);
  } finally {
    if (old === undefined) delete process.env.GUARDIAN_MODEL;
    else process.env.GUARDIAN_MODEL = old;
  }
});

test("executor rejeita a operação crítica mesmo após uma revisão não crítica", async () => {
  const { profile, reasoningEffort } = review({ agent: "guardian" });
  assert.equal(profile.knowledgePolicy?.llmUsageMode, "disallowed_for_critical_execution");
  await assert.rejects(executeLlmStep({ profile: { ...profile, reasoningEffort }, userPrompt: "synthetic",
    metadata: { criticalExecution: true } }), /knowledge_policy\.blocked: external LLM disallowed/);
});
