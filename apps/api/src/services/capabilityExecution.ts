import { isLLMProviderError } from "@eiah/core/llm/LLMProviderError";
import { DEFAULT_MODEL_ID, resolveModelForExecution } from "./modelPolicy";
import type { ChatCompletionUsage } from "@eiah/core/llm/types";
import { executeLlmStep, isCriticalExecution, isGuardian, type ExecutionGrant, type LlmExecutorParams, type LlmExecutorResult } from "../orchestrator/llmExecutor";

export const CANONICAL_CAPABILITIES = [
  "chat_response",
  "history_summary",
  "document_classification",
  "property_extraction",
  "hallucination_judgment",
] as const;

export type CanonicalCapability = (typeof CANONICAL_CAPABILITIES)[number];
export type CapabilityVertical = "imob" | "legal" | "core" | "governance";
export type CapabilityExecutionStatus = "ok" | "fallback_used" | "blocked" | "error";
export type CapabilityProvider = "openai" | "anthropic" | "gemini" | "deepseek";

export type CapabilityPolicyContext = {
  tenantId?: string;
  workspaceId?: string;
  trustLevel?: string;
  costTier?: string;
  purpose?: string;
};

export type CapabilityRequest = {
  capability: CanonicalCapability;
  vertical: CapabilityVertical;
  context: Record<string, unknown>;
  policyContext?: CapabilityPolicyContext;
};

export type CapabilityResult = {
  status: CapabilityExecutionStatus;
  estimatedCostUsd?: number;
  output: Record<string, unknown>;
  providerUsed?: string;
  modelUsed?: string;
  modelRequested?: string;
  completionId?: string;
  providerRequestId?: string;
  /** Legacy accounting reference; not necessarily a provider request ID. */
  requestId?: string;
  usage?: ChatCompletionUsage | null;
  normalized: boolean;
  telemetryRef?: string;
  rawResponse?: unknown;
  tookMs?: number;
  routeAttempted: CapabilityExecutionRoute[];
};

export type CapabilityExecutionParams = {
  request: CapabilityRequest;
  profile: LlmExecutorParams["profile"];
  userPrompt: string;
  metadata?: Record<string, unknown>;
};

export type CapabilityExecutionRoute = {
  provider: CapabilityProvider;
  model: string;
  reason: "profile_override" | "capability_default" | "capability_fallback";
};

export type CapabilityExecutionPlan = {
  capability: CanonicalCapability;
  routes: CapabilityExecutionRoute[];
  routingPolicy: {
    fallbackEnabled: boolean;
    defaultProvider: CapabilityProvider;
    fallbackProvider?: CapabilityProvider;
  };
};

/** An explicit grant from the caller, never derived from user-controlled request fields. */
export type CapabilityGrant = ExecutionGrant & { fallbackModelId?: string };

const MODEL_ENV: Record<CanonicalCapability, string> = {
  chat_response: "CAPABILITY_CHAT_RESPONSE_MODEL",
  history_summary: "CAPABILITY_HISTORY_SUMMARY_MODEL",
  document_classification: "CAPABILITY_DOCUMENT_CLASSIFICATION_MODEL",
  property_extraction: "CAPABILITY_PROPERTY_EXTRACTION_MODEL",
  hallucination_judgment: "JUDGE_MODEL",
};

function stripProviderPrefix(model: string) {
  return model.includes(":") ? model.split(":").slice(1).join(":") : model;
}

function buildCapabilityMetadata(
  params: CapabilityExecutionParams,
  route: CapabilityExecutionRoute,
  plan: CapabilityExecutionPlan,
  attempt: number
): Record<string, unknown> {
  const { request, metadata } = params;
  return {
    ...(metadata ?? {}),
    provider: route.provider,
    capability: request.capability,
    capabilityVertical: request.vertical,
    capabilityContext: request.context,
    capabilityPolicyContext: request.policyContext ?? null,
    capabilityRoutingPolicy: plan.routingPolicy,
    capabilityRouteReason: route.reason,
    capabilityRouteIndex: attempt,
  };
}

