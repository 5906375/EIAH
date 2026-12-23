import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { Response } from "node-fetch";
import { OpenAIProvider } from "../src/OpenAIProvider";
import { isLLMProviderError } from "@eiah/core/llm/LLMProviderError";
import type { StructuredResponseFormat } from "@eiah/core/llm/types";

// P3.2.2 — Structured Outputs no adapter OpenAI (Chat Completions). Transporte SINTÉTICO: nenhuma rede, nenhum crédito.

type Transport = NonNullable<ConstructorParameters<typeof OpenAIProvider>[1]>;
const messages = [{ role: "user" as const, content: "dados sintéticos" }];
const format: StructuredResponseFormat = {
  kind: "json_schema", name: "front_door_discovery", version: "front_door_discovery.v1", strict: true, required: true,
  onUnsupported: "fail_before_send", purpose: "front_door_discovery",
  schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false },
};
let restore: (() => void) | undefined;
before(() => {
  const original = https.request;
  https.request = (() => { throw new Error("Real provider transport forbidden in this suite"); }) as typeof https.request;
  restore = () => { https.request = original; };
});
after(() => restore?.());

function adapter(payload: unknown, headers: Record<string, string> = { "x-request-id": "req_http_SINTETICO" }) {
  const bodies: string[] = [];
  const transport: Transport = async (_url, init) => {
    bodies.push(String(init?.body));
    return new Response(JSON.stringify(payload), { status: 200, headers });
  };
  return { bodies, provider: new OpenAIProvider("synthetic-test-only", transport) };
}
const ok = (message: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: "chatcmpl_SINTETICO", model: "gpt-6-luna",
  choices: [{ message, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }, ...extra });

test("capacidades: só as implementadas (json_schema_strict e texto); fine-tuned excluído", () => {
  const { provider } = adapter(ok({ content: "{}" }));
  assert.deepEqual([...provider.capabilities.structuredOutputs], ["json_schema_strict", "text"]);
  assert.equal((provider.capabilities.structuredOutputs as readonly string[]).includes("json_mode"), false);
  assert.deepEqual([...provider.capabilities.structuredOutputsUnsupportedModelPrefixes], ["ft:"]);
});

test("corpo: response_format json_schema estrito SOMENTE quando solicitado; legado inalterado nos dois ramos", async () => {
  const legacy = adapter(ok({ content: "{}" }));
  await legacy.provider.chatCompletion({ model: "openai:gpt-4.1", messages, maxTokens: 350 });
  assert.equal(legacy.bodies[0], JSON.stringify({ model: "gpt-4.1", messages, temperature: 0.7, max_tokens: 350, top_p: undefined }));
  const effortOnly = adapter(ok({ content: "{}" }));
  await effortOnly.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, maxTokens: 350, reasoningEffort: "none" });
  assert.deepEqual(Object.keys(JSON.parse(effortOnly.bodies[0])).sort(), ["max_completion_tokens", "messages", "model", "reasoning_effort"]);
  const structured = adapter(ok({ content: "{\"a\":\"x\"}" }));
  await structured.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, maxTokens: 350, reasoningEffort: "none", temperature: 0.2, responseFormat: format });
  const body = JSON.parse(structured.bodies[0]);
  assert.deepEqual(Object.keys(body).sort(), ["max_completion_tokens", "messages", "model", "reasoning_effort", "response_format"]);
  assert.deepEqual(body.response_format, { type: "json_schema", json_schema: { name: "front_door_discovery", strict: true, schema: format.schema } });
  assert.equal("temperature" in body, false, "sem temperature quando reasoning_effort é enviado");
});

test("resposta estruturada: identificadores distintos, finish_reason e tokens (ausente != zero)", async () => {
  const withReasoning = adapter(ok({ content: "{\"a\":\"x\"}" }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 0 } } }));
  const res = await withReasoning.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format });
  assert.equal(res.completionId, "chatcmpl_SINTETICO");
  assert.equal(res.providerRequestId, "req_http_SINTETICO");
  assert.notEqual(res.completionId, res.providerRequestId);
  assert.equal(res.finishReason, "stop");
  assert.equal(res.usage?.reasoningTokens, 0, "zero informado permanece zero");
  assert.equal(res.refusal, false);
  const without = adapter(ok({ content: "{\"a\":\"x\"}" }));
  const res2 = await without.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format });
  assert.equal("reasoningTokens" in (res2.usage ?? {}), false, "ausente permanece ausente");
  const legacy = adapter(ok({ content: "texto" }));
  const res3 = await legacy.provider.chatCompletion({ model: "openai:gpt-4.1", messages });
  assert.equal("refusal" in res3, false, "consumidor legado sem campo novo");
});

test("resposta estruturada: recusa explícita (texto não propagado em output); conteúdo nulo/vazio volta como vazio", async () => {
  const refusal = adapter(ok({ content: null, refusal: "Não posso ajudar com isso." }));
  const r = await refusal.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format });
  assert.equal(r.refusal, true);
  assert.equal(r.output, "");
  assert.doesNotMatch(JSON.stringify({ output: r.output, refusal: r.refusal }), /Não posso/);
  for (const content of [null, ""]) {
    const empty = adapter(ok({ content }));
    const e = await empty.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format });
    assert.deepEqual([e.output, e.refusal], ["", false]);
  }
  const length = adapter({ ...ok({ content: "{\"a\":" }), choices: [{ message: { content: "{\"a\":" }, finish_reason: "length" }] });
  const l = await length.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format });
  assert.equal(l.finishReason, "length");
  const filtered = adapter({ ...ok({ content: null }), choices: [{ message: { content: null }, finish_reason: "content_filter" }] });
  assert.equal((await filtered.provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format })).finishReason, "content_filter");
});

test("resposta estruturada: falhas estruturais viram erro do provider com código distinto (não texto vazio)", async () => {
  for (const [payload, code] of [
    [{ id: "c", choices: [] }, "no_choices"],
    [{ id: "c" }, "no_choices"],
    [{ id: "c", choices: [null] }, "invalid_choice"],
    [{ id: "c", choices: [{ finish_reason: "stop" }] }, "missing_message"],
    [{ id: "c", choices: [{ message: { content: [{ type: "text", text: "x" }] }, finish_reason: "stop" }] }, "unexpected_content_type"],
  ] as const) {
    const { provider } = adapter(payload);
    await assert.rejects(provider.chatCompletion({ model: "openai:gpt-6-luna", messages, responseFormat: format }), (error) => {
      assert.ok(isLLMProviderError(error));
      assert.equal(error.diagnostic.category, "invalid_response");
      assert.equal(error.diagnostic.code, code);
      return true;
    });
  }
  // Legado: conteúdo vazio continua erro (comportamento anterior preservado).
  const legacy = adapter(ok({ content: "" }));
  await assert.rejects(legacy.provider.chatCompletion({ model: "openai:gpt-4.1", messages }), (error) => isLLMProviderError(error));
});
