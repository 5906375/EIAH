import { assertRunAssignmentBinding } from "./runExecutionAuthority.js";
// SWARM-03.18. Single scoped intent, no scheduler or automatic redrive.
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, Run } from "@repo/db";
import type { RunQueuePayload, openP1RunTransport } from "@eiah/core/queue/runQueue";
import { evaluateWorkerExecutionAuthority, readRunAction, resolveRunApprovalRequirement,
  RUN_APPROVED_START_TTL_MS } from "./runExecutionAuthority.js";

type Tx = Prisma.TransactionClient;
type Scope = Readonly<{ tenantId: string; workspaceId: string; runId: string }>;
type Intent = Scope & { id: string; commandId: string; payload: unknown; attempts: number;
  state: string; publishedAt: Date | null };
type Verify = (tx: Tx, scope: Scope, id: string) =>
  Promise<{ row: Intent; digest: string; current: boolean }>;
type Transport = Awaited<ReturnType<typeof openP1RunTransport>>;
// Composition must resolve live assignment, grants, approval proof and registry from trusted data.
export type P1GrantReader = (tx: Tx, input: Scope & {
  commandId: string; intentId: string; digest: string; revision: string;
  action: string | null; agent: string; userId: string | null;
}) => Promise<{ allowed: boolean; criticality: string | null; validUntil: Date }>;
function requireP1(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error("p1_publish_" + code);
}
function object(value: unknown): Record<string, unknown> {
  requireP1(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype,
    "object_required");
  return value as Record<string, unknown>;
}
const key = (s: unknown): s is string => typeof s === "string" && !!s && s.trim() === s &&
  !/[\x00-\x1f\x7f]/.test(s);

export async function eligible(tx: Tx, scope: Scope, row: Intent, digest: string, run: Run,
  authorize: P1GrantReader, hash: (v: unknown) => string) {
  requireP1(run.status === "pending" && run.finishedAt === null &&
    ["not_required", "approved"].includes(run.approvalStatus), "not_eligible");
  const request = object(run.request), data = object(row.payload);
  const pilotBound = row.id.startsWith("pilot-intent-");
  if (pilotBound) assertRunAssignmentBinding(run, data, true);
  const meta = object(request.metadata ?? {});
  const action = readRunAction(meta);
  for (const a of [request.action, meta.action, meta.actionName])
    requireP1(a == null || (key(a) && a === action), "action_conflict");
  requireP1(data.runId === run.id && data.tenantId === run.tenantId &&
    data.workspaceId === run.workspaceId && (data.userId ?? null) === run.userId &&
    key(run.agent) && data.agent === run.agent && typeof data.prompt === "string" &&
    data.prompt.trim() && data.prompt === request.prompt && hash(object(data.metadata ?? {})) === hash(meta) &&
    Object.keys(data).every(k => ["runId","tenantId","workspaceId","userId","agent","prompt","metadata"].includes(k) ||
      (pilotBound && (k==="assignmentId" || k==="agentVersion"))),
    "payload_mismatch");
  const grant = await authorize(tx, { ...scope, intentId: row.id, commandId: row.commandId, digest,
    revision: run.updatedAt.toISOString(), agent: run.agent, userId: run.userId, action });
  const now = new Date();
  requireP1(grant?.allowed === true && grant.validUntil instanceof Date &&
    Number.isFinite(grant.validUntil.getTime()) && grant.validUntil > now &&
    (!action || ["low","medium","high","critical"].includes(grant.criticality ?? "")), "grant_required");
  const requirement = resolveRunApprovalRequirement({ metadata: { ...meta, action },
    actionCriticality: grant.criticality });
  const decision = evaluateWorkerExecutionAuthority({ run, requirement, now,
    payload: { agent: run.agent, prompt: data.prompt, metadata: meta } });
  requireP1(decision.execute, "authority_denied");
  let until = grant.validUntil.getTime();
  if (run.approvalStatus === "approved") {
    requireP1(run.approvedAt && run.approvedAt <= now && key(run.approvedBy), "approval_invalid");
    until = Math.min(until, run.approvedAt.getTime() + RUN_APPROVED_START_TTL_MS);
  }
  requireP1(until > now.getTime(), "expired");
  return until;
}

