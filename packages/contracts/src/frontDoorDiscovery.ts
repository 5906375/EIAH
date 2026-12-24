import { z } from "zod";

/**
 * P3.2 — Intake semântico de descoberta do Front Door (agente EIAH).
 *
 * O MODELO só interpreta a mensagem em uma estrutura FECHADA; não responde, não recomenda, não concede permissão,
 * não escolhe ação e não declara disponibilidade. Disponibilidade, permissão e composição da resposta são
 * determinísticas (taxonomia oficial + sessão autorizada). Este contrato é a única fonte do esquema para API e web.
 */

export const DISCOVERY_SEGMENTS = [
  "legal",
  "real_estate",
  "logistics_comex",
  "health",
  "finance_accounting",
  "retail_commerce",
  "industry",
  "services",
  "technology",
  "public_sector",
  "education",
  "other",
  "undeclared",
] as const;
export type DiscoverySegment = (typeof DISCOVERY_SEGMENTS)[number];

export const DISCOVERY_OBJECTIVES = [
  "productivity",
  "process_automation",
  "regulatory_monitoring",
  "document_work",
  "client_service",
  "sales_growth",
  "cost_reduction",
  "billing_finance",
  "real_estate_operations",
  "import_export_compliance",
  "marketing",
  "risk_compliance",
  "platform_usage",
  "other",
] as const;
export type DiscoveryObjective = (typeof DISCOVERY_OBJECTIVES)[number];

export const DISCOVERY_INTENTS = [
  "solution_discovery",
  "correction",
  "platform_question",
  "explicit_page_question",
  "commercial_question",
  "specialist_request",
  "execution_request",
  "change_topic",
  "out_of_scope",
  "needs_clarification",
] as const;
export type DiscoveryIntent = (typeof DISCOVERY_INTENTS)[number];

/**
 * Intenções que NÃO são descoberta: o turno volta ao roteamento determinístico existente (página, proposta comercial,
 * especialista, execução governada). O modelo só classifica: nunca autoriza execução, compra, ativação ou acesso.
 */
export const DISCOVERY_ROUTE_EXISTING_INTENTS: readonly DiscoveryIntent[] = [
  "platform_question",
  "explicit_page_question",
  "commercial_question",
  "specialist_request",
  "execution_request",
  "change_topic",
];

export const DISCOVERY_MAX_MESSAGE_CHARS = 600;
export const DISCOVERY_MAX_OBJECTIVES = 4;
export const DISCOVERY_MAX_TURNS = 4;
/** Abaixo disso a interpretação não é usada para recomendar: pergunta de esclarecimento. */
export const DISCOVERY_CONFIDENCE_FLOOR = 0.6;
/** Limites do contrato de interpretação (fonte única para o Zod e para a projeção JSON Schema). */
export const DISCOVERY_PROFESSION_MAX_CHARS = 60;
export const DISCOVERY_ACTIVITY_MAX_CHARS = 80;
export const DISCOVERY_LIST_ITEM_MAX_CHARS = 100;
export const DISCOVERY_LIST_MAX_ITEMS = 3;
export const DISCOVERY_URGENCY_VALUES = ["low", "medium", "high"] as const;

/**
 * Texto curto vindo do modelo só é aceito sem marcação, links ou sinais de código, para que nunca vire instrução,
 * link ou markdown ativo quando exibido. Fora do formato, o valor é rejeitado (o schema falha), nunca "consertado".
 */
