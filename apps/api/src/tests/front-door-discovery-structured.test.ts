import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  DISCOVERY_INTENTS,
  DISCOVERY_OBJECTIVES,
  DISCOVERY_SEGMENTS,
  DISCOVERY_URGENCY_VALUES,
  DISCOVERY_VALIDATION_ISSUE_CODES,
  FRONT_DOOR_DISCOVERY_FIELDS,
  FRONT_DOOR_DISCOVERY_SCHEMA_NAME,
  FRONT_DOOR_DISCOVERY_SCHEMA_VERSION,
  buildFrontDoorDiscoveryJsonSchema,
  diagnoseFrontDoorDiscoveryOutput,
  frontDoorDiscoveryInterpretationSchema,
  frontDoorDiscoveryRequestSchema,
  frontDoorDiscoveryResultSchema,
  type FrontDoorDiscoveryInterpretation,
} from "@eiah/contracts";
import { LLMProviderError } from "@eiah/core/llm/LLMProviderError";
import { StructuredOutputUnsupportedError } from "../orchestrator/llmExecutor";
import {
  DiscoveryUsageLimiter,
  FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT,
  FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT_BYTES,
  createFrontDoorDiscoveryInterpreter,
  estimateDiscoveryWorstCase,
  interpretFrontDoorDiscovery,
  type DiscoveryDiagnostics,
  type DiscoveryGovernanceConfig,
  type DiscoveryInterpretOutput,
} from "../services/frontDoorDiscovery";

// P3.2.2 — Structured Outputs governado e observabilidade da validação. Tudo SINTÉTICO (sem rede, sem crédito).

const valid: FrontDoorDiscoveryInterpretation = {
  intent: "solution_discovery", segment: "legal", profession: "advogado", activity: "escritório de advocacia",
  objectives: ["productivity", "process_automation", "regulatory_monitoring"], needs: ["ganhar produtividade"], constraints: [],
  urgency: null, needsClarification: false, confidence: 0.9,
};
const json = (value: unknown) => JSON.stringify(value);

// ---------------------------------------------------------------- contrato: diagnóstico das cinco etapas
test("contrato: Zod instalado expõe os códigos usados (API v3 do import padrão)", () => {
  const zodVersion = createRequire(import.meta.url)("zod/package.json").version as string;
  assert.match(zodVersion, /^3\./);
  const issues = frontDoorDiscoveryInterpretationSchema.safeParse({ ...valid, intent: "x", extra: 1, needs: "a" });
  assert.equal(issues.success, false);
  const codes = new Set(!issues.success ? issues.error.issues.map((issue) => issue.code) : []);
  for (const code of ["invalid_enum_value", "unrecognized_keys", "invalid_type"]) assert.ok(codes.has(code as never), code);
});

test("diagnóstico: JSON válido é aceito; cinco etapas distintas para falhas", () => {
  assert.equal(diagnoseFrontDoorDiscoveryOutput(json(valid)).ok, true);
  const stage = (raw: string) => { const d = diagnoseFrontDoorDiscoveryOutput(raw); return d.ok ? "ok" : `${d.stage}:${d.code}`; };
  assert.equal(stage(""), "empty:empty_response");
  assert.equal(stage("   \n "), "empty:empty_response");
  assert.equal(stage("Aqui está a interpretação."), "no_json:no_json");
  assert.equal(stage(`Resposta: ${json(valid)}`), "no_json:json_with_surrounding_text", "sem recuperação parcial de JSON cercado de texto");
  assert.equal(stage("```json\n" + json(valid) + "\n```"), "no_json:json_with_surrounding_text");
  assert.equal(stage('{"intent": "solution_discovery", "segment": '), "json_parse:json_malformed_or_incomplete", "iniciado com { e sem fechamento não é 'ausência de JSON'");
  assert.equal(stage("{intent: solution_discovery}"), "json_parse:json_malformed_or_incomplete");
  assert.equal(stage("[1,2]"), "structure:json_not_object");
  assert.equal(stage("{}"), "structure:missing_required");
});

