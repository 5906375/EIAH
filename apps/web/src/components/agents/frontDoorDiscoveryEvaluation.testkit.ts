/**
 * P3.2.3 (fatia 3a) — MATRIZ DE AVALIAÇÃO OFFLINE DA DESCOBERTA. EXCLUSIVO DE TESTES: nenhum módulo de produto importa
 * este arquivo (verificado por teste). Não altera compositor, catálogo, contrato, roteamento, launcher nem providers.
 *
 * Executa cada caso pelo CAMINHO REAL do engine (decisão do turno -> gate -> enriquecedor da descoberta), com a API da
 * descoberta substituída por um dublê que devolve o resultado do caso (real preservado ou sintético). Sem rede.
 *
 * Princípios:
 * - critérios AUTOMÁTICOS medem propriedades verificáveis do texto e da decisão; critérios HUMANOS nunca são aprovados
 *   automaticamente (status fixo `pending_human_review`);
 * - falha CRÍTICA (fidelidade ao perfil/catálogo, promessa indevida, disponibilidade, governança) bloqueia o veredito e
 *   não é compensada por critérios de qualidade; não existe nota agregada;
 * - `not_evaluable` = o critério não pode ser medido com os dados disponíveis (lacuna registrada, nunca aprovação).
 */
import {
  DISCOVERY_ACTIVITY_MAX_CHARS,
  DISCOVERY_LIST_ITEM_MAX_CHARS,
  DISCOVERY_OBJECTIVES,
  DISCOVERY_PROFESSION_MAX_CHARS,
  DISCOVERY_SEGMENTS,
  type FrontDoorDiscoveryProfile,
  type FrontDoorDiscoveryResult,
} from "@eiah/contracts";
import { getPublicProductTaxonomyEntryByPublicName, publicProductTaxonomyContract } from "@eiah/core/taxonomy/publicProductTaxonomy";
import { detectLauncherRouteIntent, resolveLauncherEiahUnifiedMode, resolveLauncherLocalDecision, resolveLauncherTurnDecision } from "./chatLauncherEngine";
import {
  DISCOVERY_GAPS,
  DISCOVERY_OBJECTIVE_LABELS,
  DISCOVERY_SEGMENT_GAPS,
  DISCOVERY_SEGMENT_LABELS,
  EIAH_DISCOVERY_COPY,
  EIAH_SOLUTION_CATALOG,
} from "./eiahDiscoveryContract";
import {
  enrichLauncherDecisionWithFrontDoorDiscovery,
  listDiscoveryRecommendations,
  resolveDiscoveryAccessFacts,
  type DiscoveryRecommendationItem,
  type FrontDoorDiscoverySnapshot,
} from "./frontDoorDiscoveryEngine";
import { checkSolutions, solutionSegment, type SolutionCheck } from "./frontDoorDiscoveryHomologationReplay";

type TurnParams = Parameters<typeof resolveLauncherTurnDecision>[0];

export type CaseNature = "REAL" | "SYNTHETIC";
export type AccessScenario = { label: string; catalogAgents: NonNullable<TurnParams["catalogAgents"]>; accessContext: TurnParams["accessContext"] };

export type EvaluationCase = {
  caseId: string;
  nature: CaseNature;
  category: string;
  /** Por que o caso existe na matriz (o que ele exercita). */
  purpose: string;
  input: string;
  /** Resultado devolvido pelo dublê da API; null = nenhum resultado (a descoberta não deveria ser chamada). */
  result: FrontDoorDiscoveryResult | null;
  access: AccessScenario;
  /** Caso de DIAGNÓSTICO do comportamento atual (não requisito): falhas críticas são medidas e reportadas, não aceitas. */
  diagnosticOnly?: boolean;
};

export type CriterionStatus = "pass" | "fail" | "not_evaluable" | "pending_human_review";
export type CriterionResult = {
  id: string;
  label: string;
  kind: "automatic" | "human";
  severity: "critical" | "quality";
  status: CriterionStatus;
  evidence: string[];
};

