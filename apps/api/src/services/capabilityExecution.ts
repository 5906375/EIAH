import type { ChatCompletionUsage } from "@eiah/core/llm/types";
import { executeLlmStep, type LlmExecutorParams, type LlmExecutorResult } from "../orchestrator/llmExecutor";
import { DEFAULT_OPENAI_MODEL, findModelPolicyEntry, normalizeModelId } from "./modelPolicy";
import { recordRunUsageBreakdown } from "./billing";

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

type CapabilityRoutingPolicyDefinition = {
  defaultProvider: CapabilityProvider;
  defaultModelEnv?: string;
  defaultModelFallback: string;
  fallbackProvider?: CapabilityProvider;
  fallbackModelEnv?: string;
  /** Sem modelo de fallback padrão: os anteriores (gemini-1.5-flash, claude-3-5-haiku-latest) foram desligados. */
  fallbackModelFallback?: string;
};

/** Fallback só por opção explícita; troca de provider exige segunda permissão explícita (transferência de dados). */
export const CAPABILITY_FALLBACK_ENABLED_ENV = "CAPABILITY_FALLBACK_ENABLED";
export const CAPABILITY_CROSS_PROVIDER_FALLBACK_ENV = "CAPABILITY_CROSS_PROVIDER_FALLBACK_ALLOWED";

export type FallbackGovernance = { enabled: boolean; reason: "disabled_by_default" | "model_not_configured" | "cross_provider_not_authorized" | "fallback_model_not_active" | "authorized" };

export function governCapabilityFallback(params: { primaryProvider: string; fallbackProvider?: string; fallbackModel?: string | null; env?: NodeJS.ProcessEnv; now?: Date }): FallbackGovernance {
  const env = params.env ?? process.env;
  if (env[CAPABILITY_FALLBACK_ENABLED_ENV]?.trim().toLowerCase() !== "true") return { enabled: false, reason: "disabled_by_default" };
  if (!params.fallbackProvider || !params.fallbackModel) return { enabled: false, reason: "model_not_configured" };
  if (params.fallbackProvider !== params.primaryProvider && env[CAPABILITY_CROSS_PROVIDER_FALLBACK_ENV]?.trim().toLowerCase() !== "true") {
    return { enabled: false, reason: "cross_provider_not_authorized" };
  }
  const entry = findModelPolicyEntry(normalizeModelId(params.fallbackModel, params.fallbackProvider));
  const now = (params.now ?? new Date()).getTime();
  const shutdown = entry?.shutdownDate ? Date.parse(`${entry.shutdownDate}T00:00:00Z`) : null;
  if (!entry || entry.state === "shutdown" || (shutdown !== null && now >= shutdown)) return { enabled: false, reason: "fallback_model_not_active" };
  return { enabled: true, reason: "authorized" };
}

const CAPABILITY_POLICY: Record<CanonicalCapability, CapabilityRoutingPolicyDefinition> = {
  chat_response: {
    defaultProvider: "openai",
    defaultModelEnv: "CAPABILITY_CHAT_RESPONSE_MODEL",
    defaultModelFallback: DEFAULT_OPENAI_MODEL,
    fallbackProvider: "gemini",
    fallbackModelEnv: "CAPABILITY_CHAT_RESPONSE_FALLBACK_MODEL",
  },
  history_summary: {
    defaultProvider: "openai",
    defaultModelEnv: "CAPABILITY_HISTORY_SUMMARY_MODEL",
    defaultModelFallback: DEFAULT_OPENAI_MODEL,
    fallbackProvider: "gemini",
    fallbackModelEnv: "CAPABILITY_HISTORY_SUMMARY_FALLBACK_MODEL",
  },
  document_classification: {
    defaultProvider: "openai",
    defaultModelEnv: "CAPABILITY_DOCUMENT_CLASSIFICATION_MODEL",
    defaultModelFallback: DEFAULT_OPENAI_MODEL,
    fallbackProvider: "gemini",
    fallbackModelEnv: "CAPABILITY_DOCUMENT_CLASSIFICATION_FALLBACK_MODEL",
  },
  property_extraction: {
    defaultProvider: "openai",
    defaultModelEnv: "CAPABILITY_PROPERTY_EXTRACTION_MODEL",
    defaultModelFallback: DEFAULT_OPENAI_MODEL,
    fallbackProvider: "gemini",
    fallbackModelEnv: "CAPABILITY_PROPERTY_EXTRACTION_FALLBACK_MODEL",
  },
  hallucination_judgment: {
    defaultProvider: "openai",
    defaultModelEnv: "JUDGE_MODEL",
    defaultModelFallback: DEFAULT_OPENAI_MODEL,
    fallbackProvider: "anthropic",
    fallbackModelEnv: "CAPABILITY_HALLUCINATION_JUDGMENT_FALLBACK_MODEL",
  },
};