function isDeterministicResult(result: LlmExecutorResult) {
  return typeof result.rawResponse === "object" && result.rawResponse !== null
    && "mode" in result.rawResponse && result.rawResponse.mode === "deterministic_only";
}

// Integration failure before metering: never return success after silently dropping usage.
// Resolving ID-less metering requires a separate financial contract; do not invent a key here.
class CapabilityUsageIdentityUnavailableError extends Error {
  readonly retryable = false;
  readonly generationCompleted = true;
  constructor() { super("capability_usage_identity_unavailable"); this.name = "CapabilityUsageIdentityUnavailableError"; }
}

function normalizeCapabilityResult(
  route: CapabilityExecutionRoute,
  attemptedRoutes: CapabilityExecutionRoute[],
  llmResult: LlmExecutorResult,
  fallbackUsed: boolean
): CapabilityResult {
  const providerUsed =
    typeof llmResult.rawResponse === "object" &&
    llmResult.rawResponse !== null &&
    "provider" in llmResult.rawResponse &&
    typeof (llmResult.rawResponse as { provider?: unknown }).provider === "string"
      ? ((llmResult.rawResponse as { provider: string }).provider as string)
      : route.provider;

  const modelUsed =
    typeof llmResult.rawResponse === "object" &&
    llmResult.rawResponse !== null &&
    "model" in llmResult.rawResponse &&
    typeof (llmResult.rawResponse as { model?: unknown }).model === "string"
      ? ((llmResult.rawResponse as { model: string }).model as string)
      : llmResult.modelUsed;

  return {
    estimatedCostUsd: llmResult.estimatedCostUsd,
    status: fallbackUsed ? "fallback_used" : "ok",
    output: {
      text: llmResult.outputText,
    },
    providerUsed: isDeterministicResult(llmResult) ? undefined : providerUsed,
    modelUsed: isDeterministicResult(llmResult) ? undefined : modelUsed,
    modelRequested: stripProviderPrefix(route.model),
    completionId: llmResult.completionId,
    providerRequestId: llmResult.providerRequestId,
    requestId: llmResult.requestId,
    usage: llmResult.usage ?? null,
    normalized: true,
    telemetryRef: llmResult.traceId,
    rawResponse: llmResult.rawResponse,
    tookMs: llmResult.tookMs,
    routeAttempted: attemptedRoutes,
  };
}

async function recordCapabilityUsage(
  params: CapabilityExecutionParams,
  route: CapabilityExecutionRoute,
  llmResult: LlmExecutorResult
) {
  const runId =
    params.request.context && typeof params.request.context.runId === "string"
      ? params.request.context.runId
      : null;
  const tenantId = params.request.policyContext?.tenantId ?? null;
  const workspaceId = params.request.policyContext?.workspaceId ?? null;
  const requestId = llmResult.requestId?.trim();
  if (!runId || !tenantId || !workspaceId || !requestId) {
    return;
  }

  const usage = llmResult.usage ?? null;
  const totalTokens =
    usage?.totalTokens ??
    (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0);

  const { recordRunUsageBreakdown } = await import("./billing");
  await recordRunUsageBreakdown({
    tenantId,
    workspaceId,
    runId,
    agent:
      typeof params.metadata?.agentId === "string" && params.metadata.agentId.trim().length > 0
        ? params.metadata.agentId.trim()
        : params.request.capability,
    agentVersion:
      typeof params.metadata?.agentVersion === "string" && params.metadata.agentVersion.trim().length > 0
        ? params.metadata.agentVersion.trim()
        : null,
    provider: llmResult.provider ?? route.provider,
    model: llmResult.model ?? stripProviderPrefix(route.model),
    pricingVersion: "provider-usage.v1",
    requestId,
    traceId: llmResult.traceId ?? null,
    meterType: "llm_completion",
    requestClass: params.request.capability,
    promptTokens: usage?.promptTokens ?? 0,
    completionTokens: usage?.completionTokens ?? 0,
    cachedTokens: usage?.cachedTokens ?? 0,
    totalTokens,
    amountCents: 0,
    currency: "BRL",
    estimated: true,
  });
}

