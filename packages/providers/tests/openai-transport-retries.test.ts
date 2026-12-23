import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { Response } from "node-fetch";
import { OpenAIProvider } from "../src/OpenAIProvider";
import { llmRegistry } from "@eiah/core/llm/LLMRegistry";
import { runCompletion } from "@eiah/core/llm/completionEngine";
import { isLLMProviderError } from "@eiah/core/llm/LLMProviderError";
import type { LLMProvider } from "@eiah/core/llm/LLMProvider";

// P3.2.1 — política de tentativa única no TRANSPORTE. Movido de apps/api/src/tests/front-door-discovery-runtime.test.ts:
// o gate provider-boundary-enforcement proíbe (corretamente) importar adapters de fornecedor em apps/api/src e apps/web/src.
// Aqui, no pacote do adapter, o teste usa o adapter OpenAI REAL com transporte SINTÉTICO (HTTP 503 repetível), através do
// motor central runCompletion — onde `retries` e o padrão global LLM_RETRIES são aplicados. Rede real proibida.
// A cadeia executeLlmStep -> runCompletion(retries=1) é coberta em apps/api/src/tests/front-door-discovery-runtime.test.ts.
//
// Isolamento: o LLMRegistry de produção não oferece remoção; este arquivo roda em processo próprio do node --test e o
// adapter real é registrado só sob nome sintético exclusivo, por delegação (sem alterar o registro nem o adapter).

const SYNTHETIC_PROVIDER_TRANSPORT = "synthetic-p321-transport";
const REAL_PROVIDER_NAMES = ["openai", "anthropic", "gemini", "deepseek"];
const envKeys = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "LLM_RETRIES", "LLM_RETRY_DELAY_MS"];
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
const originalHttpsRequest = https.request;
let externalAttempts = 0;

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
    for (const name of [...REAL_PROVIDER_NAMES, SYNTHETIC_PROVIDER_TRANSPORT]) {
      assert.equal(llmRegistry.has(name), false, `registro não está limpo no início do processo: ${name}`);
    }
    for (const key of envKeys) delete process.env[key];
    process.env.LLM_RETRIES = "3";
    process.env.LLM_RETRY_DELAY_MS = "0";
    https.request = (() => {
      externalAttempts++;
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
    assert.equal(externalAttempts, 0, "nenhuma tentativa de rede real");
    for (const name of REAL_PROVIDER_NAMES) assert.equal(llmRegistry.has(name), false, `provider real registrado na suíte: ${name}`);
  } finally {
    restoreNetwork();
    restoreEnvironment();
  }
});

test("transporte: retries=1 com falha repetível simulada (HTTP 503) = exatamente UM envio; controle LLM_RETRIES=3 = três", async () => {
  assert.equal(process.env.LLM_RETRIES, "3", "premissa: o padrão global repetiria");
  let transportCalls = 0;
  const transport: NonNullable<ConstructorParameters<typeof OpenAIProvider>[1]> = async () => {
    transportCalls++;
    return new Response(JSON.stringify({ error: { type: "server_error", message: "falha sintética" } }), { status: 503, headers: { "x-request-id": "req_sintetico_503" } });
  };
  // Adapter OpenAI REAL com transporte sintético, exposto sob nome exclusivo por delegação (não ocupa "openai").
  const adapter = new OpenAIProvider("synthetic-test-only", transport);
  const synthetic: LLMProvider = { name: SYNTHETIC_PROVIDER_TRANSPORT, chatCompletion: (req) => adapter.chatCompletion(req) };
  llmRegistry.register(synthetic);
  const request = { model: `${SYNTHETIC_PROVIDER_TRANSPORT}:gpt-6-luna`, messages: [{ role: "user" as const, content: "x" }], maxTokens: 350, reasoningEffort: "none" as const };
  await assert.rejects(runCompletion({ ...request, retries: 1 }), (error) => {
    assert.ok(isLLMProviderError(error));
    assert.equal(error.diagnostic.retryable, true, "a falha é repetível: só a política retries=1 impede a repetição");
    assert.equal(error.diagnostic.httpStatus, 503);
    return true;
  });
  assert.equal(transportCalls, 1, "exatamente uma tentativa total no transporte");

  // Controle: sem retries explícito, o mesmo transporte É repetido pelo padrão global (prova que o teste distingue).
  transportCalls = 0;
  await assert.rejects(runCompletion(request));
  assert.equal(transportCalls, 3);
});
