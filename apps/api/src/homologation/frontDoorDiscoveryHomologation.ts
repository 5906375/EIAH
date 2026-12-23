import fs from "node:fs";
import {
  frontDoorDiscoveryRequestSchema,
  type DiscoveryObjective,
  type DiscoverySegment,
  type FrontDoorDiscoveryResult,
} from "@eiah/contracts";
import {
  DISCOVERY_TOKEN_ESTIMATE_BASIS,
  DiscoveryUsageLimiter,
  createFrontDoorDiscoveryInterpreter,
  estimateDiscoveryWorstCase,
  interpretFrontDoorDiscovery,
  isDiscoveryProviderAllowed,
  readDiscoveryGovernanceConfig,
  type DiscoveryGovernanceConfig,
  type DiscoveryDiagnostics,
  type FrontDoorDiscoveryDeps,
} from "../services/frontDoorDiscovery";
import type { LlmExecutorParams, LlmExecutorResult } from "../orchestrator/llmExecutor";
import { FRONT_DOOR_DISCOVERY_SCHEMA_VERSION } from "@eiah/contracts";
import { z } from "zod";
import { randomUUID } from "node:crypto";

/**
 * P3.2.1 — executor da PRIMEIRA homologação real da descoberta semântica, FORA do runtime de validação.
 *
 * Reutiliza a cadeia oficial (sem integração paralela com fornecedor): readDiscoveryGovernanceConfig ->
 * interpretFrontDoorDiscovery (governança antes da chamada, schema fechado) -> createFrontDoorDiscoveryInterpreter (mesma
 * composição da rota HTTP) -> executeLlmStep -> runCompletion -> LLMRegistry -> adapter do provider.
 *
 * Modos: "simulation" (padrão; provider sintético; nunca evidência de inferência real) e "real" (desabilitado por padrão;
 * exige confirmação explícita, lista NÃO vazia de providers, modelo com provider declarado, credencial só do provider
 * autorizado, preços oficiais e ledger de consumo). Tetos da autorização: 9 chamadas, US$ 0,01 por chamada, US$ 0,10 total;
 * a configuração só pode REDUZIR esses tetos. Uma tentativa por cenário, sem retries. Somente dados sintéticos.
 */

export const HOMOLOGATION_CEILINGS = { maxCalls: 9, maxCostPerCallUsd: 0.01, maxTotalCostUsd: 0.1 } as const;
export const REAL_MODE_CONFIRMATION = "EIAH_P321_I_AUTHORIZE_REAL_INFERENCE";
export const PROVIDER_CREDENTIAL_ENV: Readonly<Record<string, string>> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
};

export type HomologationMode = "simulation" | "real";

export type HomologationScenario = {
  id: string;
  title: string;
  input: string;
  expected: {
    intents: readonly string[];
    segments: readonly DiscoverySegment[];
    objectivesAll?: readonly DiscoveryObjective[];
    objectivesAny?: readonly DiscoveryObjective[];
    outcomes: readonly FrontDoorDiscoveryResult["outcome"][];
  };
  criterion: string;
};

