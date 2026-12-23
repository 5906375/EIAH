import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { frontDoorDiscoveryRequestSchema, parseFrontDoorDiscoveryInterpretation, type FrontDoorDiscoveryInterpretation } from "@eiah/contracts";
import { LLMProviderError } from "@eiah/core/llm/LLMProviderError";
import { llmRegistry } from "@eiah/core/llm/LLMRegistry";
import type { ChatCompletionRequest } from "@eiah/core/llm/types";
import type { LLMProvider } from "@eiah/core/llm/LLMProvider";
import { StructuredOutputUnsupportedError, executeLlmStep } from "../orchestrator/llmExecutor";
import { FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT } from "../services/frontDoorDiscovery";
import { FRONT_DOOR_DISCOVERY_SYSTEM_PROMPT, buildFrontDoorDiscoveryPrompt } from "../services/frontDoorDiscovery";

// P3.2/P3.2.1 — integração com o runtime central REAL (executeLlmStep -> runCompletion -> LLMRegistry), com providers
// SINTÉTICOS e transporte de rede proibido. Nenhuma chamada externa, nenhum crédito.
//
// Isolamento: o LLMRegistry de produção só expõe register/get/has (sem remoção nem instância por teste) e NÃO é alterado.
// Por isso estes testes ficam neste arquivo, executado pelo node --test em PROCESSO PRÓPRIO (isolamento padrão por
// arquivo); o registro sintético morre com o processo. Guardas abaixo: falha se o processo não for filho isolado do
// runner ou se o registro já tiver qualquer nome real/sintético no início (contaminação ou execução compartilhada).
// O teste de transporte (retries=1 no envio HTTP) fica em packages/providers/tests/openai-transport-retries.test.ts.
// Cada caso registra um dublê sob o identificador canônico e restaura o sentinela ao terminar.

const LAWYER =
  "Sou advogado e gostaria de saber como a EIAH pode me ajudar a melhorar a produtividade do meu escritório, identificar oportunidades de automação e acompanhar mudanças na legislação. O que você recomenda para começar?";
const lawyerInterpretation: FrontDoorDiscoveryInterpretation = {
  intent: "solution_discovery",
  segment: "legal",
  profession: "advogado",
  activity: "escritório de advocacia",
  objectives: ["productivity", "process_automation", "regulatory_monitoring"],
  needs: ["ganhar produtividade no escritório"],
  constraints: [],
  urgency: null,
  needsClarification: false,
  confidence: 0.9,
};
const request = (message = LAWYER) => frontDoorDiscoveryRequestSchema.parse({ message, profile: null });

const REAL_PROVIDER_NAMES = ["openai", "anthropic", "gemini", "deepseek"];
// O sentinela detecta envios sem dublê configurado no processo isolado.
afterEach(() => { llmRegistry.register(OPENAI_SENTINEL); });
let sentinelCalls = 0;
const OPENAI_SENTINEL: LLMProvider = {
  name: "openai",
  chatCompletion: async () => {
    sentinelCalls++;
    throw new Error("fail-closed sentinel: real provider routing forbidden in this suite");
  },
};
const envKeys = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "LLM_RETRIES", "LLM_RETRY_DELAY_MS"];
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalHttpsRequest = https.request;

