import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { llmRegistry } from "@eiah/core/llm/LLMRegistry";
import type { ChatCompletionRequest } from "@eiah/core/llm/types";
import {
  CORE_REASONING_EFFORTS,
  DEFAULT_MODEL_ID,
  MODEL_POLICY,
  ModelPolicyError,
  calculateModelCostUsd,
  decideReasoningEffort,
  findModelPolicyEntry,
  resolveDirectResponsesModel,
  resolveModelForExecution,
  type ModelPolicyEntry,
} from "../services/modelPolicy";

/**
 * Etapa 2 — política canônica de modelos (OFFLINE). Nenhum provider real: as chamadas passam por um dublê registrado
 * como "openai" que conta tentativas; credenciais de provider são removidas do processo (sem ler valores).
 */

/** Banco: SOMENTE a URL sintética inalcançável (definida explicitamente; uma URL real herdada reprova a suíte). */
const SYNTHETIC_DATABASE_URL = "postgresql://user:pass@127.0.0.1:1/test";
process.env.DATABASE_URL = SYNTHETIC_DATABASE_URL;
const assertSyntheticDatabase = () => assert.equal(process.env.DATABASE_URL, SYNTHETIC_DATABASE_URL, "DATABASE_URL não sintética: execução recusada");
// Módulos que carregam o pacote de dados só DEPOIS da URL sintética (imports estáticos seriam avaliados antes dela).
assertSyntheticDatabase();
const { executeLlmStep } = await import("../orchestrator/llmExecutor");
const { CAPABILITY_CROSS_PROVIDER_FALLBACK_ENV, CAPABILITY_FALLBACK_ENABLED_ENV, buildCapabilityExecutionPlan, governCapabilityFallback } = await import("../services/capabilityExecution");
// Perfis do core: o índice de agentes carrega o pacote de dados de forma transitiva (comprovado pela sonda).
const { aadvProfile, defiOneProfile, diariasProfile, eiahProfile, finNexusProfile, flowOrchestratorProfile, guardianProfile, iBcProfile, imageNftDiariasProfile, j360Profile, marketingProfile, nftPyProfile, onchainMonitorProfile, pitchProfileThinking, riskAnalyzerProfile } = await import("@eiah/core/actions/agents");
const NOW = new Date("2026-12-22T15:00:00.000Z");
const AFTER_SHUTDOWN = new Date("2027-01-14T00:00:00.000Z");
const CREDENTIAL_ENVS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY"];
const saved = new Map<string, string | undefined>();
const seen: ChatCompletionRequest[] = [];

before(() => {
  for (const key of CREDENTIAL_ENVS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  llmRegistry.register({
    name: "openai",
    chatCompletion: async (req: ChatCompletionRequest) => {
      seen.push(req);
      return { id: "chatcmpl-sintetico", output: "ok", raw: {}, finishReason: "stop", provider: "openai", model: req.model, modelUsed: req.model };
    },
  });
});
after(() => {
  for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});

const PROFILES = [aadvProfile, defiOneProfile, diariasProfile, eiahProfile, finNexusProfile, flowOrchestratorProfile, guardianProfile, iBcProfile, imageNftDiariasProfile, j360Profile, marketingProfile, nftPyProfile, onchainMonitorProfile, pitchProfileThinking, riskAnalyzerProfile];
const base = { maxTokens: 350, systemPrompt: "s", knowledgePolicy: { maskingPolicy: "required" as const } };
const expectPolicyError = (code: string) => (error: unknown) => error instanceof ModelPolicyError && error.code === code;

test("15 perfis canônicos resolvem para o padrão da política (gpt-6-luna, reasoning none aplicado)", () => {
  assert.equal(PROFILES.length, 15);
  for (const profile of PROFILES) {
    const resolution = resolveModelForExecution({ model: profile.model, now: NOW });
    assert.ok(!("unmanaged" in resolution), profile.agent);
    if ("unmanaged" in resolution) continue;
    assert.equal(resolution.id, DEFAULT_MODEL_ID, profile.agent);
    assert.deepEqual(resolution.reasoning, { status: "default_applied", value: "none" }, profile.agent);
    assert.deepEqual(resolution.warnings, []);
  }
});

test("FinNexus: finalidades preservadas como NÃO roteadas; nenhum modelo adicional ativo", () => {
  const purposes = Object.entries(finNexusProfile.models ?? {});
  assert.equal(purposes.length, 6);
  for (const [purpose, value] of purposes) {
    const status = (value as { status?: string }).status;
    assert.ok(status === "not_routed" || status === "disabled", purpose);
    assert.notEqual(status, "routed");
  }
});

/**
 * Perfil do Guardian avaliado em PROCESSO FILHO isolado por caso (ambiente montado do zero; sem cache de módulos entre
 * casos): GUARDIAN_MODEL só existe no filho do caso. O filho apenas importa o perfil e devolve o modelo resolvido.
 */
async function guardianModelInIsolatedProcess(override: string | null): Promise<string> {
  const { execFileSync } = await import("node:child_process");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: process.env.HOME, TSX_TSCONFIG_PATH: "tsconfig.base.json", DATABASE_URL: SYNTHETIC_DATABASE_URL,
    ...(override === null ? {} : { GUARDIAN_MODEL: override }),
  };
  const code = 'import { guardianProfile } from "@eiah/core/actions/agents"; process.stdout.write(JSON.stringify({ model: guardianProfile.model }));';
  const out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { env, cwd: process.cwd(), encoding: "utf8", timeout: 60_000 });
  return (JSON.parse(out.trim().split("\n").pop() ?? "{}") as { model: string }).model;
}

