import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { Response } from "node-fetch";
import { OpenAIProvider } from "../src/OpenAIProvider";

// P3.2.1 — opt-in de esforço de raciocínio no adapter OpenAI. Transporte SINTÉTICO (nenhuma rede, nenhum crédito).
// Prova: sem `reasoningEffort` o corpo é o legado (byte a byte); com ele, `reasoning_effort` + `max_completion_tokens`
// e sem campos de amostragem (documentação oficial: max_tokens é obsoleto e recusado por modelos de raciocínio).

type Transport = NonNullable<ConstructorParameters<typeof OpenAIProvider>[1]>;
const ok = { id: "chatcmpl_sintetico", model: "gpt-6-luna", choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
const messages = [{ role: "user" as const, content: "dados sintéticos" }];

let restore: (() => void) | undefined;
before(() => {
  const original = https.request;
  https.request = (() => { throw new Error("Real provider transport forbidden in this suite"); }) as typeof https.request;
  restore = () => { https.request = original; };
});
after(() => restore?.());

function capture() {
  const bodies: string[] = [];
  const transport: Transport = async (_url, init) => {
    bodies.push(String(init?.body));
    return new Response(JSON.stringify(ok), { status: 200, headers: { "x-request-id": "req_sintetico" } });
  };
  return { bodies, provider: new OpenAIProvider("synthetic-test-only", transport) };
}

test("sem reasoningEffort: corpo legado inalterado (temperature, max_tokens, top_p)", async () => {
  const { bodies, provider } = capture();
  await provider.chatCompletion({ model: "openai:gpt-4.1", messages, maxTokens: 350 });
  assert.equal(bodies[0], JSON.stringify({ model: "gpt-4.1", messages, temperature: 0.7, max_tokens: 350, top_p: undefined }));
});

test("com reasoningEffort: reasoning_effort + max_completion_tokens, sem amostragem; identificadores preservados", async () => {
  const { bodies, provider } = capture();
  const res = await provider.chatCompletion({ model: "openai:gpt-6-luna", messages, maxTokens: 350, temperature: 0.2, topP: 0.5, reasoningEffort: "none" });
  const body = JSON.parse(bodies[0]);
  assert.deepEqual(Object.keys(body).sort(), ["max_completion_tokens", "messages", "model", "reasoning_effort"]);
  assert.equal(body.model, "gpt-6-luna");
  assert.equal(body.max_completion_tokens, 350);
  assert.equal(body.reasoning_effort, "none");
  assert.equal(res.completionId, "chatcmpl_sintetico");
  assert.equal(res.providerRequestId, "req_sintetico");
  assert.equal(res.modelUsed, "gpt-6-luna");
  assert.deepEqual(res.usage, { promptTokens: 10, completionTokens: 5, cachedTokens: undefined, totalTokens: 15 });
});
