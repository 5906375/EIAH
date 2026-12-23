import { test } from "node:test";
import assert from "node:assert/strict";
import type { FrontDoorDiscoveryInterpretation, FrontDoorDiscoveryResult } from "@eiah/contracts";
import { detectLauncherRouteIntent, resolveLauncherEiahUnifiedMode, resolveLauncherTurnDecision } from "./chatLauncherEngine";
import { enrichLauncherDecisionWithFrontDoorDiscovery, resolveCostScope, type FrontDoorDiscoverySnapshot } from "./frontDoorDiscoveryEngine";
import { PRESENTATION_SNAPSHOT_VERSION, type MessagePresentationSnapshot } from "./chatPresentationSnapshot";
import { DISCOVERY_MAX_CLARIFICATIONS } from "./eiahDiscoveryContract";

/**
 * Etapa 1 — fronteira conversa × execução no tema "redução de custos" (offline; interpretações SINTÉTICAS, sem rede).
 * Cada caso exige: decisão explícita (nunca null), shouldCreateRun === false (estrito), continuidade verificável e
 * nenhuma promessa de capacidade indisponível. Não há roteamento por palavras-chave: o escopo decorre da interpretação
 * validada (intenção, objetivos, needsClarification, desfecho) e de escolhas canônicas confirmadas.
 */

const BASE: FrontDoorDiscoveryInterpretation = {
  intent: "solution_discovery", segment: "undeclared", profession: null, activity: null, objectives: [], needs: [], constraints: [], urgency: null, needsClarification: false, confidence: 0.9,
};
const META: FrontDoorDiscoveryResult["meta"] = {
  interpretationSource: "model", provider: "sintetico", modelRequested: "sintetico", modelUsed: "sintetico", requestId: null, completionId: null,
  inputTokens: null, outputTokens: null, latencyMs: null, attempts: 1, estimatedCostUsd: null, errorCategory: null,
};
const model = (interpretation: Partial<FrontDoorDiscoveryInterpretation>, outcome: FrontDoorDiscoveryResult["outcome"] = "interpreted"): FrontDoorDiscoveryResult =>
  ({ outcome, interpretation: { ...BASE, ...interpretation }, meta: META });
const unavailable: FrontDoorDiscoveryResult = { outcome: "unavailable", interpretation: null, meta: { ...META, interpretationSource: "none", provider: null, modelRequested: null, modelUsed: null, attempts: 0, errorCategory: "provider_unavailable" } };
const rejected: FrontDoorDiscoveryResult = { outcome: "invalid", interpretation: null, meta: { ...META, errorCategory: "schema_rejected" } };

const snapshotOf = (discovery: FrontDoorDiscoverySnapshot | null | undefined): MessagePresentationSnapshot => ({
  snapshotVersion: PRESENTATION_SNAPSHOT_VERSION, routeIntent: "help", showConfidence: false, provenanceMode: "none", signals: [], quickReplies: [], renderVariant: "simple_help",
  frontDoorDiscovery: discovery ?? null,
});

async function turn(input: string, result: FrontDoorDiscoveryResult | Error | null, previous: FrontDoorDiscoverySnapshot | null = null) {
  const routeIntent = detectLauncherRouteIntent(input, false);
  const eiahMode = resolveLauncherEiahUnifiedMode({ isUnifiedEiah: true, launcherTopic: undefined, routeIntent });
  const decision = await resolveLauncherTurnDecision({
    input, trimmedInput: input, routeIntent, proposalMode: false, isUnifiedEiah: true, eiahMode, agentProfile: null, catalogAgents: [], intentUnknown: true,
    confidence: 0.4, previousUserMessage: null, previousAssistantMessage: null, previousAssistantSnapshot: previous ? snapshotOf(previous) : null,
    accessContext: { tenantId: "tenant-sintetico", workspaceId: "workspace-sintetico", activeDomain: "core", installedProducts: [], entitlements: {} },
  });
  let calls = 0;
  const final = await enrichLauncherDecisionWithFrontDoorDiscovery(decision, async () => {
    calls++;
    if (result instanceof Error) throw result;
    return { data: result };
  });
  assert.ok(decision !== null, `${input}: decisão do turno definida`);
  assert.ok(final !== null, `${input}: decisão final definida`);
  assert.equal(final.shouldCreateRun, false, `${input}: sem run`);
  return { decision, final, calls, content: final.content ?? "", snapshot: final.frontDoorDiscovery ?? null, replies: final.resolvedQuickReplies ?? [] };
}

