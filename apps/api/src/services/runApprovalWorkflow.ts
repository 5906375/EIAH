import { maskText } from "./masker";
import {
  evaluateRunApproval,
  evaluateRunRejection,
  readExecutionAuthority,
  runQueueJobId,
  type ExecutionAuthorityRecord,
  type RunAuthoritySnapshot,
} from "./runExecutionAuthority";

/**
 * Fluxo de aprovação/recusa/revogação de Runs (Etapa 1). Sem infraestrutura nova: usa a Run, o Governance Ledger
 * (`guardrailLedger`), o RunEvent, o registro de idempotência do guardrail, o Shadow Execution e a fila já existentes.
 *
 * Consistência (o que é e o que NÃO é atômico):
 * - DENTRO de uma transação do banco: transição condicional da Run (estado esperado + `updatedAt` lido => mudança
 *   material ou concorrência entre leitura e decisão anula a transição), linha do Governance Ledger e RunEvent.
 *   Ou os três são gravados, ou nenhum.
 * - DEPOIS do commit (efeitos fora do banco ou em stores não transacionais): notificação do evento, registro de
 *   idempotência do guardrail, sincronização do Shadow Execution e publicação na fila. Não são atômicos com o commit.
 *   Recuperação: nova chamada de aprovação sobre Run aprovada e não iniciada ("republicação") exige que os registros
 *   obrigatórios existam, completa apenas o que faltar e publica de novo, preservando aprovador, data e vínculo
 *   ORIGINAIS. Execução única NÃO depende do jobId: o worker reivindica a Run por transição condicional.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type ApprovalRunRecord = RunAuthoritySnapshot & {
  updatedAt: Date;
  approvedBy?: string | null;
};

export type RunEventRecord = { id: string; type: string };

export type ConditionalRunUpdate = {
  runId: string;
  tenantId: string;
  workspaceId: string;
  expect: { approvalStatus: "pending" | "approved"; status: "awaiting_approval" | "pending"; updatedAt: Date };
  data: {
    approvalStatus: "approved" | "rejected";
    status: "pending" | "blocked";
    approvedBy?: string | null;
    approvedAt?: Date;
    finishedAt?: Date;
    request: JsonObject;
  };
};

export type ApprovalTransaction = {
  conditionalRunUpdate(update: ConditionalRunUpdate): Promise<number>;
  insertGovernanceLedger(entry: { tenantId: string; runId: string; actionType: string; idempotencyKey: string }): Promise<string>;
  insertRunEvent(event: { runId: string; tenantId: string; workspaceId: string; userId: string | null; type: string; payload: JsonObject; criticalHash: string }): Promise<RunEventRecord>;
};

export type ApprovalWorkflowStore = {
  transaction<T>(work: (tx: ApprovalTransaction) => Promise<T>): Promise<T>;
  readRun(scope: { runId: string; tenantId: string; workspaceId: string }): Promise<ApprovalRunRecord | null>;
  readPermissions(scope: { tenantId: string; workspaceId: string; userId: string }): Promise<string[] | null>;
  /** Registros obrigatórios de uma decisão já gravada: evento do tipo e linhas do ledger da Run para o tipo. */
  readDecisionRecords(scope: { runId: string; tenantId: string; workspaceId: string; actionType: string }): Promise<{ eventIds: string[]; ledgerRows: number }>;
  notifyRunEvent(event: RunEventRecord): void;
  registerGuardrailIdempotency(entry: { tenantId: string; workspaceId: string; actionType: string; runId: string; parentRunId: string | null; idempotencyKey: string }): Promise<void>;
  syncShadowApproval(entry: { tenantId: string; workspaceId: string; runId: string; approvedByUserId: string | null }): Promise<void>;
  publishRun(entry: { runId: string; tenantId: string; workspaceId: string; userId: string | null; agent: string; prompt: string; metadata: JsonObject; jobId: string }): Promise<void>;
  recordRecoveryEvent(event: { runId: string; tenantId: string; workspaceId: string; userId: string | null; type: string; payload: JsonObject }): Promise<RunEventRecord>;
};

export type WorkflowActor = { tenantId: string; workspaceId: string; userId: string | null | undefined };

