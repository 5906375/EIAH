import assert from "node:assert/strict";
import test from "node:test";
import { approveRun } from "../services/runApprovalWorkflow";
import { actor, catalog, isolated, pending, policy } from "./support/runAuthzFixture";

type Row = Record<string, unknown>;
type Query = { where: Row };
type Insert = { data: Row };
const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) =>
  value instanceof Date ? Number(row[key]) === Number(value) : row[key] === value);

function setup() {
  const state = {
    run: pending(), events: [] as Row[], ledger: [] as Row[], receipts: [] as Row[],
  };
  const trace: string[] = [];
  const attempts: string[] = [];
  const sent: Row[] = [];
  const flags = { fail: "", granted: true, member: true };
  const filters: Row[] = [];
  const db = {
    tenantMembership: { findFirst: async () => flags.granted ? { id: "g" } : null },
    run: { findFirst: async ({ where }: Query) => {
      filters.push(where);
      return matches(state.run, where) ? structuredClone(state.run) : null;
    } },
    guardrailAuditLedger: {
      findFirst: async ({ where }: Query) => state.receipts.find(r => matches(r, where)),
      create: async ({ data }: Insert) => { trace.push("receipt"); state.receipts.push(data); },
    },
    guardrailLedger: {
      findFirst: async ({ where }: Query) => state.ledger.find(r => matches(r, where)),
      create: async ({ data }: Insert) => {
        if (flags.fail === "marker") throw new Error("marker");
        state.ledger.push(data);
        trace.push("marker");
      },
    },
    runEvent: { findMany: async ({ where }: Query) => state.events.filter(r => matches(r, where)) },
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const draft = structuredClone(state);
      const result = await work({
        run: {
          updateMany: async ({ where, data }: Query & Insert) => {
            filters.push(where);
            if (flags.fail === "conflict" || !matches(draft.run, where)) return { count: 0 };
            Object.assign(draft.run, data, { updatedAt: new Date(+draft.run.updatedAt + 1) });
            return { count: 1 };
          },
          findFirstOrThrow: async () => draft.run,
        },
        guardrailLedger: { create: async ({ data }: Insert) => {
          if (flags.fail === "ledger") throw new Error("ledger");
          draft.ledger.push(data);
        } },
        runEvent: { create: async ({ data }: Insert) => {
          if (flags.fail === "event") throw new Error("event");
          const event = { ...data, id: "e1" };
          draft.events.push(event);
          return event;
        } },
      });
      Object.assign(state, draft);
      trace.push("commit");
      return result;
    },
  };
  const mod = isolated<typeof import("../services/runApprovalStore")>("services/runApprovalStore", {
    "@eiah/core": {
      ...catalog,
      checkScopePermission: async () => ({ allowed: flags.fail !== "scope" }),
      publishRun: async (payload: Row, opts: { jobId: string }) => {
        attempts.push(opts.jobId);
        if (flags.fail === "queue") throw new Error("queue");
        trace.push("publish");
        sent.push(payload);
      },
    },
    "./runExecutionAuthority": policy,
    "./workspaceResponsibility": { readActiveWorkspaceMembershipPermissions: async () => flags.member ? [] : null },
    "./intentValidator": { evaluateIntent: async () => ({
      verdict: flags.fail === "intent" ? "block" : "allow", signature: "fresh",
    }) },
    "./runEvents": {
      notifyPersistedRunEvent: async () => { trace.push("notify"); },
      recordRunEvent: async (e: Row) => { trace.push(String(e.type)); return { ...e, id: "recovery" }; },
    },
    "./shadowExecutionStore": { updateShadowExecutionApprovalByRunId: async () => {
      trace.push("shadow");
      if (flags.fail === "revoke") flags.granted = false;
      if (flags.fail === "shadow") throw new Error("shadow");
    } },
  });
  function store(revision = state.run.updatedAt.toISOString(), expiresAtMs = Date.now() + 60000) {
    return mod.createRunApprovalStore(db as unknown as Parameters<typeof mod.createRunApprovalStore>[0],
      { ...actor, revision, expiresAtMs, runId: "r1", parentRunId: null },
      ({ idempotencyKey }) => ({ criticalHash: "c-" + idempotencyKey, payloadHash: "p-" + idempotencyKey }));
  }
  const decide = (adapter = store(), who = actor, parentRunId: string | null = null) =>
    approveRun(adapter, { runId: "r1", actor: who, now: new Date(), parentRunId });
  return { state, flags, attempts, sent, trace, filters, store, decide };
}

