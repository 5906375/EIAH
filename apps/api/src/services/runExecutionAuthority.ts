import crypto from "node:crypto";

/**
 * Autoridade de execução de Runs (Etapa 1 — fronteira conversa × autorização × execução).
 *
 * Funções PURAS (sem banco, sem fila): a rota POST /runs, as rotas de aprovação/recusa e o worker as usam para que a
 * mesma política decida em todos os pontos. Princípios:
 * - a exigência de aprovação é decidida pela POLÍTICA DO SERVIDOR (ação registrada e sua criticidade, nível de risco);
 *   sinais do cliente só podem ELEVAR a exigência, nunca reduzi-la;
 * - Run que exige aprovação não é enfileirada antes de aprovada; o worker revalida tudo antes de executar;
 * - a aprovação vale para a Run exatamente como persistida (impressão digital): mudança material invalida a aprovação;
 * - estados canônicos existentes: RunStatus (awaiting_approval, pending, running, success, error, blocked) e
 *   RunApprovalStatus (not_required, pending, approved, rejected). "Expirada" é derivada do tempo; "revogada" é
 *   `rejected` após `approved` (motivo registrado no evento). Nenhuma alteração de schema.
 */

export const RUN_EXECUTION_AUTHORITY_POLICY_VERSION = "run-execution-authority.v1";

/** Prazo para aprovar uma Run pendente (a partir da criação). */
export const RUN_APPROVAL_PENDING_TTL_MS = 24 * 60 * 60 * 1000;
/** Prazo para a execução começar depois da aprovação. */
export const RUN_APPROVED_START_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Permissão de workspace exigida para aprovar Runs de nível privilegiado. Mapeamento INTERINO para uma permissão
 * gerencial já existente (papéis founder/admin/gestor); uma permissão dedicada `runs.approve` exige dados de RBAC
 * persistidos (fora do escopo desta etapa).
 */
export const RUN_PRIVILEGED_APPROVAL_PERMISSION = "workspace.manage_members";

export type ApprovalLevel = "none" | "user_confirmation" | "privileged";

export type ApprovalRequirement = {
  level: ApprovalLevel;
  required: boolean;
  reasons: string[];
  policyVersion: typeof RUN_EXECUTION_AUTHORITY_POLICY_VERSION;
};

export type RegisteredActionCriticality = "low" | "medium" | "high" | "critical" | string;

const CLIENT_CONFIRMATION_FLAGS = ["requiresConfirmation", "requiresApproval", "requires_confirmation", "approvalRequired"] as const;
const HIGH_RISK_TIERS = new Set(["high", "critical"]);
const PRIVILEGED_CRITICALITY = new Set(["high", "critical"]);

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function readRunAction(metadata: unknown): string | null {
  const record = asRecord(metadata);
  const raw = typeof record.action === "string" ? record.action : typeof record.actionName === "string" ? record.actionName : "";
  return raw.trim() || null;
}

/**
 * Exigência de aprovação calculada no servidor. `actionCriticality` vem do catálogo REGISTRADO de ações (nunca do cliente).
 * Sinais do cliente (requiresConfirmation e variantes legadas) só elevam para `user_confirmation`; `false` não reduz nada.
 */
export function resolveRunApprovalRequirement(params: {
  metadata: unknown;
  actionCriticality?: RegisteredActionCriticality | null;
}): ApprovalRequirement {
  const record = asRecord(params.metadata);
  const reasons: string[] = [];
  let level: ApprovalLevel = "none";
  const raise = (next: ApprovalLevel, reason: string) => {
    reasons.push(reason);
    if (next === "privileged" || (next === "user_confirmation" && level === "none")) level = next;
  };
  const action = readRunAction(record);
  if (action && params.actionCriticality && PRIVILEGED_CRITICALITY.has(String(params.actionCriticality))) {
    raise("privileged", `registered_action_criticality:${params.actionCriticality}`);
  }
  const riskTier = typeof record.riskTier === "string" ? record.riskTier.trim().toLowerCase() : "";
  if (HIGH_RISK_TIERS.has(riskTier)) raise("privileged", `risk_tier:${riskTier}`);
  for (const flag of CLIENT_CONFIRMATION_FLAGS) {
    if (record[flag] === true) raise("user_confirmation", `client_requested_confirmation:${flag}`);
  }
  return { level, required: level !== "none", reasons, policyVersion: RUN_EXECUTION_AUTHORITY_POLICY_VERSION };
}

/** Serialização canônica (chaves ordenadas) para impressão digital estável. */
function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

