import {
  EMPTY_DISCOVERY_PROFILE,
  frontDoorDiscoveryProfileSchema,
  frontDoorDiscoveryResultSchema,
  mergeFrontDoorDiscoveryProfile,
  type DiscoveryObjective,
  type DiscoverySegment,
  type FrontDoorDiscoveryOutcome,
  type FrontDoorDiscoveryProfile,
  type FrontDoorDiscoveryResult,
} from "@eiah/contracts";
import { listPublicProductTaxonomyByClass } from "@eiah/core/taxonomy/publicProductTaxonomy";
import { apiFrontDoorDiscovery } from "@/lib/api";
import { buildProposalCostReductionReply, buildProposalUsagePromptReply } from "./proposalCopy";
import { buildProposalQuickReplies } from "./proposalQuickReplies";
import {
  DISCOVERY_GAPS,
  DISCOVERY_MAX_CLARIFICATIONS,
  DISCOVERY_OBJECTIVE_LABELS,
  DISCOVERY_OPENING_LABELS,
  DISCOVERY_SEGMENT_CHOICES,
  DISCOVERY_SEGMENT_GAPS,
  DISCOVERY_SEGMENT_LABELS,
  EIAH_DISCOVERY_COPY,
  DISCOVERY_COST_SCOPE_CHOICES,
  type DiscoveryCostScope,
  EIAH_SOLUTION_CATALOG,
  SOLUTION_STATE_LABELS,
  normalizeAgentKeyForDiscovery,
  solutionDescription,
  type DiscoveryAccessFacts,
  type SolutionStateId,
} from "./eiahDiscoveryContract";

/**
 * P3.2 — Engine da descoberta do Front Door. Executa o contrato do agente EIAH:
 *  1) gate estrutural (sem listas de profissões): decide QUANDO a mensagem vai ao intake semântico;
 *  2) chama a API (runtime central de providers) e valida a resposta de novo, de forma independente;
 *  3) compõe a recomendação de forma determinística a partir do catálogo oficial e da sessão autorizada;
 *  4) sem provider, oferece descoberta guiada honesta (nunca finge interpretação).
 * A descoberta é informativa: `shouldCreateRun=false` sempre; o modelo nunca autoriza execução.
 */

export type FrontDoorDiscoverySource = "model" | "canonical" | "fallback" | "none";

export type FrontDoorDiscoverySnapshot = {
  status: "open" | "closed";
  profile: FrontDoorDiscoveryProfile;
  source: FrontDoorDiscoverySource;
  outcome: FrontDoorDiscoveryOutcome | "opened";
  clarifications: number;
  /** Observabilidade sanitizada (sem prompt, texto ou credencial). */
  model?: { provider: string | null; modelUsed: string | null; completionId: string | null } | null;
  /** Escopo de custos CONFIRMADO pelo usuário (entrada canônica); estado do engine, fora do contrato semântico. */
  costScope?: DiscoveryCostScope | null;
};

export type FrontDoorDiscoveryRequestPayload<D> = {
  message: string;
  profile: FrontDoorDiscoveryProfile | null;
  clarifications: number;
  facts: DiscoveryAccessFacts;
  /** Área escolhida por chip canônico: atualiza o perfil sem modelo. */
  canonicalSegment?: DiscoverySegment;
  /** Escopo de custos escolhido por opção canônica neste turno. */
  canonicalCostScope?: DiscoveryCostScope;
  /** Escopo de custos já confirmado em turno anterior (snapshot aberto). */
  confirmedCostScope?: DiscoveryCostScope | null;
  /** Decisão do roteamento determinístico existente; restaurada quando o modelo indica página, proposta, especialista ou execução. */
  deterministicDecision: D | null;
};

type DiscoveryDecision = {
  shouldCreateRun?: boolean;
  content?: string;
  resolvedQuickReplies?: string[];
  frontDoorDiscoveryRequest?: FrontDoorDiscoveryRequestPayload<unknown>;
  frontDoorDiscovery?: FrontDoorDiscoverySnapshot;
  frontDoorDiscoveryOpening?: boolean;
};

