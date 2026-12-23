import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { llmRegistry } from "@eiah/core/llm/LLMRegistry";
import type { ChatCompletionRequest } from "@eiah/core/llm/types";

/**
 * Guardian — validação INTEGRADA do caminho de execução (offline), complementar à validação ISOLADA da política
 * (model-policy.test.ts). Caminho reproduzido: getAgentProfile (perfil canônico resolvido, com a knowledgePolicy
 * efetiva) -> executeCapability("chat_response") -> executeLlmStep -> registry de providers — o MESMO trecho que o
 * runWorker usa ao executar um passo de agente (runWorker.ts: `executeCapability({ ..., profile, ... })`).
 * NÃO cobre: fila, worker completo, orquestrador e banco real (dependências reais substituídas por dublês sintéticos:
 * cliente Prisma somente leitura em memória e provider contador registrado como "openai").
 */

/** Banco: SOMENTE a URL sintética inalcançável (definida explicitamente; uma URL real herdada reprova a suíte). */
const SYNTHETIC_DATABASE_URL = "postgresql://user:pass@127.0.0.1:1/test";
process.env.DATABASE_URL = SYNTHETIC_DATABASE_URL;
const CREDENTIAL_ENVS = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY"];
const saved = new Map<string, string | undefined>();
const calls: ChatCompletionRequest[] = [];

before(() => {
  assert.equal(process.env.DATABASE_URL, SYNTHETIC_DATABASE_URL, "DATABASE_URL não sintética: execução recusada");
  for (const key of CREDENTIAL_ENVS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  llmRegistry.register({
    name: "openai",
    chatCompletion: async (req: ChatCompletionRequest) => {
      calls.push(req);
      return { id: "chatcmpl-sintetico", output: "ok", raw: {}, finishReason: "stop", provider: "openai", model: req.model, modelUsed: req.model, requestId: "req_sintetico" };
    },
  });
});
after(() => {
  for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});

/** Cliente Prisma SINTÉTICO somente leitura: devolve o perfil persistido informado (ou nenhum) e vazio no resto. */
function syntheticClient(persistedProfile: Record<string, unknown> | null) {
  return new Proxy({}, {
    get: (_target, model: string) => new Proxy({}, {
      get: (_inner, operation: string) => async () => {
        if (!/^(find|count)/.test(operation)) throw new Error("cliente sintético somente leitura");
        if (model === "agentProfile" && operation === "findUnique") return persistedProfile;
        return operation.startsWith("findMany") ? [] : operation === "count" ? 0 : null;
      },
    }),
  });
}

async function resolveGuardian(persistedProfile: Record<string, unknown> | null) {
  const { getAgentProfile } = await import("../services/agents");
  const profile = await getAgentProfile("tenant-sintetico", "workspace-sintetico", "guardian", syntheticClient(persistedProfile) as Parameters<typeof getAgentProfile>[3]);
  assert.ok(profile, "perfil do Guardian resolvido");
  return profile;
}

async function executeAsWorker(profile: Awaited<ReturnType<typeof resolveGuardian>>, metadata: Record<string, unknown>) {
  const { executeCapability } = await import("../services/capabilityExecution");
  return executeCapability({
    request: { capability: "chat_response", vertical: "core", context: {}, policyContext: { tenantId: "tenant-sintetico", workspaceId: "workspace-sintetico", purpose: "run_worker_execute_step" } },
    profile,
    userPrompt: "verificar prontidão (sintético)",
    metadata,
  });
}

const BLOCKED = /knowledge_policy\.blocked: external LLM disallowed for critical execution/;

test("integrado: perfil canônico do Guardian (sem perfil persistido) carrega disallowed_for_critical_execution e bloqueia execução crítica com zero chamadas", async () => {
  const profile = await resolveGuardian(null);
  const policy = profile.knowledgePolicy as { llmUsageMode?: string } | null | undefined;
  assert.equal(policy?.llmUsageMode, "disallowed_for_critical_execution");
  calls.length = 0;
  await assert.rejects(executeAsWorker(profile, { criticalExecution: true }), BLOCKED);
  assert.equal(calls.length, 0, "zero chamadas ao provider");
});

test("integrado: override de MODELO persistido não remove a restrição (zero chamadas em execução crítica)", async () => {
  for (const model of ["gpt-4.1", "openai:gpt-6-luna"]) {
    const profile = await resolveGuardian({ agent: "guardian", name: "Guardian", model, systemPrompt: "persistido", tools: [] });
    assert.equal(profile.model, model, "perfil persistido prevalece no modelo");
    assert.equal((profile.knowledgePolicy as { llmUsageMode?: string } | null | undefined)?.llmUsageMode, "disallowed_for_critical_execution");
    calls.length = 0;
    await assert.rejects(executeAsWorker(profile, { criticalExecution: true }), BLOCKED);
    assert.equal(calls.length, 0, `zero chamadas (${model})`);
  }
});

test("integrado (controle): execução não crítica do Guardian segue normalmente (uma chamada, reasoning none pela política)", async () => {
  const profile = await resolveGuardian(null);
  calls.length = 0;
  const result = await executeAsWorker(profile, { groundedContext: { outputs: [{ source: "sintético" }] }, provenance: "deterministic" });
  assert.ok(result);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].reasoningEffort, "none");
});

test("[achado — caracterização, não requisito] knowledgePolicy PERSISTIDA substitui a restrição do Guardian (gap de governança)", async () => {
  const profile = await resolveGuardian({
    agent: "guardian", name: "Guardian", model: "gpt-6-luna", systemPrompt: "persistido", tools: [],
    knowledgePolicy: { llmUsageMode: "grounded_reasoning", provenancePolicy: "optional", maskingPolicy: "required" },
  });
  assert.equal((profile.knowledgePolicy as { llmUsageMode?: string } | null | undefined)?.llmUsageMode, "grounded_reasoning",
    "getAgentProfile usa dbProfile.knowledgePolicy ?? snapshot do core: a política persistida prevalece");
  calls.length = 0;
  await executeAsWorker(profile, { criticalExecution: true });
  assert.equal(calls.length, 1, "com a política persistida substituída, a execução crítica chega ao provider");
});
