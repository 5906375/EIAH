/** P3-D.6. Offline candidates only. No registry mutation, provider call, ledger or billing. */
import { DEFAULT_MODEL_ID, MODEL_POLICY_VERSION, resolveModelForExecution } from "../services/modelPolicy";
import type { AgentProfileSeed } from "@eiah/core/actions/agents/types";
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

const seeds: readonly AgentProfileSeed[] = [
  aadvProfile,
  defiOneProfile,
  diariasProfile,
  eiahProfile,
  finNexusProfile,
  flowOrchestratorProfile,
  guardianProfile,
  iBcProfile,
  imageNftDiariasProfile,
  j360Profile,
  marketingProfile,
  nftPyProfile,
  onchainMonitorProfile,
  pitchProfileThinking,
  riskAnalyzerProfile,
];

export const REVIEW_AGENT_IDS = Object.freeze(seeds.map(seed => seed.agent));

export type ProfileReview = {
  agent: string;
  now: Date;
  inputTokenCeiling: number;
  outputTokenCeiling: number;
  budgetMicroUsd: number;
  criticalExecution: boolean;
  // Candidate settings never confer permission to escalate or change providers.
  model?: string;
  provider?: string;
  persistedPolicy?: unknown;
};

function positiveInteger(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}

/** Upper bound for one text call at catalog rates. No cache discount or retry. */
export function reviewAgentProfile(request: ProfileReview) {
  const seed = seeds.find(p => p.agent === request.agent);
  if (!seed) throw new Error("UNKNOWN_PROFILE");
  if (!(request.now instanceof Date) || !Number.isFinite(request.now.getTime())) throw new Error("INVALID_REVIEW_DATE");
  if (typeof request.criticalExecution !== "boolean") throw new Error("EXECUTION_CLASS_REQUIRED");
  if (request.persistedPolicy !== undefined) throw new Error("PERSISTED_POLICY_REQUIRES_REVIEW");
  if (seed.agent === "guardian") {
    const k = seed.knowledgePolicy;
    if (k?.llmUsageMode !== "disallowed_for_critical_execution" || k.conflictResolution !== "fail_closed" ||
        k.fallbackPolicy !== "block" || k.maskingPolicy !== "required" || k.provenancePolicy !== "required") {
      throw new Error("GUARDIAN_POLICY_INVALID");
    }
    if (request.criticalExecution) throw new Error("GUARDIAN_CRITICAL_LLM_BLOCKED");
    if (process.env.GUARDIAN_MODEL !== undefined && ![DEFAULT_MODEL_ID, DEFAULT_MODEL_ID.split(":")[1]].includes(process.env.GUARDIAN_MODEL)) {
      throw new Error("GUARDIAN_OVERRIDE_REQUIRES_REVIEW");
    }
  }
  const resolution = resolveModelForExecution({
    model: request.model ?? DEFAULT_MODEL_ID, now: request.now, escalationAuthorized: false,
  });
  if ("unmanaged" in resolution || resolution.provider !== "openai" ||
      (request.provider !== undefined && request.provider !== resolution.provider)) throw new Error("PROVIDER_NOT_ALLOWED");
  const { entry } = resolution;
  if (entry.state !== "active" || resolution.id !== DEFAULT_MODEL_ID) throw new Error("MODEL_NOT_ELIGIBLE");
  const { inputTokenCeiling: input, outputTokenCeiling: output, budgetMicroUsd: budget } = request;
  if (![input, output, budget].every(positiveInteger)) throw new Error("INVALID_REVIEW_LIMIT");
  if (!entry.contextWindow || !entry.maxOutputTokens || input + output > entry.contextWindow ||
      output > Math.min(entry.maxOutputTokens, seed.maxTokens ?? entry.maxOutputTokens)) throw new Error("PROFILE_TOKEN_LIMIT");
  if (!entry.pricing) throw new Error("MISSING_PRICING");
  // One USD per million tokens equals one micro-USD per token. Round up once.
  const { inputPerMTok, outputPerMTok } = entry.pricing;
  const estimatedMicroUsd = Math.ceil(input * inputPerMTok + output * outputPerMTok);
  if (!positiveInteger(estimatedMicroUsd) || estimatedMicroUsd > budget) throw new Error("PROFILE_BUDGET_EXCEEDED");

  const profile = structuredClone(seed);
  profile.model = resolution.model;
  if (seed.agent === "fin-nexus") profile.models = {
    analysis: { status: "not_routed", provider: "openai", model: resolution.model, previous: "openai:gpt-4.1 (desligamento 2027-01-14)" },
    operations: { status: "not_routed", provider: "openai", model: resolution.model, previous: "openai:gpt-4.1-mini (desligamento 2027-01-14)" },
    classification: { status: "not_routed", provider: "openai", model: resolution.model, previous: "openai:gpt-4.1-nano (desligado em 2026-10-23)" },
    documents: { status: "disabled", provider: null, model: null, previous: "anthropic:claude-3.5-sonnet (desligado em 2025-10-28); sem substituto validado" },
    largeContext: { status: "disabled", provider: null, model: null, previous: "gemini:gemini-1.5-pro (desligado em 2025-09-29); sem substituto validado" },
    localFallback: { status: "disabled", provider: null, model: null, previous: "open-source: llama3, mistral (sem adapter no runtime)" },
  };
  return {
    mode: "offline_review" as const, policyVersion: MODEL_POLICY_VERSION, profile,
    provider: resolution.provider, modelId: resolution.id, reasoningEffort: resolution.reasoning.value,
    estimatedMicroUsd, inputTokenCeiling: input, outputTokenCeiling: output,
    fallbackEnabled: false as const, automaticEscalation: false as const,
  };
}