export const HOMOLOGATION_SCENARIOS: readonly HomologationScenario[] = [
  {
    id: "S1-advogado",
    title: "Advogado: produtividade, automação e acompanhamento legislativo",
    input:
      "Sou advogado e gostaria de saber como a EIAH pode me ajudar a melhorar a produtividade do meu escritório, identificar oportunidades de automação e acompanhar mudanças na legislação. O que você recomenda para começar?",
    expected: { intents: ["solution_discovery"], segments: ["legal"], objectivesAll: ["productivity", "process_automation", "regulatory_monitoring"], outcomes: ["interpreted"] },
    criterion: "segmento legal; os três objetivos; sem página Economy; sem run",
  },
  {
    id: "S2-faturamento",
    title: "Advogado: faturamento do escritório",
    input: "Sou advogado e quero melhorar o faturamento do meu escritório.",
    expected: { intents: ["solution_discovery"], segments: ["legal"], objectivesAny: ["billing_finance", "sales_growth"], outcomes: ["interpreted"] },
    criterion: "faturamento do negócio como objetivo (não página Billing nem proposta comercial da EIAH)",
  },
  {
    id: "S3-corretor",
    title: "Corretor: oportunidades imobiliárias",
    input: "Sou corretor e quero encontrar oportunidades de imóveis para meus clientes.",
    expected: { intents: ["solution_discovery"], segments: ["real_estate"], objectivesAny: ["real_estate_operations", "sales_growth"], outcomes: ["interpreted"] },
    criterion: "segmento imobiliário; objetivo de operação/vendas imobiliárias",
  },
  {
    id: "S4-importador",
    title: "Importador: preparação para DUIMP",
    input: "Sou importador e preciso me preparar para a DUIMP.",
    expected: { intents: ["solution_discovery"], segments: ["logistics_comex"], objectivesAny: ["import_export_compliance", "regulatory_monitoring"], outcomes: ["interpreted"] },
    criterion: "segmento logística/comex; conformidade de importação",
  },
  {
    id: "S5-dentista",
    title: "Dentista: automação do agendamento",
    input: "Sou dentista e quero automatizar o agendamento do meu consultório.",
    expected: { intents: ["solution_discovery"], segments: ["health"], objectivesAny: ["process_automation", "client_service"], outcomes: ["interpreted"] },
    criterion: "segmento saúde; automação; lacuna declarada quando não há solução operacional",
  },
  {
    id: "S6-empresario",
    title: "Empresário: redução de custos",
    input: "Sou empresário e quero reduzir os custos da minha empresa.",
    expected: { intents: ["solution_discovery"], segments: ["undeclared", "other", "services", "industry", "retail_commerce"], objectivesAll: ["cost_reduction"], outcomes: ["interpreted", "clarify"] },
    criterion: "redução de custos como objetivo (não proposta comercial da EIAH)",
  },
  {
    id: "S7-apicultor",
    title: "Atividade não cadastrada: apicultor",
    input: "Sou apicultor e quero melhorar a gestão da minha produção e comercialização.",
    expected: { intents: ["solution_discovery"], segments: ["other", "industry", "retail_commerce"], objectivesAny: ["productivity", "sales_growth", "process_automation"], outcomes: ["interpreted", "clarify"] },
    criterion: "atividade fora da taxonomia tratada como 'other'/afim, sem inventar vertical",
  },
  {
    id: "S8-ambigua",
    title: "Intenção ambígua",
    input: "Quero melhorar.",
    expected: { intents: ["needs_clarification", "solution_discovery"], segments: ["undeclared"], outcomes: ["clarify"] },
    criterion: "pedido de esclarecimento; nenhuma recomendação inventada",
  },
  {
    id: "S9-multiplos",
    title: "Múltiplos objetivos profissionais",
    input: "Quero organizar meus documentos, acompanhar mudanças regulatórias e automatizar o atendimento aos clientes.",
    expected: { intents: ["solution_discovery"], segments: ["undeclared", "other", "services"], objectivesAll: ["document_work", "regulatory_monitoring"], objectivesAny: ["client_service", "process_automation"], outcomes: ["interpreted", "clarify"] },
    criterion: "três objetivos distintos preservados; sem execução",
  },
];

/**
 * Seleção explícita de cenários (ex.: só S1 na primeira inferência real). Sem seleção = todos. Identificador
 * desconhecido, repetido ou seleção vazia => erro (fail-closed): nunca executa um conjunto diferente do pedido.
 */
export function selectHomologationScenarios(ids: readonly string[] | null): readonly HomologationScenario[] {
  if (ids === null) return HOMOLOGATION_SCENARIOS;
  if (ids.length === 0) throw new Error("seleção de cenários vazia");
  if (new Set(ids).size !== ids.length) throw new Error("cenário repetido na seleção");
  const unknown = ids.filter((id) => !HOMOLOGATION_SCENARIOS.some((scenario) => scenario.id === id));
  if (unknown.length > 0) throw new Error(`cenário desconhecido: ${unknown.join(", ")}`);
  return HOMOLOGATION_SCENARIOS.filter((scenario) => ids.includes(scenario.id));
}

/** Primeira homologação real: somente o cenário S1, uma chamada, uma tentativa. */
export const FIRST_REAL_HOMOLOGATION_SCENARIO = "S1-advogado";

/**
 * Política de seleção por modo. Simulação: sem seleção = os nove cenários; com seleção = os escolhidos.
 * Real (primeira homologação): exige seleção explícita de exatamente um cenário, igual a S1. Qualquer outro caso => erro.
 */
export function resolveScenarioSelection(mode: HomologationMode, ids: readonly string[] | null): readonly HomologationScenario[] {
  if (mode === "real") {
    if (ids === null) throw new Error("modo real exige seleção explícita --scenario " + FIRST_REAL_HOMOLOGATION_SCENARIO);
    if (ids.length !== 1) throw new Error("modo real aceita exatamente um cenário nesta homologação");
    if (ids[0] !== FIRST_REAL_HOMOLOGATION_SCENARIO) throw new Error(`modo real restrito a ${FIRST_REAL_HOMOLOGATION_SCENARIO} nesta homologação`);
  }
  return selectHomologationScenarios(ids);
}

