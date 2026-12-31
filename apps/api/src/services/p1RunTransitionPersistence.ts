import { assertRunAssignmentBinding } from "./runExecutionAuthority.js";
import { inspectP1Effects, reserveP1Effect, stageP1Finish, type P1EffectBoundary } from "./p1RunEffects.js";
import { settleP1Debit, reviewP1Interruption, reconcileP1Observation, type P1ReadSeal, type P1VerifySettlement, type P1EffectGate } from "./p1RunEffects.js";
/** P1 persistence prototype: injected Prisma client, no writer wiring or queue publication. */
import { createHash } from "node:crypto";
import type { PrismaClient, RunStatus } from "@repo/db/client";
import type { Prisma } from "@repo/db";
import { applyAtomicRunTransition, type RunTransitionCommand, type RunTransitionResult,
  type RunTransitionStore } from "../../../../scripts/lib/p1AtomicRunTransition.js";
import { reconstructRunAtCutoff, type RunTransition } from "../../../../scripts/lib/p1RunTransitionHistory.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type EventRow = {
  id: string; run_id: string; tenant_id: string; workspace_id: string; command_id: string;
  schema_version: string; sequence: bigint; previous_status: string | null;
  previous_finished_at: Date | null; status: string; finished_at: Date | null;
  declared_at: Date; producer_id: string; operation_ref: string; command_digest: string;
};
type IntentRow = { id: string; command_id: string; destination: string; payload_ref: string; payload: Json; state: "pending" | "published"; published_at: Date | null };
function fail(reason: string): never { throw new Error(reason); }
function canonical(value: Json): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return fail("invalid_durable_payload");
}
const stamp = (date: Date | null) => date === null ? null : date.toISOString();
function event(row: EventRow): RunTransition {
  if (row.sequence < 0n || row.sequence > BigInt(Number.MAX_SAFE_INTEGER)) fail("unsafe_transition_sequence");
  if (row.schema_version !== "p1-run-transition.v1") fail("unknown_transition_version");
  return { schemaVersion: row.schema_version, transitionId: row.id, sequence: Number(row.sequence),
    runId: row.run_id, tenantId: row.tenant_id, workspaceId: row.workspace_id,
    previousStatus: row.previous_status, previousFinishedAt: stamp(row.previous_finished_at),
    status: row.status, finishedAt: stamp(row.finished_at), committedAt: row.declared_at.toISOString(),
    producerId: row.producer_id, operationRef: row.operation_ref };
}

/**
 * Persists one existing-run command. The caller supplies a dedicated client and resolved JSON payload.
 * No source attestation: declared_at and recorded_at are not DB commit timestamps.
 * Returned publishIntent is the original command receipt, never a dispatcher instruction.
 */
export async function persistP1RunTransition(
  prisma: Pick<PrismaClient, "$transaction">,
  input: RunTransitionCommand,
  durablePayload: { [key: string]: Json } | null,
): Promise<RunTransitionResult> {
  return persistWithRunner(
    action => prisma.$transaction(tx => action(tx), {
      isolationLevel: "ReadCommitted", maxWait: 5_000, timeout: 30_000,
    }), input, durablePayload,
  );
}

type Tx = Prisma.TransactionClient;
type TxRunner = <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;

function requireInteractiveTx(tx: Tx): void {
  if (!tx || "$transaction" in tx || typeof tx.$queryRaw !== "function" ||
      typeof tx.$executeRaw !== "function") fail("interactive_transaction_required");
}

// The caller owns the transaction and must propagate failures to roll it back.
export async function persistP1RunTransitionInTx(
  tx: Tx, input: RunTransitionCommand, durablePayload: { [key: string]: Json } | null,
): Promise<RunTransitionResult> {
  requireInteractiveTx(tx);
  return persistWithRunner(work => work(tx), input, durablePayload);
}

