import { runCompletion } from "@eiah/core/llm/completionEngine";
import { resolveModelForExecution } from "../services/modelPolicy";
import { createLogger } from "@eiah/core/logging/logger";
import { llmFailureDiagnostic, llmDiagnosticIdentifier, type LLMInternalStage } from "@eiah/core/llm/LLMProviderError";
import { llmRegistry } from "@eiah/core/llm/LLMRegistry";
import type { ChatMessage, ChatCompletionUsage, StructuredResponseFormat } from "@eiah/core/llm/types";
import { resolveProvider } from "@eiah/core/llm/LLMRouter";
import { OpenAIProvider, AnthropicProvider, GeminiProvider, DeepSeekProvider } from "@eiah/providers";
import { fullMask, maskText } from "../services/masker";

export type LlmExecutorParams = {
  transportPolicy?: "imob_guided_single_attempt";
  profile: {
    model: string;
    maxTokens?: number;
    /** Opcional, definido pelo servidor (nunca pela entrada do usuário). Ausente = comportamento legado do adapter. */
    reasoningEffort?: "none" | "low" | "medium" | "high";
    systemPrompt: string;
    knowledgePolicy?: {
      llmUsageMode?:
        | "none"
        | "format_only"
        | "grounded_reasoning"
        | "open_reasoning_restricted"
        | "disallowed_for_critical_execution";
      provenancePolicy?: "required" | "recommended" | "none";
      maskingPolicy?: "required" | "conditional" | "none";
    };
  };
  userPrompt: string;
  metadata?: Record<string, unknown>;
  /** Total de envios ao provider (1 = tentativa única). Ausente = política padrão do runtime central. */
  retries?: number;
  /** Saída estruturada opcional (P3.2.2). Obrigatória => provider/modelo sem a capacidade é recusado ANTES do envio. */
  responseFormat?: StructuredResponseFormat;
};

/** Provider/modelo incompatível com a saída estruturada exigida: nenhuma chamada foi feita (sem downgrade). */
export class StructuredOutputUnsupportedError extends Error {
  readonly code = "structured_output_unsupported";
  constructor(readonly provider: string) {
    super("structured output required but not supported by provider/model");
  }
}

export type LlmExecutorResult = {
  outputText: string;
  rawResponse: unknown;
  traceId?: string;
  tookMs?: number;
  provider?: string;
  model?: string;
  requestId?: string;
  completionId?: string;
  providerRequestId?: string;
  modelUsed?: string;
  usage?: ChatCompletionUsage | null;
  /** Motivo de encerramento informado pelo provider ("" quando ausente). */
  finishReason?: string;
  /** Recusa explícita do provider (só com saída estruturada; o texto não é propagado). */
  refusal?: boolean;
};

let providersRegistered = false;

const PII_RULES = [
  { regex: /\b\d{3}\.\d{3}\.\d{3}\-\d{2}\b/g, label: "CPF" },
  { regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z]{2,}\b/gi, label: "EMAIL" },
  { regex: /\b\d{2}\s?\d{4,5}\-?\d{4}\b/g, label: "PHONE" },
  { regex: /token|secret|password|key/gi, label: "SECRET" },
] as const;

function shouldMask(policy: LlmExecutorParams["profile"]["knowledgePolicy"], metadata?: Record<string, unknown>) {
  if (!policy || policy.maskingPolicy === "none") return false;
  if (policy.maskingPolicy === "required") return true;
  if (!metadata) return false;
  return (
    isCriticalExecution(metadata) ||
    metadata.containsSensitiveData === true ||
    metadata.maskSensitiveBeforeLlm === true
  );
}

/**
 * Implementação canônica do mascaramento do prompt do usuário antes do envio. Exportada sem cópia para que estimativas de pior
 * caso meçam o texto efetivamente enviado (P3.2.1).
 */
export function sanitizeTextForLlm(text: string) {
  let next = text;
  const flags = new Set<string>();
  for (const { regex, label } of PII_RULES) {
    regex.lastIndex = 0;
    if (regex.test(next)) {
      regex.lastIndex = 0;
      next = maskText(next, regex);
      flags.add(label);
    }
  }
  return { text: next, flags: Array.from(flags) };
}

function sanitizeMetadataForLlm(value: unknown, keyPath = ""): { value: unknown; flags: string[] } {
  const keyLower = keyPath.toLowerCase();
  if (typeof value === "string") {
    if (
      keyLower.includes("token") ||
      keyLower.includes("secret") ||
      keyLower.includes("password") ||
      keyLower.endsWith("key")
    ) {
      return { value: fullMask(value), flags: ["SECRET_KEY"] };
    }
    const sanitized = sanitizeTextForLlm(value);
    return { value: sanitized.text, flags: sanitized.flags };
  }

  if (Array.isArray(value)) {
    const flags = new Set<string>();
    const sanitizedItems = value.map((item, index) => {
      const sanitized = sanitizeMetadataForLlm(item, `${keyPath}[${index}]`);
      sanitized.flags.forEach((flag) => flags.add(flag));
      return sanitized.value;
    });
    return { value: sanitizedItems, flags: Array.from(flags) };
  }

  if (value && typeof value === "object") {
    const flags = new Set<string>();
    const sanitizedObject: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const sanitized = sanitizeMetadataForLlm(entry, keyPath ? `${keyPath}.${key}` : key);
      sanitized.flags.forEach((flag) => flags.add(flag));
      sanitizedObject[key] = sanitized.value;
    }
    return { value: sanitizedObject, flags: Array.from(flags) };
  }

  return { value, flags: [] };
}