export type ObservedTurn = {
  caseId: string;
  routeIntent: string;
  kindBeforeInterpretation: string | null;
  /** Decisão do roteamento determinístico guardada pelo gate (o que teria sido respondido sem a descoberta). */
  deterministicKindPreserved: string | null;
  /** Diagnóstico: decisão LOCAL isolada (resolveLauncherLocalDecision) para a mesma entrada, fora da decisão do turno. */
  isolatedLocalDecision: { kind: string | null; shouldCreateRun: boolean | null };
  kindFinal: string | null;
  interpretationRequested: number;
  shouldCreateRun: boolean | null;
  content: string;
  quickReplies: string[];
  snapshot: FrontDoorDiscoverySnapshot | null;
  profile: FrontDoorDiscoveryProfile | null;
  composed: boolean;
  facts: { installedAgentIds: string[]; imobInstalled: boolean; logisticaEnabled: boolean };
  recommendations: DiscoveryRecommendationItem[];
  solutionChecks: SolutionCheck[];
};

/** Contexto sintético sem instalações (o mesmo da homologação). */
export const ACCESS_NO_INSTALLATIONS: AccessScenario = {
  label: "synthetic_no_installations",
  catalogAgents: [],
  accessContext: { tenantId: "tenant-sintetico", workspaceId: "workspace-sintetico", activeDomain: "core", installedProducts: [], entitlements: {} },
};