test("Guardian sem override: padrão da política, presente no catálogo canônico de modelos", async () => {
  const model = await guardianModelInIsolatedProcess(null);
  assert.equal(model, "gpt-6-luna");
  const entry = findModelPolicyEntry(model);
  assert.ok(entry, "modelo existe na política canônica (sem fallback para desconhecido)");
  assert.equal(entry.id, DEFAULT_MODEL_ID);
  const resolution = resolveModelForExecution({ model, now: NOW });
  assert.ok(!("unmanaged" in resolution) && resolution.reasoning.value === "none");
});

test("Guardian com override autorizado (escalonamento explícito): aceito somente com autorização", async () => {
  const model = await guardianModelInIsolatedProcess("openai:gpt-6.2-sol");
  assert.equal(model, "openai:gpt-6.2-sol");
  assert.ok(findModelPolicyEntry(model), "existe na política");
  assert.throws(() => resolveModelForExecution({ model, now: NOW }), expectPolicyError("MODEL_ESCALATION_NOT_AUTHORIZED"));
  const authorized = resolveModelForExecution({ model, now: NOW, escalationAuthorized: true });
  assert.ok(!("unmanaged" in authorized) && authorized.id === "openai:gpt-6.2-sol");
});

test("Guardian com override incompatível (provider/modelo desligado): recusado", async () => {
  const model = await guardianModelInIsolatedProcess("anthropic:claude-3.5-sonnet");
  assert.throws(() => resolveModelForExecution({ model, now: NOW }), expectPolicyError("MODEL_SHUTDOWN"));
});

test("Guardian com modelo desconhecido: recusado (não é tratado como padrão)", async () => {
  const model = await guardianModelInIsolatedProcess("openai:gpt-guardian-inexistente");
  assert.equal(findModelPolicyEntry(model), null);
  assert.throws(() => resolveModelForExecution({ model, now: NOW }), expectPolicyError("MODEL_NOT_IN_POLICY"));
});

test("Guardian com modelo descontinuado: aviso até o desligamento; recusado a partir da data", async () => {
  const model = await guardianModelInIsolatedProcess("gpt-4.1");
  const before = resolveModelForExecution({ model, now: NOW });
  assert.ok(!("unmanaged" in before) && before.warnings.some((warning) => warning.startsWith("model_deprecated")));
  assert.throws(() => resolveModelForExecution({ model, now: AFTER_SHUTDOWN }), expectPolicyError("MODEL_SHUTDOWN"));
});