async function persistWithRunner(
  runInTx: TxRunner, input: RunTransitionCommand, durablePayload: { [key: string]: Json } | null,
): Promise<RunTransitionResult> {
  if (!Number.isSafeInteger(input.expectedSequence) || input.expectedSequence < 0 ||
    input.expectedSequence >= Number.MAX_SAFE_INTEGER) fail("unsafe_transition_sequence");
  const normalizedDate = (value: string) => {
    // Storage is TIMESTAMP(3); reject precision loss and non-UTC spellings.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) fail("invalid_storage_timestamp");
    const normalized = new Date(value).toISOString();
    if (normalized !== value && normalized.replace(".000Z", "Z") !== value) fail("invalid_storage_timestamp");
    return normalized;
  };
  const state = (v: RunTransitionCommand["next"]) => ({ status: v.status,
    finishedAt: v.finishedAt === null ? null : normalizedDate(v.finishedAt) });
  const command: RunTransitionCommand = { ...input, expected: state(input.expected), next: state(input.next),
    committedAt: normalizedDate(input.committedAt), publish: input.publish === null ? null : { ...input.publish } };
  if (command.publish === null ? durablePayload !== null : durablePayload === null) fail("publish_payload_required_or_unexpected");
  if (durablePayload && (durablePayload.tenantId !== command.tenantId ||
    durablePayload.workspaceId !== command.workspaceId || durablePayload.runId !== command.runId)) fail("publish_payload_scope_mismatch");
  const payloadText = canonical(durablePayload);
  // Fixed fields bind the complete command and actual payload, including reference and destination.
  const fingerprint = canonical([command.schemaVersion, command.commandId, command.tenantId,
    command.workspaceId, command.runId, command.expectedSequence, command.expected.status,
    command.expected.finishedAt, command.next.status, command.next.finishedAt, command.committedAt,
    command.producerId, command.operationRef, command.publish?.intentId ?? null,
    command.publish?.destination ?? null, command.publish?.payloadRef ?? null, JSON.parse(payloadText) as Json]);
  const digest = "sha256:" + createHash("sha256").update(fingerprint).digest("hex");
  const store: RunTransitionStore = {
    withRunTransaction: (scope, action) => runInTx(async tx => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      // Locks cover the run and its actual workspace ownership for the whole write transaction.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM runs r JOIN workspaces w ON w.id = r.workspace_id AND w.tenant_id = r.tenant_id
        WHERE r.id = ${scope.runId} AND r.tenant_id = ${scope.tenantId} AND r.workspace_id = ${scope.workspaceId}
        FOR UPDATE OF r FOR SHARE OF w`;
      if (locked.length !== 1) fail("run_scope_mismatch");
      const run = await tx.run.findUnique({ where: { id: scope.runId } });
      if (!run) return fail("run_missing_after_lock");
      return action({
        async readRun() {
          return { runId: run.id, tenantId: run.tenantId, workspaceId: run.workspaceId,
            status: run.status, finishedAt: stamp(run.finishedAt) };
        },
        async readLastTransition() {
          const rows = await tx.$queryRaw<EventRow[]>`
            SELECT * FROM run_state_transitions WHERE run_id = ${scope.runId} ORDER BY sequence`;
          if (rows.length === 0) return null;
          const transitions = rows.map(event);
          reconstructRunAtCutoff({ ...scope, createdAt: run.createdAt.toISOString(),
            cutoffAt: command.committedAt, transitions, current: { status: run.status, finishedAt: stamp(run.finishedAt) } });
          const last = transitions[transitions.length - 1];
          if (Date.parse(last.committedAt) > Date.parse(command.committedAt)) fail("declared_time_regression");
          return last;
        },
        async readByCommandId(id) {
          const rows = await tx.$queryRaw<EventRow[]>`SELECT * FROM run_state_transitions WHERE command_id = ${id}`;
          if (rows.length === 0) return null;
          const row = rows[0];
          if (row.command_digest !== digest || row.run_id !== scope.runId ||
            row.tenant_id !== scope.tenantId || row.workspace_id !== scope.workspaceId) fail("command_id_reused_with_different_payload");
          const intents = await tx.$queryRaw<IntentRow[]>`SELECT * FROM run_publish_outbox WHERE command_id = ${id}`;
          const intent = intents[0];
          if (intents.length > 1 || (intent && !(intent.state === "pending" && intent.published_at === null ||
              intent.state === "published" && intent.published_at instanceof Date)))
            fail("invalid_persisted_publish_state");
          if (command.publish ? !intent || intent.id !== command.publish.intentId || intent.destination !== command.publish.destination ||
            intent.payload_ref !== command.publish.payloadRef || canonical(intent.payload) !== payloadText : intents.length !== 0)
            fail("persisted_intent_mismatch");
          return { transition: event(row), replayed: true, historyVerification: "not_demonstrated",
            operationalEligibility: "blocked", publishIntent: intent ? { intentId: intent.id,
              commandId: id, destination: "runQueue", payloadRef: intent.payload_ref, state: intent.state } : null };
        },
        async updateRun(expected, next) {
          const changed = await tx.run.updateMany({ where: { id: scope.runId, tenantId: scope.tenantId,
            workspaceId: scope.workspaceId, status: expected.status as RunStatus,
            finishedAt: expected.finishedAt === null ? null : new Date(expected.finishedAt) },
            data: { status: next.status as RunStatus, finishedAt: next.finishedAt === null ? null : new Date(next.finishedAt) } });
          if (changed.count !== 1) fail("concurrent_state_conflict");
        },
        async appendTransition(transition, commandId) {
          await tx.$executeRaw`
            INSERT INTO run_state_transitions (id,run_id,tenant_id,workspace_id,command_id,schema_version,sequence,
              previous_status,previous_finished_at,status,finished_at,declared_at,producer_id,operation_ref,command_digest)
            VALUES (${transition.transitionId},${scope.runId},${scope.tenantId},${scope.workspaceId},${commandId},
              ${transition.schemaVersion},${BigInt(transition.sequence)},${transition.previousStatus}::"RunStatus",
              ${transition.previousFinishedAt === null ? null : new Date(transition.previousFinishedAt)},
              ${transition.status}::"RunStatus",${transition.finishedAt === null ? null : new Date(transition.finishedAt)},
              ${new Date(transition.committedAt)},${transition.producerId},${transition.operationRef},${digest})`;
        },
        async insertPublishIntent(intent) {
          await tx.$executeRaw`
            INSERT INTO run_publish_outbox (id,command_id,run_id,tenant_id,workspace_id,destination,payload_ref,payload)
            VALUES (${intent.intentId},${intent.commandId},${scope.runId},${scope.tenantId},${scope.workspaceId},
              ${intent.destination},${intent.payloadRef},${payloadText}::jsonb)`;
        },
      });
    }),
  };
  return applyAtomicRunTransition(store, command);
}

// SWARM-03.15: persistence only. No transport, approval, lease or worker activation.
type FoundationScope = Readonly<{ tenantId: string; workspaceId: string; runId: string }>;
type FoundationInput = Readonly<{
  tenantId: string; workspaceId: string; agent: string; userId?: string;
  operationRef: string; request: { [key: string]: Json };
  requireCanonicalImobAction?: boolean;
  status: "pending" | "awaiting_approval";
}>;
const initialProducer = "eiah.p1.foundation.v1";
const initialEvent = "run.p1.initialized.v1";
const hashFoundation = (v: Json) => createHash("sha256").update(canonical(v)).digest("hex");
const validKey = (s: unknown): s is string =>
  typeof s === "string" && s.length > 0 && s.trim() === s && !/[\x00-\x1f\x7f]/.test(s);
const originCommand = (tenant: string, workspace: string, ref: string) =>
  "p1-init-" + hashFoundation([initialProducer, tenant, workspace, ref]);
const originDigest = (scope: FoundationScope, status: string, at: string, ref: string, inputHash: string) =>
  "sha256:" + hashFoundation([initialProducer, scope.tenantId, scope.workspaceId, scope.runId,
    ref, "p1-run-transition.v1", 0, null, null, status, null, at, inputHash]);

// No evidence is not authorization to downgrade. A trusted legacy policy is still required.
export async function inspectP1OriginInTx(tx: Tx, scope: FoundationScope) {
  requireInteractiveTx(tx);
  const { tenantId, workspaceId, runId } = scope;
  if (![tenantId, workspaceId, runId].every(validKey)) fail("invalid_foundation_scope");
  await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM runs r JOIN workspaces w ON w.id=r.workspace_id AND w.tenant_id=r.tenant_id
    WHERE r.id=${runId} AND r.tenant_id=${tenantId} AND r.workspace_id=${workspaceId}
    FOR UPDATE OF r FOR SHARE OF w`;
  if (locked.length !== 1) fail("run_scope_mismatch");
  const run = await tx.run.findFirstOrThrow({ where: { id: runId, tenantId, workspaceId } });
  const rows = await tx.$queryRaw<EventRow[]>`
    SELECT * FROM run_state_transitions WHERE run_id=${runId} ORDER BY sequence`;
  const markers = await tx.guardrailAuditLedger.findMany({
    where: { tenantId, workspaceId, runId, eventType: initialEvent }, take: 2,
    select: { id: true, metadata: true },
  });
  if (!rows.length && !markers.length)
    return { mode: "unclassified", operationalEligibility: "blocked" } as const;
  const first = rows[0];
  const marker = markers[0];
  if (!first || !marker || markers.length !== 1 || first.sequence !== 0n ||
      first.producer_id !== initialProducer || !validKey(first.operation_ref) ||
      first.previous_status !== null || first.previous_finished_at !== null ||
      first.finished_at !== null || !["pending", "awaiting_approval"].includes(first.status) ||
      first.declared_at.getTime() !== run.createdAt.getTime()) return fail("invalid_p1_origin");
  const key = originCommand(tenantId, workspaceId, first.operation_ref);
  const meta = marker.metadata as { inputHash?: unknown; digest?: unknown } | null;
  if (first.id !== key || first.command_id !== key || marker.id !== key ||
      typeof meta?.inputHash !== "string" || !/^[0-9a-f]{64}$/.test(meta.inputHash) ||
      meta.digest !== first.command_digest ||
      first.command_digest !== originDigest(scope, first.status, run.createdAt.toISOString(),
        first.operation_ref, meta.inputHash)) return fail("p1_origin_evidence_mismatch");
  const transitions = rows.map(event);
  const last = transitions[transitions.length - 1];
  if (!last) return fail("empty_p1_history");
  const history = reconstructRunAtCutoff({ tenantId, workspaceId, runId,
    createdAt: run.createdAt.toISOString(), cutoffAt: last.committedAt, transitions,
    current: { status: run.status, finishedAt: stamp(run.finishedAt) } });
  return { mode: "p1", operationalEligibility: "blocked", commandId: key,
    inputHash: meta.inputHash, lastSequence: history.lastSequence } as const;
}

// Use a stable, server-controlled operationRef. Never pass through client identity or approval fields.
export async function createP1RunInTx(tx: Tx, input: FoundationInput) {
  requireInteractiveTx(tx);
  const { tenantId, workspaceId, agent, userId, operationRef, status, requireCanonicalImobAction } = input;
  if (![tenantId, workspaceId, agent, operationRef].every(validKey) ||
      (userId !== undefined && !validKey(userId)) ||
      (requireCanonicalImobAction !== undefined && typeof requireCanonicalImobAction !== "boolean") ||
      (status !== "pending" && status !== "awaiting_approval") ||
      !input.request || Object.getPrototypeOf(input.request) !== Object.prototype)
    return fail("invalid_p1_initial_input");
  const text = canonical(input.request);
  const request = JSON.parse(text) as { [key: string]: Json };
  if (canonical(request) !== text) return fail("invalid_p1_request");
  const key = originCommand(tenantId, workspaceId, operationRef);
  const inputHash = hashFoundation([tenantId, workspaceId, operationRef, agent, userId ?? null,
    status, requireCanonicalImobAction ?? false, request]);
  await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
  const previous = await tx.guardrailAuditLedger.findUnique({ where: { id: key },
    select: { runId: true, tenantId: true, workspaceId: true, eventType: true } });
  if (previous) {
    if (!previous.runId || previous.tenantId !== tenantId || previous.workspaceId !== workspaceId ||
        previous.eventType !== initialEvent) return fail("p1_initial_command_conflict");
    const origin = await inspectP1OriginInTx(tx, { tenantId, workspaceId, runId: previous.runId });
    if (origin.mode !== "p1" || origin.commandId !== key || origin.inputHash !== inputHash)
      return fail("p1_initial_command_conflict");
    return { runId: previous.runId, commandId: key, replayed: true, operationalEligibility: "blocked" } as const;
  }
  const prior = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM run_state_transitions WHERE command_id=${key} LIMIT 1`;
  if (prior.length) return fail("p1_initial_evidence_missing_or_concurrent");
  const { createRunRecord } = await import("./runs.js");
  const created = await createRunRecord({ prisma: tx, tenantId, workspaceId, agent,
    ...(userId === undefined ? {} : { userId }), request, status, finishedAt: null,
    approvalStatus: status === "pending" ? "not_required" : "pending",
    requireCanonicalImobAction: requireCanonicalImobAction ?? false });
  if (!validKey(created?.id)) return fail("p1_invalid_created_run");
  const runId: string = created.id;
  const run = await tx.run.findFirstOrThrow({ where: { id: runId, tenantId, workspaceId } });
  if (run.status !== status || run.finishedAt !== null || run.approvedAt !== null ||
      run.approvedBy !== null || run.approvalStatus !== (status === "pending" ? "not_required" : "pending"))
    return fail("p1_initial_state_mismatch");
  const scope = { tenantId, workspaceId, runId };
  const digest = originDigest(scope, status, run.createdAt.toISOString(), operationRef, inputHash);
  // Concurrent identical creators contend on command_id. Propagate the loser error, never commit its Run.
  const count = await tx.$executeRaw`
    INSERT INTO run_state_transitions
      (id,run_id,tenant_id,workspace_id,command_id,schema_version,sequence,previous_status,
       previous_finished_at,status,finished_at,declared_at,producer_id,operation_ref,command_digest)
    VALUES (${key},${runId},${tenantId},${workspaceId},${key},'p1-run-transition.v1',0,NULL,
      NULL,${status}::"RunStatus",NULL,${run.createdAt},${initialProducer},${operationRef},${digest})`;
  if (count !== 1) return fail("p1_initial_write_failed");
  await tx.guardrailAuditLedger.create({ data: { id: key, tenantId, workspaceId, runId,
    eventType: initialEvent, severity: "info", message: "P1 initial transition recorded",
    metadata: { digest, inputHash } } });
  const origin = await inspectP1OriginInTx(tx, scope);
  if (origin.mode !== "p1" || origin.lastSequence !== 0 || origin.inputHash !== inputHash)
    return fail("p1_initial_readback_failed");
  return { runId, commandId: key, replayed: false, operationalEligibility: "blocked" } as const;
}

export async function createP1Run(prisma: Pick<PrismaClient, "$transaction">, input: FoundationInput) {
  return prisma.$transaction(tx => createP1RunInTx(tx, input),
    { isolationLevel: "ReadCommitted", maxWait: 5_000, timeout: 30_000 });
}

// Explicit composition only. No polling, queue connection or worker at module load.
async function verifiedP1Intent(tx: Tx, scope: FoundationScope, intentId: string) {
  const origin = await inspectP1OriginInTx(tx, scope);
  if (origin.mode !== "p1") return fail("p1_origin_required");
  const row = await tx.runPublishOutbox.findFirstOrThrow({ where: { ...scope, id: intentId } });
  const t = await tx.runStateTransition.findFirstOrThrow({ where: { ...scope, commandId: row.commandId } });
  if (row.destination !== "runQueue" || t.sequence < 1n || !t.previousStatus ||
      t.id !== t.commandId || !row.payload || typeof row.payload !== "object" || Array.isArray(row.payload))
    return fail("p1_invalid_intent");
  // The locked history already contains the command. Replay verifies its canonical digest.
  const replay = await persistP1RunTransitionInTx(tx, {
    ...scope, commandId: t.commandId, schemaVersion: "p1-run-transition-command.v1",
    expectedSequence: Number(t.sequence) - 1,
    expected: { status: t.previousStatus, finishedAt: stamp(t.previousFinishedAt) },
    next: { status: t.status, finishedAt: stamp(t.finishedAt) },
    committedAt: t.declaredAt.toISOString(), producerId: t.producerId, operationRef: t.operationRef,
    publish: { intentId, destination: "runQueue", payloadRef: row.payloadRef },
  }, row.payload as { [key: string]: Json });
  if (!replay.replayed || replay.publishIntent?.state !== row.state)
    return fail("p1_intent_replay_required");
  return { row, digest: t.commandDigest, current: Number(t.sequence) === origin.lastSequence &&
    t.status === "pending" && t.finishedAt === null };
}

export async function prepareP1RunPublisher(
  db: Pick<PrismaClient, "$transaction">,
  authorize: import("./p1RunOutboxPublisher.js").P1GrantReader,
) {
  const { createP1Publisher } = await import("./p1RunOutboxPublisher.js");
  const { openP1RunTransport } = await import("@eiah/core/queue/runQueue");
  return createP1Publisher(db, verifiedP1Intent, authorize, openP1RunTransport,
    value => hashFoundation(value as Json));
}

// Pilot composition root. This excluded adapter is provided explicitly to the processor.
// The worker bundle has no static dependency on scripts/lib.
export function prepareP1WorkerPolicy(
  authorize: import("./p1RunOutboxPublisher.js").P1GrantReader,
  proveLegacy: (tx: Tx, scope: FoundationScope) => Promise<boolean>,
  effectGate?: import("./p1RunEffects.js").P1EffectGate,
): import("./p1RunDelivery.js").DeliveryPolicy {
  if (typeof authorize !== "function" || typeof proveLegacy !== "function") fail("p1_policy_required");
  const hash = (value: unknown) => hashFoundation(value as Json);
  return async (db,payload,scope,delivery,owns) => {
    const {tenantId,workspaceId,runId} = scope;
    const where = {id:runId,tenantId,workspaceId};
    const data = payload as typeof payload & {p1IntentJobId?:unknown; p1AttemptRef?:unknown};
    const marked = Object.hasOwn(data,"p1IntentJobId") || Object.hasOwn(data,"p1AttemptRef") ||
      delivery.id.startsWith("p1-run-");
    const ensureOwner = () => { if (!owns()) fail("RUN_WORKER_OWNERSHIP_LOST"); };
    const { eligible } = await import("./p1RunOutboxPublisher.js");
    const jobId = delivery.id;
    const command = (step: string) => "p1-worker-" + hash([jobId,data.p1AttemptRef,step]);
    const operation = (step: string) => "worker:" + command(step);
    const producer = "p1-worker.v1";
    const inspect = async (tx: Tx) => {
      ensureOwner();
      const origin = await inspectP1OriginInTx(tx,scope);
      if (origin.mode === "unclassified") {
        if (marked || await tx.runPublishOutbox.findFirst({where:scope,select:{id:true}}) ||
            await tx.guardrailAuditLedger.findFirst({where:{...scope,eventType:{startsWith:"run.p1.publish."}},select:{id:true}}) ||
            await proveLegacy(tx,scope) !== true) fail("RUN_LEGACY_ORIGIN_REQUIRED");
        return {kind:"legacy"} as const;
      }
      if (!marked || !/^p1-run-[0-9a-f]{64}$/.test(jobId) || data.p1IntentJobId !== jobId ||
          typeof data.p1AttemptRef !== "string" || !/^[a-f0-9-]{36}$/.test(data.p1AttemptRef) || delivery.attempts !== 1 || !delivery.retained)
        fail("RUN_P1_DELIVERY_MISMATCH");
      const audit = await tx.guardrailAuditLedger.findUnique({where:{id:jobId+"-attempt"}});
      const intentId = (audit?.metadata as {intentId?:unknown}|null)?.intentId;
      if (typeof intentId !== "string" || !validKey(intentId)) return fail("RUN_P1_RECEIPT_REQUIRED");
      const {row,digest,current} = await verifiedP1Intent(tx,scope,intentId);
      const {queueName,jobName} = delivery;
      const attemptRef = data.p1AttemptRef;
      const binding = hash([jobId,queueName,jobName,digest,row.payload]);
      const metadata = {jobId,binding,attemptRef,digest,intentId,commandId:row.commandId,queueName,jobName,attempt:1};
      if (jobId !== "p1-run-"+hash(["v1",tenantId,workspaceId,runId,row.commandId,intentId]) ||
          row.attempts !== 1 || hash(data) !== hash({...(row.payload as object),p1IntentJobId:jobId,p1AttemptRef:attemptRef}))
        fail("RUN_P1_BINDING_MISMATCH");
      const check = (record: typeof audit, kind: string) => {
        if (!record || record.tenantId !== tenantId || record.workspaceId !== workspaceId ||
            record.runId !== runId || record.eventType !== "run.p1.publish."+kind+".v1" ||
            hash(record.metadata) !== hash(metadata)) fail("RUN_P1_RECEIPT_CONFLICT");
      };
      check(audit,"attempt");
      const confirmed = await tx.guardrailAuditLedger.findUnique({where:{id:jobId+"-confirmed"}});
      if (current && row.state === "pending" && !confirmed && !row.publishedAt) return {kind:"wait"} as const;
      if (row.state !== "published" || !row.publishedAt) fail("RUN_P1_PUBLICATION_REQUIRED");
      check(confirmed,"confirmed");
      const run = await tx.run.findFirstOrThrow({where});
      if (intentId.startsWith("pilot-intent-")) assertRunAssignmentBinding(run, data, true);
      const intent = await tx.runStateTransition.findUniqueOrThrow({where:{commandId:row.commandId}});
      const seq = Number(intent.sequence);
      const stepMatches = async (step:string, number:number, status:string) => {
        const item = await tx.runStateTransition.findUnique({where:{commandId:command(step)}});
        if (!item || item.id !== command(step) || item.runId !== runId || item.tenantId !== tenantId ||
            item.workspaceId !== workspaceId || item.producerId !== producer || item.operationRef !== operation(step) ||
            Number(item.sequence) !== number || item.status !== status) fail("RUN_P1_CHAIN_CONFLICT");
      };
      if (origin.lastSequence > seq && (run.status==="running" || origin.lastSequence===seq+2))
        await stepMatches("start",seq+1,"running");
      if (["success","blocked","error"].includes(run.status) && run.finishedAt) {
        if (![seq+1,seq+2].includes(origin.lastSequence) || (run.status==="success" && origin.lastSequence!==seq+2))
          fail("RUN_P1_TERMINAL_CONFLICT");
        await stepMatches("finish",origin.lastSequence,run.status);
        return {kind:"terminal"} as const;
      }
      if (run.status==="running" && origin.lastSequence===seq+1) return {kind:"running",run,seq:seq+1} as const;
      if (!current || run.status!=="pending" || run.finishedAt) return fail("RUN_P1_STALE");
      return {kind:"ready",run,seq,row,digest} as const;
    };
    const first = await db.$transaction(tx=>inspect(tx));
    ensureOwner();
    if (first.kind==="wait") return delivery.defer();
    if (first.kind==="terminal" && effectGate) {
      const records=await db.$transaction(async tx=>{
        const state=await inspect(tx);
        if (state.kind!=="terminal") return fail("RUN_P1_FINISH_CONFLICT");
        return inspectP1Effects(tx,scope);
      });
      ensureOwner();
      if (!records.some(x=>x.kind==="post-review") || records.some(x=>x.state!=="confirmed"))
        return fail("RUN_P1_EFFECT_RECONCILIATION_REQUIRED");
    }
    if (first.kind==="terminal") return "terminal";
    if (first.kind==="running") return fail("RUN_EXECUTION_RECONCILIATION_REQUIRED");
    if (first.kind==="legacy") return {
      isP1:false,owns,async check(tx) {
        if ((await inspect(tx)).kind!=="legacy") fail("RUN_LEGACY_ORIGIN_REQUIRED");
      }
    };
    let owner: string | undefined;
    const revision = first.run.updatedAt.getTime();
    const lock = async (tx:Tx, id:string) => {
      ensureOwner();
      const rows=await tx.$queryRaw<{now:Date}[]>`SELECT clock_timestamp() AS now FROM run_execution_locks
        WHERE tenant_id=${tenantId} AND workspace_id=${workspaceId} AND run_id=${runId}
        AND holder_id=${id} AND expires_at>timezone('UTC',clock_timestamp()) FOR UPDATE`;
      if (rows.length!==1) return fail("RUN_EXECUTION_LEASE_LOST");
      return rows[0].now;
    };
    const advance = async (tx:Tx, step:"start"|"finish", seq:number, run:import("@repo/db").Run,
                           status:string, at:Date) => {
      const stamp=at.toISOString();
      const res=await persistP1RunTransitionInTx(tx,{
        schemaVersion:"p1-run-transition-command.v1",...scope,commandId:command(step),
        expectedSequence:seq,expected:{status:run.status,finishedAt:null},
        next:{status,finishedAt:step==="start"?null:stamp},committedAt:stamp,
        producerId:producer,operationRef:operation(step),publish:null
      },null);
      if (res.replayed) fail("RUN_P1_UNEXPECTED_REPLAY");
    };
    return {
      isP1:true,owns,
      beforeEffect: effectGate ? async (kind: Parameters<P1EffectBoundary>[0])=>{
        const id=owner;
        if (!id) return fail("RUN_P1_EFFECT_OWNER_REQUIRED");
        await db.$transaction(async tx=>{
          const state=await inspect(tx);
          if (kind==="ativo" || kind==="imob") {
            if (state.kind!=="terminal") return fail("RUN_P1_FINISH_CONFLICT");
            const final=await tx.run.findFirstOrThrow({where});
            if (final.status!=="success") return fail("RUN_P1_FINISH_CONFLICT");
          } else if (state.kind!=="running") return fail("RUN_P1_EFFECT_STATE");
          await lock(tx,id);
          await reserveP1Effect(tx,scope,kind,command(kind==="ativo"||kind==="imob"?"finish":"start"),
            hash([jobId,data.p1AttemptRef,data,kind]),effectGate);
          await lock(tx,id);
          ensureOwner();
        });
        ensureOwner();
      } : undefined,
      async check(tx,run,start,holder) {
        const state=await inspect(tx);
        if (state.kind!=="ready" || state.seq!==first.seq || run.updatedAt.getTime()!==revision ||
            (start && holder!==owner)) return fail("RUN_P1_STALE");
        const until=await eligible(tx,scope,state.row,state.digest,state.run,authorize,hash);
        const now=await lock(tx,holder);
        if (until<=now.getTime()) fail("RUN_P1_GRANT_EXPIRED");
        if (start) {
          await advance(tx,"start",state.seq,state.run,"running",now);
          await tx.run.update({where,data:{startedAt:now,errorCode:null}});
        }
        owner=holder;
        await lock(tx,holder);
      },
      async finish(params,fields) {
        const id=owner;
        if (!id || params.runId!==runId || params.tenantId!==tenantId || params.workspaceId!==workspaceId ||
            !["success","error","blocked"].includes(params.status)) return fail("RUN_P1_FINISH_SCOPE");
        return db.$transaction(async tx=>{
          const state=await inspect(tx);
          if (state.kind!=="running" && state.kind!=="ready") return fail("RUN_P1_FINISH_CONFLICT");
          if (state.kind==="ready" && (params.status==="success" || state.run.updatedAt.getTime()!==revision))
            fail("RUN_P1_FINISH_REVISION");
          const now=await lock(tx,id);
          await advance(tx,"finish",state.seq,state.run,params.status,now);
          if (Object.keys(fields).some(k=>!["response","costCents","traceId","errorCode","txId","criticalHash","sclTxId"].includes(k)))
            fail("RUN_P1_INVALID_FINAL_FIELDS");
          const result=await tx.run.update({where,data:fields});
          if (effectGate) {
            await stageP1Finish(tx,scope,command("finish"),params.status,result.costCents??null);
            ensureOwner();
          }
          await lock(tx,id);
          return result;
        });
      },
    };
  };
}

// Private composition only. No startup registration. The authoritative seal and
// authorization policy must be supplied by trusted services inside this transaction.
export function prepareP1RunRecovery(db:Pick<PrismaClient,"$transaction">,
  authorize:P1EffectGate, readSeal:P1ReadSeal, verifyQuotas:P1VerifySettlement) {
  if (typeof authorize!=="function" || typeof verifyQuotas!=="function" || typeof readSeal!=="function") fail("RUN_P1_RECOVERY_POLICY_REQUIRED");
  const checked:P1EffectGate=async(tx,scope,kind)=>{
    const origin=await inspectP1OriginInTx(tx,scope);
    return origin.mode==="p1" && await authorize(tx,scope,kind)===true;
  };
  return Object.freeze({
    settle:(s:FoundationScope)=>settleP1Debit(db,s,checked,readSeal,verifyQuotas),
    review:(s:FoundationScope,command:string,sequence:bigint)=>reviewP1Interruption(db,s,checked,command,sequence),
    observe:(s:FoundationScope,kind:Parameters<typeof reconcileP1Observation>[2],
      proof:Parameters<typeof reconcileP1Observation>[4])=>reconcileP1Observation(db,s,kind,checked,proof)
  });
}

// Private pilot. Only a plain prompt from the authenticated composition.
// No direct publish, no approval bypass, no repair of partial replays.
export async function stageP1PilotInTx(tx:Tx, input:Readonly<{
  tenantId:string; workspaceId:string; userId:string; agent:string; operationRef:string; prompt:string
}>, grant:import("./p1RunOutboxPublisher.js").P1GrantReader) {
  const {tenantId,workspaceId,userId,agent,operationRef,prompt}=input;
  if (![tenantId,workspaceId,userId,agent,operationRef].every(validKey) ||
      typeof prompt!=="string" || !prompt.trim()) return fail("P1_PILOT_INPUT");
  const created=await createP1RunInTx(tx,{tenantId,workspaceId,userId,agent,operationRef,
    request:{prompt,metadata:{}},status:"pending"});
  const runId=created.runId;
  const scope={tenantId,workspaceId,runId};
  const key=hashFoundation(["pilot.v1",tenantId,workspaceId,runId,created.commandId]);
  const intentId="pilot-intent-"+key, commandId="pilot-command-"+key;
  const initial=await tx.runStateTransition.findFirstOrThrow({where:{...scope,sequence:0n}});
  if (initial.commandId!==created.commandId || initial.status!=="pending") return fail("P1_PILOT_ORIGIN");
  const pending={status:"pending",finishedAt:null};
  // Snapshot the authoritative assignment in the same transaction as the intent.
  const boundRun=await tx.run.findFirstOrThrow({where:{tenantId,workspaceId,id:runId}});
  const {assignmentId,agentVersion}=boundRun;
  if (boundRun.agent!==agent || boundRun.userId!==userId || !validKey(assignmentId) || !validKey(agentVersion))
    return fail("RUN_ASSIGNMENT_BINDING_MISMATCH");
  const payload={...scope,userId,agent,prompt,metadata:{},assignmentId,agentVersion};
  if (created.replayed && !await tx.runPublishOutbox.findFirst({where:{...scope,id:intentId,commandId}}))
    return fail("P1_PILOT_PARTIAL_REPLAY");
  const transition=await persistP1RunTransitionInTx(tx,{
    ...scope,schemaVersion:"p1-run-transition-command.v1",commandId,expectedSequence:0,
    expected:pending,next:pending,committedAt:initial.declaredAt.toISOString(),
    producerId:"p1-pilot.v1",operationRef,
    publish:{intentId,destination:"runQueue",payloadRef:"pilot-payload-"+key}
  },payload);
  if (transition.replayed!==created.replayed || transition.publishIntent?.intentId!==intentId)
    return fail("P1_PILOT_CONFLICT");
  const verified=await verifiedP1Intent(tx,scope,intentId);
  if (!created.replayed || verified.current) {
    if (!verified.current) return fail("P1_PILOT_NOT_PENDING");
    const run=await tx.run.findFirstOrThrow({where:{tenantId,workspaceId,id:runId}});
    const {eligible}=await import("./p1RunOutboxPublisher.js");
    await eligible(tx,scope,verified.row,verified.digest,run,grant,v=>hashFoundation(v as Json));
  }
  return Object.freeze({...scope,intentId,commandId,replayed:created.replayed,operationalEligibility:"blocked" as const});
}