test("diagnóstico: chave ausente, chave extra, tipo errado => estrutura; enum, limites, duplicata, texto proibido => semântica", () => {
  const diag = (value: unknown) => { const d = diagnoseFrontDoorDiscoveryOutput(json(value)); assert.equal(d.ok, false); return d.ok ? null : d; };
  const { confidence: _omit, ...missing } = valid;
  assert.deepEqual([diag(missing)?.stage, diag(missing)?.code], ["structure", "missing_required"]);
  assert.deepEqual(diag(missing)?.issues, [{ path: "confidence", code: "missing_required" }]);
  assert.deepEqual([diag({ ...valid, grantPermission: true })?.stage, diag({ ...valid, grantPermission: true })?.code], ["structure", "unexpected_field"]);
  assert.deepEqual([diag({ ...valid, confidence: "0.9" })?.stage, diag({ ...valid, confidence: "0.9" })?.code], ["structure", "invalid_type"]);
  assert.deepEqual([diag({ ...valid, segment: "marketing_legal" })?.stage, diag({ ...valid, segment: "marketing_legal" })?.code], ["semantic", "invalid_enum"]);
  assert.deepEqual([diag({ ...valid, objectives: ["productivity", "unknown_goal"] })?.code], ["invalid_enum"]);
  assert.deepEqual(diag({ ...valid, objectives: ["productivity", "unknown_goal"] })?.issues, [{ path: "objectives[]", code: "invalid_enum" }]);
  assert.deepEqual([diag({ ...valid, confidence: 1.5 })?.stage, diag({ ...valid, confidence: 1.5 })?.code], ["semantic", "number_range"]);
  assert.deepEqual([diag({ ...valid, objectives: ["productivity", "productivity"] })?.code], ["duplicate_objective"]);
  assert.deepEqual([diag({ ...valid, needs: ["a", "b", "c", "d"] })?.code], ["list_limit"]);
  assert.deepEqual([diag({ ...valid, profession: "x".repeat(61) })?.code], ["text_limit"]);
  assert.deepEqual([diag({ ...valid, profession: "advogado [clique](http://x)" })?.code], ["forbidden_text"]);
  assert.deepEqual([diag({ ...valid, profession: "advogado? sim!" })?.code], ["forbidden_text"]);
});

test("diagnóstico sanitizado: sem valores recebidos, sem nomes de chaves desconhecidas, só códigos e caminhos permitidos", () => {
  const secretish = "VALOR-SENSIVEL-123 Fulano de Tal";
  const d = diagnoseFrontDoorDiscoveryOutput(json({ ...valid, profession: `${secretish}?`, segredoDoCliente: secretish, needs: [secretish, "a", "b", "c"] }));
  assert.equal(d.ok, false);
  const serialized = JSON.stringify(d);
  assert.doesNotMatch(serialized, /VALOR-SENSIVEL|Fulano|segredoDoCliente/);
  const allowedPaths = new Set<string>(["(root)", "other", ...FRONT_DOOR_DISCOVERY_FIELDS, ...FRONT_DOOR_DISCOVERY_FIELDS.map((f) => `${f}[]`)]);
  if (!d.ok) {
    assert.ok(d.issues.every((issue) => allowedPaths.has(issue.path) && (DISCOVERY_VALIDATION_ISSUE_CODES as readonly string[]).includes(issue.code)));
    assert.ok(d.issueCount >= d.issues.length && d.issues.length <= 20);
  }
});

// ---------------------------------------------------------------- correspondência contrato canônico x JSON Schema
type JsonSchema = { type?: unknown; enum?: unknown[]; properties?: Record<string, JsonSchema>; required?: string[]; additionalProperties?: boolean;
  items?: JsonSchema; maxItems?: number; minLength?: number; maxLength?: number; minimum?: number; maximum?: number };

