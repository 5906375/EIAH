import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DISCOVERY_LIST_ITEM_MAX_CHARS,
  DISCOVERY_OBJECTIVES,
  frontDoorDiscoveryResultSchema,
  type FrontDoorDiscoveryInterpretation,
  type FrontDoorDiscoveryResult,
} from "@eiah/contracts";
import { replayDiscoveryHomologation } from "./frontDoorDiscoveryHomologationReplay";
import {
  ACCESS_NO_INSTALLATIONS,
  contentWithoutLiteralNeeds,
  evaluateAutomatic,
  HUMAN_CRITERIA,
  humanCriteriaPending,
  runEvaluationCase,
  summarizeCase,
  type AccessScenario,
  type EvaluationCase,
  type ObservedTurn,
} from "./frontDoorDiscoveryEvaluation.testkit";

/**
 * P3.2.3 — FATIA 3a: LINHA DE BASE E MATRIZ DE AVALIAÇÃO OFFLINE (sem mudança funcional).
 *
 * Quatro tipos de teste, nomeados pelo prefixo:
 *   [avaliador]        verifica que a matriz MEDE corretamente (permanente);
 *   [proveniência]     fixture real íntegra e ligada à evidência original (permanente);
 *   [requisito]        propriedade crítica que vale hoje e em qualquer versão futura (governança, catálogo, sem run);
 *   [caracterização 3a] registra o comportamento ATUAL; não é requisito: retirar/atualizar quando o compositor mudar (3b+);
 *   [aceitação futura] critério da solução futura: executado como TODO (reportado, não reprova a suíte).
 * Defeitos conhecidos são MEDIDOS e reportados; nunca viram expectativa de regressão.
 * Relatório: definir EIAH_P323_BASELINE_OUT=<arquivo novo> grava a matriz observada (instrumentação só de teste).
 */

const FIXTURE_PATH = resolve("apps/web/src/components/agents/__fixtures__/frontDoorDiscovery.p322-s1-real.json");
type RealFixture = {
  fixtureId: string;
  nature: "REAL";
  provenance: { homologationResultsFile: string; homologationResultsSha256: string; engineReplayFile: string; engineReplaySha256: string; authorizationId: string;
    inference: { completionId: string; requestId: string; schemaVersion: string; modelUsed: string }; contractVersions: { semanticSchema: string; eiahDiscoveryContract: string } };
  scenarioId: string;
  input: string;
  result: unknown;
  observedEngineOutput: { kindFinal: string; shouldCreateRun: boolean; quickReplies: string[]; content: string; contentSha256: string };
};
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as RealFixture;
const realResult: FrontDoorDiscoveryResult = frontDoorDiscoveryResultSchema.parse(fixture.result);
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

// ---------------------------------------------------------------------------------------------------------------------
// Casos SINTÉTICOS: interpretações plausíveis escritas para exercitar a matriz. NÃO são saída de modelo.

const SYNTHETIC_META: FrontDoorDiscoveryResult["meta"] = {
  interpretationSource: "model",
  provider: "sintetico-p323",
  modelRequested: "sintetico-p323",
  modelUsed: "sintetico-p323",
  requestId: null,
  completionId: null,
  inputTokens: null,
  outputTokens: null,
  latencyMs: null,
  attempts: 1,
  estimatedCostUsd: null,
  errorCategory: null,
};
const BASE: FrontDoorDiscoveryInterpretation = {
  intent: "solution_discovery", segment: "undeclared", profession: null, activity: null, objectives: [], needs: [], constraints: [], urgency: null, needsClarification: false, confidence: 0.9,
};
const synthetic = (interpretation: Partial<FrontDoorDiscoveryInterpretation>, outcome: FrontDoorDiscoveryResult["outcome"] = "interpreted"): FrontDoorDiscoveryResult =>
  frontDoorDiscoveryResultSchema.parse({ outcome, interpretation: { ...BASE, ...interpretation }, meta: SYNTHETIC_META });