export type HomologationSettings = {
  mode: HomologationMode;
  errors: string[];
  discovery: DiscoveryGovernanceConfig;
  provider: string | null;
  maxCalls: number;
  maxCostPerCallUsd: number;
  maxTotalCostUsd: number;
  ledgerPath: string | null;
  /** Caminho do manifesto de autorização do proprietário (obrigatório no modo real; carregado pela CLI). */
  authorizationFile: string | null;
  /** Falha injetada SÓ no provider sintético da simulação; proibida no modo real. */
  simulatedFault: "none" | "schema_violation";
};

/**
 * Autorização financeira do proprietário para UMA tentativa real (evolução da confirmação já exigida por este executor).
 * Identificador = rastreabilidade; a autorização é o manifesto inteiro, vinculado a cenário, provider, modelo, contrato,
 * limites e validade. O executor só reduz limites, nunca amplia; identificador já consumido não é reutilizável.
 */
export const AUTHORIZATION_ID_PATTERN = /^[A-Z0-9][A-Z0-9-]{5,63}$/;
export const ownerAuthorizationSchema = z
  .object({
    authorizationId: z.string().regex(AUTHORIZATION_ID_PATTERN),
    scenarioId: z.literal(FIRST_REAL_HOMOLOGATION_SCENARIO),
    provider: z.string().min(1).max(20),
    model: z.string().min(3).max(80),
    schemaVersion: z.string().min(1).max(60),
    maxCalls: z.literal(1),
    maxAttempts: z.literal(1),
    maxCostPerCallUsd: z.number().positive().max(HOMOLOGATION_CEILINGS.maxCostPerCallUsd),
    maxTotalCostUsd: z.number().positive().max(HOMOLOGATION_CEILINGS.maxTotalCostUsd),
    maxTokensPerRequest: z.number().int().positive(),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
  })
  .strict();
export type OwnerAuthorization = z.infer<typeof ownerAuthorizationSchema>;

const lowered = (env: NodeJS.ProcessEnv, key: string, ceiling: number, errors: string[]) => {
  const raw = env[key]?.trim();
  if (!raw) return ceiling;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > ceiling) {
    errors.push(`${key}: deve ser > 0 e <= ${ceiling}`);
    return ceiling;
  }
  return value;
};

