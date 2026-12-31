import { ADMIN_SCOPES, checkScopePermission, publishRun } from "@eiah/core";
import type { PrismaClient } from "@repo/db";
import type { ApprovalWorkflowStore } from "./runApprovalWorkflow";
import { evaluateIntent } from "./intentValidator";
import { runDeliveryBinding, evaluateRunApproval, readExecutionAuthority } from "./runExecutionAuthority";
import { readActiveWorkspaceMembershipPermissions } from "./workspaceResponsibility";
import { notifyPersistedRunEvent, recordRunEvent } from "./runEvents";
import { acknowledgeShadowPromotion, updateShadowExecutionApprovalByRunId } from "./shadowExecutionStore";

export class RunApprovalRefusal extends Error {
  constructor(readonly status: 403 | 409, readonly code: string, readonly committed: boolean) {
    super(code);
  }
}

type HashEntry = (params: {
  tenantId: string; actionType: string; idempotencyKey: string; usageCount?: number;
}) => { criticalHash: string; payloadHash: string };

// One store per authenticated HTTP operation. Never reuse across requests.
export function createRunApprovalStore(db: PrismaClient, input: {
  runId: string; tenantId: string; workspaceId: string; userId: string;
  revision: string; expiresAtMs: number; parentRunId: string | null;
}, hashEntry: HashEntry): ApprovalWorkflowStore {
  const { runId, tenantId, workspaceId, userId } = input;
  const scope = { tenantId, workspaceId };
  const where = { ...scope, id: runId };
  let revision = input.revision;
  let stagedShadow: string | undefined;
  let approvalEventId: string | undefined;
  let committedEvent: Awaited<ReturnType<typeof recordRunEvent>> | undefined;
  const marker = (eventId: string) => "runs-approval-" + eventId;

  async function currentPermissions() {
    const member = await readActiveWorkspaceMembershipPermissions({ prisma: db, ...scope, userId });
    if (!member) return null;
    const role = await db.tenantMembership.findFirst({
      where: { tenantId, userId, customRole: { is: {
        tenantId, permissions: { some: { permission: ADMIN_SCOPES.runsApprove } },
      } } },
      select: { id: true },
    });
    return role && Date.now() < input.expiresAtMs ? member : null;
  }

  return {
    async readRun(ref) {
      if (ref.tenantId !== tenantId || ref.workspaceId !== workspaceId) return null;
      const row = await db.run.findFirst({ where: { ...scope, id: ref.runId } });
      if (row && ref.runId === runId && row.updatedAt.toISOString() !== revision) {
        throw new RunApprovalRefusal(409, "RUN_DECISION_STALE", !!committedEvent);
      }
      return row;
    },
    async readPermissions() {
      // A null permission list alone may still permit requester confirmation.
      const permissions = await currentPermissions();
      if (!permissions) throw new RunApprovalRefusal(403, "RUN_DECISION_AUTHORITY_CHANGED", false);
      return permissions;
    },
    transaction<T>(work: (tx: import("./runApprovalWorkflow").ApprovalTransaction) => Promise<T>) {
      return db.$transaction(async tx => work({
        async conditionalRunUpdate(change) {
          if (change.runId !== runId || change.tenantId !== tenantId ||
              change.workspaceId !== workspaceId || change.expect.updatedAt.toISOString() !== revision ||
              Date.now() >= input.expiresAtMs) return 0;
          const changed = await tx.run.updateMany({
            where: { ...where, ...change.expect }, data: change.data,
          });
          if (changed.count === 1) {
            const updated = await tx.run.findFirstOrThrow({ where, select: { updatedAt: true } });
            revision = updated.updatedAt.toISOString();
          }
          return changed.count;
        },
        async insertGovernanceLedger(entry) {
          const hashes = hashEntry(entry);
          await tx.guardrailLedger.create({
            data: { tenantId, runId, actionType: entry.actionType, ...hashes },
          });
          return hashes.criticalHash;
        },
        async insertRunEvent(event) {
          const row = await tx.runEvent.create({ data: event });
          committedEvent = row;
          approvalEventId = row.id;
          return row;
        },
      }));
    },
    notifyRunEvent(event) {
      // The workflow calls this only after the transaction has returned.
      if (committedEvent?.id === event.id) {
        void notifyPersistedRunEvent(committedEvent).catch(() => {
          console.error("run.approval.notification_failed");
        });
      }
    },
    async readDecisionRecords({ actionType }) {
      const incomplete = { eventIds: [], ledgerRows: 0 };
      const run = await db.run.findFirst({ where });
      const approval = readExecutionAuthority(run?.request)?.approval;
      if (!run || run.updatedAt.toISOString() !== revision || !approval?.approvedBy ||
          approval.approvedBy !== run.approvedBy || approval.approvedAt !== run.approvedAt?.toISOString()) return incomplete;
      const { criticalHash } = hashEntry({
        tenantId, actionType, idempotencyKey: actionType + ":" + runId + ":" + approval.bindingFingerprint,
      });
      const events = await db.runEvent.findMany({
        where: { ...scope, runId, type: actionType, criticalHash, userId: approval.approvedBy },
        select: { id: true, payload: true }, take: 2,
      });
      const event = events[0];
      if (!event || events.length !== 1) return incomplete;
      const data = event.payload as Record<string, unknown> | null;
      if (data?.bindingFingerprint !== approval.bindingFingerprint || data.approvedAt !== approval.approvedAt ||
          data.approvedBy !== approval.approvedBy || data.parentRunId !== input.parentRunId) return incomplete;
      const sent = await db.guardrailAuditLedger.findFirst({
        where: { ...scope, runId, id: "runs-dispatched-" + event.id }, select: { id: true },
      });
      if (sent) throw new RunApprovalRefusal(409, "RUN_APPROVAL_ALREADY_DISPATCHED", true);
      approvalEventId = event.id;
      const ledger = await db.guardrailLedger.findFirst({
        where: { tenantId, runId, actionType, criticalHash }, select: { id: true },
      });
      if (!ledger) return incomplete;
      const registered = await db.guardrailLedger.findFirst({
        where: { tenantId, runId, actionType, id: marker(event.id) }, select: { id: true },
      });
      return { eventIds: [event.id], ledgerRows: registered ? 2 : 1 };
    },
    async registerGuardrailIdempotency(entry) {
      const { actionType, idempotencyKey } = entry;
      const id = marker(idempotencyKey);
      const hashes = hashEntry({ tenantId, actionType, idempotencyKey, usageCount: 0 });
      try {
        await db.guardrailLedger.create({ data: { id, tenantId, runId, actionType, ...hashes } });
      } catch (error) {
        if ((error as { code?: string })?.code !== "P2002" ||
            !await db.guardrailLedger.findFirst({ where: { id, tenantId, runId, actionType, ...hashes } })) throw error;
      }
    },
    async syncShadowApproval(entry) {
      const snapshot = await updateShadowExecutionApprovalByRunId({ ...entry, productionRunId: runId });
      if (snapshot?.evidenceRefs.some(ref => ref.source === "run" && ref.refId === runId && ref.label === "promotion_requested"))
        stagedShadow = snapshot.shadowExecutionId;
    },
    async publishRun({ jobId, userId: requester, ...payload }) {
      if (!approvalEventId || !payload.prompt.trim()) throw new Error("RUN_DISPATCH_INCOMPLETE");
      const permission = await checkScopePermission({ ...scope, userId, runId, scope: ADMIN_SCOPES.runsApprove });
      if (!permission.allowed) throw new Error("RUN_APPROVAL_SCOPE_CHANGED");
      const metadata = { ...payload.metadata };
      delete metadata.intentSignature;
      const mode = process.env.INTENT_VALIDATOR_MODE?.trim().toLowerCase() === "observe" ? "observe" : "enforce";
      const intent = await evaluateIntent({ ...scope, runId, prompt: payload.prompt, metadata, prisma: db, mode });
      if (intent.verdict === "block" || !intent.signature) throw new Error("RUN_INTENT_UNAVAILABLE");
      const permissions = await currentPermissions();
      if (!permissions) throw new Error("RUN_DECISION_AUTHORITY_CHANGED");
      const current = await db.run.findFirst({
        where: { ...where, status: "pending", approvalStatus: "approved", updatedAt: new Date(revision) },
      });
      if (!current || Date.now() >= input.expiresAtMs) throw new Error("RUN_APPROVAL_STALE");
      const decision = evaluateRunApproval({
        run: current, actor: { ...scope, userId, permissions }, now: new Date(),
      });
      if (!decision.allowed || decision.transition !== "republish_approved") throw new Error("RUN_APPROVAL_STALE");
      await publishRun({
        ...payload, ...runDeliveryBinding(current), metadata: { ...metadata, intentSignature: intent.signature }, userId: requester ?? undefined,
      }, { jobId });
      if (stagedShadow) await acknowledgeShadowPromotion({ ...scope, runId, shadowExecutionId: stagedShadow, userId: current.approvedBy ?? userId });
      // A queue acknowledgement and this receipt are separate operations.
      await db.guardrailAuditLedger.create({
        data: {
          ...scope, runId, id: "runs-dispatched-" + approvalEventId, eventType: "run.approval.dispatched",
          severity: "info", message: "Run queue acknowledged the approved job",
          metadata: { jobId, approvalEventId, revision },
        },
      }).catch(error => {
        if ((error as { code?: string })?.code !== "P2002") console.error("run.approval.dispatch_receipt_failed");
      });
    },
    recordRecoveryEvent(event) {
      return recordRunEvent({ ...event, prisma: db, userId: event.userId ?? undefined });
    },
  };
}
