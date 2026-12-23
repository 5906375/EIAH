import type { FrontDoorDiscoveryResult } from "@eiah/contracts";
import { detectLauncherRouteIntent, resolveLauncherEiahUnifiedMode, resolveLauncherTurnDecision } from "./chatLauncherEngine";
import { enrichLauncherDecisionWithFrontDoorDiscovery, listDiscoveryRecommendations, resolveDiscoveryAccessFacts } from "./frontDoorDiscoveryEngine";
import { EIAH_SOLUTION_CATALOG, SOLUTION_STATE_LABELS, type SolutionStateId } from "./eiahDiscoveryContract";

/**
 * P3.2.1 — fase B da homologação: passa o resultado ESTRUTURADO de cada cenário (gravado pela fase A, real ou simulado)
 * pelo caminho real do engine da EIAH (decisão do turno -> gate -> enriquecedor), com a API injetada devolvendo o resultado
 * gravado. Função pura (sem rede, sem I/O).
 *
 * Disponibilidade: calculada sobre um contexto de acesso SINTÉTICO (nenhum produto instalado, sem entitlements). NÃO
 * representa a disponibilidade operacional real de nenhum workspace.
 */
export type ReplayInput = { scenarioId: string; input: string; result: FrontDoorDiscoveryResult | null };

export const REPLAY_ACCESS_CONTEXT = {
  tenantId: "tenant-homologacao-sintetico",
  workspaceId: "workspace-homologacao-sintetico",
  activeDomain: "core",
  installedProducts: [] as string[],
  entitlements: {},
} as const;
export const REPLAY_ACCESS_CONTEXT_KIND = "synthetic_no_installations";

const UNAVAILABLE_STATES: readonly SolutionStateId[] = ["catalog_not_installed", "pilot_not_installed", "preview_not_operational", "technical_preparation", "vertical_not_enabled", "absent"];
const STATE_LABEL_LIST = Object.values(SOLUTION_STATE_LABELS);

export type SolutionCheck = {
  solutionId: string;
  solutionName: string;
  objective: string | null;
  structuredState: SolutionStateId;
  structuredStateLabel: string;
  /** Estado lido no texto SOMENTE no trecho desta solução (do seu nome até o próximo nome do catálogo). */
  shownStateLabel: string | null;
  /** Correspondência com o catálogo: estado exibido = estado estruturado calculado pelo catálogo. */
  catalogMatch: boolean;
  /** Relevância contextual: a solução atende a um objetivo ou ao segmento do perfil interpretado. */
  contextualRelevance: boolean;
  operationallyAvailable: boolean;
};

function markerPositions(content: string, solutionName: string) {
  const positions = new Set<number>();
  for (const marker of [`**${solutionName}**: `, `${solutionName}: `]) {
    for (let at = content.indexOf(marker); at >= 0; at = content.indexOf(marker, at + 1)) {
      // Posição normalizada ao início do nome (as duas formas de marcador nunca se sobrepõem).
      positions.add(marker.startsWith("**") ? at + 2 : at);
    }
  }
  return [...positions].sort((a, b) => a - b);
}

/**
 * Trecho exclusivo da n-ésima ocorrência de uma solução: do seu nome até o início do próximo nome de qualquer solução do
 * catálogo. Assim o estado de uma solução nunca é capturado do trecho de outra.
 */
export function solutionSegment(content: string, solutionName: string, occurrence = 0): string | null {
  const start = markerPositions(content, solutionName)[occurrence];
  if (start === undefined) return null;
  const afterName = start + solutionName.length;
  const next = EIAH_SOLUTION_CATALOG.flatMap((solution) => markerPositions(content, solution.name))
    .filter((index) => index > afterName)
    .sort((a, b) => a - b)[0];
  return content.slice(start, next ?? content.length);
}

export function checkSolutions(content: string, items: ReturnType<typeof listDiscoveryRecommendations>, profile: { objectives: readonly string[]; segment: string } | null): SolutionCheck[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const solution = EIAH_SOLUTION_CATALOG.find((candidate) => candidate.id === item.solutionId);
    const occurrence = seen.get(item.solutionName) ?? 0;
    seen.set(item.solutionName, occurrence + 1);
    const segment = solutionSegment(content, item.solutionName, occurrence);
    const labels = segment ? STATE_LABEL_LIST.filter((label) => segment.includes(`_${label}_`)) : [];
    const shownStateLabel = labels.length === 1 ? labels[0] : null; // nenhum ou ambíguo = sem estado associável
    const structuredStateLabel = SOLUTION_STATE_LABELS[item.state];
    const contextualRelevance = Boolean(
      profile && solution && (solution.objectives.some((objective) => profile.objectives.includes(objective)) || (solution.segments ?? []).some((value) => value === profile.segment)),
    );
    return {
      solutionId: item.solutionId,
      solutionName: item.solutionName,
      objective: item.objective,
      structuredState: item.state,
      structuredStateLabel,
      shownStateLabel,
      catalogMatch: shownStateLabel === structuredStateLabel,
      contextualRelevance,
      operationallyAvailable: !UNAVAILABLE_STATES.includes(item.state),
    };
  });
}