const normalize = (value: string) =>
  value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const words = (value: string) => normalize(value).split(" ").filter(Boolean).length;
const hasWord = (normalized: string, term: string) => new RegExp(`(^|[^a-z0-9])${term.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}([^a-z0-9]|$)`).test(normalized);

/** Nomes canônicos de páginas (taxonomia oficial) e da navegação: pedido explícito de navegação é preservado. */
const PAGE_TERMS = [
  ...listPublicProductTaxonomyByClass("operational_surface").map((entry) => normalize(entry.publicName)),
  "pagina",
  "paginas",
  "menu",
  "perfil",
  // Nome da vertical citado explicitamente ("como funciona o IMOB") segue o roteamento da vertical.
  "imob",
];
/** Pedido comercial explícito sobre a PRÓPRIA EIAH (planos, preço, proposta): preserva a rota comercial. */
const EIAH_COMMERCIAL_TERMS = ["proposta", "plano", "planos", "preco", "precos", "mensalidade", "orcamento", "assinatura", "quanto custa"];
/** Imperativo de execução no início da mensagem: pedido explícito de execução, nunca inferido. */
const EXECUTION_IMPERATIVES = ["execute", "executar", "rode", "rodar", "simule", "simular", "dispare", "crie um run", "criar um run", "crie uma run", "criar uma run"];
/** Especialistas públicos citados pelo nome: pedido explícito de especialista. */
const SPECIALIST_TERMS = listPublicProductTaxonomyByClass("specialist").flatMap((entry) => [normalize(entry.publicName), normalize(entry.technicalId)]);

/** Pedido explícito de execução (imperativo no início). Pedir não é autorizar: a execução segue a governança existente. */
export function isExplicitExecutionRequest(input: string) {
  const normalized = normalize(input);
  return EXECUTION_IMPERATIVES.some((term) => normalized === term || normalized.startsWith(`${term} `));
}

export function isExplicitNavigationOrRequest(input: string) {
  const normalized = normalize(input);
  return (
    PAGE_TERMS.some((term) => hasWord(normalized, term)) ||
    EIAH_COMMERCIAL_TERMS.some((term) => hasWord(normalized, term)) ||
    EXECUTION_IMPERATIVES.some((term) => normalized === term || normalized.startsWith(`${term} `)) ||
    SPECIALIST_TERMS.some((term) => term.length >= 3 && hasWord(normalized, term))
  );
}

/** Decisões locais que são só palpite genérico ou roteamento por palavra incidental (nunca resposta exata). */
const GENERIC_LOCAL_KINDS = new Set([
  "contextual_fallback",
  "clarification",
  "confidence",
  "orchestrator_guidance",
  "legal_context_entry",
  "legal_data_collection",
]);
const INCIDENTAL_LOCAL_KINDS = new Set(["help_reply", "needs_run", "imob_context_entry"]);
export const DISCOVERY_MIN_WORDS_GENERIC = 2;
export const DISCOVERY_MIN_WORDS_INCIDENTAL = 6;

export type FrontDoorDiscoveryGateInput = {
  input: string;
  isUnifiedEiah: boolean;
  proposalMode: boolean;
  routeIntent: string;
  hasReceptionSelection: boolean;
  localDecisionKind: string | null;
  /** O texto coincide exatamente com uma intenção/opção canônica do tutor EIAH (ex.: chips). */
  exactTutorIntent: boolean;
  /** Pedido jurídico explícito, handoff explícito de vertical ou troca explícita de agente. */
  explicitSpecialistRequest: boolean;
  previousDiscovery: FrontDoorDiscoverySnapshot | null | undefined;
};

export type FrontDoorDiscoveryGateResult =
  | { claim: false }
  | { claim: true; reason: "open_discovery" | "generic_local" | "incidental_route"; canonicalSegment?: DiscoverySegment; canonicalCostScope?: DiscoveryCostScope };