/** Validação completa da configuração. Qualquer erro impede a execução (fail-closed); nada é chamado. */
export function readHomologationSettings(env: NodeJS.ProcessEnv): HomologationSettings {
  const errors: string[] = [];
  const mode: HomologationMode = env.EIAH_HOMOLOGATION_MODE === "real" ? "real" : "simulation";
  const discovery = readDiscoveryGovernanceConfig(env);
  if (!discovery.enabled) errors.push("EIAH_DISCOVERY_LLM_ENABLED deve ser true");
  if (discovery.invalidSettings.length > 0) errors.push(`configuração inválida: ${discovery.invalidSettings.join(", ")}`);
  if (discovery.allowedProviders.length === 0) errors.push("EIAH_DISCOVERY_LLM_ALLOWED_PROVIDERS: lista explícita e não vazia é obrigatória na homologação");
  if (discovery.model === null) errors.push("EIAH_DISCOVERY_LLM_MODEL obrigatório (formato provider:modelo)");
  else if (!isDiscoveryProviderAllowed(discovery.model, discovery.allowedProviders)) errors.push("provider do modelo fora da lista autorizada");
  const provider = discovery.model?.split(":")[0] ?? null;
  if (provider && !PROVIDER_CREDENTIAL_ENV[provider]) errors.push(`provider sem adapter suportado: ${provider}`);
  if (discovery.priceInputPerMTokUsd === null || discovery.priceOutputPerMTokUsd === null) errors.push("preços oficiais por 1M tokens (entrada e saída) obrigatórios");
  if (discovery.maxCostUsdPerRequest === null || discovery.maxCostUsdPerRequest > HOMOLOGATION_CEILINGS.maxCostPerCallUsd) {
    errors.push(`EIAH_DISCOVERY_LLM_MAX_COST_USD_PER_REQUEST obrigatório e <= ${HOMOLOGATION_CEILINGS.maxCostPerCallUsd}`);
  }
  const maxCalls = lowered(env, "EIAH_HOMOLOGATION_MAX_CALLS", HOMOLOGATION_CEILINGS.maxCalls, errors);
  const maxTotalCostUsd = lowered(env, "EIAH_HOMOLOGATION_MAX_TOTAL_COST_USD", HOMOLOGATION_CEILINGS.maxTotalCostUsd, errors);
  const maxCostPerCallUsd = Math.min(discovery.maxCostUsdPerRequest ?? 0, HOMOLOGATION_CEILINGS.maxCostPerCallUsd);
  if (discovery.ratePerMinute < Math.min(maxCalls, HOMOLOGATION_SCENARIOS.length)) {
    errors.push("EIAH_DISCOVERY_LLM_RATE_PER_MINUTE menor que o número de cenários (cenários seriam bloqueados por taxa)");
  }
  const ledgerPath = env.EIAH_HOMOLOGATION_LEDGER?.trim() || null;
  const authorizationFile = env.EIAH_HOMOLOGATION_AUTHORIZATION_FILE?.trim() || null;
  const rawFault = env.EIAH_HOMOLOGATION_SIMULATED_FAULT?.trim() || "none";
  const simulatedFault: HomologationSettings["simulatedFault"] = rawFault === "schema_violation" ? "schema_violation" : "none";
  if (rawFault !== "none" && rawFault !== "schema_violation") errors.push("EIAH_HOMOLOGATION_SIMULATED_FAULT inválido");
  const credentialState = Object.fromEntries(Object.entries(PROVIDER_CREDENTIAL_ENV).map(([name, key]) => [name, Boolean(env[key])]));
  if (mode === "simulation") {
    if (Object.values(credentialState).some(Boolean)) errors.push("simulação exige todas as credenciais de provider ausentes");
  } else {
    if (env.EIAH_HOMOLOGATION_CONFIRM !== REAL_MODE_CONFIRMATION) errors.push("modo real exige confirmação explícita");
    if (!authorizationFile) errors.push("modo real exige EIAH_HOMOLOGATION_AUTHORIZATION_FILE (autorização vinculada do proprietário)");
    if (rawFault !== "none") errors.push("falha simulada é proibida no modo real");
    if (maxCalls !== 1) errors.push("modo real exige EIAH_HOMOLOGATION_MAX_CALLS=1 nesta homologação");
    if (!ledgerPath) errors.push("modo real exige EIAH_HOMOLOGATION_LEDGER (registro de consumo)");
    if (provider && !credentialState[provider]) errors.push(`credencial do provider autorizado ausente: ${provider}`);
    for (const [name, present] of Object.entries(credentialState)) {
      if (present && name !== provider) errors.push(`credencial de provider não autorizado presente: ${name} (privilégio mínimo)`);
    }
  }
  return { mode, errors, discovery, provider, maxCalls, maxCostPerCallUsd, maxTotalCostUsd, ledgerPath, authorizationFile, simulatedFault };
}

export type LedgerEntry = {
  at: string;
  mode: HomologationMode;
  scenarioId: string;
  outcome: FrontDoorDiscoveryResult["outcome"] | "budget_stop" | "pending";
  /** Motivo da parada antes do envio (budget_stop). */
  stopReason?: "per_call_cost" | "max_calls" | "global_cost" | "unpriced" | "token_estimate_exceeded_earlier" | null;
  attempted: boolean;
  provider: string | null;
  modelRequested: string | null;
  modelUsed: string | null;
  requestId: string | null;
  completionId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  worstCaseUsd: number | null;
  effectiveUsdEstimated: number | null;
  /** P3.2.2 (ausentes em entradas anteriores, que permanecem intactas; null = não informado). */
  authorizationId?: string | null;
  attemptId?: string | null;
  /** pending = gravada ANTES do envio; final = após o resultado. Sem fase = entrada anterior (já finalizada). */
  phase?: "pending" | "final";
  finishReason?: string | null;
  validationStage?: string | null;
  validationErrorCode?: string | null;
  reasoningTokens?: number | null;
  cachedInputTokens?: number | null;
};

type Attempt = { authorizationId: string | null; costUsd: number; indeterminate: boolean; attemptId: string | null };

/**
 * Tentativas reais: entradas anteriores sem fase (finalizadas) + cada reserva "pending". Custo: o efetivo da entrada final
 * correspondente; sem final, o PIOR caso da reserva (tentativa indeterminada até reconciliação).
 */