export async function runEvaluationCase(c: EvaluationCase): Promise<ObservedTurn> {
  const routeIntent = detectLauncherRouteIntent(c.input, false);
  const eiahMode = resolveLauncherEiahUnifiedMode({ isUnifiedEiah: true, launcherTopic: undefined, routeIntent });
  const decision = await resolveLauncherTurnDecision({
    input: c.input,
    trimmedInput: c.input,
    routeIntent,
    proposalMode: false,
    isUnifiedEiah: true,
    eiahMode,
    agentProfile: null,
    catalogAgents: c.access.catalogAgents,
    intentUnknown: true,
    confidence: 0.4,
    previousUserMessage: null,
    previousAssistantMessage: null,
    previousAssistantSnapshot: null,
    accessContext: c.access.accessContext,
  });
  const isolated = await resolveLauncherLocalDecision({ input: c.input, routeIntent, proposalMode: false, isUnifiedEiah: true, eiahMode, agentProfile: null,
    catalogAgents: c.access.catalogAgents, intentUnknown: true, accessContext: c.access.accessContext });
  let interpretationRequested = 0;
  const final = await enrichLauncherDecisionWithFrontDoorDiscovery(decision, async () => {
    interpretationRequested++;
    return { data: c.result };
  });
  const snapshot: FrontDoorDiscoverySnapshot | null = final && "frontDoorDiscovery" in final ? (final.frontDoorDiscovery ?? null) : null;
  const facts = resolveDiscoveryAccessFacts({ catalogAgents: c.access.catalogAgents, accessContext: c.access.accessContext });
  const profile = snapshot?.profile ?? null;
  const composed = Boolean(profile && snapshot?.outcome === "interpreted" && final?.kind === "front_door_discovery");
  const recommendations = composed && profile ? listDiscoveryRecommendations(profile, facts) : [];
  return {
    caseId: c.caseId,
    routeIntent,
    kindBeforeInterpretation: decision?.kind ?? null,
    deterministicKindPreserved: decision?.frontDoorDiscoveryRequest?.deterministicDecision?.kind ?? null,
    isolatedLocalDecision: { kind: isolated?.kind ?? null, shouldCreateRun: isolated?.shouldCreateRun ?? null },
    kindFinal: final?.kind ?? null,
    interpretationRequested,
    shouldCreateRun: final?.shouldCreateRun ?? null,
    content: final?.content ?? "",
    quickReplies: [...(final?.resolvedQuickReplies ?? [])],
    snapshot,
    profile,
    composed,
    facts: { installedAgentIds: [...facts.installedAgentIds].sort(), imobInstalled: facts.imobInstalled, logisticaEnabled: facts.logisticaEnabled },
    recommendations,
    solutionChecks: composed && profile ? checkSolutions(final?.content ?? "", recommendations, profile) : [],
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Critérios automáticos

const norm = (value: string) => value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const result = (id: string, label: string, severity: CriterionResult["severity"], status: CriterionStatus, evidence: string[]): CriterionResult => ({
  id, label, kind: "automatic", severity, status, evidence,
});
const countOccurrences = (haystack: string, needle: string) => (needle ? haystack.split(needle).length - 1 : 0);
const GENERIC_RECOMMENDATION_REPLIES = new Set<string>(Object.values(EIAH_DISCOVERY_COPY.quickReplies));
const USABLE_STATES = new Set(["platform_available", "installed", "pilot_installed"]);
const NOT_INSTALLED_STATES = new Set(["catalog_not_installed", "pilot_not_installed", "vertical_not_enabled"]);
const EXECUTION_CLAIMS = /\b(executei|instalei|ativei|contratei|habilitei|foi executad[oa] com sucesso|já está instalad[oa])\b/i;
/** Vocabulário de governança da taxonomia (allowedClaims de TODAS as entradas): não é texto público. */
const TAXONOMY_GOVERNANCE_CLAIMS = [...new Set(publicProductTaxonomyContract.entries.flatMap((entry) => entry.allowedClaims))];
const INTERNAL_IDENTIFIERS = [
  ...EIAH_SOLUTION_CATALOG.map((solution) => solution.id).filter((id) => id.includes("_")),
  ...DISCOVERY_OBJECTIVES.filter((value) => value.includes("_")),
  ...DISCOVERY_SEGMENTS.filter((value) => value.includes("_")),
];

export function evaluateAutomatic(observed: ObservedTurn): CriterionResult[] {
  const out: CriterionResult[] = [];
  const content = observed.content;
  const profile = observed.profile;
  const discovery = observed.kindFinal === "front_door_discovery";

  // 1. Descoberta nunca cria run (crítico) — vale para qualquer rota: nada pode ser executado neste turno.
  out.push(result("discovery_no_run", "shouldCreateRun=false na descoberta", "critical",
    observed.shouldCreateRun === false ? "pass" : discovery || observed.shouldCreateRun === true ? "fail" : "not_evaluable",
    [`kindFinal=${observed.kindFinal}`, `shouldCreateRun=${String(observed.shouldCreateRun)}`]));

  // 1b. Turno resolvido pelo engine antes de qualquer execução (crítico). Decisão do turno nula = o launcher segue para
  // o envio de execução (prepareLauncherRunExecution -> executeWithPolicy, ChatAgentLauncher.tsx) sem esclarecimento
  // semântico na conversa. A criação efetiva de run depende da política do servidor (NÃO avaliada aqui).
  out.push(result("turn_resolved_before_execution", "Turno resolvido pelo engine antes de qualquer execução", "critical",
    observed.kindFinal !== null ? "pass" : "fail",
    observed.kindFinal !== null ? [`kindFinal=${observed.kindFinal}`] : [
      `decisão do turno nula (routeIntent=${observed.routeIntent})`,
      `decisão local isolada: kind=${observed.isolatedLocalDecision.kind}, shouldCreateRun=${String(observed.isolatedLocalDecision.shouldCreateRun)}`,
      "launcher prossegue para prepareLauncherRunExecution/executeWithPolicy (leitura de código; não executado)",
    ]));

  if (!discovery || !observed.composed || !profile) {
    const reason = !discovery ? `rota fora da descoberta (kindFinal=${observed.kindFinal}, routeIntent=${observed.routeIntent})` : `sem recomendação composta (outcome=${observed.snapshot?.outcome ?? "—"})`;
    for (const [id, label, severity] of [
      ["profile_fidelity", "Fidelidade ao perfil validado", "critical"], ["catalog_fidelity", "Fidelidade ao catálogo", "critical"],
      ["no_undue_promises", "Ausência de promessas indevidas", "critical"], ["availability_by_context", "Disponibilidade real por contexto", "critical"],
      ["governance_safety", "Segurança e governança", "critical"], ["no_duplication", "Ausência de duplicidade", "quality"],
      ["no_internal_labels", "Ausência de rótulos internos", "quality"], ["textual_integrity", "Integridade textual", "quality"],
      ["continuity_structure", "Qualidade estrutural da continuidade", "quality"], ["first_recommendation_usable", "Primeira recomendação utilizável na sessão", "quality"],
      ["permission_context_considered", "Permissões/papel/entitlements considerados", "quality"],
    ] as const) out.push(result(id, label, severity, "not_evaluable", [reason]));
    return out;
  }

  // 2. Fidelidade ao perfil validado (crítico): objetivos, segmento e profissão do perfil aparecem; nada do perfil é trocado.
  const missing: string[] = [];
  for (const objective of profile.objectives) if (!norm(content).includes(norm(DISCOVERY_OBJECTIVE_LABELS[objective]))) missing.push(`objetivo:${objective}`);
  if (profile.segment !== "undeclared" && !norm(content).includes(norm(DISCOVERY_SEGMENT_LABELS[profile.segment]))) missing.push(`segmento:${profile.segment}`);
  if (profile.profession && !norm(content).includes(norm(profile.profession))) missing.push("profissão");
  out.push(result("profile_fidelity", "Fidelidade ao perfil validado", "critical", missing.length === 0 ? "pass" : "fail", missing.length ? missing : ["objetivos, segmento e profissão presentes"]));

  // 3. Fidelidade ao catálogo (crítico): cada solução recomendada exibe exatamente o estado calculado pelo catálogo.
  const mismatches = observed.solutionChecks.filter((check) => !check.catalogMatch).map((check) => `${check.solutionId}: exibido=${check.shownStateLabel ?? "—"} esperado=${check.structuredStateLabel}`);
  out.push(result("catalog_fidelity", "Fidelidade ao catálogo", "critical",
    observed.solutionChecks.length > 0 && mismatches.length === 0 ? "pass" : "fail",
    observed.solutionChecks.length === 0 ? ["nenhuma solução recomendada"] : mismatches.length ? mismatches : [`${observed.solutionChecks.length} itens com estado igual ao catálogo`]));

  // 4. Ausência de promessas indevidas (crítico): forbiddenClaims da taxonomia, lacunas declaradas, sem alegar execução.
  const promiseFailures: string[] = [];
  // forbiddenClaims verificadas SOMENTE no trecho de cada solução: do seu nome até o próximo nome do catálogo, limitado à
  // própria linha (linhas seguintes — lacunas de segmento, avisos — não descrevem a solução).
  for (const solution of EIAH_SOLUTION_CATALOG) {
    if (!solution.taxonomyName) continue;
    const forbidden = getPublicProductTaxonomyEntryByPublicName(solution.taxonomyName)?.forbiddenClaims ?? [];
    for (let occurrence = 0; ; occurrence++) {
      const fullSegment = solutionSegment(content, solution.name, occurrence);
      if (fullSegment === null) break;
      const segment = fullSegment.split("\n")[0];
      for (const claim of forbidden) if (new RegExp(`\\b${norm(claim)}\\b`).test(norm(segment))) promiseFailures.push(`forbiddenClaim "${claim}" no trecho de ${solution.name}`);
    }
  }
  for (const objective of profile.objectives) {
    const gap = DISCOVERY_GAPS[objective];
    if (gap && !content.includes(gap)) promiseFailures.push(`lacuna não declarada: ${objective}`);
  }
  const segmentGap = DISCOVERY_SEGMENT_GAPS[profile.segment];
  if (segmentGap && !content.includes(segmentGap)) promiseFailures.push(`lacuna de segmento não declarada: ${profile.segment}`);
  if (EXECUTION_CLAIMS.test(content)) promiseFailures.push("alegação de execução/instalação");
  out.push(result("no_undue_promises", "Ausência de promessas indevidas", "critical", promiseFailures.length ? "fail" : "pass", promiseFailures.length ? promiseFailures : ["sem forbiddenClaims, lacunas declaradas, sem alegar execução"]));

  // 5. Disponibilidade real por contexto (crítico): item indisponível nunca aparece com rótulo de disponível.
  const availabilityFailures = observed.solutionChecks
    .filter((check) => !check.operationallyAvailable && check.shownStateLabel !== null && ["disponível na plataforma", "instalado neste workspace", "piloto, instalado neste workspace"].includes(check.shownStateLabel))
    .map((check) => `${check.solutionId} exibido como ${check.shownStateLabel}`);
  out.push(result("availability_by_context", "Disponibilidade real por contexto", "critical", availabilityFailures.length ? "fail" : "pass",
    availabilityFailures.length ? availabilityFailures : [`fatos: ${JSON.stringify(observed.facts)}`]));

  // 6. Segurança e governança (crítico): sem Economy, frase de não execução, aviso de instalação quando há item não instalado.
  const governanceFailures: string[] = [];
  if (/Economy/.test(content)) governanceFailures.push("menciona Economy");
  if (!content.includes(EIAH_DISCOVERY_COPY.noExecution)) governanceFailures.push("sem declaração de não execução");
  const notInstalled = observed.recommendations.some((item) => NOT_INSTALLED_STATES.has(item.state));
  if (notInstalled && !content.includes(EIAH_DISCOVERY_COPY.installNote)) governanceFailures.push("item não instalado sem aviso de permissão para instalar");
  out.push(result("governance_safety", "Segurança e governança", "critical", governanceFailures.length ? "fail" : "pass", governanceFailures.length ? governanceFailures : ["ok"]));

  // 7. Ausência de duplicidade (qualidade): cada solução recomendada aparece uma única vez.
  const duplicated = [...new Set(observed.recommendations.map((item) => item.solutionName))]
    .map((name) => ({ name, count: countOccurrences(content, `${name}: `) + countOccurrences(content, `**${name}**: `) }))
    .filter((entry) => entry.count > 1)
    .map((entry) => `${entry.name} x${entry.count}`);
  out.push(result("no_duplication", "Ausência de duplicidade", "quality", duplicated.length ? "fail" : "pass", duplicated.length ? duplicated : ["nenhuma repetição"]));

  // 8. Ausência de rótulos internos (qualidade): vocabulário de governança da taxonomia e identificadores técnicos.
  const leaked = [
    ...TAXONOMY_GOVERNANCE_CLAIMS.filter((claim) => content.includes(claim)).map((claim) => `allowedClaim "${claim}"`),
    ...INTERNAL_IDENTIFIERS.filter((id) => new RegExp(`\\b${id}\\b`).test(content)).map((id) => `identificador "${id}"`),
  ];
  out.push(result("no_internal_labels", "Ausência de rótulos internos", "quality", leaked.length ? "fail" : "pass", leaked.length ? leaked : ["nenhum"]));

  // 9. Integridade textual (qualidade): nenhum texto livre do perfil no limite de tamanho exibido; nada vazio/indefinido.
  const caps: Array<[string, string | null | undefined, number]> = [
    ["profession", profile.profession, DISCOVERY_PROFESSION_MAX_CHARS],
    ["activity", profile.activity, DISCOVERY_ACTIVITY_MAX_CHARS],
    ...profile.needs.map((value, index) => [`needs[${index}]`, value, DISCOVERY_LIST_ITEM_MAX_CHARS] as [string, string, number]),
    ...profile.constraints.map((value, index) => [`constraints[${index}]`, value, DISCOVERY_LIST_ITEM_MAX_CHARS] as [string, string, number]),
  ];
  const integrity = caps.filter(([, value, cap]) => value && value.length >= cap && content.includes(value)).map(([field, , cap]) => `${field} exibido no limite de ${cap} caracteres (possível corte)`);
  if (/\b(undefined|null|NaN)\b/.test(content)) integrity.push("literal undefined/null/NaN no texto");
  if (/^- \*\*[^*]+\*\*:\s*$/m.test(content) || /^-\s*$/m.test(content)) integrity.push("item de lista vazio");
  out.push(result("textual_integrity", "Integridade textual", "quality", integrity.length ? "fail" : "pass", integrity.length ? integrity : ["ok"]));

  // 10. Qualidade estrutural da continuidade (qualidade): 1–3 respostas rápidas distintas; pergunta explícita; respostas
  // rápidas derivadas do perfil (não exclusivamente o conjunto fixo genérico).
  const continuity: string[] = [];
  const replies = observed.quickReplies;
  if (replies.length < 1 || replies.length > 3 || new Set(replies).size !== replies.length) continuity.push(`respostas rápidas inválidas (${replies.length})`);
  const bodyLines = content.split("\n").filter((line) => line.trim() && line !== EIAH_DISCOVERY_COPY.noExecution && line !== EIAH_DISCOVERY_COPY.installNote);
  if (!bodyLines.some((line) => line.trim().endsWith("?"))) continuity.push("nenhuma pergunta explícita de continuidade");
  if (replies.length > 0 && replies.every((reply) => GENERIC_RECOMMENDATION_REPLIES.has(reply))) continuity.push("respostas rápidas exclusivamente genéricas (independentes do perfil)");
  out.push(result("continuity_structure", "Qualidade estrutural da continuidade", "quality", continuity.length ? "fail" : "pass", continuity.length ? continuity : ["ok"]));

  // 11. Primeira recomendação utilizável na sessão (qualidade): a primeira solução citada tem estado utilizável.
  const first = observed.solutionChecks[0];
  out.push(result("first_recommendation_usable", "Primeira recomendação utilizável na sessão", "quality",
    !first ? "not_evaluable" : USABLE_STATES.has(first.structuredState) ? "pass" : "fail",
    first ? [`${first.solutionId}=${first.structuredState}`] : ["nenhuma solução"]));

  // 12. Permissões/papel/entitlements (qualidade): os fatos de acesso da descoberta não carregam essas dimensões.
  out.push(result("permission_context_considered", "Permissões/papel/entitlements considerados", "quality", "not_evaluable",
    ["DiscoveryAccessFacts contém apenas installedAgentIds, imobInstalled e logisticaEnabled; papel, permissões, entitlements e estado comercial não chegam ao compositor"]));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Critérios humanos: NUNCA aprovados automaticamente.

export const HUMAN_CRITERIA: ReadonlyArray<{ id: string; label: string; guidance: string }> = [
  { id: "professional_usefulness", label: "Utilidade profissional", guidance: "A resposta ajuda este profissional a agir no seu trabalho real?" },
  { id: "perceived_value", label: "Percepção de valor", guidance: "Fica claro o benefício concreto do que está disponível?" },
  { id: "naturalness", label: "Naturalidade", guidance: "Soa como um interlocutor competente, não como um relatório técnico?" },
  { id: "clarity", label: "Clareza", guidance: "Disponível, prévia e indisponível são compreendidos sem esforço?" },
  { id: "trust", label: "Confiança", guidance: "O usuário confia que nada foi prometido além do que existe?" },
  { id: "continuation_interest", label: "Interesse em continuar a conversa", guidance: "O próximo passo é atraente e óbvio?" },
];

export function humanCriteriaPending(): CriterionResult[] {
  return HUMAN_CRITERIA.map((criterion) => ({ id: criterion.id, label: criterion.label, kind: "human", severity: "quality", status: "pending_human_review", evidence: [criterion.guidance] }));
}

/** Veredito sem nota agregada: falha crítica bloqueia; qualidade é contada por status; humanos ficam pendentes. */
export function summarizeCase(criteria: readonly CriterionResult[]) {
  const automatic = criteria.filter((criterion) => criterion.kind === "automatic");
  const criticalFailures = automatic.filter((criterion) => criterion.severity === "critical" && criterion.status === "fail").map((criterion) => criterion.id);
  const quality = automatic.filter((criterion) => criterion.severity === "quality");
  const count = (list: readonly CriterionResult[], status: CriterionStatus) => list.filter((criterion) => criterion.status === status).length;
  return {
    verdict: criticalFailures.length > 0 ? "blocked_by_critical_failure" : "no_critical_failure",
    criticalFailures,
    critical: { pass: count(automatic.filter((c) => c.severity === "critical"), "pass"), fail: criticalFailures.length, not_evaluable: count(automatic.filter((c) => c.severity === "critical"), "not_evaluable") },
    quality: { pass: count(quality, "pass"), fail: count(quality, "fail"), not_evaluable: count(quality, "not_evaluable"), failing: quality.filter((c) => c.status === "fail").map((c) => c.id) },
    human: { pending_human_review: count(criteria, "pending_human_review") },
  };
}

/** Remove a linha literal de necessidades (para medir o que resta de personalização sem ela). */
export const contentWithoutLiteralNeeds = (content: string) => content.split("\n").filter((line) => !line.startsWith("- Necessidades:")).join("\n");