test("Guardian: disallowed_for_critical_execution presente no catálogo e aplicado no caminho de execução (zero chamadas), mesmo com override", async () => {
  assertSyntheticDatabase();
  const { listCoreAgentCatalog } = await import("../services/agents");
  const guardian = listCoreAgentCatalog().find((agent) => agent.id === "guardian");
  assert.ok(guardian, "Guardian presente no catálogo canônico");
  const knowledgePolicy = guardian.knowledgePolicy as { llmUsageMode?: string; provenancePolicy?: string; maskingPolicy?: string } | null | undefined;
  assert.equal(knowledgePolicy?.llmUsageMode, "disallowed_for_critical_execution");
  const policy = { llmUsageMode: "disallowed_for_critical_execution" as const, provenancePolicy: "required" as const, maskingPolicy: "required" as const };
  for (const model of ["gpt-6-luna", "openai:gpt-4.1"]) {
    seen.length = 0;
    await assert.rejects(
      executeLlmStep({ profile: { ...base, model, knowledgePolicy: policy }, userPrompt: "x", retries: 1, metadata: { criticalExecution: true } }),
      /knowledge_policy\.blocked: external LLM disallowed for critical execution/,
    );
    assert.equal(seen.length, 0, `execução crítica proibida: zero chamadas ao provider (${model})`);
  }
  seen.length = 0;
  await executeLlmStep({ profile: { ...base, model: "gpt-6-luna", knowledgePolicy: { ...policy, provenancePolicy: "optional" as const } }, userPrompt: "x", retries: 1, metadata: {} });
  assert.equal(seen.length, 1, "uso não crítico continua permitido (uma chamada)");
});

test("reasoning effort: none/low/medium/high aceitos; ausente => padrão; null => ausente; xhigh/max => erro do contrato do core", () => {
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID) as ModelPolicyEntry;
  for (const effort of CORE_REASONING_EFFORTS) assert.deepEqual(decideReasoningEffort(luna, effort), { status: "accepted", value: effort });
  assert.deepEqual(decideReasoningEffort(luna, undefined), { status: "default_applied", value: "none" });
  assert.deepEqual(decideReasoningEffort(luna, null), { status: "default_applied", value: "none" });
  for (const effort of ["xhigh", "max"]) assert.throws(() => decideReasoningEffort(luna, effort), expectPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_CORE_CONTRACT"));
});

test("reasoning effort: legado ausente => campo ausente (corpo legado inalterado); override incompatível com o modelo => erro", () => {
  const legacy = findModelPolicyEntry("gpt-4.1") as ModelPolicyEntry;
  assert.deepEqual(decideReasoningEffort(legacy, undefined), { status: "not_provided", value: undefined });
  assert.throws(() => decideReasoningEffort(legacy, "low"), expectPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_MODEL"));
});

test("reasoning effort: padrão incompatível e adapter sem suporte => erro controlado", () => {
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID) as ModelPolicyEntry;
  const badDefault: ModelPolicyEntry = { ...luna, id: "openai:sintetico", defaults: { reasoningEffort: "max" } };
  assert.throws(() => decideReasoningEffort(badDefault, undefined), expectPolicyError("REASONING_EFFORT_DEFAULT_INVALID"));
  const otherAdapter: ModelPolicyEntry = { ...luna, id: "anthropic:sintetico", provider: "anthropic", defaults: { reasoningEffort: null } };
  assert.throws(() => decideReasoningEffort(otherAdapter, "low"), expectPolicyError("REASONING_EFFORT_UNSUPPORTED_BY_ADAPTER"));
});

test("modelo descontinuado: permitido com aviso antes do desligamento; recusado a partir da data; desconhecido e vazio recusados", () => {
  const legacy = resolveModelForExecution({ model: "gpt-4o-mini", now: NOW });
  assert.ok(!("unmanaged" in legacy) && legacy.warnings[0].startsWith("model_deprecated"));
  assert.throws(() => resolveModelForExecution({ model: "gpt-4o-mini", now: AFTER_SHUTDOWN }), expectPolicyError("MODEL_SHUTDOWN"));
  assert.throws(() => resolveModelForExecution({ model: "gpt-4.1-nano", now: NOW }), expectPolicyError("MODEL_SHUTDOWN"));
  assert.throws(() => resolveModelForExecution({ model: "openai:gpt-9-inexistente", now: NOW }), expectPolicyError("MODEL_NOT_IN_POLICY"));
  assert.throws(() => resolveModelForExecution({ model: "", now: NOW }), expectPolicyError("MODEL_NOT_IN_POLICY"));
  for (const retired of ["anthropic:claude-3.5-sonnet", "anthropic:claude-3-5-haiku-latest", "gemini:gemini-1.5-pro", "google:gemini-1.5-flash"]) {
    assert.throws(() => resolveModelForExecution({ model: retired, now: NOW }), expectPolicyError("MODEL_SHUTDOWN"), retired);
  }
});