const COST_CHOICES = ["Custos do meu negócio", "Valor da minha assinatura da EIAH"];
const assertCostClarification = (r: Awaited<ReturnType<typeof turn>>) => {
  assert.equal(r.snapshot?.outcome, "clarify");
  assert.equal(r.snapshot?.status, "open");
  assert.match(r.content, /custos do seu negócio/);
  assert.match(r.content, /assinatura da EIAH/);
  assert.deepEqual(r.replies, COST_CHOICES);
  assert.doesNotMatch(r.content, /Interpretei sua mensagem|FinNexus/, "não recomenda nada antes do escopo");
};
/** FinNexus nunca aparece como disponível/instalado sem instalação (sem promessa de capacidade indisponível). */
const assertNoUnavailablePromise = (content: string) => {
  const line = content.split("\n").find((entry) => entry.includes("FinNexus")) ?? "";
  if (line) {
    assert.match(line, /no catálogo, não instalado neste workspace/);
    assert.doesNotMatch(line, /disponível na plataforma|instalado neste workspace_\s*$/);
  }
  assert.doesNotMatch(content, /(executei|instalei|ativei|contratei)\b/i);
};

test("C01 'Quero reduzir custos.': escopo indeterminado => esclarece negócio x assinatura", async () => {
  const r = await turn("Quero reduzir custos.", model({ objectives: ["cost_reduction"] }));
  assert.equal(r.calls, 1);
  assertCostClarification(r);
});

test("profissão sozinha não estabelece custos do negócio: 'Sou advogado e quero reduzir custos.' esclarece", async () => {
  const r = await turn("Sou advogado e quero reduzir custos.", model({ segment: "legal", profession: "Advogado", objectives: ["cost_reduction"] }));
  assert.equal(r.calls, 1);
  assertCostClarification(r);
});

test("despesas bancárias com objetivo profissional canônico (faturamento/finanças) => recomendação honesta, FinNexus não instalado", async () => {
  const r = await turn("Quero reduzir despesas bancárias.", model({ objectives: ["cost_reduction", "billing_finance"] }));
  assert.equal(r.calls, 1);
  assert.equal(r.snapshot?.outcome, "interpreted");
  assert.match(r.content, /redução de custos/);
  assert.match(r.content, /Diagnóstico automático de redução de custos do seu negócio: ainda não existe na EIAH/);
  assertNoUnavailablePromise(r.content);
});

test("fornecedores com apenas cost_reduction: o contrato não distingue o escopo => esclarece (limitação registrada)", async () => {
  const r = await turn("Quero reduzir custos com fornecedores.", model({ objectives: ["cost_reduction"], needs: ["reduzir custos com fornecedores"] }));
  assertCostClarification(r);
});

test("importação com objetivo profissional canônico => recomendação com estados reais (vertical não habilitada, preparação técnica)", async () => {
  const r = await turn("Quero reduzir custos de importação.", model({ segment: "logistics_comex", objectives: ["cost_reduction", "import_export_compliance"] }));
  assert.equal(r.snapshot?.outcome, "interpreted");
  assert.match(r.content, /vertical pública, não habilitada neste workspace|em preparação técnica, não ativado/);
  assertNoUnavailablePromise(r.content);
});

test("assinatura EIAH: commercial_question + cost_reduction é contraditório pelo contrato => esclarece (não presume)", async () => {
  const r = await turn("Quero reduzir o valor da assinatura EIAH.", model({ intent: "commercial_question", objectives: ["cost_reduction"] }, "route_existing"));
  assertCostClarification(r);
});

test("'Quanto custa a plataforma?': pergunta comercial da EIAH => resposta comercial canônica (coleta de uso), sem run", async () => {
  const r = await turn("Quanto custa a plataforma?", model({ intent: "commercial_question" }, "route_existing"));
  assert.equal(r.snapshot?.status, "closed");
  assert.equal(r.snapshot?.outcome, "route_existing");
  assert.match(r.content, /usuários|runs/i);
  assert.match(r.content, /Nada foi executado/);
  assert.ok(r.replies.length > 0 && r.replies.every((reply) => !COST_CHOICES.includes(reply)), "respostas do fluxo comercial (coleta de uso)");
});

test("resposta rápida 'Custos do meu negócio' no turno seguinte: escopo confirmado sem modelo, recomendação honesta", async () => {
  const first = await turn("Quero reduzir custos.", model({ objectives: ["cost_reduction"] }));
  const r = await turn("Custos do meu negócio", null, first.snapshot);
  assert.equal(r.calls, 0, "entrada canônica: sem nova interpretação");
  assert.equal(r.snapshot?.source, "canonical");
  assert.equal(r.snapshot?.costScope, "business");
  assert.match(r.content, /redução de custos/);
  assertNoUnavailablePromise(r.content);
});

test("resposta rápida 'Valor da minha assinatura da EIAH' no turno seguinte: resposta comercial canônica, sem run", async () => {
  const first = await turn("Quero reduzir custos.", model({ objectives: ["cost_reduction"] }));
  const r = await turn("Valor da minha assinatura da EIAH", null, first.snapshot);
  assert.equal(r.calls, 0);
  assert.equal(r.snapshot?.costScope, "eiah_subscription");
  assert.equal(r.snapshot?.status, "closed");
  assert.match(r.content, /Como reduzir custo mensal no EIAH/);
  assert.match(r.content, /Nada foi executado/);
});