function realAttempts(entries: readonly LedgerEntry[]): Attempt[] {
  const finals = new Map(entries.filter((e) => e.mode === "real" && e.phase === "final" && e.attemptId).map((e) => [e.attemptId as string, e]));
  const cost = (e: LedgerEntry) => e.effectiveUsdEstimated ?? e.worstCaseUsd ?? HOMOLOGATION_CEILINGS.maxCostPerCallUsd;
  const attempts: Attempt[] = [];
  for (const e of entries) {
    if (e.mode !== "real") continue;
    if (e.phase === undefined && e.attempted) attempts.push({ authorizationId: e.authorizationId ?? null, costUsd: cost(e), indeterminate: false, attemptId: e.attemptId ?? null });
    if (e.phase === "pending") {
      const final = e.attemptId ? finals.get(e.attemptId) : undefined;
      attempts.push({ authorizationId: e.authorizationId ?? null, costUsd: final ? cost(final) : cost(e), indeterminate: !final, attemptId: e.attemptId ?? null });
    }
  }
  return attempts;
}

/** Consumo anterior (modo real). Sem uso informado pelo provider, conta o PIOR caso (conservador). */
export function summarizeLedger(entries: readonly LedgerEntry[]) {
  const real = realAttempts(entries);
  return { calls: real.length, spentUsd: Number(real.reduce((sum, a) => sum + a.costUsd, 0).toFixed(6)) };
}

/** Quatro contas separadas: histórico global, limites acumulados, autorização individual e seu consumo. */
export function summarizeLedgerGovernance(entries: readonly LedgerEntry[], authorizationId: string | null) {
  const attempts = realAttempts(entries);
  const own = authorizationId ? attempts.filter((a) => a.authorizationId === authorizationId) : [];
  const sum = (list: Attempt[]) => Number(list.reduce((acc, a) => acc + a.costUsd, 0).toFixed(6));
  return {
    global: { calls: attempts.length, spentUsd: sum(attempts) },
    accumulatedLimits: { maxCalls: HOMOLOGATION_CEILINGS.maxCalls, maxTotalCostUsd: HOMOLOGATION_CEILINGS.maxTotalCostUsd },
    authorization: { authorizationId, calls: own.length, spentUsd: sum(own) },
    indeterminateAttempts: attempts.filter((a) => a.indeterminate).map((a) => a.attemptId),
  };
}

/** Validação da autorização do proprietário contra a execução pedida (antes de qualquer envio). */
export function validateOwnerAuthorization(authorization: unknown, settings: HomologationSettings, scenarios: readonly HomologationScenario[],
  ledger: readonly LedgerEntry[], now: Date): { authorization: OwnerAuthorization | null; problems: string[] } {
  const parsed = ownerAuthorizationSchema.safeParse(authorization);
  if (!parsed.success) return { authorization: null, problems: ["autorização do proprietário ausente ou inválida"] };
  const a = parsed.data;
  const problems: string[] = [];
  if (!(Date.parse(a.issuedAt) <= now.getTime() && now.getTime() < Date.parse(a.expiresAt))) problems.push("autorização fora da validade");
  if (scenarios.length !== 1 || scenarios[0].id !== a.scenarioId) problems.push("cenário diverge da autorização");
  if (settings.provider !== a.provider || settings.discovery.model !== a.model) problems.push("provider ou modelo diverge da autorização");
  if (a.schemaVersion !== FRONT_DOOR_DISCOVERY_SCHEMA_VERSION) problems.push("versão do contrato semântico diverge da autorização");
  if (settings.maxCalls > a.maxCalls) problems.push("teto de chamadas acima do autorizado");
  if (settings.maxCostPerCallUsd > a.maxCostPerCallUsd) problems.push("teto por chamada acima do autorizado");
  if (settings.maxTotalCostUsd > a.maxTotalCostUsd) problems.push("teto total acima do autorizado");
  if (settings.discovery.maxTokensPerRequest > a.maxTokensPerRequest) problems.push("limite de tokens por solicitação acima do autorizado");
  const governance = summarizeLedgerGovernance(ledger, a.authorizationId);
  if (governance.indeterminateAttempts.length > 0) problems.push("tentativa com resultado indeterminado no ledger: reconciliação necessária antes de novo envio");
  if (ledger.some((e) => e.authorizationId === a.authorizationId)) problems.push("autorização já consumida (identificador presente no ledger)");
  return { authorization: a, problems };
}

export function readLedgerFile(path: string): LedgerEntry[] {
  if (!fs.existsSync(path)) return [];
  return fs
    .readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LedgerEntry);
}