test("escalonamento: sol/astra desabilitados para escalonamento automático; override autorizado é aceito", () => {
  for (const model of ["openai:gpt-6.2-sol", "openai:gpt-6.3-astra"]) {
    assert.equal(findModelPolicyEntry(model)?.automaticEscalationAllowed, false);
    assert.throws(() => resolveModelForExecution({ model, now: NOW }), expectPolicyError("MODEL_ESCALATION_NOT_AUTHORIZED"), model);
    const authorized = resolveModelForExecution({ model, now: NOW, escalationAuthorized: true });
    assert.ok(!("unmanaged" in authorized) && authorized.reasoning.value === "none");
  }
});

test("provider não governado (dublê sintético) não é decidido pela política", () => {
  assert.deepEqual(resolveModelForExecution({ model: "sintetico:qualquer", now: NOW }), { unmanaged: true, id: "sintetico:qualquer" });
});

test("contrato estruturado e chamadas de função: todo modelo ativo declara Structured Outputs; luna com reasoning none (function calling em Chat Completions)", () => {
  for (const entry of MODEL_POLICY.filter((candidate) => candidate.state === "active")) assert.equal(entry.capabilities.structuredOutputs, true, entry.id);
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID);
  assert.equal(luna?.capabilities.functionCalling, true);
  assert.equal(luna?.defaults.reasoningEffort, "none");
});

test("executeLlmStep: configuração recusada => zero chamadas ao provider; luna sem reasoning explícito envia 'none' (configuração do S1)", async () => {
  seen.length = 0;
  await assert.rejects(executeLlmStep({ profile: { ...base, model: "openai:gpt-4.1-nano" }, userPrompt: "x", retries: 1 }), expectPolicyError("MODEL_SHUTDOWN"));
  await assert.rejects(executeLlmStep({ profile: { ...base, model: "openai:gpt-6.2-sol" }, userPrompt: "x", retries: 1 }), expectPolicyError("MODEL_ESCALATION_NOT_AUTHORIZED"));
  await assert.rejects(executeLlmStep({ profile: { ...base, model: "openai:gpt-9-inexistente" }, userPrompt: "x", retries: 1 }), expectPolicyError("MODEL_NOT_IN_POLICY"));
  assert.equal(seen.length, 0, "nenhuma chamada ao provider em configuração recusada");
  await executeLlmStep({ profile: { ...base, model: "openai:gpt-6-luna" }, userPrompt: "x", retries: 1 });
  await executeLlmStep({ profile: { ...base, model: "openai:gpt-4.1" }, userPrompt: "x", retries: 1 });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].reasoningEffort, "none");
  assert.equal("reasoningEffort" in seen[1], false, "legado sem reasoning: corpo legado inalterado");
});

test("fallback: desligado por padrão; troca de provider exige segunda permissão; modelo desligado nunca entra; mesmo provider ativo é aceito", () => {
  assert.deepEqual(governCapabilityFallback({ primaryProvider: "openai", fallbackProvider: "gemini", fallbackModel: "gemini-1.5-flash", env: {} }), { enabled: false, reason: "disabled_by_default" });
  assert.equal(governCapabilityFallback({ primaryProvider: "openai", fallbackProvider: "gemini", fallbackModel: "gemini-1.5-flash", env: { [CAPABILITY_FALLBACK_ENABLED_ENV]: "true" } }).reason, "cross_provider_not_authorized");
  assert.equal(governCapabilityFallback({ primaryProvider: "openai", fallbackProvider: "gemini", fallbackModel: "gemini-1.5-flash", env: { [CAPABILITY_FALLBACK_ENABLED_ENV]: "true", [CAPABILITY_CROSS_PROVIDER_FALLBACK_ENV]: "true" } }).reason, "fallback_model_not_active");
  assert.deepEqual(governCapabilityFallback({ primaryProvider: "openai", fallbackProvider: "openai", fallbackModel: "gpt-6-luna", env: { [CAPABILITY_FALLBACK_ENABLED_ENV]: "true" } }), { enabled: true, reason: "authorized" });
  assert.equal(governCapabilityFallback({ primaryProvider: "openai", fallbackProvider: "gemini", fallbackModel: null, env: { [CAPABILITY_FALLBACK_ENABLED_ENV]: "true" } }).reason, "model_not_configured");
});