const SAFE_SHORT_TEXT = /^[\p{L}\p{N} ,.;:()\-/'ªº]+$/u;
const FORBIDDEN_FRAGMENTS = /(https?:|www\.|:\/\/|`|<|>|\[|\]|\{|\}|\|)/i;
const safeText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => SAFE_SHORT_TEXT.test(value) && !FORBIDDEN_FRAGMENTS.test(value), "unsafe_text");

const objectivesSchema = z
  .array(z.enum(DISCOVERY_OBJECTIVES))
  .max(DISCOVERY_MAX_OBJECTIVES)
  .refine((values) => new Set(values).size === values.length, "duplicated_objective");

/** Saída do modelo: estrutura fechada e estrita (qualquer campo extra invalida a interpretação). */
export const frontDoorDiscoveryInterpretationSchema = z
  .object({
    intent: z.enum(DISCOVERY_INTENTS),
    segment: z.enum(DISCOVERY_SEGMENTS),
    profession: safeText(DISCOVERY_PROFESSION_MAX_CHARS).nullable(),
    activity: safeText(DISCOVERY_ACTIVITY_MAX_CHARS).nullable(),
    objectives: objectivesSchema,
    needs: z.array(safeText(DISCOVERY_LIST_ITEM_MAX_CHARS)).max(DISCOVERY_LIST_MAX_ITEMS),
    constraints: z.array(safeText(DISCOVERY_LIST_ITEM_MAX_CHARS)).max(DISCOVERY_LIST_MAX_ITEMS),
    urgency: z.enum(DISCOVERY_URGENCY_VALUES).nullable(),
    needsClarification: z.boolean(),
    confidence: z.number().min(0).max(1),
  })
  .strict();
export type FrontDoorDiscoveryInterpretation = z.infer<typeof frontDoorDiscoveryInterpretationSchema>;

/** Perfil acumulado da descoberta: só campos estruturados e já validados; nunca histórico livre. */
export const frontDoorDiscoveryProfileSchema = z
  .object({
    segment: z.enum(DISCOVERY_SEGMENTS),
    profession: safeText(60).nullable(),
    activity: safeText(80).nullable(),
    objectives: objectivesSchema,
    needs: z.array(safeText(100)).max(3),
    constraints: z.array(safeText(100)).max(3),
    urgency: z.enum(["low", "medium", "high"]).nullable(),
    turns: z.number().int().min(0).max(DISCOVERY_MAX_TURNS + 1),
  })
  .strict();
export type FrontDoorDiscoveryProfile = z.infer<typeof frontDoorDiscoveryProfileSchema>;

export const EMPTY_DISCOVERY_PROFILE: FrontDoorDiscoveryProfile = Object.freeze({
  segment: "undeclared",
  profession: null,
  activity: null,
  objectives: [],
  needs: [],
  constraints: [],
  urgency: null,
  turns: 0,
}) as FrontDoorDiscoveryProfile;

export const frontDoorDiscoveryRequestSchema = z
  .object({
    message: z.string().trim().min(1).max(DISCOVERY_MAX_MESSAGE_CHARS),
    profile: frontDoorDiscoveryProfileSchema.nullable().default(null),
  })
  .strict();
export type FrontDoorDiscoveryRequest = z.infer<typeof frontDoorDiscoveryRequestSchema>;

export const DISCOVERY_OUTCOMES = [
  "interpreted",
  "clarify",
  "route_existing",
  "out_of_scope",
  "disabled",
  "not_configured",
  "unavailable",
  "timeout",
  "invalid",
  "quota",
  "auth",
  "rate_limited",
  "budget_exceeded",
] as const;
export type FrontDoorDiscoveryOutcome = (typeof DISCOVERY_OUTCOMES)[number];

/** Metadados sanitizados de observabilidade: nunca prompt, texto do usuário, credencial ou resposta bruta. */
export const frontDoorDiscoveryMetaSchema = z
  .object({
    interpretationSource: z.enum(["model", "none"]),
    provider: z.string().max(40).nullable(),
    modelRequested: z.string().max(80).nullable(),
    modelUsed: z.string().max(80).nullable(),
    requestId: z.string().max(200).nullable(),
    completionId: z.string().max(200).nullable(),
    inputTokens: z.number().int().min(0).nullable(),
    outputTokens: z.number().int().min(0).nullable(),
    latencyMs: z.number().int().min(0).nullable(),
    attempts: z.number().int().min(0),
    estimatedCostUsd: z.number().min(0).nullable(),
    errorCategory: z.string().max(60).nullable(),
    // P3.2.2 (opcionais; ausentes em resultados anteriores => retrocompatível): formato pedido, versão do contrato, motivo
    // de encerramento, etapa e código sanitizado da validação, tokens adicionais (null = não informado; 0 = informado zero).
    responseFormat: z.enum(["json_schema_strict", "text"]).optional(),
    schemaVersion: z.string().max(60).optional(),
    finishReason: z.enum(["stop", "length", "content_filter", "tool_calls", "other"]).nullable().optional(),
    validationStage: z.enum(["refusal", "incomplete", "empty", "no_json", "json_parse", "structure", "semantic"]).nullable().optional(),
    validationErrorCode: z.string().max(40).nullable().optional(),
    reasoningTokens: z.number().int().min(0).nullable().optional(),
    cachedInputTokens: z.number().int().min(0).nullable().optional(),
  })
  .strict();
export type FrontDoorDiscoveryMeta = z.infer<typeof frontDoorDiscoveryMetaSchema>;

export const frontDoorDiscoveryResultSchema = z
  .object({
    outcome: z.enum(DISCOVERY_OUTCOMES),
    interpretation: frontDoorDiscoveryInterpretationSchema.nullable(),
    meta: frontDoorDiscoveryMetaSchema,
  })
  .strict();
export type FrontDoorDiscoveryResult = z.infer<typeof frontDoorDiscoveryResultSchema>;

/** Lê a saída bruta do modelo: aceita só um objeto JSON que passe no schema fechado. `null` = inválida (sem fallback por palavra-chave). */
export function parseFrontDoorDiscoveryInterpretation(raw: string): FrontDoorDiscoveryInterpretation | null {
  const text = raw.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = frontDoorDiscoveryInterpretationSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Fusão determinística do perfil: correção substitui o que foi informado; mudança de atividade reinicia objetivos;
 * caso contrário acumula objetivos sem duplicar e sem passar do limite. Nada é inventado: campo ausente preserva o anterior.
 */
export function mergeFrontDoorDiscoveryProfile(
  previous: FrontDoorDiscoveryProfile | null | undefined,
  interpretation: FrontDoorDiscoveryInterpretation,
): FrontDoorDiscoveryProfile {
  const base = previous ?? EMPTY_DISCOVERY_PROFILE;
  const declaredSegment = interpretation.segment !== "undeclared" ? interpretation.segment : null;
  const activityChanged = Boolean(declaredSegment && base.segment !== "undeclared" && declaredSegment !== base.segment);
  const replace = interpretation.intent === "correction" || activityChanged;
  const objectives = replace
    ? interpretation.objectives.length > 0 ? interpretation.objectives : activityChanged ? [] : base.objectives
    : [...base.objectives, ...interpretation.objectives.filter((item) => !base.objectives.includes(item))];
  const pick = <T,>(next: T | null, prev: T | null) => (next ?? prev);
  return {
    segment: declaredSegment ?? base.segment,
    profession: replace ? pick(interpretation.profession, activityChanged ? null : base.profession) : pick(interpretation.profession, base.profession),
    activity: replace ? pick(interpretation.activity, activityChanged ? null : base.activity) : pick(interpretation.activity, base.activity),
    objectives: objectives.slice(0, DISCOVERY_MAX_OBJECTIVES),
    needs: (interpretation.needs.length > 0 ? interpretation.needs : activityChanged ? [] : base.needs).slice(0, 3),
    constraints: (interpretation.constraints.length > 0 ? interpretation.constraints : activityChanged ? [] : base.constraints).slice(0, 3),
    urgency: interpretation.urgency ?? (activityChanged ? null : base.urgency),
    turns: Math.min(base.turns + 1, DISCOVERY_MAX_TURNS + 1),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// P3.2.2 — Structured Outputs governado e diagnóstico sanitizado da validação.

export const FRONT_DOOR_DISCOVERY_SCHEMA_NAME = "front_door_discovery";
export const FRONT_DOOR_DISCOVERY_SCHEMA_VERSION = "front_door_discovery.v1";

/** As dez chaves obrigatórias do contrato, na ordem canônica. */
export const FRONT_DOOR_DISCOVERY_FIELDS = [
  "intent", "segment", "profession", "activity", "objectives", "needs", "constraints", "urgency", "needsClarification", "confidence",
] as const;

/**
 * Projeção controlada e versionada do contrato canônico para JSON Schema (subconjunto estrito de Structured Outputs).
 * Derivada das MESMAS constantes do Zod. Representa: tipos, enums, nulos, obrigatoriedade das 10 chaves, minLength/maxLength,
 * maxItems, faixa de confidence e additionalProperties=false. NÃO representa (continuam obrigatórios no Zod): padrão de
 * texto seguro (classes Unicode, suporte não documentado) e proibição de objetivos duplicados (uniqueItems não suportado).
 */
export function buildFrontDoorDiscoveryJsonSchema(): Record<string, unknown> {
  const text = (max: number) => ({ type: "string", minLength: 1, maxLength: max });
  const nullableText = (max: number) => ({ type: ["string", "null"], minLength: 1, maxLength: max });
  const list = { type: "array", items: text(DISCOVERY_LIST_ITEM_MAX_CHARS), maxItems: DISCOVERY_LIST_MAX_ITEMS };
  return {
    type: "object",
    properties: {
      intent: { type: "string", enum: [...DISCOVERY_INTENTS] },
      segment: { type: "string", enum: [...DISCOVERY_SEGMENTS] },
      profession: nullableText(DISCOVERY_PROFESSION_MAX_CHARS),
      activity: nullableText(DISCOVERY_ACTIVITY_MAX_CHARS),
      objectives: { type: "array", items: { type: "string", enum: [...DISCOVERY_OBJECTIVES] }, maxItems: DISCOVERY_MAX_OBJECTIVES },
      needs: list,
      constraints: list,
      urgency: { type: ["string", "null"], enum: [...DISCOVERY_URGENCY_VALUES, null] },
      needsClarification: { type: "boolean" },
      confidence: { type: "number", minimum: 0, maximum: 1 },
    },
    required: [...FRONT_DOOR_DISCOVERY_FIELDS],
    additionalProperties: false,
  };
}

/** Códigos controlados (lista permitida). Estruturais: chave ausente/extra, tipo. Semânticos: os demais. */
export const DISCOVERY_STRUCTURE_ISSUE_CODES = ["missing_required", "unexpected_field", "invalid_type"] as const;
export const DISCOVERY_SEMANTIC_ISSUE_CODES = ["invalid_enum", "text_limit", "list_limit", "number_range", "duplicate_objective", "forbidden_text", "other"] as const;
export const DISCOVERY_VALIDATION_ISSUE_CODES = [...DISCOVERY_STRUCTURE_ISSUE_CODES, ...DISCOVERY_SEMANTIC_ISSUE_CODES] as const;
export type DiscoveryValidationIssueCode = (typeof DISCOVERY_VALIDATION_ISSUE_CODES)[number];
export type DiscoveryValidationStage = "empty" | "no_json" | "json_parse" | "structure" | "semantic";
export type DiscoveryValidationIssue = { path: string; code: DiscoveryValidationIssueCode };
export type DiscoveryOutputDiagnosis =
  | { ok: true; interpretation: FrontDoorDiscoveryInterpretation }
  | { ok: false; stage: DiscoveryValidationStage; code: string; issues: DiscoveryValidationIssue[]; issueCount: number };

const DIAGNOSIS_MAX_ISSUES = 20;

/** Caminho controlado: só chaves do contrato (com "[]" para itens de lista); qualquer outra coisa vira "(root)" ou "other". */
function allowedPath(path: ReadonlyArray<string | number>): string {
  const [head, next] = path;
  if (path.length === 0) return "(root)";
  if (typeof head !== "string" || !(FRONT_DOOR_DISCOVERY_FIELDS as readonly string[]).includes(head)) return "other";
  return typeof next === "number" ? `${head}[]` : head;
}

/** Mapeia issues do Zod 3 (API padrão de "zod") para códigos controlados. Nunca copia mensagens nem valores. */
function issueCode(issue: z.ZodIssue): DiscoveryValidationIssueCode {
  switch (issue.code) {
    case "unrecognized_keys":
      return "unexpected_field";
    case "invalid_enum_value":
      return "invalid_enum";
    case "invalid_type":
      return issue.received === "undefined" ? "missing_required" : "invalid_type";
    case "too_big":
    case "too_small":
      return issue.type === "array" ? "list_limit" : issue.type === "string" ? "text_limit" : issue.type === "number" ? "number_range" : "other";
    case "custom":
      return issue.message === "duplicated_objective" ? "duplicate_objective" : issue.message === "unsafe_text" ? "forbidden_text" : "other";
    default:
      return "other";
  }
}

/**
 * Validação com diagnóstico SANITIZADO para saída estruturada: exige JSON puro (sem texto ao redor e sem recuperação
 * parcial). Etapas: empty (vazia), no_json (não começa com "{" ou "["), json_parse (malformado ou incompleto — truncamento
 * só pode ser afirmado com finish_reason), structure (JSON válido mas não-objeto, chave ausente/extra ou tipo errado),
 * semantic (estrutura correta, contrato violado). O diagnóstico contém apenas etapa, códigos controlados e caminhos
 * permitidos — nunca valores recebidos, nomes de chaves desconhecidas ou mensagens brutas do Zod.
 */
export function diagnoseFrontDoorDiscoveryOutput(raw: string): DiscoveryOutputDiagnosis {
  const text = raw.trim();
  const fail = (stage: DiscoveryValidationStage, code: string, issues: DiscoveryValidationIssue[] = []) => ({
    ok: false as const, stage, code, issues: issues.slice(0, DIAGNOSIS_MAX_ISSUES), issueCount: issues.length,
  });
  if (text === "") return fail("empty", "empty_response");
  if (!text.startsWith("{") && !text.startsWith("[")) return fail("no_json", text.includes("{") ? "json_with_surrounding_text" : "no_json");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail("json_parse", "json_malformed_or_incomplete");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail("structure", "json_not_object");
  const parsed = frontDoorDiscoveryInterpretationSchema.safeParse(value);
  if (parsed.success) return { ok: true, interpretation: parsed.data };
  const issues = parsed.error.issues.map((issue) => ({ path: allowedPath(issue.path), code: issueCode(issue) }));
  const structural = issues.some((issue) => (DISCOVERY_STRUCTURE_ISSUE_CODES as readonly string[]).includes(issue.code));
  const primary = (structural ? issues.find((issue) => (DISCOVERY_STRUCTURE_ISSUE_CODES as readonly string[]).includes(issue.code)) : issues[0])?.code ?? "other";
  return fail(structural ? "structure" : "semantic", primary, issues);
}