export function createP1Publisher(db: Pick<PrismaClient, "$transaction">, verify: Verify,
  authorize: P1GrantReader, open: () => Promise<Transport>, hash: (v: unknown) => string) {
  requireP1(typeof authorize === "function", "grant_reader_required");
  return async function publishOne(input: Scope & { intentId: string }) {
    const { tenantId, workspaceId, runId, intentId } = input;
    requireP1([tenantId, workspaceId, runId, intentId].every(key), "scope");
    const scope = Object.freeze({ tenantId, workspaceId, runId });
    const transport = await open();
    const { queueName, jobName } = transport;
    requireP1(key(queueName) && key(jobName), "destination");
    type Evidence = { jobId: string; binding: string; attemptRef: string };
    // All writers take the Run lock first. No Redis I/O inside interactive transactions.
    const phase = (step: "claim" | "check" | "confirm", prior?: Evidence) =>
      db.$transaction(async tx => {
        const { row, current, digest } = await verify(tx, scope, intentId);
        requireP1(row.id === intentId && row.runId === runId && row.tenantId === tenantId &&
          row.workspaceId === workspaceId && key(row.commandId) && /^sha256:[0-9a-f]{64}$/.test(digest),
          "intent_mismatch");
        const jobId = "p1-run-" + hash(["v1", tenantId, workspaceId, runId, row.commandId, intentId]);
        const binding = hash([jobId, queueName, jobName, digest, row.payload]);
        if (prior) requireP1(prior.jobId === jobId && prior.binding === binding, "changed");
        const ids = { attempt: jobId + "-attempt", confirmed: jobId + "-confirmed" };
        // Unique audit reference, not a credential. An old job with the same deterministic ID
        // must never be accepted as proof of this particular attempt.
        const existing = await tx.guardrailAuditLedger.findUnique({ where: { id: ids.attempt } });
        const attemptRef = existing ? object(existing.metadata).attemptRef : randomUUID();
        requireP1(key(attemptRef) && /^[a-f0-9-]{36}$/.test(attemptRef) &&
          (!prior || prior.attemptRef === attemptRef), "attempt_reference");
        const metadata = { jobId, binding, attemptRef, digest, intentId, commandId: row.commandId, queueName, jobName, attempt: 1 };
        function receipt(kind: keyof typeof ids) {
          return { ...scope, id: ids[kind], eventType: "run.p1.publish." + kind + ".v1",
            severity: "info", message: "P1 publication " + kind, metadata };
        }
        async function exists(kind: keyof typeof ids) {
          const expected = receipt(kind);
          const found = kind === "attempt" ? existing : await tx.guardrailAuditLedger.findUnique({ where: { id: expected.id } });
          if (!found) return false;
          requireP1(found.tenantId === tenantId && found.workspaceId === workspaceId &&
            found.runId === runId && found.eventType === expected.eventType &&
            hash(found.metadata) === hash(metadata), "receipt_conflict");
          return true;
        }
        const attempted = await exists("attempt"), confirmed = await exists("confirmed");
        requireP1(row.attempts === (attempted ? 1 : 0) && (!confirmed || attempted), "attempt_conflict");
        const base = { jobId, binding, attemptRef, payload: row.payload, until: 0, revision: "" };
        if (row.state === "published") {
          requireP1(confirmed && row.publishedAt instanceof Date, "receipt_missing");
          return { ...base, mode: "published" } as const;
        }
        requireP1(row.state === "pending" && row.publishedAt === null && !confirmed, "inconsistent");
        const where = { ...scope, id: intentId, commandId: row.commandId, state: "pending", publishedAt: null };
        if (step === "confirm") {
          requireP1(attempted && prior, "not_reserved");
          // Record evidence of past acceptance even if the worker has since advanced.
          await tx.guardrailAuditLedger.create({ data: receipt("confirmed") });
          const result = await tx.runPublishOutbox.updateMany({ where: { ...where, attempts: 1 },
            data: { state: "published", publishedAt: new Date() } });
          requireP1(result.count === 1, "confirmation_conflict");
          return { ...base, mode: "published" } as const;
        }
        if (step === "claim" && attempted) return { ...base, mode: "observe" } as const;
        requireP1(current && (step === "claim" ? !attempted : attempted && prior), "stale");
        const run = await tx.run.findFirstOrThrow({ where: { id: runId, tenantId, workspaceId } });
        const until = await eligible(tx, scope, row, digest, run, authorize, hash);
        if (step === "claim") {
          const result = await tx.runPublishOutbox.updateMany({ where: { ...where, attempts: 0 },
            data: { attempts: { increment: 1 } } });
          requireP1(result.count === 1, "claim_conflict");
          await tx.guardrailAuditLedger.create({ data: receipt("attempt") });
        }
        return { ...base, mode: "owner", until, revision: run.updatedAt.toISOString() } as const;
      }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });

    const ticket = await phase("claim");
    const { jobId } = ticket;
    if (ticket.mode === "published") return { jobId, status: "already_published" } as const;
    const uncertain = { jobId, status: "reconciliation_required" } as const;
    // Only the invocation that committed attempts 0 -> 1 may add. No TTL takeover.
    try {
      if (ticket.mode === "owner") {
        if (await transport.observe(jobId)) return uncertain;
        const check = await phase("check", ticket);
        if (check.mode !== "owner" || ticket.revision !== check.revision ||
            Date.now() >= Math.min(ticket.until, check.until)) return uncertain;
        await transport.send(jobId, check.payload as RunQueuePayload, check.attemptRef);
      }
      const job = await transport.observe(jobId);
      if (!job || job.id !== jobId || !["waiting","active","completed","delayed"].includes(job.state) ||
          hash(job.data) !== hash({ ...object(ticket.payload), p1IntentJobId: jobId, p1AttemptRef: ticket.attemptRef })) return uncertain;
      await phase("confirm", ticket);
      return { jobId, status: ticket.mode === "owner" ? "published" : "reconciled" } as const;
    } catch {
      // The committed attempt is the durable stop signal even when confirmation itself failed.
      return uncertain;
    }
  };
}