test("projeção: mesmas 10 chaves, todas obrigatórias, sem propriedades adicionais, enums e nulos idênticos ao contrato", () => {
  const schema = buildFrontDoorDiscoveryJsonSchema() as JsonSchema;
  const zodKeys = Object.keys(frontDoorDiscoveryInterpretationSchema.shape).sort();
  assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), zodKeys);
  assert.deepEqual([...(schema.required ?? [])].sort(), zodKeys, "todas as chaves obrigatórias (exigência do modo estrito)");
  assert.equal(schema.additionalProperties, false);
  const p = schema.properties ?? {};
  assert.deepEqual(p.intent.enum, [...DISCOVERY_INTENTS]);
  assert.deepEqual(p.segment.enum, [...DISCOVERY_SEGMENTS]);
  assert.deepEqual(p.objectives.items?.enum, [...DISCOVERY_OBJECTIVES]);
  assert.deepEqual(p.urgency.enum, [...DISCOVERY_URGENCY_VALUES, null]);
  assert.deepEqual(p.profession.type, ["string", "null"]);
  assert.deepEqual(p.activity.type, ["string", "null"]);
  assert.equal(p.needsClarification.type, "boolean");
  // Nulidade espelha o Zod: aceita null exatamente nos campos em que o schema projetado admite null.
  for (const key of zodKeys) {
    const zodAcceptsNull = frontDoorDiscoveryInterpretationSchema.shape[key as keyof typeof frontDoorDiscoveryInterpretationSchema.shape].safeParse(null).success;
    const jsonAcceptsNull = Array.isArray(p[key].type) && (p[key].type as unknown[]).includes("null");
    assert.equal(jsonAcceptsNull, zodAcceptsNull, key);
  }
});

test("projeção: limites espelham o contrato (comparação por comportamento do Zod nos limites)", () => {
  const p = (buildFrontDoorDiscoveryJsonSchema() as JsonSchema).properties ?? {};
  const ok = (patch: Partial<FrontDoorDiscoveryInterpretation>) => frontDoorDiscoveryInterpretationSchema.safeParse({ ...valid, ...patch }).success;
  for (const [key, max] of [["profession", p.profession.maxLength], ["activity", p.activity.maxLength]] as const) {
    assert.equal(ok({ [key]: "a".repeat(max as number) }), true, `${key} no limite`);
    assert.equal(ok({ [key]: "a".repeat((max as number) + 1) }), false, `${key} acima do limite`);
  }
  assert.equal(ok({ needs: Array.from({ length: p.needs.maxItems as number }, (_, i) => `item ${i}`) }), true);
  assert.equal(ok({ needs: Array.from({ length: (p.needs.maxItems as number) + 1 }, (_, i) => `item ${i}`) }), false);
  assert.equal(ok({ needs: ["a".repeat(p.needs.items?.maxLength as number)] }), true);
  assert.equal(ok({ needs: ["a".repeat((p.needs.items?.maxLength as number) + 1)] }), false);
  assert.equal(p.constraints.maxItems, p.needs.maxItems);
  assert.equal(ok({ objectives: DISCOVERY_OBJECTIVES.slice(0, p.objectives.maxItems as number) as FrontDoorDiscoveryInterpretation["objectives"] }), true);
  assert.equal(ok({ objectives: DISCOVERY_OBJECTIVES.slice(0, (p.objectives.maxItems as number) + 1) as FrontDoorDiscoveryInterpretation["objectives"] }), false);
  assert.equal(ok({ confidence: p.confidence.minimum as number }), true);
  assert.equal(ok({ confidence: p.confidence.maximum as number }), true);
  assert.equal(ok({ confidence: (p.confidence.maximum as number) + 0.01 }), false);
  assert.equal(ok({ profession: "" as never }), false, "minLength 1 espelhado (texto vazio recusado)");
});

test("projeção: só palavras-chave do subconjunto estrito documentado; regras não representáveis ficam no Zod", () => {
  const SUPPORTED = new Set(["type", "enum", "properties", "required", "additionalProperties", "items", "minLength", "maxLength", "maxItems", "minItems", "minimum", "maximum", "anyOf"]);
  const walk = (node: unknown): string[] => {
    if (!node || typeof node !== "object") return [];
    return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
      key === "properties" ? Object.values(value as Record<string, unknown>).flatMap(walk) : [key, ...walk(value)]);
  };
  const keywords = new Set(walk(buildFrontDoorDiscoveryJsonSchema()).filter((key) => Number.isNaN(Number(key))));
  for (const keyword of keywords) assert.ok(SUPPORTED.has(keyword), `palavra-chave fora do subconjunto: ${keyword}`);
  for (const absent of ["pattern", "uniqueItems", "allOf", "not", "if", "format"]) assert.equal(keywords.has(absent), false, absent);
  // Regras mantidas só no Zod continuam ativas:
  assert.equal(frontDoorDiscoveryInterpretationSchema.safeParse({ ...valid, objectives: ["productivity", "productivity"] }).success, false);
  assert.equal(frontDoorDiscoveryInterpretationSchema.safeParse({ ...valid, profession: "<b>advogado</b>" }).success, false);
});