/**
 * Gate ESTRUTURAL: não reconhece profissões por palavra-chave. Uma mensagem de texto livre vai ao intake semântico quando
 * a descoberta está aberta, ou quando o roteamento local só tem um palpite genérico, ou quando uma rota de ajuda/proposta/
 * execução foi escolhida por palavra incidental em mensagem longa — sempre preservando pedidos explícitos (página,
 * proposta da EIAH, execução imperativa, especialista, handoff) e as opções canônicas do tutor.
 */
export function resolveFrontDoorDiscoveryGate(params: FrontDoorDiscoveryGateInput): FrontDoorDiscoveryGateResult {
  if (!params.isUnifiedEiah || params.proposalMode || params.hasReceptionSelection) return { claim: false };
  const text = params.input.trim();
  if (!text) return { claim: false };
  const canonical = DISCOVERY_SEGMENT_CHOICES.find((choice) => choice.label === text);
  if (canonical && params.previousDiscovery?.status === "open") return { claim: true, reason: "open_discovery", canonicalSegment: canonical.segment };
  const costChoice = DISCOVERY_COST_SCOPE_CHOICES.find((choice) => choice.label === text);
  if (costChoice && params.previousDiscovery?.status === "open") return { claim: true, reason: "open_discovery", canonicalCostScope: costChoice.scope };
  if (params.exactTutorIntent || params.explicitSpecialistRequest || isExplicitNavigationOrRequest(text)) return { claim: false };
  if (params.previousDiscovery?.status === "open") return { claim: true, reason: "open_discovery" };
  const kind = params.localDecisionKind;
  if (kind === null || GENERIC_LOCAL_KINDS.has(kind)) {
    return words(text) >= DISCOVERY_MIN_WORDS_GENERIC ? { claim: true, reason: "generic_local" } : { claim: false };
  }
  // Rota de execução do orquestrador (analisar/auditar/executar) é pedido operacional: nunca reivindicada.
  if (INCIDENTAL_LOCAL_KINDS.has(kind) && params.routeIntent !== "orchestrator" && words(text) >= DISCOVERY_MIN_WORDS_INCIDENTAL) {
    return { claim: true, reason: "incidental_route" };
  }
  return { claim: false };
}

export function resolveDiscoveryAccessFacts(params: {
  catalogAgents?: ReadonlyArray<{ id?: string | null; name?: string | null }> | null;
  accessContext?: { installedProducts?: string[] | null; entitlements?: { IMOB_INSTALLED?: boolean; REAL_ESTATE_CORE?: boolean } | null } | null;
}): DiscoveryAccessFacts {
  const installedAgentIds = new Set<string>();
  for (const agent of params.catalogAgents ?? []) {
    for (const value of [agent.id, agent.name]) if (value) installedAgentIds.add(normalizeAgentKeyForDiscovery(value));
  }
  const products = (params.accessContext?.installedProducts ?? []).map((item) => item.toUpperCase());
  return {
    installedAgentIds,
    imobInstalled: params.accessContext?.entitlements?.IMOB_INSTALLED === true || params.accessContext?.entitlements?.REAL_ESTATE_CORE === true || products.includes("IMOB"),
    logisticaEnabled: products.includes("LOGISTICA"),
  };
}