/** Campos materiais da execução: qualquer mudança aqui exige nova aprovação. */
export function buildRunExecutionBinding(params: {
  tenantId: string;
  workspaceId: string;
  agent: string;
  prompt: string;
  metadata: unknown;
}) {
  const record = asRecord(params.metadata);
  const material = {
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
    agent: params.agent,
    prompt: params.prompt,
    action: readRunAction(record),
    actionVersion: typeof record.actionVersion === "string" ? record.actionVersion : null,
    actionInput: record.actionInput ?? record.actionPayload ?? record.params ?? null,
    riskTier: typeof record.riskTier === "string" ? record.riskTier : null,
    purpose: typeof record.purpose === "string" ? record.purpose : null,
    costCeilingCents: typeof record.maxCostCents === "number" ? record.maxCostCents : null,
  };
  return crypto.createHash("sha256").update(canonicalJson(material)).digest("hex");
}

export type ExecutionAuthorityRecord = {
  policyVersion: string;
  level: ApprovalLevel;
  reasons: string[];
  bindingFingerprint: string;
  approval?: { approvedBy: string | null; approvedAt: string; bindingFingerprint: string } | null;
  rejection?: { rejectedBy: string | null; rejectedAt: string; mode: "rejected" | "revoked"; reason: string | null } | null;
};

/** Registro gravado em request.metadata.executionAuthority (JSON existente; sem schema novo). */
export function readExecutionAuthority(request: unknown): ExecutionAuthorityRecord | null {
  const metadata = asRecord(asRecord(request).metadata);
  const record = asRecord(metadata.executionAuthority);
  if (typeof record.bindingFingerprint !== "string" || typeof record.level !== "string") return null;
  return record as unknown as ExecutionAuthorityRecord;
}

export type RunAuthoritySnapshot = {
  id: string;
  tenantId: string;
  workspaceId: string;
  userId?: string | null;
  agent: string;
  status: string;
  approvalStatus?: string | null;
  approvedAt?: Date | string | null;
  createdAt?: Date | string | null;
  request: unknown;
};

const toTime = (value: Date | string | null | undefined) => (value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN);

function persistedBinding(run: RunAuthoritySnapshot) {
  const request = asRecord(run.request);
  return buildRunExecutionBinding({ tenantId: run.tenantId, workspaceId: run.workspaceId, agent: run.agent, prompt: typeof request.prompt === "string" ? request.prompt : "",
    metadata: request.metadata });
}

export type ApprovalDecision =
  | { allowed: true; transition: "approve" | "republish_approved" }
  | { allowed: false; reasonCode: "RUN_NOT_AWAITING_APPROVAL" | "RUN_APPROVAL_EXPIRED" | "RUN_APPROVAL_REJECTED" | "RUN_APPROVAL_FORBIDDEN"
      | "RUN_APPROVAL_BINDING_MISMATCH" | "RUN_APPROVAL_NOT_REQUIRED" | "RUN_APPROVAL_SCOPE_MISMATCH" | "RUN_ALREADY_STARTED" };

/**
 * Transição de aprovação. Exige: mesmo tenant/workspace; Run pendente e dentro do prazo; impressão digital persistida
 * íntegra; aprovador autorizado (nível user_confirmation: o próprio solicitante ou permissão gerencial; nível
 * privileged: permissão gerencial). Run já aprovada e ainda não iniciada => republicação idempotente (recupera falha
 * entre aprovação e publicação) sem nova transição.
 */
export function evaluateRunApproval(params: {
  run: RunAuthoritySnapshot;
  actor: { tenantId: string; workspaceId: string; userId: string | null | undefined; permissions: readonly string[] | null };
  now: Date;
}): ApprovalDecision {
  const { run, actor, now } = params;
  if (run.tenantId !== actor.tenantId || run.workspaceId !== actor.workspaceId) return { allowed: false, reasonCode: "RUN_APPROVAL_SCOPE_MISMATCH" };
  const authority = readExecutionAuthority(run.request);
  if (run.approvalStatus === "rejected") return { allowed: false, reasonCode: "RUN_APPROVAL_REJECTED" };
  if (run.approvalStatus === "not_required" || !authority) return { allowed: false, reasonCode: "RUN_APPROVAL_NOT_REQUIRED" };
  if (authority.bindingFingerprint !== persistedBinding(run)) return { allowed: false, reasonCode: "RUN_APPROVAL_BINDING_MISMATCH" };
  const privileged = authority.level === "privileged";
  const hasManager = Boolean(actor.permissions?.includes(RUN_PRIVILEGED_APPROVAL_PERMISSION));
  const isRequester = Boolean(actor.userId && run.userId && actor.userId === run.userId);
  if (!actor.userId || !(privileged ? hasManager : hasManager || isRequester)) return { allowed: false, reasonCode: "RUN_APPROVAL_FORBIDDEN" };
  if (run.approvalStatus === "approved") {
    if (run.status !== "pending") return { allowed: false, reasonCode: "RUN_ALREADY_STARTED" };
    if (!(now.getTime() - toTime(run.approvedAt) <= RUN_APPROVED_START_TTL_MS)) return { allowed: false, reasonCode: "RUN_APPROVAL_EXPIRED" };
    return { allowed: true, transition: "republish_approved" };
  }
  if (run.approvalStatus !== "pending" || run.status !== "awaiting_approval") return { allowed: false, reasonCode: "RUN_NOT_AWAITING_APPROVAL" };
  if (!(now.getTime() - toTime(run.createdAt) <= RUN_APPROVAL_PENDING_TTL_MS)) return { allowed: false, reasonCode: "RUN_APPROVAL_EXPIRED" };
  return { allowed: true, transition: "approve" };
}