export type ReplayRow = Awaited<ReturnType<typeof replayDiscoveryHomologation>>[number];

/**
 * Validação de um cenário. Aprovação automática exige: shouldCreateRun === false explícito; sem Economy; origem coerente com
 * a fase A; uma única interpretação solicitada; esclarecimento quando o desfecho é clarify; e, quando o desfecho é
 * interpreted, ao menos uma solução, todas com estado associável igual ao do catálogo e relevantes ao perfil.
 * Qualidade da recomendação NÃO é verificável automaticamente: fica marcada para revisão humana.
 */
export function validateReplayRow(row: ReplayRow, phaseA: { outcome: string | null; interpretationSource: string | null }) {
  const failures: string[] = [];
  if (row.shouldCreateRun !== false) failures.push("shouldCreateRun_not_explicit_false");
  if (row.mentionsEconomy) failures.push("economy_mentioned");
  if (row.interpretationRequested !== (phaseA.outcome === null ? 0 : 1)) failures.push("interpretation_request_count");
  const source = row.discoverySnapshot?.source ?? null;
  if (phaseA.outcome !== null) {
    const expectedSource = phaseA.interpretationSource === "model" && ["interpreted", "clarify", "route_existing", "out_of_scope"].includes(phaseA.outcome) ? "model" : "fallback";
    if (source !== expectedSource) failures.push("interpretation_source_mismatch");
  }
  if (phaseA.outcome === "clarify" && row.solutions.length > 0) failures.push("clarify_with_recommendations");
  if (phaseA.outcome === "clarify" && row.discoverySnapshot?.outcome !== "clarify") failures.push("clarify_not_reflected");
  if (phaseA.outcome === "interpreted") {
    if (row.solutions.length === 0) failures.push("no_solution_identified");
    for (const solution of row.solutions) {
      if (solution.shownStateLabel === null) failures.push(`solution_without_state:${solution.solutionId}`);
      else if (!solution.catalogMatch) failures.push(`state_mismatch:${solution.solutionId}`);
      if (!solution.contextualRelevance) failures.push(`incompatible_recommendation:${solution.solutionId}`);
    }
  }
  return {
    passed: failures.length === 0,
    failures,
    catalogMatch: row.solutions.every((solution) => solution.catalogMatch),
    contextualRelevance: row.solutions.every((solution) => solution.contextualRelevance),
    recommendationQuality: "requires_human_review" as const,
  };
}

export async function replayDiscoveryHomologation(inputs: readonly ReplayInput[]) {
  const facts = resolveDiscoveryAccessFacts({ catalogAgents: [], accessContext: REPLAY_ACCESS_CONTEXT });
  const rows = [];
  for (const item of inputs) {
    const routeIntent = detectLauncherRouteIntent(item.input, false);
    const eiahMode = resolveLauncherEiahUnifiedMode({ isUnifiedEiah: true, launcherTopic: undefined, routeIntent });
    const decision = await resolveLauncherTurnDecision({
      input: item.input,
      trimmedInput: item.input,
      routeIntent,
      proposalMode: false,
      isUnifiedEiah: true,
      eiahMode,
      agentProfile: null,
      catalogAgents: [],
      intentUnknown: true,
      confidence: 0.4,
      previousUserMessage: null,
      previousAssistantMessage: null,
      previousAssistantSnapshot: null,
      accessContext: { ...REPLAY_ACCESS_CONTEXT, installedProducts: [...REPLAY_ACCESS_CONTEXT.installedProducts] },
    });
    let interpretationRequested = 0;
    const final = item.result
      ? await enrichLauncherDecisionWithFrontDoorDiscovery(decision, async () => {
          interpretationRequested++;
          return { data: item.result };
        })
      : decision;
    const content = final?.content ?? "";
    const discoverySnapshot = final && "frontDoorDiscovery" in final ? (final.frontDoorDiscovery ?? null) : null;
    const profile = discoverySnapshot?.profile ?? null;
    // Fonte estruturada: a mesma lista que o engine usa para compor o texto (só quando houve recomendação composta).
    const recommended = profile && discoverySnapshot?.outcome === "interpreted" ? listDiscoveryRecommendations(profile, facts) : [];
    rows.push({
      scenarioId: item.scenarioId,
      accessContextKind: REPLAY_ACCESS_CONTEXT_KIND,
      routeIntent,
      kindBeforeInterpretation: decision?.kind ?? null,
      kindFinal: final?.kind ?? null,
      interpretationRequested,
      shouldCreateRun: final?.shouldCreateRun ?? null,
      discoverySnapshot,
      quickReplies: final?.resolvedQuickReplies ?? [],
      solutions: checkSolutions(content, recommended, profile),
      mentionsEconomy: /Economy/.test(content),
      content,
    });
  }
  return rows;
}