test("approval uses a scoped conditional write and publishes only after commit", async () => {
  const f = setup();
  const original = f.state.run.updatedAt;
  assert.equal((await f.decide()).ok, true);
  assert.deepEqual(f.trace, ["commit", "notify", "marker", "shadow", "publish", "receipt"]);
  assert.deepEqual(f.filters[1], { id: "r1", tenantId: "t1", workspaceId: "w1", updatedAt: original,
    status: "awaiting_approval", approvalStatus: "pending" });
  assert.equal(f.state.events[0]?.type, "run.approved");
  assert.equal(f.state.events[0]?.criticalHash, f.state.ledger[0]?.criticalHash);
  assert.equal(f.state.run.approvedBy, actor.userId);
  assert.equal((f.sent[0]?.metadata as Row).intentSignature, "fresh");
  assert.deepEqual(f.attempts, [policy.runQueueJobId("r1")]);
});

for (const fail of ["ledger", "event", "conflict"]) {
  test("no approval, notification or dispatch after " + fail, async () => {
    const f = setup();
    f.flags.fail = fail;
    const before = structuredClone(f.state);
    if (fail === "conflict") {
      assert.deepEqual(await f.decide(), { ok: false, committed: false, code: "RUN_APPROVAL_CONFLICT" });
    } else await assert.rejects(f.decide(), new RegExp(fail));
    assert.deepEqual(f.state, before);
    assert.deepEqual(f.trace, []);
    assert.equal(f.attempts.length, 0);
  });
}

test("wrong tenant, workspace, parent, revision, expiry or missing grant cannot mutate", async () => {
  const f = setup();
  for (const who of [{ ...actor, tenantId: "other" }, { ...actor, workspaceId: "other" }]) {
    assert.deepEqual(await f.decide(f.store(), who), { ok: false, code: "NOT_FOUND", committed: false });
  }
  assert.equal(f.filters.length, 0);
  assert.deepEqual(await f.decide(f.store(), actor, "foreign"),
    { ok: false, code: "PARENT_RUN_NOT_FOUND", committed: false });
  await assert.rejects(f.decide(f.store("old")), /RUN_DECISION_STALE/);
  await assert.rejects(f.decide(f.store(undefined, 0)), /RUN_DECISION_AUTHORITY_CHANGED/);
  f.flags.member = false;
  await assert.rejects(f.decide(), /RUN_DECISION_AUTHORITY_CHANGED/);
  f.flags.member = true;
  f.flags.granted = false;
  await assert.rejects(f.decide(), /RUN_DECISION_AUTHORITY_CHANGED/);
  assert.deepEqual(f.trace, []);
});

for (const fail of ["scope", "intent", "revoke"]) {
  test("pre-dispatch revalidation blocks " + fail, async () => {
    const f = setup();
    f.flags.fail = fail;
    assert.deepEqual(await f.decide(), { ok: false, code: "ENQUEUE_FAILED", committed: true });
    assert.equal(f.attempts.length, 0);
    assert.equal(f.state.receipts.length, 0);
  });
}

for (const fail of ["marker", "shadow", "queue"]) {
  test("recover " + fail + " with original approval and refuse after receipt", async () => {
    const f = setup();
    f.flags.fail = fail;
    assert.deepEqual(await f.decide(), { ok: false, committed: true,
      code: fail === "queue" ? "ENQUEUE_FAILED" : "POST_COMMIT_STEP_FAILED" });
    const approved = structuredClone(f.state.run);
    assert.equal(approved.approvalStatus, "approved");
    assert.equal(f.state.receipts.length, 0);
    f.flags.fail = "";
    const result = await f.decide();
    assert.ok(result.ok);
    assert.equal(result.value.transition, "republish_approved");
    assert.equal(result.value.eventId, "e1");
    assert.deepEqual(f.state.run, approved);
    assert.equal(f.state.events.length, 1);
    assert.equal(f.state.ledger.length, 2);
    assert.ok(f.trace.includes("run.enqueue_recovery_requested"));
    assert.equal(f.state.receipts[0]?.id, "runs-dispatched-e1");
    assert.deepEqual(f.attempts, Array(fail === "queue" ? 2 : 1).fill(policy.runQueueJobId("r1")));
    await assert.rejects(f.decide(), /RUN_APPROVAL_ALREADY_DISPATCHED/);
    assert.equal(f.sent.length, 1);
  });
}

for (const invalid of ["missing ledger", "duplicate event", "foreign workspace", "changed approver"]) {
  test("no retry with " + invalid, async () => {
    const f = setup();
    f.flags.fail = "queue";
    assert.deepEqual(await f.decide(), { ok: false, code: "ENQUEUE_FAILED", committed: true });
    f.flags.fail = "";
    const event = f.state.events[0]!;
    if (invalid === "missing ledger") f.state.ledger.length = 0;
    if (invalid === "duplicate event") f.state.events.push({ ...event, id: "e2" });
    if (invalid === "foreign workspace") event.workspaceId = "other";
    if (invalid === "changed approver") (event.payload as Row).approvedBy = "other";
    assert.deepEqual(await f.decide(), { ok: false, code: "RUN_APPROVAL_RECORDS_INCOMPLETE", committed: false });
    assert.equal(f.attempts.length, 1);
    assert.equal(f.sent.length, 0);
  });
}