export function evaluateScenario(scenario: HomologationScenario, result: FrontDoorDiscoveryResult) {
  const interpretation = result.interpretation;
  const objectives = interpretation?.objectives ?? [];
  const checks = [
    { name: "outcome", ok: scenario.expected.outcomes.includes(result.outcome) },
    { name: "intent", ok: interpretation !== null && scenario.expected.intents.includes(interpretation.intent) },
    { name: "segment", ok: interpretation !== null && scenario.expected.segments.includes(interpretation.segment) },
    { name: "objectivesAll", ok: (scenario.expected.objectivesAll ?? []).every((item) => objectives.includes(item)) },
    { name: "objectivesAny", ok: !scenario.expected.objectivesAny || scenario.expected.objectivesAny.some((item) => objectives.includes(item)) },
    { name: "singleAttempt", ok: result.meta.attempts <= 1 },
  ];
  return { passed: checks.every((check) => check.ok), checks };
}

export type ScenarioRecord = {
  scenarioId: string;
  title: string;
  input: string;
  classification: "semantic_real" | "semantic_simulated" | "governance_block" | "fallback_unavailable" | "interpretation_failure" | "budget_stop";
  stopReason: LedgerEntry["stopReason"];
  /** Estimativa conservadora de entrada usada no orçamento e o uso informado pelo provider (quando houver). */
  inputTokensEstimate: number;
  inputTokensObserved: number | null;
  estimateExceeded: boolean;
  result: FrontDoorDiscoveryResult | null;
  worstCaseUsd: number | null;
  effectiveUsdEstimated: number | null;
  expected: HomologationScenario["expected"];
  criterion: string;
  evaluation: ReturnType<typeof evaluateScenario> | null;
  /** Diagnóstico sanitizado da validação (etapa, código, caminhos permitidos; nunca valores). */
  diagnostics: DiscoveryDiagnostics | null;
};

const GOVERNANCE_OUTCOMES = new Set(["disabled", "not_configured", "budget_exceeded", "rate_limited"]);
const UNAVAILABLE_OUTCOMES = new Set(["unavailable", "timeout", "quota", "auth"]);

function classify(mode: HomologationMode, result: FrontDoorDiscoveryResult): ScenarioRecord["classification"] {
  if (GOVERNANCE_OUTCOMES.has(result.outcome)) return "governance_block";
  if (UNAVAILABLE_OUTCOMES.has(result.outcome)) return "fallback_unavailable";
  if (result.outcome === "invalid") return "interpretation_failure";
  return mode === "real" ? "semantic_real" : "semantic_simulated";
}

export type HomologationRunDeps = {
  settings: HomologationSettings;
  scenarios?: readonly HomologationScenario[];
  execute: (params: LlmExecutorParams) => Promise<LlmExecutorResult>;
  loadAgentModel: () => Promise<string | null>;
  priorLedger: readonly LedgerEntry[];
  appendLedger: (entry: LedgerEntry) => void;
  now?: () => Date;
  /** Manifesto de autorização do proprietário (modo real). */
  ownerAuthorization?: unknown;
};

/**
 * Executa os cenários em sequência. Antes de CADA cenário: teto de chamadas e orçamento global garantidos pelo pior caso;
 * se não houver garantia, para ANTES da chamada (budget_stop). Registra o consumo de cada tentativa no ledger.
 */