function withProviderPrefix(provider: CapabilityProvider, model: string) {
  return model.includes(":") ? model : `${provider}:${model}`;
}

function stripProviderPrefix(model: string) {
  return model.includes(":") ? model.split(":").slice(1).join(":") : model;
}

function resolveProviderFromModel(model: string, fallback: CapabilityProvider): CapabilityProvider {
  if (!model.includes(":")) return fallback;
  const provider = model.split(":")[0];
  if (provider === "openai" || provider === "anthropic" || provider === "gemini" || provider === "deepseek") {
    return provider;
  }
  return fallback;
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
    (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0) + (usage?.cachedTokens ?? 0);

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

export function buildCapabilityExecutionPlan(params: CapabilityExecutionParams): CapabilityExecutionPlan {
  const policy = CAPABILITY_POLICY[params.request.capability];
  const explicitModel = params.profile.model?.trim();

  if (explicitModel) {
    const explicitProvider = resolveProviderFromModel(explicitModel, policy.defaultProvider);
    return {
      capability: params.request.capability,
      routes: [
        {
          provider: explicitProvider,
          model: withProviderPrefix(explicitProvider, explicitModel),
          reason: "profile_override",
        },
      ],
      routingPolicy: {
        fallbackEnabled: false,
        defaultProvider: explicitProvider,
      },
    };
  }

  const defaultModel = process.env[policy.defaultModelEnv ?? ""]?.trim() || policy.defaultModelFallback;
  const routes: CapabilityExecutionRoute[] = [
    {
      provider: policy.defaultProvider,
      model: withProviderPrefix(policy.defaultProvider, defaultModel),
      reason: "capability_default",
    },
  ];

  const fallbackModel = process.env[policy.fallbackModelEnv ?? ""]?.trim() || policy.fallbackModelFallback || null;
  const fallbackGovernance = governCapabilityFallback({ primaryProvider: policy.defaultProvider, fallbackProvider: policy.fallbackProvider, fallbackModel });
  if (policy.fallbackProvider && fallbackModel && fallbackGovernance.enabled) {
    routes.push({
      provider: policy.fallbackProvider,
      model: withProviderPrefix(policy.fallbackProvider, fallbackModel),
      reason: "capability_fallback",
    });
  }

  return {
    capability: params.request.capability,
    routes,
    routingPolicy: {
      fallbackEnabled: routes.length > 1,
      defaultProvider: policy.defaultProvider,
      fallbackProvider: policy.fallbackProvider,
    },
  };
}

export async function executeCapability(params: CapabilityExecutionParams): Promise<CapabilityResult> {
  const plan = buildCapabilityExecutionPlan(params);
  const attemptedRoutes: CapabilityExecutionRoute[] = [];
  let lastError: unknown = null;

  for (const [index, route] of plan.routes.entries()) {
    attemptedRoutes.push(route);
    try {
      const result = await executeLlmStep({
        profile: {
          ...params.profile,
          model: route.model,
        },
        userPrompt: params.userPrompt,
        metadata: buildCapabilityMetadata(params, route, plan, index),
      });

      if (!isDeterministicResult(result) && typeof params.request.context.runId === "string" && params.request.context.runId.trim()
        && params.request.policyContext?.tenantId && params.request.policyContext.workspaceId
        && !result.requestId?.trim()) throw new CapabilityUsageIdentityUnavailableError();

      await recordCapabilityUsage(params, route, result);

      return normalizeCapabilityResult(route, attemptedRoutes, result, index > 0);
    } catch (error) {
      // Repeating generation cannot repair the missing accounting identity.
      if (error instanceof CapabilityUsageIdentityUnavailableError) throw error;
      lastError = error;
      if (index === plan.routes.length - 1) {
        throw error;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("capability_execution.failed_without_result");
}