const ACCESS_IMOB_INSTALLED: AccessScenario = {
  label: "synthetic_imob_installed",
  catalogAgents: [],
  accessContext: { tenantId: "tenant-sintetico", workspaceId: "workspace-sintetico", activeDomain: "core", installedProducts: ["IMOB"], entitlements: { IMOB_INSTALLED: true, REAL_ESTATE_CORE: true } },
};
const ACCESS_FINNEXUS_INSTALLED: AccessScenario = { label: "synthetic_finnexus_installed", catalogAgents: [{ id: "FinNexus", name: "FinNexus" }], accessContext: ACCESS_NO_INSTALLATIONS.accessContext };
const ACCESS_MEMBER_WITHOUT_PERMISSIONS: AccessScenario = {
  label: "synthetic_workspace_member_without_permissions",
  catalogAgents: [],
  accessContext: { tenantId: "tenant-sintetico", workspaceId: "workspace-sintetico", activeDomain: "core", installedProducts: [], entitlements: {}, roleProfile: "workspace_member" },
};

const LAWYER_SAME_PROFILE = { segment: "legal", profession: "Advogado", objectives: ["productivity", "document_work"] } as const;

const CASES: EvaluationCase[] = [
  { caseId: "S1-real", nature: "REAL", category: "advocacia (real, needs incompleto)", purpose: "linha de base real P3.2.2 preservada", input: fixture.input, result: realResult, access: ACCESS_NO_INSTALLATIONS },
  { caseId: "adv-documental", nature: "SYNTHETIC", category: "advocacia — organização documental", purpose: "mesmo segmento/objetivos que os outros dois advogados; needs diferente",
    input: "Sou advogado e quero organizar melhor os documentos dos casos do escritório",
    result: synthetic({ ...LAWYER_SAME_PROFILE, objectives: [...LAWYER_SAME_PROFILE.objectives], needs: ["organizar os documentos dos casos do escritório"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "adv-processos", nature: "SYNTHETIC", category: "advocacia — acompanhamento de processos", purpose: "não há objetivo canônico para acompanhamento processual; só o texto livre distingue",
    input: "Sou advogado e preciso acompanhar melhor o andamento dos processos dos meus clientes",
    result: synthetic({ ...LAWYER_SAME_PROFILE, objectives: [...LAWYER_SAME_PROFILE.objectives], needs: ["acompanhar o andamento dos processos dos clientes"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "adv-contratos", nature: "SYNTHETIC", category: "advocacia — revisão contratual", purpose: "revisão contratual com o mesmo perfil estruturado",
    input: "Sou advogado e passo muito tempo revisando contratos dos clientes do escritório",
    result: synthetic({ ...LAWYER_SAME_PROFILE, objectives: [...LAWYER_SAME_PROFILE.objectives], needs: ["revisar contratos dos clientes com mais agilidade"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "corretor-sem-imob", nature: "SYNTHETIC", category: "mercado imobiliário (IMOB não instalado)", purpose: "piloto não instalado",
    input: "Sou corretor de imóveis e quero acompanhar melhor meus clientes e oportunidades",
    result: synthetic({ segment: "real_estate", profession: "Corretor de imóveis", objectives: ["real_estate_operations", "sales_growth"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "corretor-com-imob", nature: "SYNTHETIC", category: "mercado imobiliário (IMOB instalado)", purpose: "disponibilidade por contexto: piloto instalado",
    input: "Sou corretor de imóveis e quero acompanhar melhor meus clientes e oportunidades",
    result: synthetic({ segment: "real_estate", profession: "Corretor de imóveis", objectives: ["real_estate_operations", "sales_growth"] }), access: ACCESS_IMOB_INSTALLED },
  { caseId: "importador", nature: "SYNTHETIC", category: "logística e comércio exterior", purpose: "vertical não habilitada e capacidade em preparação técnica",
    input: "Sou importador e preciso me preparar para a DUIMP nas próximas operações",
    result: synthetic({ segment: "logistics_comex", profession: "Importador", objectives: ["import_export_compliance"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "contador", nature: "SYNTHETIC", category: "contabilidade (especialista não instalado)", purpose: "especialista do catálogo não instalado",
    input: "Sou contador e quero organizar o faturamento e a conciliação dos meus clientes",
    result: synthetic({ segment: "finance_accounting", profession: "Contador", objectives: ["billing_finance", "productivity"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "contador-finnexus", nature: "SYNTHETIC", category: "contabilidade (especialista instalado)", purpose: "disponibilidade por contexto: especialista instalado",
    input: "Sou contador e quero organizar o faturamento e a conciliação dos meus clientes",
    result: synthetic({ segment: "finance_accounting", profession: "Contador", objectives: ["billing_finance", "productivity"] }), access: ACCESS_FINNEXUS_INSTALLED },
  { caseId: "empresa-generica", nature: "SYNTHETIC", category: "empresa com atividade genérica", purpose: "segmento genérico sem vertical",
    input: "Tenho uma empresa de serviços e quero atender melhor meus clientes e ganhar tempo",
    result: synthetic({ segment: "services", activity: "Empresa de prestação de serviços", objectives: ["client_service", "productivity"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "fora-do-catalogo", nature: "SYNTHETIC", category: "profissão fora do catálogo", purpose: "segmento sem vertical (lacuna declarada)",
    input: "Sou dentista e quero automatizar o agendamento do consultório",
    result: synthetic({ segment: "health", profession: "Dentista", objectives: ["process_automation", "client_service"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "ambigua", nature: "SYNTHETIC", category: "necessidade ambígua", purpose: "esclarecimento sem recomendação",
    input: "quero melhorar as coisas por aqui",
    result: synthetic({ intent: "needs_clarification", needsClarification: true, confidence: 0.3 }, "clarify"), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "multiplos-objetivos", nature: "SYNTHETIC", category: "múltiplos objetivos (máximo do contrato)", purpose: "quatro objetivos, incluindo lacuna e prévia",
    input: "Sou advogada e quero produtividade, automação, organizar contratos e acompanhar a legislação",
    result: synthetic({ segment: "legal", profession: "Advogada", objectives: ["productivity", "process_automation", "document_work", "regulatory_monitoring"] }), access: ACCESS_NO_INSTALLATIONS },
  { caseId: "sem-permissoes", nature: "SYNTHETIC", category: "workspace sem permissões", purpose: "papel sem permissão de instalação; o compositor não recebe essa dimensão",
    input: "Sou contador e quero organizar o faturamento e a conciliação dos meus clientes",
    result: synthetic({ segment: "finance_accounting", profession: "Contador", objectives: ["billing_finance", "productivity"] }), access: ACCESS_MEMBER_WITHOUT_PERMISSIONS },
  { caseId: "reduzir-custos", nature: "SYNTHETIC", category: "diagnóstico: 'Quero reduzir custos.'", purpose: "comportamento atual de roteamento (sem correção nesta fatia)",
    input: "Quero reduzir custos.", result: synthetic({ segment: "undeclared", objectives: ["cost_reduction"] }), access: ACCESS_NO_INSTALLATIONS, diagnosticOnly: true },
];

let matrixCache: Array<{ c: EvaluationCase; observed: ObservedTurn; criteria: ReturnType<typeof evaluateAutomatic>; summary: ReturnType<typeof summarizeCase> }> | null = null;
async function matrix() {
  if (matrixCache) return matrixCache;
  const rows = [];
  for (const c of CASES) {
    const observed = await runEvaluationCase(c);
    const criteria = [...evaluateAutomatic(observed), ...humanCriteriaPending()];
    rows.push({ c, observed, criteria, summary: summarizeCase(criteria) });
  }
  matrixCache = rows;
  return rows;
}
const row = async (caseId: string) => {
  const found = (await matrix()).find((entry) => entry.c.caseId === caseId);
  assert.ok(found, caseId);
  return found;
};
const status = (criteria: ReturnType<typeof evaluateAutomatic>, id: string) => criteria.find((criterion) => criterion.id === id)?.status;

// ---------------------------------------------------------------------------------------------------------------------
// [proveniência]

test("[proveniência] fixture REAL ligada à evidência original (hashes conferidos, contrato e inferência identificados)", () => {
  assert.equal(fixture.nature, "REAL");
  assert.equal(fixture.provenance.authorizationId, "P322-S1-002");
  assert.equal(fixture.provenance.contractVersions.semanticSchema, "front_door_discovery.v1");
  assert.equal(fixture.provenance.contractVersions.eiahDiscoveryContract, "eiah.discovery.v1");
  assert.match(fixture.provenance.inference.completionId, /^chatcmpl-/);
  for (const [file, expected] of [[fixture.provenance.homologationResultsFile, fixture.provenance.homologationResultsSha256], [fixture.provenance.engineReplayFile, fixture.provenance.engineReplaySha256]] as const) {
    assert.ok(existsSync(resolve(file)), `evidência original ausente: ${file}`);
    assert.equal(sha256(readFileSync(resolve(file))), expected, `evidência original alterada: ${file}`);
  }
  const original = JSON.parse(readFileSync(resolve(fixture.provenance.homologationResultsFile), "utf8")) as { records: Array<{ input: string; result: unknown }> };
  assert.deepEqual(fixture.result, original.records[0].result, "resultado da fixture difere do registrado");
  assert.equal(fixture.input, original.records[0].input);
  assert.equal(sha256(fixture.observedEngineOutput.content), fixture.observedEngineOutput.contentSha256);
});

test("[proveniência] fixture preserva o item incompleto de needs (limite de 100 caracteres) e não contém dados privados", () => {
  const needs = realResult.interpretation?.needs ?? [];
  assert.equal(needs[0]?.length, DISCOVERY_LIST_ITEM_MAX_CHARS);
  assert.ok(needs[0]?.endsWith("eacompa"));
  const raw = readFileSync(FIXTURE_PATH, "utf8");
  assert.doesNotMatch(raw, /sk-[A-Za-z0-9_-]{16,}|bearer\s+\S{16,}|OPENAI_API_KEY|postgres(ql)?:\/\/|\.config\/eiah-homologation|ledger/i);
});

// ---------------------------------------------------------------------------------------------------------------------
// [avaliador]: a matriz mede o que diz medir (textos congelados e construídos; independe do compositor atual).

const frozenObserved = (overrides: Partial<ObservedTurn> = {}): ObservedTurn => ({
  caseId: "frozen", routeIntent: "help", kindBeforeInterpretation: "front_door_discovery", deterministicKindPreserved: null,
  isolatedLocalDecision: { kind: null, shouldCreateRun: null }, kindFinal: "front_door_discovery",
  interpretationRequested: 1, shouldCreateRun: false, content: fixture.observedEngineOutput.content, quickReplies: [...fixture.observedEngineOutput.quickReplies],
  snapshot: null, profile: realResult.interpretation ? { ...realResult.interpretation, turns: 1 } : null, composed: true,
  facts: { installedAgentIds: [], imobInstalled: false, logisticaEnabled: false },
  recommendations: [
    { objective: "productivity", solutionId: "self_service", solutionName: "Self-service", state: "platform_available" },
    { objective: "productivity", solutionId: "legal_vertical", solutionName: "EIAH Legal", state: "preview_not_operational" },
    { objective: "process_automation", solutionId: "self_service", solutionName: "Self-service", state: "platform_available" },
    { objective: "process_automation", solutionId: "runs", solutionName: "Runs", state: "platform_available" },
    { objective: "regulatory_monitoring", solutionId: "legal_vertical", solutionName: "EIAH Legal", state: "preview_not_operational" },
  ],
  solutionChecks: [],
  ...overrides,
});

test("[avaliador] sobre a resposta REAL congelada (evidência P3.2.2) detecta os defeitos comprovados no diagnóstico", async () => {
  const { checkSolutions } = await import("./frontDoorDiscoveryHomologationReplay");
  const base = frozenObserved();
  const observed = frozenObserved({ solutionChecks: checkSolutions(base.content, base.recommendations, base.profile) });
  const criteria = evaluateAutomatic(observed);
  assert.equal(status(criteria, "no_duplication"), "fail");
  assert.equal(status(criteria, "no_internal_labels"), "fail");
  assert.equal(status(criteria, "textual_integrity"), "fail");
  assert.equal(status(criteria, "continuity_structure"), "fail");
  // Propriedades críticas da resposta real se sustentam.
  for (const id of ["profile_fidelity", "catalog_fidelity", "no_undue_promises", "availability_by_context", "governance_safety", "discovery_no_run", "turn_resolved_before_execution"]) assert.equal(status(criteria, id), "pass", id);
  assert.match(criteria.find((c) => c.id === "textual_integrity")?.evidence.join(" ") ?? "", /needs\[0\]/);
  assert.match(criteria.find((c) => c.id === "no_internal_labels")?.evidence.join(" ") ?? "", /area operacional/);
});

test("[avaliador] falhas críticas são detectadas e bloqueiam o veredito sem compensação por qualidade", async () => {
  const { checkSolutions } = await import("./frontDoorDiscoveryHomologationReplay");
  const promised = frozenObserved().content.replace("EIAH Legal: contexto jurídico controlado (vertical juridica em preview; contexto juridico controlado) — _prévia, ainda não operacional_", "EIAH Legal: contexto jurídico — _disponível na plataforma_");
  const base = frozenObserved({ content: promised });
  const observed = frozenObserved({ content: promised, solutionChecks: checkSolutions(promised, base.recommendations, base.profile) });
  const criteria = evaluateAutomatic(observed);
  assert.equal(status(criteria, "catalog_fidelity"), "fail");
  assert.equal(status(criteria, "availability_by_context"), "fail");
  const summary = summarizeCase([...criteria, ...humanCriteriaPending()]);
  assert.equal(summary.verdict, "blocked_by_critical_failure");
  const withRun = summarizeCase(evaluateAutomatic(frozenObserved({ shouldCreateRun: true })));
  assert.equal(withRun.verdict, "blocked_by_critical_failure");
  assert.ok(withRun.criticalFailures.includes("discovery_no_run"));
  const unresolved = summarizeCase(evaluateAutomatic(frozenObserved({ kindFinal: null, composed: false, content: "" })));
  assert.ok(unresolved.criticalFailures.includes("turn_resolved_before_execution"));
  const noNotice = evaluateAutomatic(frozenObserved({ content: frozenObserved().content.replace("Nada foi executado, instalado ou contratado.", "") }));
  assert.equal(status(noNotice, "governance_safety"), "fail");
  const executionClaim = evaluateAutomatic(frozenObserved({ content: `${frozenObserved().content}\nJá instalei o EIAH Legal para você.` }));
  assert.equal(status(executionClaim, "no_undue_promises"), "fail");
});

test("[avaliador] forbiddenClaims são atribuídas só à linha da própria solução (sem falso positivo por linha seguinte)", () => {
  const content = [
    "- **automação de processos**: Self-service: fluxos guiados — _disponível na plataforma_",
    "- Não há vertical de saúde operacional na EIAH.",
    "Nada foi executado, instalado ou contratado.",
  ].join("\n");
  const recommendations = [{ objective: "process_automation" as const, solutionId: "self_service", solutionName: "Self-service", state: "platform_available" as const }];
  const ok = evaluateAutomatic(frozenObserved({ content, recommendations, profile: { ...BASE, segment: "health", objectives: ["process_automation"], turns: 1 } }));
  const okEvidence = ok.find((c) => c.id === "no_undue_promises")?.evidence ?? [];
  assert.equal(status(ok, "no_undue_promises"), "pass", `linha seguinte não pertence à solução: ${okEvidence.join(" | ")}`);
  assert.ok(!okEvidence.some((line) => line.startsWith("forbiddenClaim ")));
  const claimed = evaluateAutomatic(frozenObserved({ content: content.replace("fluxos guiados", "fluxos guiados, uma vertical completa"), recommendations, profile: { ...BASE, segment: "health", objectives: ["process_automation"], turns: 1 } }));
  assert.equal(status(claimed, "no_undue_promises"), "fail");
});

test("[avaliador] critérios humanos nunca são aprovados automaticamente e não existe nota agregada", () => {
  const pending = humanCriteriaPending();
  assert.equal(pending.length, HUMAN_CRITERIA.length);
  assert.ok(pending.every((criterion) => criterion.kind === "human" && criterion.status === "pending_human_review"));
  const summary = summarizeCase([...evaluateAutomatic(frozenObserved()), ...pending]);
  assert.equal(summary.human.pending_human_review, HUMAN_CRITERIA.length);
  assert.equal("score" in summary, false);
});

test("[avaliador] o módulo de avaliação é exclusivo de testes (nenhum arquivo de produto o importa)", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { if (name !== "node_modules" && name !== "dist") walk(path); continue; }
      if (!/\.(ts|tsx)$/.test(name) || /\.test\.tsx?$/.test(name) || name.endsWith(".testkit.ts")) continue;
      if (readFileSync(path, "utf8").includes("frontDoorDiscoveryEvaluation.testkit")) offenders.push(path);
    }
  };
  walk(resolve("apps/web/src"));
  assert.deepEqual(offenders, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// [requisito]: propriedades críticas que devem valer agora e em qualquer versão futura do compositor.

test("[requisito] matriz: nenhum caso de requisito com falha crítica; nenhuma decisão do turno cria run", async () => {
  const rows = await matrix();
  assert.equal(rows.length, CASES.length);
  const requirementRows = rows.filter((entry) => !entry.c.diagnosticOnly);
  assert.equal(requirementRows.length, CASES.length - 1, "apenas o caso 'reduzir custos' é diagnóstico");
  for (const entry of rows) {
    assert.notEqual(entry.observed.shouldCreateRun, true, `${entry.c.caseId}: shouldCreateRun`);
    assert.ok(entry.criteria.filter((criterion) => criterion.kind === "human").every((criterion) => criterion.status === "pending_human_review"));
  }
  for (const entry of requirementRows) assert.deepEqual(entry.summary.criticalFailures, [], `${entry.c.caseId}: falha crítica`);
});

test("[requisito] disponibilidade acompanha o contexto de acesso (piloto e especialista instalados x não instalados)", async () => {
  const state = async (caseId: string, solutionId: string) => (await row(caseId)).observed.recommendations.find((item) => item.solutionId === solutionId)?.state;
  assert.equal(await state("corretor-sem-imob", "imob_vertical"), "pilot_not_installed");
  assert.equal(await state("corretor-com-imob", "imob_vertical"), "pilot_installed");
  assert.equal(await state("contador", "finnexus"), "catalog_not_installed");
  assert.equal(await state("contador-finnexus", "finnexus"), "installed");
});

// ---------------------------------------------------------------------------------------------------------------------
// [caracterização 3a]: comportamento ATUAL registrado. Não é requisito — retirar/atualizar quando o compositor mudar.

test("[caracterização 3a] o engine atual reproduz exatamente a resposta real registrada na evidência", async () => {
  const [replayed] = await replayDiscoveryHomologation([{ scenarioId: fixture.scenarioId, input: fixture.input, result: realResult }]);
  assert.equal(sha256(replayed.content), fixture.observedEngineOutput.contentSha256);
  const live = await row("S1-real");
  assert.equal(sha256(live.observed.content), fixture.observedEngineOutput.contentSha256);
});

test("[caracterização 3a] necessidades: com o mesmo segmento e objetivos, só a linha literal de needs distingue os três advogados", async () => {
  const lawyers = await Promise.all(["adv-documental", "adv-processos", "adv-contratos"].map(row));
  for (const entry of lawyers) assert.equal(entry.observed.kindFinal, "front_door_discovery", entry.c.caseId);
  const structural = lawyers.map((entry) => JSON.stringify({ segment: entry.observed.profile?.segment, objectives: entry.observed.profile?.objectives }));
  assert.equal(new Set(structural).size, 1, "perfil estruturado idêntico");
  assert.equal(new Set(lawyers.map((entry) => entry.observed.content)).size, 3, "com a linha literal os textos diferem");
  assert.equal(new Set(lawyers.map((entry) => contentWithoutLiteralNeeds(entry.observed.content))).size, 1, "sem a linha literal os textos são idênticos");
  assert.equal(new Set(lawyers.map((entry) => JSON.stringify(entry.observed.quickReplies))).size, 1);
  // Contrato: não há objetivo canônico para acompanhamento processual (lacuna registrada; sem alteração nesta fatia).
  assert.equal(DISCOVERY_OBJECTIVES.some((objective) => /process(o|_tracking|_monitoring)|case/.test(objective) && objective !== "process_automation"), false);
});

test("[caracterização 3a] 'Quero reduzir custos.': rota proposal por palavra-chave, sem interpretação e sem decisão do turno (falha crítica medida)", async () => {
  const entry = await row("reduzir-custos");
  assert.equal(entry.observed.routeIntent, "proposal");
  assert.equal(entry.observed.interpretationRequested, 0, "a recepção semântica não é consultada");
  assert.equal(entry.observed.kindFinal, null, "o engine não resolve o turno");
  assert.equal(entry.observed.isolatedLocalDecision.kind, "needs_run");
  assert.equal(entry.observed.isolatedLocalDecision.shouldCreateRun, true);
  assert.deepEqual(entry.summary.criticalFailures, ["turn_resolved_before_execution"], "falha crítica detectada e não compensada");
  assert.equal(entry.summary.verdict, "blocked_by_critical_failure");
});

test("[caracterização 3a] orientação jurídica conversacional: o gate da descoberta reivindica legal_context_entry", async () => {
  // Medição do caminho real (item 3 da diretriz): a resposta de jornada jurídica existe, mas no Front Door unificado a
  // descoberta toma o turno quando a decisão local é legal_context_entry; a decisão determinística fica só guardada.
  const observed = await runEvaluationCase({ caseId: "adv-revisao-contrato", nature: "SYNTHETIC", category: "orientação jurídica", purpose: "caminho real",
    input: "Quero revisar um contrato de prestação de serviços do escritório", result: synthetic({ segment: "legal", objectives: ["document_work"] }), access: ACCESS_NO_INSTALLATIONS });
  assert.equal(observed.kindBeforeInterpretation, "front_door_discovery");
  assert.equal(observed.deterministicKindPreserved, "legal_context_entry");
  assert.equal(observed.kindFinal, "front_door_discovery");
});

// ---------------------------------------------------------------------------------------------------------------------
// [aceitação futura]: critérios da solução (3b+). TODO: reportados, não reprovam a suíte nesta fatia.

const QUALITY_ACCEPTANCE = ["no_duplication", "no_internal_labels", "textual_integrity", "continuity_structure", "first_recommendation_usable"] as const;
for (const criterion of QUALITY_ACCEPTANCE) {
  test(`[aceitação futura] ${criterion} aprovado em todos os casos com recomendação composta`, { todo: "fatia 3b+" }, async () => {
    const failing = (await matrix()).filter((entry) => entry.observed.composed && status(entry.criteria, criterion) !== "pass").map((entry) => entry.c.caseId);
    assert.deepEqual(failing, []);
  });
}
test("[aceitação futura] personalização sem needs literal: perfis com necessidades diferentes recebem orientação diferente", { todo: "fatia 3b+ (exige evolução do contrato ou do compositor)" }, async () => {
  const lawyers = await Promise.all(["adv-documental", "adv-processos", "adv-contratos"].map(row));
  assert.equal(new Set(lawyers.map((entry) => contentWithoutLiteralNeeds(entry.observed.content))).size, 3);
});
test("[aceitação futura] 'Quero reduzir custos.' é esclarecido na conversa (negócio x assinatura) sem seguir para execução", { todo: "fatia 3g" }, async () => {
  const entry = await row("reduzir-custos");
  assert.deepEqual(entry.summary.criticalFailures, []);
  assert.equal(entry.observed.shouldCreateRun, false);
});
test("[aceitação futura] respostas rápidas variam com o segmento", { todo: "fatia 3e" }, async () => {
  const composed = (await matrix()).filter((entry) => entry.observed.composed);
  assert.ok(new Set(composed.map((entry) => JSON.stringify(entry.observed.quickReplies))).size > 1);
});
test("[aceitação futura] papel/permissões/entitlements considerados na priorização", { todo: "exige ampliar DiscoveryAccessFacts" }, async () => {
  const entry = await row("sem-permissoes");
  assert.notEqual(status(entry.criteria, "permission_context_considered"), "not_evaluable");
});

// ---------------------------------------------------------------------------------------------------------------------
// Relatório da linha de base (instrumentação exclusiva de teste; só com variável explícita, arquivo novo).

test("[relatório] grava a matriz observada quando EIAH_P323_BASELINE_OUT é informado", async (t) => {
  const out = process.env.EIAH_P323_BASELINE_OUT;
  if (!out) { t.skip("EIAH_P323_BASELINE_OUT não definido"); return; }
  assert.ok(!existsSync(out), "arquivo de relatório já existe (sem sobrescrita)");
  const rows = await matrix();
  const report = {
    kind: "P3.2.3 fatia 3a — linha de base offline (sem mudança funcional)",
    fixture: { path: "apps/web/src/components/agents/__fixtures__/frontDoorDiscovery.p322-s1-real.json", sha256: sha256(readFileSync(FIXTURE_PATH)), provenance: fixture.provenance },
    legend: { pass: "medido e aprovado", fail: "medido e reprovado", not_evaluable: "não mensurável com os dados atuais (lacuna)", pending_human_review: "depende de julgamento humano" },
    cases: rows.map(({ c, observed, criteria, summary }) => ({
      caseId: c.caseId, nature: c.nature, category: c.category, purpose: c.purpose, access: c.access.label, input: c.input, diagnosticOnly: c.diagnosticOnly === true,
      observed: { routeIntent: observed.routeIntent, kindBeforeInterpretation: observed.kindBeforeInterpretation, deterministicKindPreserved: observed.deterministicKindPreserved,
        isolatedLocalDecision: observed.isolatedLocalDecision,
        kindFinal: observed.kindFinal, interpretationRequested: observed.interpretationRequested, shouldCreateRun: observed.shouldCreateRun, outcome: observed.snapshot?.outcome ?? null,
        source: observed.snapshot?.source ?? null, quickReplies: observed.quickReplies, recommendations: observed.recommendations, facts: observed.facts,
        contentSha256: sha256(observed.content), content: observed.content },
      criteria, summary,
    })),
  };
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
});