export type WorkflowFailureCode =
  | "NOT_FOUND"
  | "PARENT_RUN_NOT_FOUND"
  | "RUN_APPROVAL_CONFLICT"
  | "RUN_APPROVAL_RECORDS_INCOMPLETE"
  | "ENQUEUE_FAILED"
  | "POST_COMMIT_STEP_FAILED"
  | Exclude<ReturnType<typeof evaluateRunApproval>, { allowed: true }>["reasonCode"]
  | Exclude<ReturnType<typeof evaluateRunRejection>, { allowed: true }>["reasonCode"];

export type WorkflowResult<T> = { ok: true; value: T } | { ok: false; code: WorkflowFailureCode; committed: boolean };

class TransitionConflict extends Error {}

const asJsonObject = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value) ? (JSON.parse(JSON.stringify(value)) as JsonObject) : {};

const authorityToJson = (authority: ExecutionAuthorityRecord): JsonObject => asJsonObject(authority);

/** Motivo de recusa sanitizado: sem controles, PII comum mascarada, tamanho limitado. */
export function sanitizeDecisionReason(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex
  let text = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  text = maskText(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]");
  text = maskText(text, /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[CPF]");
  text = maskText(text, /\+?\d[\d\s().-]{8,}\d/g, "[TELEFONE]");
  text = maskText(text, /\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, "[TOKEN]");
  text = maskText(text, /\bbearer\s+\S+/gi, "[TOKEN]");
  text = text.replace(/\s+/g, " ").slice(0, 300).trim();
  return text || null;
}

async function validateParentRun(store: ApprovalWorkflowStore, actor: WorkflowActor, parentRunId: unknown): Promise<WorkflowResult<string | null>> {
  if (parentRunId === undefined || parentRunId === null || parentRunId === "") return { ok: true, value: null };
  if (typeof parentRunId !== "string") return { ok: false, code: "PARENT_RUN_NOT_FOUND", committed: false };
  const parent = await store.readRun({ runId: parentRunId, tenantId: actor.tenantId, workspaceId: actor.workspaceId });
  return parent ? { ok: true, value: parent.id } : { ok: false, code: "PARENT_RUN_NOT_FOUND", committed: false };
}

export type ApprovalOutcome = {
  transition: "approve" | "republish_approved";
  approvedBy: string | null;
  approvedAt: string;
  bindingFingerprint: string;
  eventId: string;
};

/**
 * Aprovação (ou republicação de aprovação existente). Publicação na fila apenas com a Run RELIDA após o commit e
 * revalidada; nunca com metadados anteriores à aprovação.
 */
export async function approveRun(store: ApprovalWorkflowStore, input: { runId: string; actor: WorkflowActor; parentRunId?: unknown; now: Date }): Promise<WorkflowResult<ApprovalOutcome>> {
  const { actor, now } = input;
  const run = await store.readRun({ runId: input.runId, tenantId: actor.tenantId, workspaceId: actor.workspaceId });
  if (!run) return { ok: false, code: "NOT_FOUND", committed: false };
  const parent = await validateParentRun(store, actor, input.parentRunId);
  if (!parent.ok) return parent;
  const permissions = actor.userId ? await store.readPermissions({ tenantId: actor.tenantId, workspaceId: actor.workspaceId, userId: actor.userId }) : null;
  const decision = evaluateRunApproval({ run, actor: { ...actor, permissions }, now });
  if (!decision.allowed) return { ok: false, code: decision.reasonCode, committed: false };
  const authority = readExecutionAuthority(run.request);
  if (!authority) return { ok: false, code: "RUN_APPROVAL_NOT_REQUIRED", committed: false };

  let eventId: string;
  let approvedBy: string | null;
  let approvedAtIso: string;
  if (decision.transition === "approve") {
    approvedBy = actor.userId ?? null;
    approvedAtIso = now.toISOString();
    const request = asJsonObject(run.request);
    const metadata = asJsonObject(request.metadata);
    const approved: ExecutionAuthorityRecord = { ...authority, approval: { approvedBy, approvedAt: approvedAtIso, bindingFingerprint: authority.bindingFingerprint } };
    try {
      const event = await store.transaction(async (tx) => {
        const count = await tx.conditionalRunUpdate({
          runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId,
          expect: { approvalStatus: "pending", status: "awaiting_approval", updatedAt: run.updatedAt },
          data: { approvalStatus: "approved", status: "pending", approvedBy, approvedAt: now, request: { ...request, metadata: { ...metadata, executionAuthority: authorityToJson(approved) } } },
        });
        if (count !== 1) throw new TransitionConflict();
        const criticalHash = await tx.insertGovernanceLedger({ tenantId: run.tenantId, runId: run.id, actionType: "run.approved", idempotencyKey: `run.approved:${run.id}:${authority.bindingFingerprint}` });
        return tx.insertRunEvent({
          runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId, userId: approvedBy, type: "run.approved", criticalHash,
          payload: { approvedBy, approvedAt: approvedAtIso, agent: run.agent, parentRunId: parent.value, bindingFingerprint: authority.bindingFingerprint, level: authority.level },
        });
      });
      eventId = event.id;
      store.notifyRunEvent(event);
    } catch (error) {
      if (error instanceof TransitionConflict) return { ok: false, code: "RUN_APPROVAL_CONFLICT", committed: false };
      throw error;
    }
    try {
      await store.registerGuardrailIdempotency({ tenantId: run.tenantId, workspaceId: run.workspaceId, actionType: "run.approved", runId: run.id, parentRunId: parent.value, idempotencyKey: eventId });
    } catch {
      return { ok: false, code: "POST_COMMIT_STEP_FAILED", committed: true };
    }
  } else {
    // Republicação: identidade, data e vínculo ORIGINAIS; exige os registros obrigatórios já gravados.
    if (!authority.approval) return { ok: false, code: "RUN_APPROVAL_RECORDS_INCOMPLETE", committed: false };
    approvedBy = authority.approval.approvedBy;
    approvedAtIso = authority.approval.approvedAt;
    const records = await store.readDecisionRecords({ runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId, actionType: "run.approved" });
    if (records.eventIds.length === 0 || records.ledgerRows === 0) return { ok: false, code: "RUN_APPROVAL_RECORDS_INCOMPLETE", committed: false };
    eventId = records.eventIds[0];
    if (records.ledgerRows < 2) {
      // Completa somente o registro de idempotência do guardrail que pode ter falhado depois do commit.
      try {
        await store.registerGuardrailIdempotency({ tenantId: run.tenantId, workspaceId: run.workspaceId, actionType: "run.approved", runId: run.id, parentRunId: parent.value, idempotencyKey: eventId });
      } catch {
        return { ok: false, code: "POST_COMMIT_STEP_FAILED", committed: true };
      }
    }
    await store.recordRecoveryEvent({
      runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId, userId: actor.userId ?? null, type: "run.enqueue_recovery_requested",
      payload: { requestedBy: actor.userId ?? null, originalApprovedBy: approvedBy, originalApprovedAt: approvedAtIso, bindingFingerprint: authority.bindingFingerprint },
    });
  }

  try {
    await store.syncShadowApproval({ tenantId: run.tenantId, workspaceId: run.workspaceId, runId: run.id, approvedByUserId: approvedBy });
  } catch {
    return { ok: false, code: "POST_COMMIT_STEP_FAILED", committed: true };
  }

  // Estado canônico RELIDO e revalidado imediatamente antes da publicação.
  const persisted = await store.readRun({ runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId });
  if (!persisted) return { ok: false, code: "NOT_FOUND", committed: true };
  const recheck = evaluateRunApproval({ run: persisted, actor: { ...actor, permissions }, now });
  const persistedAuthority = readExecutionAuthority(persisted.request);
  if (!recheck.allowed || recheck.transition !== "republish_approved" || !persistedAuthority?.approval
    || persistedAuthority.approval.bindingFingerprint !== authority.bindingFingerprint) {
    return { ok: false, code: recheck.allowed ? "RUN_APPROVAL_CONFLICT" : recheck.reasonCode, committed: true };
  }
  const request = asJsonObject(persisted.request);
  try {
    await store.publishRun({
      runId: persisted.id, tenantId: persisted.tenantId, workspaceId: persisted.workspaceId, userId: persisted.userId ?? null, agent: persisted.agent,
      prompt: typeof request.prompt === "string" ? request.prompt : "", metadata: asJsonObject(request.metadata), jobId: runQueueJobId(persisted.id),
    });
  } catch {
    return { ok: false, code: "ENQUEUE_FAILED", committed: true };
  }
  return { ok: true, value: { transition: decision.transition, approvedBy, approvedAt: approvedAtIso, bindingFingerprint: authority.bindingFingerprint, eventId } };
}

export type RejectionOutcome = { mode: "rejected" | "revoked"; rejectedBy: string | null; rejectedAt: string; reason: string | null; eventId: string };

/** Recusa (pendente) ou revogação (aprovada e não iniciada), com a mesma rastreabilidade da aprovação. */
export async function rejectRun(store: ApprovalWorkflowStore, input: { runId: string; actor: WorkflowActor; reason?: unknown; now: Date }): Promise<WorkflowResult<RejectionOutcome>> {
  const { actor, now } = input;
  const run = await store.readRun({ runId: input.runId, tenantId: actor.tenantId, workspaceId: actor.workspaceId });
  if (!run) return { ok: false, code: "NOT_FOUND", committed: false };
  const permissions = actor.userId ? await store.readPermissions({ tenantId: actor.tenantId, workspaceId: actor.workspaceId, userId: actor.userId }) : null;
  const decision = evaluateRunRejection({ run, actor: { ...actor, permissions } });
  if (!decision.allowed) return { ok: false, code: decision.reasonCode, committed: false };
  const authority = readExecutionAuthority(run.request);
  if (!authority) return { ok: false, code: "RUN_APPROVAL_NOT_REQUIRED", committed: false };
  const reason = sanitizeDecisionReason(input.reason);
  const rejectedBy = actor.userId ?? null;
  const rejectedAt = now.toISOString();
  const actionType = decision.mode === "rejected" ? "run.rejected" : "run.approval_revoked";
  const request = asJsonObject(run.request);
  const metadata = asJsonObject(request.metadata);
  const updatedAuthority: ExecutionAuthorityRecord = { ...authority, rejection: { rejectedBy, rejectedAt, mode: decision.mode, reason } };
  let event: RunEventRecord;
  try {
    event = await store.transaction(async (tx) => {
      const count = await tx.conditionalRunUpdate({
        runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId,
        expect: decision.mode === "rejected"
          ? { approvalStatus: "pending", status: "awaiting_approval", updatedAt: run.updatedAt }
          : { approvalStatus: "approved", status: "pending", updatedAt: run.updatedAt },
        data: { approvalStatus: "rejected", status: "blocked", finishedAt: now, request: { ...request, metadata: { ...metadata, executionAuthority: authorityToJson(updatedAuthority) } } },
      });
      if (count !== 1) throw new TransitionConflict();
      const criticalHash = await tx.insertGovernanceLedger({ tenantId: run.tenantId, runId: run.id, actionType, idempotencyKey: `${actionType}:${run.id}:${authority.bindingFingerprint}` });
      return tx.insertRunEvent({
        runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId, userId: rejectedBy, type: actionType, criticalHash,
        payload: { agent: run.agent, rejectedBy, rejectedAt, mode: decision.mode, reason, bindingFingerprint: authority.bindingFingerprint, level: authority.level },
      });
    });
    store.notifyRunEvent(event);
  } catch (error) {
    if (error instanceof TransitionConflict) return { ok: false, code: "RUN_APPROVAL_CONFLICT", committed: false };
    throw error;
  }
  try {
    await store.registerGuardrailIdempotency({ tenantId: run.tenantId, workspaceId: run.workspaceId, actionType, runId: run.id, parentRunId: null, idempotencyKey: event.id });
  } catch {
    return { ok: false, code: "POST_COMMIT_STEP_FAILED", committed: true };
  }
  return { ok: true, value: { mode: decision.mode, rejectedBy, rejectedAt, reason, eventId: event.id } };
}

export const WORKFLOW_HTTP_STATUS: Record<WorkflowFailureCode, number> = {
  NOT_FOUND: 404,
  RUN_APPROVAL_SCOPE_MISMATCH: 404,
  PARENT_RUN_NOT_FOUND: 400,
  RUN_APPROVAL_FORBIDDEN: 403,
  RUN_APPROVAL_CONFLICT: 409,
  RUN_APPROVAL_RECORDS_INCOMPLETE: 409,
  RUN_NOT_AWAITING_APPROVAL: 409,
  RUN_APPROVAL_EXPIRED: 409,
  RUN_APPROVAL_REJECTED: 409,
  RUN_APPROVAL_BINDING_MISMATCH: 409,
  RUN_APPROVAL_NOT_REQUIRED: 409,
  RUN_ALREADY_STARTED: 409,
  ENQUEUE_FAILED: 503,
  POST_COMMIT_STEP_FAILED: 503,
};
