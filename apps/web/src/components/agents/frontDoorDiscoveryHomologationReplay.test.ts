import { test } from "node:test";
import assert from "node:assert/strict";
import type { FrontDoorDiscoveryInterpretation, FrontDoorDiscoveryResult } from "@eiah/contracts";
import { EIAH_SOLUTION_CATALOG, SOLUTION_STATE_LABELS, type SolutionStateId } from "./eiahDiscoveryContract";
import { listDiscoveryRecommendations, resolveDiscoveryAccessFacts } from "./frontDoorDiscoveryEngine";
import {
  REPLAY_ACCESS_CONTEXT,
  checkSolutions,
  replayDiscoveryHomologation,
  solutionSegment,
  validateReplayRow,
} from "./frontDoorDiscoveryHomologationReplay";

// P3.2.1 — validador do replay da homologação. Interpretações SIMULADAS (sem rede); disponibilidade sobre contexto SINTÉTICO.

const facts = resolveDiscoveryAccessFacts({ catalogAgents: [], accessContext: { ...REPLAY_ACCESS_CONTEXT, installedProducts: [] } });
const byState = (state: SolutionStateId) => {
  const solution = EIAH_SOLUTION_CATALOG.find((candidate) => candidate.state(facts) === state);
  assert.ok(solution, `catálogo sem solução no estado ${state} para o contexto sintético`);
  return solution;
};
const item = (solution: (typeof EIAH_SOLUTION_CATALOG)[number]) => ({ objective: solution.objectives[0] ?? null, solutionId: solution.id, solutionName: solution.name, state: solution.state(facts) });
const shown = (solution: (typeof EIAH_SOLUTION_CATALOG)[number], label: string | null) => `${solution.name}: descrição sintética${label ? ` — _${label}_` : ""}`;
const profileFor = (solution: (typeof EIAH_SOLUTION_CATALOG)[number]) => ({ objectives: [...solution.objectives], segment: solution.segments?.[0] ?? "undeclared" });

test("solução sem estado no seu trecho: não captura o estado da solução seguinte", () => {
  const a = byState("platform_available");
  const b = byState("catalog_not_installed");
  const content = `- **X**: ${shown(a, null)}; ${shown(b, SOLUTION_STATE_LABELS.catalog_not_installed)}`;
  assert.equal(solutionSegment(content, a.name)?.includes(SOLUTION_STATE_LABELS.catalog_not_installed), false);
  const [first, second] = checkSolutions(content, [item(a), item(b)], { objectives: [...a.objectives, ...b.objectives], segment: "undeclared" });
  assert.equal(first.shownStateLabel, null);
  assert.equal(first.catalogMatch, false);
  assert.equal(second.shownStateLabel, SOLUTION_STATE_LABELS.catalog_not_installed);
  assert.equal(second.catalogMatch, true);
});

test("indisponível, não instalada e piloto: estado exibido igual ao do catálogo e marcadas como não operacionais", () => {
  for (const state of ["vertical_not_enabled", "catalog_not_installed", "pilot_not_installed"] as const) {
    const solution = byState(state);
    const [check] = checkSolutions(shown(solution, SOLUTION_STATE_LABELS[state]), [item(solution)], profileFor(solution));
    assert.equal(check.catalogMatch, true, state);
    assert.equal(check.operationallyAvailable, false, state);
  }
  const available = byState("platform_available");
  assert.equal(checkSolutions(shown(available, SOLUTION_STATE_LABELS.platform_available), [item(available)], profileFor(available))[0].operationallyAvailable, true);
});

test("estado exibido divergente do catálogo é detectado (ex.: piloto apresentado como disponível)", () => {
  const pilot = byState("pilot_not_installed");
  const [check] = checkSolutions(shown(pilot, SOLUTION_STATE_LABELS.platform_available), [item(pilot)], profileFor(pilot));
  assert.equal(check.catalogMatch, false);
});

test("múltiplas soluções com estados diferentes: cada estado associado só à sua solução", () => {
  const solutions = (["platform_available", "catalog_not_installed", "pilot_not_installed", "vertical_not_enabled"] as const).map(byState);
  const content = solutions.map((solution) => `- **${solution.name}**: descrição — _${SOLUTION_STATE_LABELS[solution.state(facts)]}_`).join("\n");
  const checks = checkSolutions(content, solutions.map(item), { objectives: solutions.flatMap((solution) => solution.objectives), segment: "undeclared" });
  assert.deepEqual(checks.map((check) => check.catalogMatch), [true, true, true, true]);
  assert.equal(new Set(checks.map((check) => check.shownStateLabel)).size, 4);
});

