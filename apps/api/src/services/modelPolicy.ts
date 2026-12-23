/**
 * Política isolada de P3-C.2, sem ativação em produção. Estimativa de custo sem lançamento financeiro.
 * Política CANÔNICA de modelos (Etapa 2). Versionada e independente de provider: QUAIS modelos podem ser usados, para
 * quê, com quais parâmetros técnicos e até quando. Separada da política financeira (orçamentos/limites de gasto) e da
 * autorização de execução (runExecutionAuthority). Não chama provider; não lê credencial.
 *
 * Fontes oficiais consultadas em 2026-12-22 (cópias locais do dia):
 * - OpenAI: https://developers.openai.com/api/docs/models/gpt-6-luna , /deprecations , /pricing (Standard, contexto curto)
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/model-deprecations
 * - Google: https://ai.google.dev/gemini-api/docs/changelog , /deprecations
 * Disponibilidade na CONTA não é comprovada por esta política (somente gpt-6-luna tem evidência real: P3.2.x).
 */

import type { ChatCompletionRequest } from "@eiah/core/llm/types";

export const MODEL_POLICY_VERSION = "model-policy.v1";
export const MODEL_POLICY_REVIEWED_AT = "2026-12-22";

export type ModelState = "active" | "deprecated" | "shutdown";
/** Capacidades GERAIS de raciocínio documentadas pelo provider (podem exceder o contrato do core). */
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";
/** Tipo CANÔNICO do core (contrato de requisição atual): reutilizado, não duplicado. */
export type CoreReasoningEffort = NonNullable<ChatCompletionRequest["reasoningEffort"]>;
/** Valores aceitos pelo contrato do core em tempo de execução; a verificação abaixo falha na compilação se divergir. */
export const CORE_REASONING_EFFORTS = ["none", "low", "medium", "high"] as const satisfies readonly CoreReasoningEffort[];
type MissingCoreEffort = Exclude<CoreReasoningEffort, (typeof CORE_REASONING_EFFORTS)[number]>;
const CORE_EFFORTS_EXHAUSTIVE: MissingCoreEffort extends never ? true : false = true;
void CORE_EFFORTS_EXHAUSTIVE;
/**
 * Capacidade prevista pela política de aa167542. A base P3-B ainda não transmite esse parâmetro.
 * Validar o adaptador antes de conectar esta política à execução.
 */
export const ADAPTERS_WITH_REASONING_EFFORT: ReadonlySet<string> = new Set(["openai"]);

export type ModelPolicyEntry = {
  id: string; // provider:modelo
  provider: string;
  model: string;
  state: ModelState;
  /** Data de desligamento anunciada (ISO). Depois dela o uso é recusado. */
  shutdownDate: string | null;
  successor: string | null;
  /** USD por 1M de tokens (Standard, contexto curto). null = não verificado nesta revisão. */
  pricing: { inputPerMTok: number; outputPerMTok: number; cachedInputPerMTok: number | null } | null;
  capabilities: {
    structuredOutputs: boolean;
    /** Chat Completions: function calling só com reasoning_effort "none" (gpt-6-luna). */
    functionCalling: boolean;
    streaming: boolean;
    reasoningEfforts: readonly ReasoningEffort[];
    imageInput: boolean;
  };
  /** Parâmetros técnicos aplicados quando a chamada não define os seus. */
  defaults: { reasoningEffort: ReasoningEffort | null };
  contextWindow: number | null;
  maxOutputTokens: number | null;
  /** Modelos avançados ficam fora do escalonamento automático até autorização própria. */
  automaticEscalationAllowed: boolean;
  source: string;
};

