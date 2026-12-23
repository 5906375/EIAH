export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: ChatRole;
  content: string;
  name?: string;
  tool_call_id?: string;
}

export interface ChatCompletionRequest {
  /** Internal admission policy. Never forwarded from untrusted HTTP metadata. */
  transportPolicy?: "imob_guided_single_attempt";
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  metadata?: Record<string, any>;
  // Total de tentativas de ENVIO (não "retries além da primeira") repassadas
  // a packages/core/src/utils/retry.ts — preserva o default global
  // (LLM_RETRIES) quando ausente. Ver
  // docs/architecture/radar-social-construction-plan-v1.md, Atualização
  // 1.31/1.32: `retries: 1` significa exatamente um envio, nunca `0`
  // (`0` nunca chamaria a função protegida nem uma vez).
  retries?: number;
  /**
   * Esforço de raciocínio, neutro de fornecedor e opcional. Ausente = comportamento legado do adapter (inalterado).
   * Definido pela configuração do servidor (nunca por entrada do usuário). Adapters sem suporte ignoram o campo.
   * No adapter OpenAI, quando presente, o limite de saída passa a `max_completion_tokens` (inclui tokens de raciocínio)
   * e os campos de amostragem (`temperature`, `top_p`) são omitidos, conforme a documentação oficial do provedor.
   */
  reasoningEffort?: "none" | "low" | "medium" | "high";
  /**
   * Saída estruturada opcional e neutra de fornecedor (P3.2.2). Ausente = comportamento legado (texto livre).
   * Com `required: true`, um provider sem a capacidade correspondente é recusado ANTES do envio (sem downgrade).
   */
  responseFormat?: StructuredResponseFormat;
}

/** Capacidades de saída estruturada (não equivalentes entre si; nenhuma é inferida da outra). */
export type StructuredOutputCapability = "json_schema_strict" | "json_mode" | "tool_calling" | "text";

export interface StructuredResponseFormat {
  kind: "json_schema";
  /** Nome do schema (provider: [a-zA-Z0-9_-], até 64). */
  name: string;
  /** Versão do contrato projetado (ex.: front_door_discovery.v1). */
  version: string;
  /** JSON Schema no subconjunto estrito. */
  schema: Record<string, unknown>;
  strict: true;
  /** true = obrigatório: sem a capacidade json_schema_strict o envio é bloqueado. */
  required: boolean;
  /** Única política admitida: falhar antes do envio (sem downgrade silencioso nem troca de provider). */
  onUnsupported: "fail_before_send";
  /** Finalidade (ex.: front_door_discovery). */
  purpose: string;
}

export interface ProviderCapabilities {
  structuredOutputs: readonly StructuredOutputCapability[];
  /** Prefixos de modelo sem suporte às capacidades estruturadas declaradas (ex.: modelos fine-tuned "ft:"). */
  structuredOutputsUnsupportedModelPrefixes?: readonly string[];
}

export interface ChatCompletionUsage {
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  /** Tokens de raciocínio informados pelo provider (ausente = não informado). */
  reasoningTokens?: number;
  totalTokens?: number;
}

export interface ChatCompletionResponse {
  /** Legacy completion identity; empty when the provider did not supply one. */
  id: string;
  output: string;
  raw: any;
  finishReason: string;
  provider: string;
  /** Requested model; does not prove generation by this model. */
  model: string;
  completionId?: string;
  providerRequestId?: string;
  modelUsed?: string;
  /** Existing accounting reference (completion ID preferred). Not a provider request ID. */
  requestId?: string;
  usage?: ChatCompletionUsage | null;
  /** Recusa explícita do provider (só o fato; o texto da recusa não é propagado). */
  refusal?: boolean;
}