test("contexto anterior confirmado (negócio) prevalece: nova menção a custos não repete a pergunta", async () => {
  const first = await turn("Quero reduzir custos.", model({ objectives: ["cost_reduction"] }));
  const confirmed = await turn("Custos do meu negócio", null, first.snapshot);
  const r = await turn("e o que mais dá para fazer para reduzir despesas?", model({ objectives: ["cost_reduction"] }), confirmed.snapshot);
  assert.equal(r.calls, 1);
  assert.doesNotMatch(r.content, /Você se refere aos custos do seu negócio/);
  assert.equal(r.snapshot?.outcome, "interpreted");
  assertNoUnavailablePromise(r.content);
});

test("limite de esclarecimentos esgotado com escopo ambíguo: opções explícitas, sem recomendação, sem laço", async () => {
  const exhaustedPrevious: FrontDoorDiscoverySnapshot = {
    status: "open", source: "model", outcome: "clarify", clarifications: DISCOVERY_MAX_CLARIFICATIONS,
    profile: { segment: "undeclared", profession: null, activity: null, objectives: ["cost_reduction"], needs: [], constraints: [], urgency: null, turns: 2 },
  };
  const r = await turn("ainda quero reduzir custos", model({ objectives: ["cost_reduction"] }), exhaustedPrevious);
  assert.match(r.content, /não vou recomendar nada por suposição/);
  assert.doesNotMatch(r.content, /Interpretei sua mensagem|FinNexus/);
  assert.deepEqual(r.replies, COST_CHOICES);
  assert.equal(r.snapshot?.clarifications, DISCOVERY_MAX_CLARIFICATIONS, "não incrementa além do limite");
});

test("limite de esclarecimentos esgotado (caso geral): sem recomendação automática", async () => {
  const exhaustedPrevious: FrontDoorDiscoverySnapshot = {
    status: "open", source: "model", outcome: "clarify", clarifications: DISCOVERY_MAX_CLARIFICATIONS,
    profile: { segment: "finance_accounting", profession: null, activity: null, objectives: ["billing_finance"], needs: [], constraints: [], urgency: null, turns: 2 },
  };
  const r = await turn("não sei bem", model({ intent: "needs_clarification", needsClarification: true, confidence: 0.3 }, "clarify"), exhaustedPrevious);
  assert.match(r.content, /não vou supor o que você precisa/);
  assert.doesNotMatch(r.content, /Interpretei sua mensagem|FinNexus/);
});

test("modelo indisponível e interpretação rejeitada: fallback seguro, sem autoridade nem recomendação inventada", async () => {
  for (const failure of [unavailable, rejected, new Error("rede indisponível")]) {
    const r = await turn("Quero reduzir custos.", failure);
    assert.equal(r.snapshot?.source, "fallback");
    assert.doesNotMatch(r.content, /Interpretei sua mensagem|FinNexus/);
  }
});

test("'Não quero executar nada, apenas analisar.': decisão explícita, sem run", async () => {
  const r = await turn("Não quero executar nada, apenas analisar.", model({ intent: "needs_clarification", needsClarification: true, confidence: 0.3 }, "clarify"));
  assert.equal(r.snapshot?.outcome, "clarify");
});

test("resolveCostScope: matriz estrutural (sem palavras-chave)", () => {
  const profile = (objectives: FrontDoorDiscoveryInterpretation["objectives"], extra: Partial<FrontDoorDiscoverySnapshot["profile"]> = {}) =>
    ({ segment: "undeclared" as const, profession: null, activity: null, objectives, needs: [], constraints: [], urgency: null, turns: 1, ...extra });
  const discovery = { intent: "solution_discovery", needsClarification: false };
  assert.equal(resolveCostScope({ interpretation: discovery, outcome: "interpreted", profile: profile(["cost_reduction"]), confirmed: null }), "ambiguous");
  assert.equal(resolveCostScope({ interpretation: discovery, outcome: "interpreted", profile: profile(["cost_reduction"], { segment: "legal", profession: "Advogado" }), confirmed: null }), "ambiguous");
  assert.equal(resolveCostScope({ interpretation: discovery, outcome: "interpreted", profile: profile(["cost_reduction", "billing_finance"]), confirmed: null }), "business");
  assert.equal(resolveCostScope({ interpretation: discovery, outcome: "interpreted", profile: profile(["cost_reduction", "platform_usage"]), confirmed: null }), "ambiguous");
  assert.equal(resolveCostScope({ interpretation: { ...discovery, needsClarification: true }, outcome: "interpreted", profile: profile(["cost_reduction", "billing_finance"]), confirmed: null }), "ambiguous");
  assert.equal(resolveCostScope({ interpretation: { intent: "commercial_question", needsClarification: false }, outcome: "interpreted", profile: profile(["cost_reduction", "billing_finance"]), confirmed: null }), "ambiguous");
  assert.equal(resolveCostScope({ interpretation: discovery, outcome: "clarify", profile: profile(["cost_reduction"]), confirmed: "eiah_subscription" }), "eiah_subscription");
  assert.equal(resolveCostScope({ interpretation: null, outcome: "interpreted", profile: profile(["cost_reduction"]), confirmed: null }), "ambiguous");
});