export function buildFrontDoorDiscoveryDecision<D>(payload: FrontDoorDiscoveryRequestPayload<D>) {
  return {
    kind: "front_door_discovery",
    shouldCreateRun: false,
    content: EIAH_DISCOVERY_COPY.pending,
    launcherRouteIntent: "help",
    presentationRouteIntent: "help",
    eiahMode: "help",
    renderVariant: "simple_help",
    resolvedQuickReplies: [],
    persistIntent: { intent: "front_door_discovery", confidenceFloor: 0.8 },
    frontDoorDiscoveryRequest: payload,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Composição determinística

function activityLine(profile: FrontDoorDiscoveryProfile) {
  const label = profile.profession ?? profile.activity;
  const segment = profile.segment !== "undeclared" ? DISCOVERY_SEGMENT_LABELS[profile.segment] : null;
  if (label && segment && !normalize(label).includes(normalize(segment))) return `${label} (${segment})`;
  return label ?? segment;
}

export type DiscoveryRecommendationItem = {
  /** Objetivo que motivou a recomendação; null = recomendada pelo segmento. */
  objective: DiscoveryObjective | null;
  solutionId: string;
  solutionName: string;
  state: SolutionStateId;
};

/**
 * Lista ESTRUTURADA e determinística das recomendações (mesma fonte do texto composto): até 2 soluções do catálogo por
 * objetivo e, depois, as soluções do segmento ainda não citadas. Estados calculados pelos fatos de acesso informados.
 */
export function listDiscoveryRecommendations(profile: FrontDoorDiscoveryProfile, facts: DiscoveryAccessFacts): DiscoveryRecommendationItem[] {
  const items: DiscoveryRecommendationItem[] = [];
  const used = new Set<string>();
  const item = (objective: DiscoveryObjective | null, solution: (typeof EIAH_SOLUTION_CATALOG)[number]): DiscoveryRecommendationItem => ({
    objective,
    solutionId: solution.id,
    solutionName: solution.name,
    state: solution.state(facts),
  });
  for (const objective of profile.objectives) {
    const candidates = EIAH_SOLUTION_CATALOG.filter(
      (solution) => solution.objectives.includes(objective) && (!solution.segments || solution.segments.includes(profile.segment)) && solution.id !== "eiah_front_door",
    ).slice(0, 2);
    for (const solution of candidates) {
      used.add(solution.id);
      items.push(item(objective, solution));
    }
  }
  for (const solution of EIAH_SOLUTION_CATALOG.filter((candidate) => candidate.segments?.includes(profile.segment))) {
    if (!used.has(solution.id)) items.push(item(null, solution));
  }
  return items;
}

const solutionById = (id: string) => EIAH_SOLUTION_CATALOG.find((solution) => solution.id === id);
const renderSolution = (entry: DiscoveryRecommendationItem) => {
  const solution = solutionById(entry.solutionId);
  return `${entry.solutionName}: ${solution ? solutionDescription(solution) : ""} — _${SOLUTION_STATE_LABELS[entry.state]}_`;
};

function recommendationLines(profile: FrontDoorDiscoveryProfile, facts: DiscoveryAccessFacts) {
  const lines: string[] = [];
  const items = listDiscoveryRecommendations(profile, facts);
  for (const objective of profile.objectives) {
    const parts = items.filter((entry) => entry.objective === objective).map(renderSolution);
    const gap = DISCOVERY_GAPS[objective];
    lines.push(`- **${DISCOVERY_OBJECTIVE_LABELS[objective]}**: ${parts.length > 0 ? parts.join("; ") : "eu oriento aqui na conversa, passo a passo"}${gap ? `. ${gap}` : ""}`);
  }
  for (const entry of items.filter((candidate) => candidate.objective === null)) {
    const solution = solutionById(entry.solutionId);
    lines.push(`- **${entry.solutionName}**: ${solution ? solutionDescription(solution) : ""} — _${SOLUTION_STATE_LABELS[entry.state]}_`);
  }
  const segmentGap = DISCOVERY_SEGMENT_GAPS[profile.segment];
  if (segmentGap) lines.push(`- ${segmentGap}`);
  return lines;
}

function hasCatalogNotInstalled(profile: FrontDoorDiscoveryProfile, facts: DiscoveryAccessFacts) {
  return EIAH_SOLUTION_CATALOG.some(
    (solution) =>
      (profile.objectives.some((objective) => solution.objectives.includes(objective)) || solution.segments?.includes(profile.segment)) &&
      ["catalog_not_installed", "pilot_not_installed", "vertical_not_enabled"].includes(solution.state(facts)),
  );
}

export function composeDiscoveryRecommendation(profile: FrontDoorDiscoveryProfile, facts: DiscoveryAccessFacts, source: FrontDoorDiscoverySource) {
  const activity = activityLine(profile);
  const understood = [
    EIAH_DISCOVERY_COPY.understoodTitle,
    ...(activity ? [`- Atividade: ${activity}`] : []),
    ...(profile.objectives.length > 0 ? [`- Objetivos: ${profile.objectives.map((objective) => DISCOVERY_OBJECTIVE_LABELS[objective]).join(", ")}`] : []),
    ...(profile.needs.length > 0 ? [`- Necessidades: ${profile.needs.join("; ")}`] : []),
    ...(profile.constraints.length > 0 ? [`- Restrições: ${profile.constraints.join("; ")}`] : []),
  ];
  const recommendations = recommendationLines(profile, facts);
  const missingObjective = profile.objectives.length === 0;
  return [
    source === "model" ? EIAH_DISCOVERY_COPY.sourceModel : source === "canonical" ? EIAH_DISCOVERY_COPY.sourceCanonical : EIAH_DISCOVERY_COPY.sourceFallback,
    "",
    ...understood,
    "",
    EIAH_DISCOVERY_COPY.recommendationsTitle,
    ...(recommendations.length > 0 ? recommendations : ["- Eu oriento aqui na conversa, passo a passo, com o que já está disponível na plataforma."]),
    "",
    EIAH_DISCOVERY_COPY.startTitle,
    missingObjective ? EIAH_DISCOVERY_COPY.askObjective : EIAH_DISCOVERY_COPY.startStep,
    ...(hasCatalogNotInstalled(profile, facts) ? ["", EIAH_DISCOVERY_COPY.installNote] : []),
    "",
    EIAH_DISCOVERY_COPY.noExecution,
  ].join("\n");
}

/**
 * Escopo de uma redução de custos a partir da interpretação validada. LIMITAÇÃO DO CONTRATO: não há campo de escopo
 * de custos; segmento, profissão, atividade e o texto livre de `needs` NÃO bastam para afirmar custos do negócio
 * (seriam suposição). "business" só quando: escolha confirmada, OU intenção de descoberta, desfecho interpretado, sem
 * pedido de esclarecimento E outro objetivo profissional canônico junto de cost_reduction (ex.: importação,
 * faturamento, operação imobiliária). commercial_question + cost_reduction é contraditório pelo contrato => ambíguo.
 */
/** Objetivos que não indicam operação do negócio: o próprio cost_reduction, uso da plataforma e "outro". */
const NON_PROFESSIONAL_OBJECTIVES = new Set<DiscoveryObjective>(["cost_reduction", "platform_usage", "other"]);

export function resolveCostScope(params: {
  interpretation: { intent: string; needsClarification: boolean } | null;
  outcome: FrontDoorDiscoveryOutcome;
  profile: FrontDoorDiscoveryProfile;
  confirmed: DiscoveryCostScope | null;
}): DiscoveryCostScope | "ambiguous" {
  if (params.confirmed) return params.confirmed;
  const interpretation = params.interpretation;
  if (!interpretation || params.outcome !== "interpreted" || interpretation.needsClarification) return "ambiguous";
  if (interpretation.intent !== "solution_discovery") return "ambiguous";
  const professionalObjective = params.profile.objectives.some((objective) => !NON_PROFESSIONAL_OBJECTIVES.has(objective));
  return professionalObjective ? "business" : "ambiguous";
}

function composeClarification(profile: FrontDoorDiscoveryProfile) {
  const question = profile.segment === "undeclared" && !profile.profession && !profile.activity ? EIAH_DISCOVERY_COPY.askSegment : EIAH_DISCOVERY_COPY.askObjective;
  return [EIAH_DISCOVERY_COPY.clarifyIntro, "", question].join("\n");
}

const hasProfileData = (profile: FrontDoorDiscoveryProfile | null | undefined) =>
  Boolean(profile && (profile.segment !== "undeclared" || profile.objectives.length > 0 || profile.profession || profile.activity));

const recommendationReplies = () => [EIAH_DISCOVERY_COPY.quickReplies.detailTask, EIAH_DISCOVERY_COPY.quickReplies.otherObjective, EIAH_DISCOVERY_COPY.quickReplies.platform];
const segmentReplies = () => DISCOVERY_SEGMENT_CHOICES.map((choice) => choice.label);

function sanitizeProfile(profile: FrontDoorDiscoveryProfile | null | undefined) {
  const parsed = frontDoorDiscoveryProfileSchema.safeParse(profile);
  return parsed.success ? parsed.data : null;
}

type DiscoveryApi = (body: { message: string; profile: FrontDoorDiscoveryProfile | null }, signal?: AbortSignal) => Promise<{ data: unknown }>;

/** Mais que o prazo do servidor (12 s): o servidor responde o desfecho explícito antes de o cliente desistir. */
export const FRONT_DOOR_DISCOVERY_CLIENT_TIMEOUT_MS = 20_000;

async function requestInterpretation(payload: { message: string; profile: FrontDoorDiscoveryProfile | null }, api: DiscoveryApi, timeoutMs: number): Promise<FrontDoorDiscoveryResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const none = (outcome: FrontDoorDiscoveryOutcome, errorCategory: string): FrontDoorDiscoveryResult => ({
    outcome,
    interpretation: null,
    meta: { interpretationSource: "none", provider: null, modelRequested: null, modelUsed: null, requestId: null, completionId: null, inputTokens: null, outputTokens: null, latencyMs: null, attempts: 0, estimatedCostUsd: null, errorCategory },
  });
  try {
    // O prazo vale mesmo que o transporte ignore o sinal de cancelamento.
    const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    const response = await Promise.race([api(payload, controller.signal), aborted]);
    // Validação independente no cliente: o mesmo schema fechado; qualquer divergência é tratada como resposta inválida.
    const parsed = frontDoorDiscoveryResultSchema.safeParse(response?.data);
    return parsed.success ? parsed.data : none("invalid", "client_schema_rejected");
  } catch {
    return controller.signal.aborted ? none("timeout", "client_timeout") : none("unavailable", "client_request_failed");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Enriquecedor do launcher (mesmo padrão dos demais): resolve a descoberta pedida pelo engine ou marca a abertura da
 * descoberta nas opções canônicas. Decisões sem descoberta passam intactas.
 */
export async function enrichLauncherDecisionWithFrontDoorDiscovery<D extends DiscoveryDecision>(
  decision: D | null,
  api: DiscoveryApi = apiFrontDoorDiscovery,
  timeoutMs = FRONT_DOOR_DISCOVERY_CLIENT_TIMEOUT_MS,
): Promise<D | null> {
  if (!decision) return decision;
  if (!decision.frontDoorDiscoveryRequest) {
    if (!decision.frontDoorDiscoveryOpening) return decision;
    return {
      ...decision,
      shouldCreateRun: false,
      frontDoorDiscovery: { status: "open", profile: EMPTY_DISCOVERY_PROFILE, source: "none", outcome: "opened", clarifications: 0 },
    };
  }
  const request = decision.frontDoorDiscoveryRequest;
  const previous = sanitizeProfile(request.profile);
  const facts = request.facts;
  const base = { ...decision, frontDoorDiscoveryRequest: undefined, shouldCreateRun: false } as D;

  const finish = (content: string, snapshot: FrontDoorDiscoverySnapshot, quickReplies: string[]): D => ({
    ...base,
    content,
    resolvedQuickReplies: quickReplies.slice(0, 3),
    frontDoorDiscovery: snapshot,
  });

  const confirmedCostScope = request.confirmedCostScope ?? null;
  // Resposta comercial canônica (sem run, sem contratação): discovery encerrada; o fluxo comercial existente coleta uso.
  const finishCommercial = (content: string, profile: FrontDoorDiscoveryProfile, costScope: DiscoveryCostScope | null,
    model: FrontDoorDiscoverySnapshot["model"], source: FrontDoorDiscoverySource): D =>
    finish(`${content}\n\n${EIAH_DISCOVERY_COPY.noExecution}`,
      { status: "closed", profile, source, outcome: "route_existing", clarifications: request.clarifications, model, costScope },
      [...buildProposalQuickReplies({ proposalDomain: "saas", conversationStage: "proposal_collecting_usage" })]);
  // Esclarecimento do escopo de custos com limite: esgotado => opções explícitas, sem recomendação (sem laço).
  const finishCostScope = (profile: FrontDoorDiscoveryProfile, model: FrontDoorDiscoverySnapshot["model"]): D => {
    const replies = DISCOVERY_COST_SCOPE_CHOICES.map((choice) => choice.label);
    if (request.clarifications >= DISCOVERY_MAX_CLARIFICATIONS) {
      return finish(EIAH_DISCOVERY_COPY.costScopeExhausted, { status: "open", profile, source: "model", outcome: "clarify", clarifications: request.clarifications, model, costScope: null }, replies);
    }
    return finish(EIAH_DISCOVERY_COPY.costScopeClarification, { status: "open", profile, source: "model", outcome: "clarify", clarifications: request.clarifications + 1, model, costScope: null }, replies);
  };

  // Entrada canônica (chip de área): atualiza o perfil sem modelo, declarando a origem.
  if (request.canonicalSegment) {
    const profile: FrontDoorDiscoveryProfile = { ...(previous ?? EMPTY_DISCOVERY_PROFILE), segment: request.canonicalSegment, turns: Math.min((previous?.turns ?? 0) + 1, 5) };
    return finish(
      composeDiscoveryRecommendation(profile, facts, "canonical"),
      { status: "open", profile, source: "canonical", outcome: "interpreted", clarifications: request.clarifications },
      recommendationReplies(),
    );
  }

  // Escopo de custos escolhido por opção canônica: resolve sem modelo, preservando o perfil já confirmado.
  if (request.canonicalCostScope) {
    const profile: FrontDoorDiscoveryProfile = { ...(previous ?? EMPTY_DISCOVERY_PROFILE), turns: Math.min((previous?.turns ?? 0) + 1, 5) };
    if (request.canonicalCostScope === "eiah_subscription") return finishCommercial(buildProposalCostReductionReply(), profile, "eiah_subscription", null, "canonical");
    return finish(
      composeDiscoveryRecommendation(profile, facts, "canonical"),
      { status: "open", profile, source: "canonical", outcome: "interpreted", clarifications: request.clarifications, costScope: "business" },
      recommendationReplies(),
    );
  }

  const result = await requestInterpretation({ message: request.message, profile: previous }, api, timeoutMs);
  const model = result.meta.interpretationSource === "model" ? { provider: result.meta.provider, modelUsed: result.meta.modelUsed, completionId: result.meta.completionId } : null;

  if (result.outcome === "route_existing") {
    // O modelo classificou como página, proposta da EIAH, especialista, execução ou troca de assunto: volta ao roteamento
    // determinístico que já existia. O modelo não autoriza nada; quem governa é o fluxo existente.
    const restored = request.deterministicDecision as D | null;
    // Etapa 1: decisão nula não concede autoridade. Sem decisão determinística, a conversa esclarece (sem run).
    if (!restored) {
      const current = previous ?? EMPTY_DISCOVERY_PROFILE;
      // commercial_question é, pelo contrato canônico, pergunta sobre planos/preços DA EIAH; custos do negócio são
      // objetivo profissional. commercial_question + cost_reduction é contraditório: sem escopo confirmado, esclarece.
      if (result.interpretation?.intent === "commercial_question") {
        if (result.interpretation.objectives.includes("cost_reduction")) {
          if (confirmedCostScope === "eiah_subscription") return finishCommercial(buildProposalCostReductionReply(), current, "eiah_subscription", model, "model");
          return finishCostScope(current, model);
        }
        return finishCommercial(buildProposalUsagePromptReply({ missingUsers: true, missingRuns: true }), current, confirmedCostScope, model, "model");
      }
      return finish(EIAH_DISCOVERY_COPY.unresolvedRoute, { status: "open", profile: current, source: "model", outcome: "clarify", clarifications: request.clarifications, model, costScope: confirmedCostScope },
        [...EIAH_DISCOVERY_COPY.unresolvedRouteReplies]);
    }
    return { ...restored, frontDoorDiscovery: { status: "closed", profile: previous ?? EMPTY_DISCOVERY_PROFILE, source: "model", outcome: "route_existing", clarifications: request.clarifications, model } } as D;
  }

  if (result.outcome === "out_of_scope") {
    return finish(EIAH_DISCOVERY_COPY.outOfScope, { status: "closed", profile: previous ?? EMPTY_DISCOVERY_PROFILE, source: "model", outcome: "out_of_scope", clarifications: request.clarifications, model }, [
      EIAH_DISCOVERY_COPY.quickReplies.platform,
    ]);
  }

  if ((result.outcome === "interpreted" || result.outcome === "clarify") && result.interpretation) {
    const profile = mergeFrontDoorDiscoveryProfile(previous, result.interpretation);
    // Teto do contador: depois do limite não há incremento indefinido (turnos seguintes mantêm o mesmo valor).
    const clarifications = result.outcome === "clarify" ? Math.min(request.clarifications + 1, DISCOVERY_MAX_CLARIFICATIONS + 1) : request.clarifications;
    const exhausted = clarifications > DISCOVERY_MAX_CLARIFICATIONS;
    // Escopo de custos: decidido pela interpretação VALIDADA (intenção, needsClarification, desfecho, objetivos, contexto
    // estruturado) e pela escolha já confirmada — nunca por palavras da mensagem.
    if (profile.objectives.includes("cost_reduction")) {
      const scope = resolveCostScope({ interpretation: result.interpretation, outcome: result.outcome, profile, confirmed: confirmedCostScope });
      if (scope === "ambiguous") return finishCostScope(profile, model);
      if (scope === "eiah_subscription") return finishCommercial(buildProposalCostReductionReply(), profile, "eiah_subscription", model, "model");
    }
    if (result.outcome === "interpreted") {
      return finish(composeDiscoveryRecommendation(profile, facts, "model"), { status: "open", profile, source: "model", outcome: result.outcome, clarifications, model, costScope: confirmedCostScope }, recommendationReplies());
    }
    if (exhausted) {
      // Limite atingido com ambiguidade não resolvida: opções explícitas, sem recomendação automática nem execução.
      return finish(EIAH_DISCOVERY_COPY.clarifyExhausted, { status: "open", profile, source: "model", outcome: "clarify", clarifications, model, costScope: confirmedCostScope }, segmentReplies());
    }
    return finish(composeClarification(profile), { status: "open", profile, source: "model", outcome: "clarify", clarifications, model }, profile.segment === "undeclared" ? segmentReplies() : recommendationReplies());
  }

  // Sem interpretação (desabilitado, não configurado, indisponível, cota, autenticação, prazo, resposta inválida, limite):
  // descoberta guiada honesta. Nunca apresentada como inferência; nunca cria run.
  const profile = previous ?? EMPTY_DISCOVERY_PROFILE;
  const snapshot: FrontDoorDiscoverySnapshot = { status: "open", profile, source: "fallback", outcome: result.outcome, clarifications: request.clarifications, model: null };
  if (hasProfileData(profile)) return finish(composeDiscoveryRecommendation(profile, facts, "fallback"), snapshot, recommendationReplies());
  // P3.2.2: mensagem que já é uma descrição (critério estrutural, sem palavras-chave) não recebe o pedido de "descrever".
  const described = words(request.message) >= DISCOVERY_MIN_WORDS_INCIDENTAL;
  return finish(described ? EIAH_DISCOVERY_COPY.fallbackDescribed : EIAH_DISCOVERY_COPY.fallbackNoProfile, snapshot, segmentReplies());
}

/** Abertura canônica: as opções declaradas do EIAH que perguntam o objetivo antes de listar páginas. */
export function isDiscoveryOpeningLabel(input: string) {
  return (DISCOVERY_OPENING_LABELS as readonly string[]).includes(input.trim());
}

export function attachFrontDoorDiscoveryToSnapshot<S extends { frontDoorDiscovery?: FrontDoorDiscoverySnapshot | null }>(
  snapshot: S,
  decision: { frontDoorDiscovery?: FrontDoorDiscoverySnapshot } | null,
): S {
  if (!decision?.frontDoorDiscovery) return snapshot;
  return { ...snapshot, frontDoorDiscovery: decision.frontDoorDiscovery };
}