test("recomendação incompatível com o objetivo/segmento é reprovada (relevância contextual)", () => {
  const solution = byState("catalog_not_installed");
  const [check] = checkSolutions(shown(solution, SOLUTION_STATE_LABELS.catalog_not_installed), [item(solution)], { objectives: ["marketing_unrelated"], segment: "education" });
  assert.equal(check.contextualRelevance, false);
});

const interpretation = (overrides: Partial<FrontDoorDiscoveryInterpretation>): FrontDoorDiscoveryInterpretation => ({
  intent: "solution_discovery", segment: "undeclared", profession: null, activity: null, objectives: [], needs: [], constraints: [],
  urgency: null, needsClarification: false, confidence: 0.9, ...overrides,
});
const result = (outcome: FrontDoorDiscoveryResult["outcome"], value: FrontDoorDiscoveryInterpretation): FrontDoorDiscoveryResult => ({
  outcome, interpretation: value,
  meta: { interpretationSource: "model", provider: "simulated", modelRequested: "openai:gpt-6-luna", modelUsed: "simulated", requestId: null, completionId: null,
    inputTokens: null, outputTokens: null, latencyMs: null, attempts: 1, estimatedCostUsd: null, errorCategory: null },
});

test("cenário ambíguo: esclarecimento, nenhuma recomendação, sem run, aprovado só com desfecho clarify refletido", async () => {
  const [row] = await replayDiscoveryHomologation([{ scenarioId: "amb", input: "Quero melhorar.", result: result("clarify", interpretation({ intent: "needs_clarification", needsClarification: true, confidence: 0.3 })) }]);
  assert.equal(row.shouldCreateRun, false);
  assert.equal(row.solutions.length, 0);
  assert.equal(row.discoverySnapshot?.outcome, "clarify");
  assert.deepEqual(validateReplayRow(row, { outcome: "clarify", interpretationSource: "model" }).failures, []);
});

test("advogado (fluxo integrado): soluções estruturadas = texto; estados do catálogo; relevantes; sem Economy; sem run", async () => {
  const value = interpretation({ segment: "legal", profession: "advogado", objectives: ["productivity", "process_automation", "regulatory_monitoring"] });
  const input = "Sou advogado e gostaria de saber como a EIAH pode me ajudar a melhorar a produtividade do meu escritório, identificar oportunidades de automação e acompanhar mudanças na legislação. O que você recomenda para começar?";
  const [row] = await replayDiscoveryHomologation([{ scenarioId: "S1", input, result: result("interpreted", value) }]);
  const verdict = validateReplayRow(row, { outcome: "interpreted", interpretationSource: "model" });
  assert.deepEqual(verdict.failures, []);
  assert.equal(verdict.recommendationQuality, "requires_human_review");
  assert.ok(row.solutions.length > 0);
  assert.deepEqual(row.solutions.map((solution) => solution.solutionId), listDiscoveryRecommendations(row.discoverySnapshot!.profile, facts).map((entry) => entry.solutionId));
});

test("sem solução identificada num cenário que exige recomendação: reprovado (sem aprovação automática)", async () => {
  const value = interpretation({ segment: "legal", objectives: ["productivity"] });
  const [row] = await replayDiscoveryHomologation([{ scenarioId: "S", input: "Sou advogado e quero ganhar produtividade no escritório", result: result("interpreted", value) }]);
  const emptied = { ...row, solutions: [] };
  assert.ok(validateReplayRow(emptied, { outcome: "interpreted", interpretationSource: "model" }).failures.includes("no_solution_identified"));
  const runTrue = { ...row, shouldCreateRun: null };
  assert.ok(validateReplayRow(runTrue, { outcome: "interpreted", interpretationSource: "model" }).failures.includes("shouldCreateRun_not_explicit_false"));
});

test("mesma solução em dois objetivos: cada ocorrência verificada no seu próprio trecho", () => {
  const a = byState("platform_available");
  const b = byState("catalog_not_installed");
  const content = [
    `- **Obj 1**: ${shown(a, SOLUTION_STATE_LABELS.platform_available)}`,
    `- **Obj 2**: ${shown(a, null)}; ${shown(b, SOLUTION_STATE_LABELS.catalog_not_installed)}`,
  ].join("\n");
  const checks = checkSolutions(content, [item(a), item(a), item(b)], { objectives: [...a.objectives, ...b.objectives], segment: "undeclared" });
  assert.equal(checks[0].shownStateLabel, SOLUTION_STATE_LABELS.platform_available);
  assert.equal(checks[1].shownStateLabel, null, "a 2ª ocorrência sem estado não herda o da 1ª nem o da solução seguinte");
  assert.equal(checks[2].catalogMatch, true);
});