const OPENAI_SOURCE = "https://developers.openai.com/api/docs/deprecations (2026-12-22)";
const legacyOpenAi = (model: string, pricing: ModelPolicyEntry["pricing"]): ModelPolicyEntry => ({
  id: `openai:${model}`, provider: "openai", model, state: "deprecated", shutdownDate: "2027-01-14", successor: "openai:gpt-6-luna", pricing,
  capabilities: { structuredOutputs: true, functionCalling: true, streaming: true, reasoningEfforts: [], imageInput: true },
  defaults: { reasoningEffort: null }, contextWindow: null, maxOutputTokens: null, automaticEscalationAllowed: false, source: OPENAI_SOURCE,
});
const retired = (provider: string, model: string, shutdownDate: string, source: string, successor: string | null = null): ModelPolicyEntry => ({
  id: `${provider}:${model}`, provider, model, state: "shutdown", shutdownDate, successor, pricing: null,
  capabilities: { structuredOutputs: false, functionCalling: false, streaming: false, reasoningEfforts: [], imageInput: false },
  defaults: { reasoningEffort: null }, contextWindow: null, maxOutputTokens: null, automaticEscalationAllowed: false, source,
});
const gpt6 = (model: string, pricing: ModelPolicyEntry["pricing"], automaticEscalationAllowed: boolean): ModelPolicyEntry => ({
  id: `openai:${model}`, provider: "openai", model, state: "active", shutdownDate: null, successor: null, pricing,
  capabilities: { structuredOutputs: true, functionCalling: true, streaming: true, reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"], imageInput: true },
  // reasoning "none": corpo moderno (max_completion_tokens, sem amostragem), function calling em Chat Completions e custo previsível.
  defaults: { reasoningEffort: "none" },
  contextWindow: model === "gpt-6-luna" ? 1_050_000 : null,
  maxOutputTokens: model === "gpt-6-luna" ? 128_000 : null,
  automaticEscalationAllowed,
  source: "https://developers.openai.com/api/docs/models/gpt-6-luna ; /pricing (2026-12-22)",
});

export const MODEL_POLICY: ReadonlyArray<ModelPolicyEntry> = [
  gpt6("gpt-6-luna", { inputPerMTok: 0.1, outputPerMTok: 0.5, cachedInputPerMTok: 0.01 }, false),
  gpt6("gpt-6.2-sol", { inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1 }, false),
  gpt6("gpt-6.3-astra", { inputPerMTok: 8, outputPerMTok: 40, cachedInputPerMTok: 0.4 }, false),
  legacyOpenAi("gpt-4.1", { inputPerMTok: 2, outputPerMTok: 8, cachedInputPerMTok: 0.5 }),
  legacyOpenAi("gpt-4.1-mini", { inputPerMTok: 0.4, outputPerMTok: 1.6, cachedInputPerMTok: 0.1 }),
  legacyOpenAi("gpt-4o", { inputPerMTok: 2.5, outputPerMTok: 10, cachedInputPerMTok: 1.25 }),
  legacyOpenAi("gpt-4o-mini", { inputPerMTok: 0.15, outputPerMTok: 0.6, cachedInputPerMTok: 0.075 }),
  retired("openai", "gpt-4.1-nano", "2026-10-23", OPENAI_SOURCE, "openai:gpt-5.6-luna"),
  retired("anthropic", "claude-3.5-sonnet", "2025-10-28", "https://platform.claude.com/docs/en/about-claude/model-deprecations (2026-12-22)"),
  retired("anthropic", "claude-3-5-haiku-latest", "2026-02-19", "https://platform.claude.com/docs/en/about-claude/model-deprecations (2026-12-22)"),
  retired("gemini", "gemini-1.5-pro", "2025-09-29", "https://ai.google.dev/gemini-api/docs/changelog (2026-12-22)"),
  retired("gemini", "gemini-1.5-flash", "2025-09-29", "https://ai.google.dev/gemini-api/docs/changelog (2026-12-22)"),
];

/** Modelo padrão para todas as finalidades atuais (agentes e serviços auxiliares). */
export const DEFAULT_MODEL_ID = "openai:gpt-6-luna";

const PROVIDER_ALIASES: Record<string, string> = { google: "gemini" };

export function normalizeModelId(model: string, defaultProvider = "openai"): string {
  const trimmed = model.trim();
  if (!trimmed.includes(":")) return `${defaultProvider}:${trimmed}`;
  const [provider, ...rest] = trimmed.split(":");
  return `${PROVIDER_ALIASES[provider] ?? provider}:${rest.join(":")}`;
}

export function findModelPolicyEntry(model: string): ModelPolicyEntry | null {
  const id = normalizeModelId(model);
  return MODEL_POLICY.find((entry) => entry.id === id) ?? null;
}

export type ModelPolicyErrorCode =
  | "MODEL_NOT_IN_POLICY"
  | "MODEL_SHUTDOWN"
  | "MODEL_ESCALATION_NOT_AUTHORIZED"
  | "MODEL_CAPABILITY_UNSUPPORTED"
  | "REASONING_EFFORT_UNSUPPORTED_BY_MODEL"
  | "REASONING_EFFORT_UNSUPPORTED_BY_ADAPTER"
  | "REASONING_EFFORT_UNSUPPORTED_BY_CORE_CONTRACT"
  | "REASONING_EFFORT_DEFAULT_INVALID";

export class ModelPolicyError extends Error {
  constructor(readonly code: ModelPolicyErrorCode, readonly model: string) {
    super(`${code}: ${model}`);
    this.name = "ModelPolicyError";
  }
}

export type ModelResolution = {
  id: string;
  provider: string;
  model: string;
  entry: ModelPolicyEntry;
  reasoning: ReasoningDecision;
  warnings: string[];
};

/**
 * Decisão explícita do reasoning effort:
 * - not_provided: sem valor e sem padrão do modelo => campo ausente (adapter OpenAI mantém o corpo legado);
 * - default_applied: sem valor, padrão do modelo aplicado (gpt-6-luna => "none", configuração econômica do S1);
 * - accepted: valor explícito suportado por modelo, adapter e contrato do core.
 * `null` explícito equivale a não informado e NUNCA é repassado ao provider.
 */
export type ReasoningDecision =
  | { status: "not_provided"; value: undefined }
  | { status: "default_applied"; value: CoreReasoningEffort }
  | { status: "accepted"; value: CoreReasoningEffort };

const isCoreEffort = (value: string): value is CoreReasoningEffort => (CORE_REASONING_EFFORTS as readonly string[]).includes(value);

export function decideReasoningEffort(entry: ModelPolicyEntry, requested: string | null | undefined): ReasoningDecision {
  const adapterSupports = ADAPTERS_WITH_REASONING_EFFORT.has(entry.provider);
  if (requested === undefined || requested === null) {
    const fallback = entry.defaults.reasoningEffort;
    if (fallback === null) return { status: "not_provided", value: undefined };
    if (!entry.capabilities.reasoningEfforts.includes(fallback) || !adapterSupports || !isCoreEffort(fallback)) {
      throw new ModelPolicyError("REASONING_EFFORT_DEFAULT_INVALID", entry.id);
    }
    return { status: "default_applied", value: fallback };
  }
  if (!(entry.capabilities.reasoningEfforts as readonly string[]).includes(requested)) throw new ModelPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_MODEL", entry.id);
  if (!adapterSupports) throw new ModelPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_ADAPTER", entry.id);
  if (!isCoreEffort(requested)) throw new ModelPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_CORE_CONTRACT", entry.id);
  return { status: "accepted", value: requested };
}

/** Provedores sob esta política (os adapters reais). Provedores sintéticos de teste não são governados aqui. */
export const GOVERNED_PROVIDERS = new Set(["openai", "anthropic", "gemini", "deepseek"]);

/**
 * Resolução para EXECUÇÃO. Fail-closed: modelo de provider governado fora da política ou já desligado => erro
 * controlado (sem troca silenciosa de modelo ou provider). Descontinuado ainda ativo => permitido com aviso. Modelos
 * sem escalonamento automático exigem `escalationAuthorized` quando pedidos fora do padrão. `requiredCapabilities`
 * impede remover Structured Outputs obrigatório por troca de modelo.
 */
export function resolveModelForExecution(params: {
  model: string;
  now: Date;
  /** Valor como configurado (pode vir de JSON persistido): validado, nunca convertido silenciosamente. */
  reasoningEffort?: string | null;
  escalationAuthorized?: boolean;
  requiredCapabilities?: { structuredOutputs?: boolean; imageInput?: boolean };
}): ModelResolution | { unmanaged: true; id: string } {
  const id = normalizeModelId(params.model);
  const provider = id.split(":")[0];
  if (!GOVERNED_PROVIDERS.has(provider)) return { unmanaged: true, id };
  const entry = findModelPolicyEntry(id);
  if (!entry) throw new ModelPolicyError("MODEL_NOT_IN_POLICY", id);
  const shutdown = entry.shutdownDate ? Date.parse(`${entry.shutdownDate}T00:00:00Z`) : null;
  if (entry.state === "shutdown" || (shutdown !== null && params.now.getTime() >= shutdown)) throw new ModelPolicyError("MODEL_SHUTDOWN", id);
  if (id !== DEFAULT_MODEL_ID && entry.state === "active" && !entry.automaticEscalationAllowed && !params.escalationAuthorized) {
    throw new ModelPolicyError("MODEL_ESCALATION_NOT_AUTHORIZED", id);
  }
  if (params.requiredCapabilities?.structuredOutputs && !entry.capabilities.structuredOutputs) throw new ModelPolicyError("MODEL_CAPABILITY_UNSUPPORTED", id);
  if (params.requiredCapabilities?.imageInput && !entry.capabilities.imageInput) throw new ModelPolicyError("MODEL_CAPABILITY_UNSUPPORTED", id);
  const reasoning = decideReasoningEffort(entry, params.reasoningEffort);
  const warnings = entry.state === "deprecated" ? [`model_deprecated:shutdown=${entry.shutdownDate}:successor=${entry.successor}`] : [];
  return { id, provider, model: entry.model, entry, reasoning, warnings };
}

/**
 * Custo calculado a partir do uso informado pelo provider. Sem dupla contagem: tokens em cache são SUBCONJUNTO dos
 * tokens de entrada e tokens de raciocínio são SUBCONJUNTO dos de saída (não somados de novo).
 */
export function calculateModelCostUsd(entry: ModelPolicyEntry, usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number | null; reasoningTokens?: number | null }) {
  if (!entry.pricing) return null;
  const cached = Math.min(Math.max(usage.cachedInputTokens ?? 0, 0), usage.inputTokens);
  const cachedPrice = entry.pricing.cachedInputPerMTok ?? entry.pricing.inputPerMTok;
  const cost = ((usage.inputTokens - cached) * entry.pricing.inputPerMTok + cached * cachedPrice + usage.outputTokens * entry.pricing.outputPerMTok) / 1_000_000;
  return Number(cost.toFixed(8));
}

/**
 * Serviços que chamam a Responses API diretamente (fora do registry de providers — dívida registrada): mesma política
 * (fora da política, desligado, capacidade ausente => recusado) e `reasoning.effort` decidido explicitamente.
 */
export function resolveDirectResponsesModel(model: string, now: Date, requiredCapabilities: { structuredOutputs?: boolean; imageInput?: boolean }):
  | { ok: true; model: string; reasoning?: { effort: CoreReasoningEffort } }
  | { ok: false; code: ModelPolicyErrorCode } {
  try {
    const resolution = resolveModelForExecution({ model, now, requiredCapabilities });
    if ("unmanaged" in resolution) return { ok: false, code: "MODEL_NOT_IN_POLICY" };
    return { ok: true, model: resolution.model, ...(resolution.reasoning.value ? { reasoning: { effort: resolution.reasoning.value } } : {}) };
  } catch (error) {
    if (error instanceof ModelPolicyError) return { ok: false, code: error.code };
    throw error;
  }
}

/** Modelo padrão (sem prefixo) para serviços que chamam diretamente a API da OpenAI. */
export const DEFAULT_OPENAI_MODEL = DEFAULT_MODEL_ID.split(":")[1];