export function buildCapabilityExecutionPlan(
  params: CapabilityExecutionParams, grant: CapabilityGrant = {}
): CapabilityExecutionPlan {
  const { profile, request, metadata } = params;
  const explicit = profile.model?.trim();
  const selected = explicit || process.env[MODEL_ENV[request.capability]]?.trim() || DEFAULT_MODEL_ID;
  const local = profile.knowledgePolicy?.llmUsageMode === "none";
  const now = new Date();
  const guardian = isGuardian(profile, metadata);
  const primary = local ? undefined : resolveModelForExecution({
    model: selected, now, reasoningEffort: profile.reasoningEffort,
    escalationAuthorized: !guardian && grant.authorizedModelId === selected && selected.includes(":"),
  });
  // Only OpenAI has eligible entries in the current catalog. Do not infer another provider.
  if (primary && ("unmanaged" in primary || primary.provider !== "openai" ||
      (metadata?.provider !== undefined && metadata.provider !== primary.provider))) {
    throw new Error("PROVIDER_NOT_ALLOWED");
  }
  const routes: CapabilityExecutionRoute[] = [{
    provider: "openai", model: primary?.id ?? (selected.includes(":") ? selected : "openai:" + selected),
    reason: explicit ? "profile_override" : "capability_default",
  }];
  // A capped request cannot reuse its allowance on another attempt. A profile's
  // fallback policy requires a separate review/snapshot, never a second LLM.
  if (primary && grant.fallbackModelId && !guardian && !grant.budget &&
      !profile.knowledgePolicy?.fallbackPolicy && !isCriticalExecution(metadata)) {
    const next = resolveModelForExecution({
      model: grant.fallbackModelId, now, reasoningEffort: profile.reasoningEffort,
    });
    if ("unmanaged" in next || next.provider !== primary.provider || next.id !== grant.fallbackModelId ||
        next.id === primary.id || next.entry.state !== "active" || !primary.entry.pricing || !next.entry.pricing ||
        next.entry.pricing.inputPerMTok > primary.entry.pricing.inputPerMTok ||
        next.entry.pricing.outputPerMTok > primary.entry.pricing.outputPerMTok) {
      throw new Error("FALLBACK_NOT_ALLOWED");
    }
    routes.push({ provider: "openai", model: next.id, reason: "capability_fallback" });
  }
  return {
    capability: request.capability, routes,
    routingPolicy: { fallbackEnabled: routes.length > 1, defaultProvider: routes[0].provider,
      fallbackProvider: routes[1]?.provider },
  };
}

export async function executeCapability(
  params: CapabilityExecutionParams, grant: CapabilityGrant = {}
): Promise<CapabilityResult> {
  const plan = buildCapabilityExecutionPlan(params, grant);
  const attemptedRoutes: CapabilityExecutionRoute[] = [];
  for (const [index, route] of plan.routes.entries()) {
    attemptedRoutes.push(route);
    let result: LlmExecutorResult;
    try {
      result = await executeLlmStep({
        profile: { ...params.profile, model: route.model },
        userPrompt: params.userPrompt,
        metadata: buildCapabilityMetadata(params, route, plan, index),
        ...(plan.routingPolicy.fallbackEnabled ? { retries: 1 } : {}),
      }, grant);
    } catch (error) {
      if (!plan.routes[index + 1] || !isLLMProviderError(error) || error.diagnostic.category !== "transient") throw error;
      continue;
    }
    // Never repeat a completed generation after an accounting failure.
    if (!isDeterministicResult(result) && typeof params.request.context.runId === "string" && params.request.context.runId.trim()
      && params.request.policyContext?.tenantId && params.request.policyContext.workspaceId
      && !result.requestId?.trim()) throw new CapabilityUsageIdentityUnavailableError();
    await recordCapabilityUsage(params, route, result);
    return normalizeCapabilityResult(route, attemptedRoutes, result, index > 0);
  }
  throw new Error("capability_execution.failed_without_result");
}
