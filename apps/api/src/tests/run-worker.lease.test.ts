import assert from "node:assert/strict";
import test, { before } from "node:test";
import type { RunWorkerGovernanceDeps } from "../workers/runWorker";
import type { RunExecutionLease } from "../services/runExecutionLease";

// Run in a dedicated offline test process. No live DB, queue or agent.
let processRunPayload: typeof import("../workers/runWorker").processRunPayload;
before(async () => {
  const prior = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = "postgresql://127.0.0.1:1/worker_fixture";
    ({ processRunPayload } = await import("../workers/runWorker"));
  } finally {
    if (prior === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prior;
  }
});

type Row = Awaited<ReturnType<RunExecutionLease["start"]>>;
type Options = {
  busy?: boolean; invalid?: boolean; cancel?: boolean; lost?: boolean; stale?: boolean;
  closeFails?: boolean; p1?: boolean; eventFails?: boolean; deny?: boolean;
  refuseStart?: boolean; changedUnderLock?: boolean; action?: boolean;
};
function fixture(opts: Options = {}) {
  const { tenantId, workspaceId } = { tenantId:"tenant", workspaceId:"workspace" };
  const agent = "EIAH";
  const prompt = "review";
  const action = "realestate.apply_adjustment";
  const metadata = opts.action ? { action } : {};
  const row = {
    id: "00000000-0000-4000-8000-000000000036", tenantId, workspaceId, agent, userId:"user",
    status:"pending", finishedAt:null, updatedAt:new Date(3000), createdAt:new Date(1000),
    approvedAt:null, approvedBy:null, approvalStatus:"not_required", request:{ prompt, metadata },
  } as unknown as Row;
  const job = { runId:row.id, tenantId, workspaceId, userId:"user", agent,
    prompt:opts.invalid ? "tampered" : prompt, metadata };
  const trace: string[] = [];
  let reads = 0;
  let started = false;
  const deps: RunWorkerGovernanceDeps = {
    getRun: async () => {
      trace.push("read");
      const copy = structuredClone(row);
      if (++reads === 2 && opts.stale) copy.updatedAt = new Date(4000);
      return copy;
    },
    getRegisteredActionDefinitions: () => ({ [action]:{ criticality:"low" } }) as unknown as
      ReturnType<RunWorkerGovernanceDeps["getRegisteredActionDefinitions"]>,
    reserveExecution: async (snapshot, inspect) => {
      trace.push("reserve");
      assert.equal(snapshot.id,row.id);
      if (opts.busy) throw new Error("RUN_EXECUTION_LOCK_OCCUPIED");
      if (opts.p1) throw new Error("RUN_P1_TRANSITION_REQUIRED");
      inspect(structuredClone(row),new Date());
      return {
        async start() {
          trace.push("start");
          if (opts.refuseStart) throw new Error("RUN_EXECUTION_CAS_FAILED");
          const locked = structuredClone(row);
          if (opts.changedUnderLock) locked.userId = "other";
          inspect(locked,new Date());
          started = true;
          return { ...locked, status:"running" as const };
        },
        async checkpoint() {
          trace.push("checkpoint");
          if (opts.lost) throw new Error("RUN_EXECUTION_LEASE_LOST");
        },
        async close() {
          trace.push("close");
          if (opts.closeFails) throw new Error("RUN_EXECUTION_RECONCILIATION_REQUIRED");
        },
      };
    },
    isRunUserCancelled: async () => {
      trace.push("cancel?");
      if (started) throw new Error("intercepted after start");
      return !!opts.cancel;
    },
    finalizeCancelledRunPartial: async () => { trace.push("partial"); throw new Error("partial intercepted"); },
    getAgentProfile: async () => {
      trace.push("profile");
      return { id:agent } as unknown as Awaited<ReturnType<RunWorkerGovernanceDeps["getAgentProfile"]>>;
    },
    resolveScopeDecision: async (tenantId,workspaceId,scope) => {
      trace.push("policy");
      return opts.deny
        ? { tenantId, workspaceId, scope, allowed:false as const, reasonCode:"SCOPE_NOT_ALLOWED" as const }
        : { tenantId, workspaceId, scope, allowed:true as const, reasonCode:"SCOPE_ALLOWED" as const };
    },
    emitRunEvent: async () => {
      trace.push("event");
      if (opts.eventFails) throw new Error("event unavailable");
      return {} as unknown as Awaited<ReturnType<RunWorkerGovernanceDeps["emitRunEvent"]>>;
    },
    persistRunFailureEvidence: async () => { trace.push("evidence"); throw new Error("evidence intercepted"); },
    updateRunStatus: async () => { trace.push("legacy"); throw new Error("legacy transition forbidden"); },
  };
  return { trace, invoke: () => processRunPayload(job,deps) };
}
async function expectTrace(opts: Options, message: string, steps: string[]) {
  const {trace,invoke} = fixture(opts);
  await assert.rejects(invoke(),{message});
  assert.deepEqual(trace,steps);
}
const reserve = ["read","reserve"];
const profile = [...reserve,"cancel?","profile"];
const start = [...profile,"read","start"];
const policy = [...profile,"policy","checkpoint","event"];

test("invalid job cannot reserve", () =>
  expectTrace({invalid:true},"RUN_QUEUE_PAYLOAD_MISMATCH",["read"]));
test("occupied lock prevents side effects", () =>
  expectTrace({busy:true},"RUN_EXECUTION_LOCK_OCCUPIED",reserve));
test("P1 denial cannot fall back to the legacy transition", () =>
  expectTrace({p1:true},"RUN_P1_TRANSITION_REQUIRED",reserve));
test("start uses reservation instead of legacy update", () =>
  expectTrace({},"intercepted after start",[...start,"cancel?","close"]));
test("conditional conflict releases reservation without executing", () =>
  expectTrace({refuseStart:true},"RUN_EXECUTION_CAS_FAILED",[...start,"close"]));
test("authority callback rejects changed requester under lock", () =>
  expectTrace({changedUnderLock:true},"RUN_QUEUE_PAYLOAD_MISMATCH",[...start,"close"]));
test("stale revision closes before start", () =>
  expectTrace({stale:true},"RUN_EXECUTION_REVISION_CHANGED",[...profile,"read","close"]));
test("release failure preserves primary error", () =>
  expectTrace({refuseStart:true,closeFails:true},"RUN_EXECUTION_CAS_FAILED",[...start,"close"]));
test("cancellation is fenced before partial finalization", () =>
  expectTrace({cancel:true},"partial intercepted",[...reserve,"cancel?","checkpoint","partial","close"]));
test("lost lease prevents partial cancellation", () =>
  expectTrace({cancel:true,lost:true},"RUN_EXECUTION_LEASE_LOST",[...reserve,"cancel?","checkpoint","close"]));
test("lost lease prevents policy event", () =>
  expectTrace({action:true,lost:true},"RUN_EXECUTION_LEASE_LOST",[...profile,"policy","checkpoint","close"]));
test("event write failure closes before transition", () =>
  expectTrace({action:true,eventFails:true},"event unavailable",[...policy,"close"]));
test("tenant denial checks possession before writing evidence", () =>
  expectTrace({action:true,deny:true},"evidence intercepted",[...policy,"checkpoint","evidence","close"]));