export type RejectionDecision =
  | { allowed: true; mode: "rejected" | "revoked" }
  | { allowed: false; reasonCode: "RUN_APPROVAL_SCOPE_MISMATCH" | "RUN_APPROVAL_FORBIDDEN" | "RUN_ALREADY_STARTED" | "RUN_APPROVAL_NOT_REQUIRED" | "RUN_APPROVAL_REJECTED" };

/** Recusa (pendente) ou revogação (aprovada e ainda não iniciada). Mesma regra de quem pode aprovar. */
export function evaluateRunRejection(params: {
  run: RunAuthoritySnapshot;
  actor: { tenantId: string; workspaceId: string; userId: string | null | undefined; permissions: readonly string[] | null };
}): RejectionDecision {
  const { run, actor } = params;
  if (run.tenantId !== actor.tenantId || run.workspaceId !== actor.workspaceId) return { allowed: false, reasonCode: "RUN_APPROVAL_SCOPE_MISMATCH" };
  const authority = readExecutionAuthority(run.request);
  if (run.approvalStatus === "rejected") return { allowed: false, reasonCode: "RUN_APPROVAL_REJECTED" };
  if (run.approvalStatus === "not_required" || !authority) return { allowed: false, reasonCode: "RUN_APPROVAL_NOT_REQUIRED" };
  const hasManager = Boolean(actor.permissions?.includes(RUN_PRIVILEGED_APPROVAL_PERMISSION));
  const isRequester = Boolean(actor.userId && run.userId && actor.userId === run.userId);
  if (!actor.userId || !(authority.level === "privileged" ? hasManager : hasManager || isRequester)) return { allowed: false, reasonCode: "RUN_APPROVAL_FORBIDDEN" };
  if (run.approvalStatus === "pending" && run.status === "awaiting_approval") return { allowed: true, mode: "rejected" };
  if (run.approvalStatus === "approved" && run.status === "pending") return { allowed: true, mode: "revoked" };
  return { allowed: false, reasonCode: "RUN_ALREADY_STARTED" };
}

export type WorkerAuthorityDecision =
  | { execute: true }
  | { execute: false; reasonCode: "RUN_TERMINAL_STATUS" | "RUN_AWAITING_APPROVAL" | "RUN_APPROVAL_REJECTED" | "RUN_APPROVAL_EXPIRED"
      | "RUN_APPROVAL_BINDING_MISMATCH" | "RUN_QUEUE_PAYLOAD_MISMATCH" | "RUN_APPROVAL_RECORD_MISSING" | "RUN_APPROVAL_REQUIRED"; terminal: boolean };

const TERMINAL_STATUSES = new Set(["success", "error", "blocked"]);

/**
 * Revalidação no worker, com a Run PERSISTIDA como fonte da verdade (nunca o payload da fila):
 * status terminal (reentrega/duplicata) => não executa; aprovação pendente/recusada/expirada => não executa;
 * aprovação sem vínculo íntegro ou payload divergente do persistido (mudança material) => não executa.
 * `not_required` legado (Runs anteriores a esta política, sem registro de autoridade) segue a política vigente na
 * criação; o payload continua obrigado a corresponder à Run persistida.
 */