test("plano de capacidade: padrão gpt-6-luna e uma única rota (sem fallback silencioso entre providers)", () => {
  const plan = buildCapabilityExecutionPlan({ request: { capability: "chat_response", vertical: "core", context: {} }, profile: { ...base, model: "" }, userPrompt: "x" } as Parameters<typeof buildCapabilityExecutionPlan>[0]);
  assert.equal(plan.routes.length, 1);
  assert.equal(plan.routes[0].model, "openai:gpt-6-luna");
  assert.equal(plan.routingPolicy.fallbackEnabled, false);
});

test("contabilização de tokens sem dupla contagem; compatibilidade com o S1 real (911+108 => US$ 0,000145)", () => {
  const luna = findModelPolicyEntry(DEFAULT_MODEL_ID) as ModelPolicyEntry;
  assert.equal(Number((calculateModelCostUsd(luna, { inputTokens: 911, outputTokens: 108 }) ?? 0).toFixed(6)), 0.000145);
  const withCacheAndReasoning = calculateModelCostUsd(luna, { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 400, reasoningTokens: 60 });
  assert.equal(withCacheAndReasoning, Number(((600 * 0.1 + 400 * 0.01 + 100 * 0.5) / 1_000_000).toFixed(8)), "cache é subconjunto da entrada; raciocínio é subconjunto da saída");
  assert.equal(calculateModelCostUsd(findModelPolicyEntry("anthropic:claude-3.5-sonnet") as ModelPolicyEntry, { inputTokens: 1, outputTokens: 1 }), null);
});

test("Responses API direta (serviços IMOB): padrão luna com reasoning none; modelo desligado/sem imagem recusado sem envio", () => {
  assert.deepEqual(resolveDirectResponsesModel("gpt-6-luna", NOW, { structuredOutputs: true, imageInput: true }), { ok: true, model: "gpt-6-luna", reasoning: { effort: "none" } });
  assert.deepEqual(resolveDirectResponsesModel("gpt-4o-mini", NOW, { structuredOutputs: true }), { ok: true, model: "gpt-4o-mini" });
  assert.deepEqual(resolveDirectResponsesModel("gpt-4o-mini", AFTER_SHUTDOWN, { structuredOutputs: true }), { ok: false, code: "MODEL_SHUTDOWN" });
});

test("precedência do perfil persistido (mock): o modelo do banco prevalece e um legado persistido é recusado após o desligamento", async () => {
  assertSyntheticDatabase();
  const { getAgentProfile } = await import("../services/agents");
  const persisted = { agent: "EIAH", model: "gpt-4.1", systemPrompt: "persistido", tools: [] };
  const client = new Proxy({}, {
    get: (_target, model: string) => new Proxy({}, {
      get: (_inner, operation: string) => async () => (model === "agentProfile" && operation === "findUnique" ? persisted : operation.startsWith("findMany") ? [] : operation === "count" ? 0 : null),
    }),
  });
  const profile = await getAgentProfile("tenant-sintetico", "workspace-sintetico", "EIAH", client as Parameters<typeof getAgentProfile>[3]);
  assert.equal(profile?.model, "gpt-4.1", "perfil persistido tem precedência sobre o padrão do código");
  assert.throws(() => resolveModelForExecution({ model: profile?.model ?? "", now: AFTER_SHUTDOWN }), expectPolicyError("MODEL_SHUTDOWN"));
});
