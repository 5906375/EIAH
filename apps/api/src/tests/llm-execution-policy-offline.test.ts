import assert from "node:assert/strict";
import test from "node:test";
import { executeLlmStep, type LlmExecutorParams } from "../orchestrator/llmExecutor";

// Usa um destino fictício sem registro. Cada rejeição deve ocorrer na política do executor.
function run(knowledgePolicy: NonNullable<LlmExecutorParams["profile"]["knowledgePolicy"]>, metadata: Record<string, unknown>) {
  return executeLlmStep({
    profile: { model: "offline:policy-test", systemPrompt: "synthetic", knowledgePolicy },
    userPrompt: "synthetic",
    metadata,
  });
}

test("execução crítica recusa LLM externo em todos os marcadores reconhecidos", async () => {
  for (const marker of [{ criticalExecution: true }, { approvalRequired: true }, { txIdRequired: true }, { tier: "HIGH" }]) {
    await assert.rejects(run({ llmUsageMode: "disallowed_for_critical_execution" }, marker),
      /knowledge_policy\.blocked: external LLM disallowed for critical execution/);
  }
});

test("execução crítica exige proveniência quando a política a torna obrigatória", async () => {
  for (const llmUsageMode of ["grounded_reasoning", "format_only"] as const) {
    await assert.rejects(run({ llmUsageMode, provenancePolicy: "required" }, { criticalExecution: true }),
      /knowledge_policy\.blocked: grounded provenance required before LLM/);
  }
});

test("agente determinístico sem resposta local não recorre ao LLM", async () => {
  await assert.rejects(run({ llmUsageMode: "none" }, {}),
    /knowledge_policy\.blocked: deterministic-only agent requires deterministicResponse/);
});