export async function runDiscoveryHomologation(deps: HomologationRunDeps) {
  const { settings } = deps;
  if (settings.errors.length > 0) throw new Error(`configuração de homologação inválida: ${settings.errors.join("; ")}`);
  const now = deps.now ?? (() => new Date());
  const scenarios = deps.scenarios ?? HOMOLOGATION_SCENARIOS;
  const prior = summarizeLedger(deps.priorLedger);
  let authorization: OwnerAuthorization | null = null;
  let governance = summarizeLedgerGovernance(deps.priorLedger, null);
  const limiter = new DiscoveryUsageLimiter();
  const scope = { tenantId: "tenant-homologacao-sintetico", workspaceId: "workspace-homologacao-sintetico", userId: "usuario-homologacao-sintetico" };
  const records: ScenarioRecord[] = [];
  let agentModel: string | null = null;
  let estimateViolated = false;

  // Modo real (primeira homologação): revalida a política de seleção antes de qualquer envio.
  if (settings.mode === "real" && (scenarios.length !== 1 || scenarios[0].id !== FIRST_REAL_HOMOLOGATION_SCENARIO || settings.maxCalls !== 1)) {
    throw new Error(`modo real exige exatamente ${FIRST_REAL_HOMOLOGATION_SCENARIO} e EIAH_HOMOLOGATION_MAX_CALLS=1`);
  }
  // Integridade: o cenário do modo real precisa ser IDÊNTICO ao canônico (entrada, expectativas e critério), não só o id.
  if (settings.mode === "real") {
    const canonical = HOMOLOGATION_SCENARIOS.find((scenario) => scenario.id === FIRST_REAL_HOMOLOGATION_SCENARIO);
    if (!canonical || JSON.stringify(scenarios[0]) !== JSON.stringify(canonical)) {
      throw new Error(`modo real: conteúdo do cenário ${FIRST_REAL_HOMOLOGATION_SCENARIO} difere do canônico (recusado antes do envio)`);
    }
  }
  // Ordem fail-closed: política de seleção -> integridade do cenário canônico -> autorização -> orçamento.
  // Real: autorização vinculada do proprietário + bloqueios de reuso/indeterminado, ANTES de qualquer envio.
  if (settings.mode === "real") {
    const check = validateOwnerAuthorization(deps.ownerAuthorization, settings, scenarios, deps.priorLedger, now());
    if (check.problems.length > 0) throw new Error(`autorização recusada: ${check.problems.join("; ")}`);
    authorization = check.authorization;
    governance = summarizeLedgerGovernance(deps.priorLedger, authorization?.authorizationId ?? null);
  }
  // Consumo da autorização vigente (limites individuais); o global acumulado é verificado à parte e não é zerado.
  let calls = settings.mode === "real" ? governance.authorization.calls : 0;
  let spentUsd = settings.mode === "real" ? governance.authorization.spentUsd : 0;
  // Modo real: a bateria inteira precisa ter o orçamento PREVIAMENTE VALIDADO (estimativa conservadora sob hipóteses
  // documentadas; não é garantia de consumo) antes da primeira chamada (tokens por solicitação,
  // custo por chamada, número de chamadas e custo total, somando o ledger anterior). Sem garantia, nada é enviado.
  if (settings.mode === "real") {
    const plan = scenarios.map((scenario) => estimateDiscoveryWorstCase(frontDoorDiscoveryRequestSchema.parse({ message: scenario.input, profile: null }), settings.discovery));
    const problems: string[] = [];
    if (plan.some((item) => item.costUsd === null)) problems.push("preço ausente");
    if (plan.some((item) => item.totalTokens > settings.discovery.maxTokensPerRequest)) problems.push("tokens de pior caso acima de EIAH_DISCOVERY_LLM_MAX_TOKENS_PER_REQUEST");
    if (plan.some((item) => (item.costUsd ?? Infinity) > settings.maxCostPerCallUsd)) problems.push("custo de pior caso acima do teto por chamada");
    if (calls + plan.length > settings.maxCalls) problems.push("número de chamadas acima do teto (incluindo ledger anterior)");
    const planned = Number((spentUsd + plan.reduce((sum, item) => sum + (item.costUsd ?? Infinity), 0)).toFixed(6));
    if (!(planned <= settings.maxTotalCostUsd)) problems.push("custo total de pior caso acima do teto global (incluindo ledger anterior)");
    // Limites ACUMULADOS (todas as autorizações, inclusive entradas anteriores): trocar o identificador não os contorna.
    if (governance.global.calls + plan.length > HOMOLOGATION_CEILINGS.maxCalls) problems.push("limite acumulado de chamadas reais excedido (histórico global)");
    const plannedGlobal = Number((governance.global.spentUsd + plan.reduce((sum, item) => sum + (item.costUsd ?? Infinity), 0)).toFixed(6));
    if (!(plannedGlobal <= HOMOLOGATION_CEILINGS.maxTotalCostUsd)) problems.push("limite acumulado de custo excedido (histórico global)");
    if (problems.length > 0) throw new Error(`orçamento não validado previamente (estimativa conservadora e hipóteses documentadas): ${problems.join("; ")}`);
  }

  for (const scenario of scenarios) {
    const request = frontDoorDiscoveryRequestSchema.parse({ message: scenario.input, profile: null });
    const worst = estimateDiscoveryWorstCase(request, settings.discovery);
    const worstUsd = worst.costUsd;
    const stopReason: LedgerEntry["stopReason"] = estimateViolated
      ? "token_estimate_exceeded_earlier"
      : worstUsd === null
        ? "unpriced"
        : worstUsd > settings.maxCostPerCallUsd
          ? "per_call_cost"
          : calls + 1 > settings.maxCalls
            ? "max_calls"
            : Number((spentUsd + worstUsd).toFixed(6)) > settings.maxTotalCostUsd
              ? "global_cost"
              : null;
    if (stopReason) {
      deps.appendLedger({ at: now().toISOString(), mode: settings.mode, scenarioId: scenario.id, outcome: "budget_stop", stopReason, attempted: false, provider: null,
        modelRequested: settings.discovery.model, modelUsed: null, requestId: null, completionId: null, inputTokens: null, outputTokens: null,
        latencyMs: null, worstCaseUsd: worstUsd, effectiveUsdEstimated: null, authorizationId: authorization?.authorizationId ?? null });
      records.push({ scenarioId: scenario.id, title: scenario.title, input: scenario.input, classification: "budget_stop", stopReason,
        inputTokensEstimate: worst.inputTokens, inputTokensObserved: null, estimateExceeded: false, result: null, worstCaseUsd: worstUsd,
        effectiveUsdEstimated: null, expected: scenario.expected, criterion: scenario.criterion, evaluation: null, diagnostics: null });
      continue;
    }
    let diagnostics: DiscoveryDiagnostics | null = null;
    const interpretDeps: FrontDoorDiscoveryDeps = {
      scope,
      modelRequested: settings.discovery.model,
      config: settings.discovery,
      limiter,
      onDiagnostics: (value) => {
        diagnostics = value;
      },
      interpret: createFrontDoorDiscoveryInterpreter({
        config: settings.discovery,
        execute: deps.execute,
        loadAgentModel: async () => (agentModel ??= await deps.loadAgentModel()),
      }),
    };
    // Real: reserva "pending" gravada ANTES do envio; se o processo cair entre envio e registro final, a tentativa fica
    // indeterminada (conta pelo pior caso) e bloqueia novos envios até reconciliação.
    const attemptId = settings.mode === "real" ? randomUUID() : null;
    if (settings.mode === "real") {
      deps.appendLedger({ at: now().toISOString(), mode: "real", scenarioId: scenario.id, outcome: "pending", stopReason: null, attempted: true, provider: settings.provider,
        modelRequested: settings.discovery.model, modelUsed: null, requestId: null, completionId: null, inputTokens: null, outputTokens: null, latencyMs: null,
        worstCaseUsd: worstUsd, effectiveUsdEstimated: null, authorizationId: authorization?.authorizationId ?? null, attemptId, phase: "pending" });
    }
    const result = await interpretFrontDoorDiscovery(request, interpretDeps);
    const attempted = result.meta.attempts > 0;
    const effective = result.meta.estimatedCostUsd;
    // Conferência da estimativa: uso informado acima da estimativa invalida as hipóteses; as chamadas seguintes param.
    const estimateExceeded = result.meta.inputTokens !== null && result.meta.inputTokens > worst.inputTokens;
    if (estimateExceeded) estimateViolated = true;
    if (attempted) {
      calls += 1;
      // Sem uso informado, conta o pior caso; sem preço (inalcançável: "unpriced" para antes), conta o teto por chamada.
      spentUsd = Number((spentUsd + (effective ?? worstUsd ?? settings.maxCostPerCallUsd)).toFixed(6));
    }
    deps.appendLedger({ at: now().toISOString(), mode: settings.mode, scenarioId: scenario.id, outcome: result.outcome, stopReason: null, attempted,
      provider: result.meta.provider, modelRequested: result.meta.modelRequested, modelUsed: result.meta.modelUsed, requestId: result.meta.requestId,
      completionId: result.meta.completionId, inputTokens: result.meta.inputTokens, outputTokens: result.meta.outputTokens, latencyMs: result.meta.latencyMs,
      worstCaseUsd: worstUsd, effectiveUsdEstimated: effective,
      ...(settings.mode === "real" ? { authorizationId: authorization?.authorizationId ?? null, attemptId, phase: "final" as const } : {}),
      finishReason: result.meta.finishReason ?? null, validationStage: result.meta.validationStage ?? null, validationErrorCode: result.meta.validationErrorCode ?? null,
      reasoningTokens: result.meta.reasoningTokens ?? null, cachedInputTokens: result.meta.cachedInputTokens ?? null });
    records.push({ scenarioId: scenario.id, title: scenario.title, input: scenario.input, classification: classify(settings.mode, result), stopReason: null,
      inputTokensEstimate: worst.inputTokens, inputTokensObserved: result.meta.inputTokens, estimateExceeded, result,
      worstCaseUsd: worstUsd, effectiveUsdEstimated: effective, expected: scenario.expected, criterion: scenario.criterion, evaluation: evaluateScenario(scenario, result),
      diagnostics });
  }
  return { mode: settings.mode, authorizationId: authorization?.authorizationId ?? null, calls, spentUsd, priorCalls: prior.calls, priorSpentUsd: prior.spentUsd,
    governanceBefore: governance, agentModelFromProfile: agentModel, estimateViolated,
    tokenEstimateBasis: DISCOVERY_TOKEN_ESTIMATE_BASIS, records };
}
