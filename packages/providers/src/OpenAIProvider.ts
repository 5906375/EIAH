import fetch from "node-fetch";
import { LLMProvider } from "@eiah/core/llm/LLMProvider";
import type { ChatCompletionRequest, ChatCompletionResponse } from "@eiah/core/llm/types";
import { LLMProviderError, llmDiagnosticIdentifier } from "@eiah/core/llm/LLMProviderError";
import { createLogger } from "@eiah/core/logging/logger";

export class OpenAIProvider extends LLMProvider {
  readonly name = "openai";
  /**
   * Capacidades efetivamente implementadas por este adapter (P3.2.2): JSON Schema estrito (response_format json_schema) e
   * texto livre. JSON mode NÃO é implementado e não é declarado. Modelos fine-tuned não suportam as restrições de string
   * usadas no contrato (documentação oficial), por isso ficam excluídos da saída estruturada.
   */
  readonly capabilities = { structuredOutputs: ["json_schema_strict", "text"] as const, structuredOutputsUnsupportedModelPrefixes: ["ft:"] as const };

  constructor(private apiKey: string, private transport: typeof fetch = fetch) {
    super();
  }

  async chatCompletion(req: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const model = req.model.includes(":") ? req.model.split(":")[1] : req.model;
    const diagnosticLogger = req.metadata?.source === "imob-property-capture-intake"
      ? createLogger({ component: "llm-transport", traceId: llmDiagnosticIdentifier(req.metadata?.traceId) }) : undefined;
    const startedAt = Date.now();
    const observe = (stage: string, fields: Record<string, unknown> = {}) => {
      try { diagnosticLogger?.info({ stage, provider: this.name, modelRequested: llmDiagnosticIdentifier(model),
        attempt: req.metadata?.llmAttempt, durationMs: Date.now() - startedAt, ...fields }, "llm.transport"); }
      catch { /* Diagnostics cannot change provider behavior. */ }
    };
    const reject = (input: ConstructorParameters<typeof LLMProviderError>[0], stage: string) => {
      const failure = new LLMProviderError(input);
      observe(stage, { failure: failure.diagnostic });
      return failure;
    };

    const failureContext = { provider: this.name, model, traceId: req.metadata?.traceId };
    let response;
    try {
      // Sem `reasoningEffort`: corpo legado, idêntico ao anterior. Com ele (opt-in do servidor): `reasoning_effort`,
      // limite em `max_completion_tokens` (teto que inclui raciocínio) e sem campos de amostragem.
      // Saída estruturada (opt-in): response_format json_schema estrito do Chat Completions. Ausente = corpo inalterado.
      const responseFormat = req.responseFormat
        ? { response_format: { type: "json_schema", json_schema: { name: req.responseFormat.name, strict: true, schema: req.responseFormat.schema } } }
        : {};
      const body = JSON.stringify(req.reasoningEffort === undefined
        ? {
            model,
            messages: req.messages,
            temperature: req.temperature ?? 0.7,
            max_tokens: req.maxTokens ?? 1024,
            top_p: req.topP,
            ...responseFormat,
          }
        : {
            model,
            messages: req.messages,
            max_completion_tokens: req.maxTokens ?? 1024,
            reasoning_effort: req.reasoningEffort,
            ...responseFormat,
          });
      observe("transport_attempt");
      response = await this.transport("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        redirect: req.transportPolicy === "imob_guided_single_attempt" ? "error" : "follow",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body,
      });
    } catch (error) {
      throw reject({ ...failureContext, failure: "transport",
        code: error && typeof error === "object" && "code" in error ? error.code : undefined }, "transport_failure");
    }
    const responseContext = { ...failureContext, httpStatus: response.status,
      providerRequestId: response.headers.get("x-request-id")?.trim() || undefined };
    observe("response_received", { providerHttpStatus: response.status,
      providerRequestId: llmDiagnosticIdentifier(responseContext.providerRequestId) });
    let json: any;
    try { json = await response.json(); }
    catch { throw reject({ ...responseContext, failure: "invalid_response" }, "response_parsing"); }
    if (!response.ok || json?.error != null) {
      throw reject({ ...responseContext, code: json?.error?.code, providerType: json?.error?.type }, "response_validation");
    }
    // Sem saída estruturada: validação legada, inalterada.
    // Com saída estruturada: falhas ESTRUTURAIS da resposta continuam erro do provider, com código distinto (sem virar
    // texto vazio): no_choices, invalid_choice, missing_message, unexpected_content_type. Recusa explícita e conteúdo vazio
    // (null ou "") voltam ao consumidor para a classificação da EIAH; o texto da recusa NÃO é propagado em `output`.
    const structured = req.responseFormat !== undefined;
    let msg: string;
    let refusal = false;
    if (!structured) {
      const legacy = json?.choices?.[0]?.message?.content;
      if (typeof legacy !== "string" || !legacy.trim()) {
        throw reject({ ...responseContext, failure: "invalid_response" }, "response_validation");
      }
      msg = legacy;
    } else {
      const choices = json?.choices;
      if (!Array.isArray(choices) || choices.length === 0) throw reject({ ...responseContext, failure: "invalid_response", code: "no_choices" }, "response_validation");
      const choice = choices[0];
      if (choice === null || typeof choice !== "object") throw reject({ ...responseContext, failure: "invalid_response", code: "invalid_choice" }, "response_validation");
      const message = (choice as { message?: unknown }).message;
      if (message === null || typeof message !== "object") throw reject({ ...responseContext, failure: "invalid_response", code: "missing_message" }, "response_validation");
      const { content, refusal: refusalText } = message as { content?: unknown; refusal?: unknown };
      refusal = typeof refusalText === "string" && refusalText.trim() !== "";
      if (refusal || content === null || content === undefined) {
        msg = "";
      } else if (typeof content !== "string") {
        throw reject({ ...responseContext, failure: "invalid_response", code: "unexpected_content_type" }, "response_validation");
      } else {
        msg = content;
      }
    }
    const finish = json.choices[0].finish_reason;
    const completionId = typeof json.id === "string" && json.id.trim() ? json.id : undefined;
    const usage = json.usage
      ? {
          promptTokens: json.usage.prompt_tokens ?? undefined,
          completionTokens: json.usage.completion_tokens ?? undefined,
          cachedTokens: json.usage.prompt_tokens_details?.cached_tokens ?? undefined,
          totalTokens: json.usage.total_tokens ?? undefined,
          ...(typeof json.usage.completion_tokens_details?.reasoning_tokens === "number"
            ? { reasoningTokens: json.usage.completion_tokens_details.reasoning_tokens } : {}),
        }
      : null;

    return {
      id: completionId ?? "",
      output: msg,
      raw: json,
      finishReason: typeof finish === "string" ? finish : "",
      provider: this.name,
      model,
      completionId,
      providerRequestId: responseContext.providerRequestId,
      modelUsed: typeof json.model === "string" && json.model.trim() ? json.model : undefined,
      // Preserve the existing completion-based metering key when present. No literal fallback.
      requestId: completionId ?? responseContext.providerRequestId,
      usage,
      ...(structured ? { refusal } : {}),
    };
  }
}