function restoreEnvironment() {
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
function restoreNetwork() {
  https.request = originalHttpsRequest;
}

before(async () => {
  try {
    assert.ok(process.env.NODE_TEST_CONTEXT, "esta suíte exige processo filho isolado do node --test (sem --test-isolation=none)");
    for (const name of REAL_PROVIDER_NAMES) {
      assert.equal(llmRegistry.has(name), false, `registro não está limpo no início do processo: ${name}`);
    }
    for (const key of envKeys) delete process.env[key];
    process.env.LLM_RETRIES = "3";
    process.env.LLM_RETRY_DELAY_MS = "0";
    llmRegistry.register(OPENAI_SENTINEL);
    https.request = (() => {
      throw new Error("Real provider transport forbidden in this suite");
    }) as typeof https.request;
  } catch (error) {
    restoreNetwork();
    restoreEnvironment();
    throw error;
  }
});

after(async () => {
  try {
    // Sem credenciais, nenhum provider real pode ter sido registrado pelo runtime central durante a suíte.
    // Nenhum provider real registrado: "openai" continua sendo o sentinela, nunca chamado; os demais nomes reais ausentes.
    assert.equal(llmRegistry.get("openai"), OPENAI_SENTINEL, "o sentinela foi substituído por outro provider");
    assert.equal(sentinelCalls, 0, "nenhuma chamada ao sentinela");
    for (const name of REAL_PROVIDER_NAMES.filter((item) => item !== "openai")) {
      assert.equal(llmRegistry.has(name), false, `provider real registrado na suíte: ${name}`);
    }
  } finally {
    restoreNetwork();
    restoreEnvironment();
  }
});

test("runtime central: executeLlmStep com retries=1 faz uma única tentativa e devolve identidade da completion", async () => {
  let attempts = 0;
  const seen: ChatCompletionRequest[] = [];
  llmRegistry.register({
    name: "openai",
    chatCompletion: async (req: ChatCompletionRequest) => {
      attempts++;
      seen.push(req);
      if (req.metadata?.failOnce && attempts === 1) {
        throw new LLMProviderError({ provider: "openai", model: req.model, providerType: "server_error", httpStatus: 503 });
      }
      return {
        id: "chatcmpl_synthetic_runtime",
        completionId: "chatcmpl_synthetic_runtime",
        requestId: "req_synthetic_runtime",
        output: JSON.stringify(lawyerInterpretation),
        raw: {},
        finishReason: "stop",
        provider: "openai",
        model: req.model,
        usage: { promptTokens: 650, completionTokens: 110, totalTokens: 760 },
      };
    },
  });
  const profile = { model: "openai:gpt-6-luna", maxTokens: 350, systemPrompt: FRONT_DOOR_DISCOVERY_SYSTEM_PROMPT, knowledgePolicy: { llmUsageMode: "open_reasoning_restricted" as const, maskingPolicy: "required" as const } };
  const response = await executeLlmStep({ profile, userPrompt: buildFrontDoorDiscoveryPrompt(request()), retries: 1, metadata: { source: "front-door-discovery-intake", maskSensitiveBeforeLlm: true } });
  assert.equal(attempts, 1);
  assert.equal(seen[0].retries, 1, "executeLlmStep repassa retries=1 ao runCompletion (transporte: packages/providers/tests/openai-transport-retries.test.ts)");
  assert.equal(response.completionId, "chatcmpl_synthetic_runtime");
  assert.equal(seen[0].maxTokens, 350);
  assert.equal(parseFrontDoorDiscoveryInterpretation(response.outputText)?.segment, "legal");

  attempts = 0;
  await assert.rejects(
    executeLlmStep({ profile, userPrompt: "x", retries: 1, metadata: { source: "front-door-discovery-intake", failOnce: true } }),
  );
  assert.equal(attempts, 1, "tentativa única: falha transitória não é repetida quando retries=1");
});

test("runtime central: reasoningEffort explícito e ausência no modelo legado", async () => {
  const seen: ChatCompletionRequest[] = [];
  llmRegistry.register({
    name: "openai",
    chatCompletion: async (req: ChatCompletionRequest) => {
      seen.push(req);
      return { id: "c", completionId: "c", output: JSON.stringify(lawyerInterpretation), raw: {}, finishReason: "stop", provider: "openai", model: "gpt-6-luna" };
    },
  });
  const base = { maxTokens: 350, systemPrompt: "s", knowledgePolicy: { maskingPolicy: "required" as const } };
  await executeLlmStep({ profile: { ...base, model: "openai:gpt-6-luna", reasoningEffort: "none" }, userPrompt: "x", retries: 1 });
  await executeLlmStep({ profile: { ...base, model: "openai:gpt-4.1" }, userPrompt: "x", retries: 1 });
  assert.equal(seen[0].reasoningEffort, "none");
  assert.equal("reasoningEffort" in seen[1], false);
});

test("P3.2.2 runtime central: saída estruturada obrigatória bloqueia ANTES do envio provider sem capacidade ou modelo excluído; legado intacto", async () => {
  const seen: ChatCompletionRequest[] = [];
  const reply = (provider: string) => async (req: ChatCompletionRequest) => {
    seen.push(req);
    return { id: "c", completionId: "c", output: JSON.stringify(lawyerInterpretation), raw: {}, finishReason: "stop", provider, model: req.model };
  };
  const noCap = { name: "openai", chatCompletion: reply("openai") };
  llmRegistry.register(noCap);
  const base = { maxTokens: 350, systemPrompt: "s", knowledgePolicy: { maskingPolicy: "required" as const } };
  await assert.rejects(executeLlmStep({ profile: { ...base, model: "openai:gpt-6-luna" }, userPrompt: "x", retries: 1, responseFormat: FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT }),
    (error) => error instanceof StructuredOutputUnsupportedError);
  llmRegistry.register({ ...noCap, capabilities: {
    structuredOutputs: ["json_schema_strict", "text"], structuredOutputsUnsupportedModelPrefixes: ["gpt-4.1"],
  } });
  await assert.rejects(executeLlmStep({ profile: { ...base, model: "openai:gpt-4.1" }, userPrompt: "x", retries: 1, responseFormat: FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT }),
    (error) => error instanceof StructuredOutputUnsupportedError);
  assert.equal(seen.length, 0, "nenhum envio ao adapter");
  const response = await executeLlmStep({ profile: { ...base, model: "openai:gpt-6-luna" }, userPrompt: "x", retries: 1, responseFormat: FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT });
  assert.deepEqual(seen[0].responseFormat, FRONT_DOOR_DISCOVERY_RESPONSE_FORMAT, "formato repassado ao adapter compatível");
  assert.equal(response.finishReason, "stop");
  llmRegistry.register(noCap);
  await executeLlmStep({ profile: { ...base, model: "openai:gpt-6-luna" }, userPrompt: "x", retries: 1 });
  assert.equal("responseFormat" in seen[1], false, "consumidor legado sem saída estruturada segue funcionando");
});