function isGroundedMetadata(metadata?: Record<string, unknown>) {
  if (!metadata) return false;
  const groundingKeys = [
    "groundedFacts",
    "groundedContext",
    "deterministicResponse",
    "knowledgeSources",
    "resolvedSources",
    "provenance",
  ] as const;

  return groundingKeys.some((key) => {
    const value = metadata[key];
    if (typeof value === "string") return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return Boolean(value && typeof value === "object");
  });
}

function isCriticalExecution(metadata?: Record<string, unknown>) {
  if (!metadata) return false;
  if (metadata.txIdRequired === true) return true;
  if (metadata.approvalRequired === true) return true;
  if (metadata.criticalExecution === true) return true;
  return metadata.tier === "HIGH";
}

function getDeterministicResponse(metadata?: Record<string, unknown>) {
  if (!metadata) return null;
  const value = metadata.deterministicResponse;
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function assertKnowledgePolicy(params: LlmExecutorParams) {
  const policy = params.profile.knowledgePolicy;
  if (!policy) return;

  const grounded = isGroundedMetadata(params.metadata);
  const critical = isCriticalExecution(params.metadata);
  const deterministicResponse = getDeterministicResponse(params.metadata);

  if (policy.llmUsageMode === "none") {
    if (deterministicResponse) return;
    throw new Error("knowledge_policy.blocked: deterministic-only agent requires deterministicResponse");
  }

  if (policy.llmUsageMode === "disallowed_for_critical_execution" && critical) {
    throw new Error("knowledge_policy.blocked: external LLM disallowed for critical execution");
  }

  if (
    critical &&
    (policy.llmUsageMode === "grounded_reasoning" || policy.llmUsageMode === "format_only") &&
    policy.provenancePolicy === "required" &&
    !grounded
  ) {
    throw new Error("knowledge_policy.blocked: grounded provenance required before LLM");
  }
}

function ensureProvidersRegistered() {
  if (providersRegistered) return;

  if (process.env.OPENAI_API_KEY) {
    llmRegistry.register(new OpenAIProvider(process.env.OPENAI_API_KEY));
  }
  if (process.env.ANTHROPIC_API_KEY) {
    llmRegistry.register(new AnthropicProvider(process.env.ANTHROPIC_API_KEY));
  }
  if (process.env.GEMINI_API_KEY) {
    llmRegistry.register(new GeminiProvider(process.env.GEMINI_API_KEY));
  }
  if (process.env.DEEPSEEK_API_KEY) {
    llmRegistry.register(new DeepSeekProvider(process.env.DEEPSEEK_API_KEY));
  }

  providersRegistered = true;

  if (!llmRegistry.has("openai") && !llmRegistry.has("anthropic") && !llmRegistry.has("gemini") && !llmRegistry.has("deepseek")) {
    throw new Error("No LLM providers configured. Set at least one API key (OPENAI/ANTHROPIC/GEMINI/DEEPSEEK).");
  }
}

/** Small wrapper to execute an agent prompt using the provider registry. */
export async function executeLlmStep({
  profile,
  userPrompt,
  metadata,
  transportPolicy,
  retries,
  responseFormat,
}: LlmExecutorParams): Promise<LlmExecutorResult> {
  const traceId = llmDiagnosticIdentifier(metadata?.traceId);
  const diagnosticLogger = metadata?.source === "imob-property-capture-intake"
    ? createLogger({ component: "llm-executor", traceId }) : undefined;
  const executionStartedAt = Date.now();
  let stage: LLMInternalStage = "policy_check";
  diagnosticLogger?.info({ stage, modelRequested: llmDiagnosticIdentifier(profile.model) }, "llm.executor.enter");
  try {
    assertKnowledgePolicy({ profile, userPrompt, metadata });

    const deterministicResponse = getDeterministicResponse(metadata);
    if (profile.knowledgePolicy?.llmUsageMode === "none" && deterministicResponse) {
      return {
        outputText: deterministicResponse,
        rawResponse: {
          mode: "deterministic_only",
          source: "metadata.deterministicResponse",
        },
        tookMs: 0,
        provider: profile.model.includes(":") ? profile.model.split(":")[0] : undefined,
        model: profile.model.includes(":") ? profile.model.split(":").slice(1).join(":") : profile.model,
        requestId: undefined,
        usage: null,
      };
    }

    stage = "provider_registration";
    diagnosticLogger?.info({ stage }, "llm.executor.stage");
    ensureProvidersRegistered();
    if (responseFormat?.required) {
      // Verificação por finalidade/modelo ANTES do envio: capacidade declarada pelo adapter e exclusões de modelo.
      // Mesma resolução do runCompletion (prefixo do modelo ou metadata.provider), sem enviar nada.
      const provider = resolveProvider({ model: profile.model, messages: [], metadata });
      const caps = provider.capabilities;
      const bareModel = profile.model.includes(":") ? profile.model.split(":").slice(1).join(":") : profile.model;
      const excluded = (caps?.structuredOutputsUnsupportedModelPrefixes ?? []).some((prefix) => bareModel.startsWith(prefix));
      if (!caps?.structuredOutputs.includes("json_schema_strict") || excluded) throw new StructuredOutputUnsupportedError(provider.name);
    }
    // Etapa 2: política canônica de modelos ANTES do envio (sem troca silenciosa de modelo/provider). Modelo governado
    // fora da política, desligado ou de escalonamento não autorizado => erro controlado; padrão técnico do modelo
    // (ex.: reasoning "none" no gpt-6-luna => corpo moderno sem amostragem) aplicado quando a chamada não define o seu.
    const metadataProvider = typeof metadata?.provider === "string" && metadata.provider.trim() ? metadata.provider.trim() : undefined;
    const policy = resolveModelForExecution({
      model: profile.model.includes(":") || !metadataProvider ? profile.model : `${metadataProvider}:${profile.model}`,
      now: new Date(),
      reasoningEffort: profile.reasoningEffort,
      escalationAuthorized: metadata?.modelEscalationAuthorized === true,
      requiredCapabilities: { structuredOutputs: Boolean(responseFormat?.required) },
    });
    // Provider governado: decisão explícita da política (null/ausente => padrão do modelo ou campo ausente).
    // Provider não governado (sintético de teste): repassa só valor definido e não nulo, como antes.
    const effectiveReasoningEffort = "unmanaged" in policy
      ? (profile.reasoningEffort ?? undefined)
      : policy.reasoning.value;
    if (!("unmanaged" in policy) && policy.warnings.length > 0) diagnosticLogger?.warn({ stage, warnings: policy.warnings }, "llm.model_policy.warning");
    stage = "prompt_preparation";

    const maskingEnabled = shouldMask(profile.knowledgePolicy, metadata);
    const sanitizedPrompt = maskingEnabled ? sanitizeTextForLlm(userPrompt) : { text: userPrompt, flags: [] };
    const sanitizedMetadataResult = maskingEnabled
      ? sanitizeMetadataForLlm(metadata ?? {})
      : { value: metadata, flags: [] as string[] };
    const sanitizedMetadata = (() => {
      const base =
        sanitizedMetadataResult.value && typeof sanitizedMetadataResult.value === "object"
          ? { ...(sanitizedMetadataResult.value as Record<string, unknown>) }
          : {};
      if (maskingEnabled) {
        base.llmMasking = {
          applied: true,
          policy: profile.knowledgePolicy?.maskingPolicy ?? "none",
          flags: Array.from(new Set([...sanitizedPrompt.flags, ...sanitizedMetadataResult.flags])),
        };
      }
      return base;
    })();

    // Mask content as before, but do not rewrite the middleware's diagnostic correlation.
    if (traceId) sanitizedMetadata.traceId = traceId;
    const startedAt = Date.now();
    const messages: ChatMessage[] = [
      { role: "system", content: profile.systemPrompt },
      { role: "user", content: sanitizedPrompt.text },
    ];

    stage = "provider_execution";
    const response = await runCompletion({
      model: profile.model,
      transportPolicy,
      ...(retries !== undefined ? { retries } : {}),
      messages,
      maxTokens: profile.maxTokens,
      ...(effectiveReasoningEffort !== undefined ? { reasoningEffort: effectiveReasoningEffort } : {}),
      ...(responseFormat !== undefined ? { responseFormat } : {}),
      temperature: undefined,
      metadata: sanitizedMetadata,
    });

    return {
      outputText: response.output,
      rawResponse: response.raw,
      traceId: typeof sanitizedMetadata.traceId === "string" && sanitizedMetadata.traceId.trim() ? sanitizedMetadata.traceId : undefined,
      tookMs: Date.now() - startedAt,
      provider: response.provider,
      model: response.model,
      requestId: response.requestId,
      completionId: response.completionId,
      providerRequestId: response.providerRequestId,
      modelUsed: response.modelUsed,
      usage: response.usage ?? null,
      finishReason: response.finishReason,
      ...(response.refusal !== undefined ? { refusal: response.refusal } : {}),
    };
  } catch (error) {
    // Completion owns the final provider-execution event; log only failures it cannot see.
    if (stage !== "provider_execution") diagnosticLogger?.info({ stage, failure: llmFailureDiagnostic(error, stage),
      durationMs: Date.now() - executionStartedAt }, "llm.executor.failure");
    throw error;
  }
}