export function evaluateWorkerExecutionAuthority(params: {
  run: RunAuthoritySnapshot;
  payload: { agent: string; prompt: string; metadata: unknown };
  /** Exigência RECALCULADA no worker (catálogo de ações registrado no processo que executa). */
  requirement: ApprovalRequirement;
  now: Date;
}): WorkerAuthorityDecision {
  const { run, payload, now, requirement } = params;
  if (TERMINAL_STATUSES.has(run.status)) return { execute: false, reasonCode: "RUN_TERMINAL_STATUS", terminal: true };
  const request = asRecord(run.request);
  const persistedPrompt = typeof request.prompt === "string" ? request.prompt : "";
  if (persistedPrompt !== payload.prompt || readRunAction(request.metadata) !== readRunAction(payload.metadata)) {
    return { execute: false, reasonCode: "RUN_QUEUE_PAYLOAD_MISMATCH", terminal: false };
  }
  const approvalStatus = run.approvalStatus ?? "not_required";
  if (approvalStatus === "rejected") return { execute: false, reasonCode: "RUN_APPROVAL_REJECTED", terminal: false };
  if (approvalStatus === "pending" || run.status === "awaiting_approval") return { execute: false, reasonCode: "RUN_AWAITING_APPROVAL", terminal: false };
  // Defesa em profundidade: exigência recalculada (ação registrada crítica, risco alto, pedido de confirmação) sem
  // aprovação válida => não executa, mesmo que a Run tenha sido gravada como `not_required`.
  if (requirement.required && approvalStatus !== "approved") return { execute: false, reasonCode: "RUN_APPROVAL_REQUIRED", terminal: false };
  if (approvalStatus === "approved") {
    const authority = readExecutionAuthority(run.request);
    if (!authority?.approval) return { execute: false, reasonCode: "RUN_APPROVAL_RECORD_MISSING", terminal: false };
    const current = persistedBinding(run);
    if (authority.bindingFingerprint !== current || authority.approval.bindingFingerprint !== current) {
      return { execute: false, reasonCode: "RUN_APPROVAL_BINDING_MISMATCH", terminal: false };
    }
    if (run.status === "pending" && !(now.getTime() - toTime(run.approvedAt ?? authority.approval.approvedAt) <= RUN_APPROVED_START_TTL_MS)) {
      return { execute: false, reasonCode: "RUN_APPROVAL_EXPIRED", terminal: false };
    }
  }
  return { execute: true };
}

/** Job da fila com identificador estável por Run: publicações repetidas da mesma Run não criam jobs paralelos. */
export const runQueueJobId = (runId: string) => `run-${runId}`;


// ADR-002 §9. Delivery fields are comparison data, never an authorization.
export function assertRunAssignmentBinding(
  run: {agent:string; agentVersion?:string|null; assignmentId?:string|null},
  payload: object, pilot: boolean
): void {
  const job = payload as Record<string,unknown>;
  const owns = (key:string) => Object.prototype.hasOwnProperty.call(job,key);
  const imob = (v:unknown) => typeof v==="string" && v.trim().toLowerCase()==="imob";
  // Preserve unbound non-pilot deliveries only outside IMOB.
  if (!pilot && !imob(run.agent) && !imob(job.agent) &&
      !owns("p1IntentJobId") && !owns("p1AttemptRef") &&
      !("agentVersion" in job) && !("assignmentId" in job)) return;
  const valid=(v:unknown):v is string =>
    typeof v==="string" && v.length>0 && v.trim()===v && !/[\x00-\x1f\x7f]/.test(v);
  if (!owns("agentVersion") || !owns("assignmentId") ||
      !valid(run.agentVersion) || !valid(run.assignmentId) ||
      run.agentVersion!==job.agentVersion || run.assignmentId!==job.assignmentId ||
      !valid(run.agent) || run.agent!==job.agent) {
    throw new Error("RUN_ASSIGNMENT_BINDING_MISMATCH");
  }
}

/** Only the persisted Run can supply delivery identity. */
export function runDeliveryBinding(run: { agent: string; assignmentId?: string | null; agentVersion?: string | null }) {
  if (run.agent.trim().toLowerCase() !== "imob") return {};
  const binding = { agent: run.agent, assignmentId: run.assignmentId, agentVersion: run.agentVersion };
  assertRunAssignmentBinding(run, binding, false);
  return { assignmentId: run.assignmentId!, agentVersion: run.agentVersion! };
}

export function ingressApproval(metadata: unknown, registry: Record<string, { criticality?: string }>) {
  const action = readRunAction(metadata);
  const keys = action ? Object.keys(registry).filter(k => k.trim().toLowerCase() === action.toLowerCase()) : [];
  const actionCriticality = keys.length === 1 ? registry[keys[0]!]!.criticality : undefined;
  if (action && !["low","medium","high","critical"].includes(actionCriticality ?? "")) return null;
  return resolveRunApprovalRequirement({ metadata, actionCriticality });
}