test("formato de resposta: nome válido para o provider, versão, finalidade, obrigatório e falha antes do envio", () => {
  assert.equal(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.name, FRONT_DOOR_DISCOVERY_SCHEMA_NAME);
  assert.match(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.name, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.equal(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.version, FRONT_DOOR_DISCOVERY_SCHEMA_VERSION);
  assert.equal(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.required, true);
  assert.equal(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.onUnsupported, "fail_before_send");
  assert.equal(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.purpose, "front_door_discovery");
  assert.deepEqual(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT.schema, buildFrontDoorDiscoveryJsonSchema());
});

// ---------------------------------------------------------------- serviço: desfechos, metadados e telemetria
const config = (overrides: Partial<DiscoveryGovernanceConfig> = {}): DiscoveryGovernanceConfig => ({
  enabled: true, maxOutputTokens: 350, maxTokensPerRequest: 8_000, ratePerMinute: 10, dailyTokenBudget: 100_000, priceInputPerMTokUsd: 0.1,
  priceOutputPerMTokUsd: 0.5, maxCostUsdPerRequest: 0.01, model: "openai:gpt-6-luna", reasoningEffort: "none", allowedProviders: ["openai"], invalidSettings: [], ...overrides,
});
const scope = { tenantId: "t-sint", workspaceId: "w-sint", userId: "u-sint" };
const request = () => frontDoorDiscoveryRequestSchema.parse({ message: "Sou advogado e quero produtividade no escritório", profile: null });
const ids = { provider: "openai", modelUsed: "gpt-6-luna", requestId: "req_http_SINTETICO", completionId: "chatcmpl_SINTETICO", usage: { promptTokens: 800, completionTokens: 90 } };

async function run(output: Partial<DiscoveryInterpretOutput> | Error) {
  const diagnostics: DiscoveryDiagnostics[] = [];
  const result = await interpretFrontDoorDiscovery(request(), {
    scope, modelRequested: "openai:gpt-6-luna", config: config(), limiter: new DiscoveryUsageLimiter(), onDiagnostics: (d) => diagnostics.push(d),
    interpret: async () => { if (output instanceof Error) throw output; return { outputText: "", ...ids, ...output }; },
  });
  assert.ok(frontDoorDiscoveryResultSchema.safeParse(result).success, "resultado compatível com o contrato público");
  return { result, diagnostics };
}

test("serviço: recusa explícita do provider é distinta de violação de contrato", async () => {
  const { result, diagnostics } = await run({ refusal: true, finishReason: "stop" });
  assert.deepEqual([result.outcome, result.meta.errorCategory, result.meta.validationStage], ["invalid", "provider_refusal", "refusal"]);
  assert.equal(diagnostics[0].stage, "refusal");
  const contract = await run({ outputText: json({ ...valid, extra: 1 }), finishReason: "stop" });
  assert.deepEqual([contract.result.meta.errorCategory, contract.result.meta.validationStage, contract.result.meta.validationErrorCode], ["schema_rejected", "structure", "unexpected_field"]);
});

test("serviço: truncamento só com finish_reason=length; tokens no teto sem finish_reason é apenas indício", async () => {
  const truncated = await run({ outputText: '{"intent":"solution_disc', finishReason: "length", usage: { promptTokens: 800, completionTokens: 350 } });
  assert.deepEqual([truncated.result.meta.errorCategory, truncated.result.meta.validationStage, truncated.result.meta.finishReason], ["truncated_by_limit", "incomplete", "length"]);
  const atCap = await run({ outputText: '{"intent":"solution_disc', finishReason: "stop", usage: { promptTokens: 800, completionTokens: 350 } });
  assert.equal(atCap.result.meta.validationStage, "json_parse", "sem finish_reason=length não se afirma truncamento");
  assert.equal(atCap.diagnostics[0].outputAtCap, true, "indício registrado");
  const filtered = await run({ outputText: "", finishReason: "content_filter" });
  assert.deepEqual([filtered.result.meta.errorCategory, filtered.result.meta.validationStage], ["content_filter", "incomplete"]);
  const empty = await run({ outputText: "", finishReason: "stop" });
  assert.deepEqual([empty.result.meta.validationStage, empty.result.meta.validationErrorCode], ["empty", "empty_response"]);
});

test("serviço: falhas estruturais da resposta do provider têm código próprio (não viram texto vazio)", async () => {
  for (const code of ["no_choices", "invalid_choice", "missing_message", "unexpected_content_type"]) {
    const { result, diagnostics } = await run(new LLMProviderError({ provider: "openai", model: "gpt-6-luna", failure: "invalid_response", code }));
    assert.deepEqual([result.outcome, result.meta.validationErrorCode], ["invalid", code]);
    assert.equal(diagnostics[0].stage, "transport");
  }
});

test("serviço: provider incompatível => bloqueio ANTES do envio (sem downgrade)", async () => {
  const { result, diagnostics } = await run(new StructuredOutputUnsupportedError("deepseek"));
  assert.deepEqual([result.outcome, result.meta.errorCategory, result.meta.attempts], ["not_configured", "provider_incompatible", 0]);
  assert.equal(diagnostics[0].stage, "pre_send");
});

test("serviço: metadados propagados; requestId (HTTP) separado do completionId; ausente != zero", async () => {
  const { result } = await run({ outputText: json(valid), finishReason: "stop", usage: { promptTokens: 800, completionTokens: 90, reasoningTokens: 0, cachedTokens: 0 } });
  assert.equal(result.outcome, "interpreted");
  assert.equal(result.meta.requestId, "req_http_SINTETICO");
  assert.equal(result.meta.completionId, "chatcmpl_SINTETICO");
  assert.deepEqual([result.meta.responseFormat, result.meta.schemaVersion, result.meta.finishReason], ["json_schema_strict", FRONT_DOOR_DISCOVERY_SCHEMA_VERSION, "stop"]);
  assert.deepEqual([result.meta.reasoningTokens, result.meta.cachedInputTokens], [0, 0], "zero informado permanece zero");
  const absent = await run({ outputText: json(valid), finishReason: null, usage: { promptTokens: 800, completionTokens: 90 } });
  assert.deepEqual([absent.result.meta.reasoningTokens, absent.result.meta.cachedInputTokens, absent.result.meta.finishReason], [null, null, null], "ausente permanece null");
});

test("fábrica: pede saída estruturada obrigatória; requestId sem fallback cruzado; resposta bruta NÃO repassada", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const interpret = createFrontDoorDiscoveryInterpreter({
    config: config(), loadAgentModel: async () => null,
    execute: async (params) => {
      seen.push(params as unknown as Record<string, unknown>);
      return { outputText: json(valid), rawResponse: { choices: [{ message: { content: "BRUTO-NAO-PROPAGAR", refusal: "texto da recusa" } }] },
        provider: "openai", model: "gpt-6-luna", completionId: "chatcmpl_X", requestId: "chatcmpl_X", finishReason: "stop" };
    },
  });
  const out = await interpret({ systemPrompt: "s", userPrompt: "u", maxOutputTokens: 350 });
  assert.equal(seen[0].retries, 1);
  assert.deepEqual(seen[0].responseFormat, FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT);
  assert.equal(out.requestId, null, "sem x-request-id: null (não reutiliza o completionId)");
  assert.equal(out.completionId, "chatcmpl_X");
  assert.doesNotMatch(JSON.stringify(out), /BRUTO-NAO-PROPAGAR|texto da recusa|rawResponse/);
});

test("telemetria: diagnóstico sem texto do usuário, resposta bruta ou valores rejeitados", async () => {
  const leaked = "Sou advogado SEGREDO-DO-USUARIO";
  const { diagnostics } = await run({ outputText: json({ ...valid, profession: `${leaked}?`, campoSecreto: "VALOR-X" }), finishReason: "stop" });
  const serialized = JSON.stringify(diagnostics);
  assert.doesNotMatch(serialized, /SEGREDO|VALOR-X|campoSecreto|advogado/);
  assert.equal(diagnostics[0].schemaVersion, FRONT_DOOR_DISCOVERY_SCHEMA_VERSION);
});

test("orçamento: estimativa inclui os bytes do JSON Schema enviado", () => {
  const withSchema = estimateDiscoveryWorstCase(request(), config());
  assert.ok(FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT_BYTES > 1000);
  assert.equal(withSchema.inputTokens >= FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT_BYTES, true);
  assert.equal(withSchema.costUsd !== null && withSchema.costUsd < 0.01, true);
});
