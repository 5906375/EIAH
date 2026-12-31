import assert from "node:assert/strict";
import test, { before } from "node:test";
import {
  buildRunExecutionBinding,
  resolveRunApprovalRequirement,
  RUN_APPROVED_START_TTL_MS,
} from "../services/runExecutionAuthority";
import type { RunWorkerGovernanceDeps } from "../workers/runWorker";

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

const action = "realestate.apply_adjustment";
const scope = { tenantId: "tenant-a", workspaceId: "workspace-a" };
const runId = "00000000-0000-4000-8000-000000000035";
const agent = "EIAH";
const prompt = "Revisar ajuste";
const userId = "requester";
type Metadata = Record<string, unknown>;
type Row = {
  id: string; tenantId: string; workspaceId: string; userId: string | null; agent: string;
  status: string; approvalStatus: string; approvedAt: Date | null; approvedBy: string | null;
  createdAt: Date; updatedAt: Date; finishedAt: Date | null;
  request: { prompt: string; metadata: Metadata };
};
type Options = {
  approved?: boolean; criticality?: string; offset?: number; metadata?: Metadata;
  secondCriticality?: string; cancel?: boolean; deny?: boolean; eventFailure?: boolean; nullTransition?: boolean;
};
function scenario(options: Options = {}) {
  const now = Date.now();
  const metadata: Metadata = { action, actionVersion: "1", actionInput: { amount: 7 },
    riskTier: "low", purpose: "review", maxCostCents: 70, ...options.metadata };
  const row: Row = {
    id: runId, ...scope, userId, agent, status: "pending", finishedAt: null,
    createdAt: new Date(now - 2 * RUN_APPROVED_START_TTL_MS), updatedAt: new Date(now),
    approvalStatus: "not_required", approvedAt: null, approvedBy: null,
    request: { prompt, metadata },
  };
  const job = { runId, ...scope, userId, agent, prompt, metadata: structuredClone(metadata) };
  const criticality = options.criticality ?? "low";
  const catalog: Record<string, { criticality: string }> = { [action]: { criticality } };
  const requirement = resolveRunApprovalRequirement({ metadata, actionCriticality: criticality });
  const bindingFingerprint = buildRunExecutionBinding({ ...scope, agent, prompt, metadata });
  const approvedAt = new Date(now + (options.offset ?? -1000));
  const authority = {
    level: requirement.level, policyVersion: String(requirement.policyVersion), reasons: requirement.reasons,
    bindingFingerprint, approval: { approvedBy: "reviewer", approvedAt: approvedAt.toISOString(), bindingFingerprint },
  };
  if (options.approved) {
    row.approvalStatus = "approved";
    row.approvedBy = authority.approval.approvedBy;
    row.approvedAt = approvedAt;
    metadata.executionAuthority = authority;
  }

  const reads: Array<Row | null> = [row, row];
  const trace: string[] = [];
  const stop = new Error("fixture: transition intercepted");
  const cancellations: unknown[] = [];
  const deps: RunWorkerGovernanceDeps = {
    getRun: async ({ id, tenantId, workspaceId }) => {
      assert.deepEqual({ id, tenantId, workspaceId }, { id: runId, ...scope });
      trace.push("read");
      const next = reads.shift();
      assert.notEqual(next, undefined);
      return structuredClone(next) as unknown as Awaited<ReturnType<RunWorkerGovernanceDeps["getRun"]>>;
    },
    getRegisteredActionDefinitions: () => {
      trace.push("registry");
      if (reads.length === 0 && options.secondCriticality) return { [action]: { criticality: options.secondCriticality } } as unknown as ReturnType<RunWorkerGovernanceDeps["getRegisteredActionDefinitions"]>;
      return catalog as unknown as ReturnType<RunWorkerGovernanceDeps["getRegisteredActionDefinitions"]>;
    },
    isRunUserCancelled: async () => { trace.push("cancel?"); return !!options.cancel; },
    finalizeCancelledRunPartial: async input => {
      trace.push("partial");
      cancellations.push(input.metadata);
      throw stop;
    },
    getAgentProfile: async () => {
      trace.push("profile");
      return { id: agent } as unknown as Awaited<ReturnType<RunWorkerGovernanceDeps["getAgentProfile"]>>;
    },
    resolveScopeDecision: async (tenantId, workspaceId, name) => {
      trace.push("policy");
      assert.deepEqual({ tenantId, workspaceId, name }, { ...scope, name: metadata.action });
      return options.deny
        ? { ...scope, scope: name, allowed: false as const, reasonCode: "SCOPE_NOT_ALLOWED" as const }
        : { ...scope, scope: name, allowed: true as const, reasonCode: "SCOPE_ALLOWED" as const };
    },
    emitRunEvent: async input => {
      trace.push("event");
      assert.equal(input.type, "run.action_policy.evaluated.v1");
      if (options.eventFailure) throw new Error("fixture: event unavailable");
      return {} as unknown as Awaited<ReturnType<RunWorkerGovernanceDeps["emitRunEvent"]>>;
    },
    persistRunFailureEvidence: async () => { trace.push("evidence"); throw stop; },
    updateRunStatus: async input => {
      trace.push("running");
      assert.equal(input.status, "running");
      assert.deepEqual([input.runId, input.tenantId, input.workspaceId], [runId, scope.tenantId, scope.workspaceId]);
      if (options.nullTransition) return null;
      throw stop; // Do not enter the orchestrator, even on unexpected acceptance.
    },
  };
  return { row, job, metadata, catalog, authority, reads, trace, stop, cancellations,
    invoke: () => processRunPayload(job, deps) };
}
type Scenario = ReturnType<typeof scenario>;
const first = ["read", "registry"];
const policy = [...first, "cancel?", "profile", "policy", "event"];
const reread = [...policy, "read"];
const transition = [...reread, "registry", "running"];
const approved = { approved: true, criticality: "high" };
const mismatch = "RUN_QUEUE_PAYLOAD_MISMATCH";
const inconsistent = "RUN_APPROVAL_INCONSISTENT";
const stale = "RUN_EXECUTION_REVISION_CHANGED";
async function denied(s: Scenario, message: string, expected = first) {
  await assert.rejects(s.invoke(), { message });
  assert.deepEqual(s.trace, expected);
}
async function intercepted(s: Scenario, expected: string[]) {
  await assert.rejects(s.invoke(), error => error === s.stop);
  assert.deepEqual(s.trace, expected);
}

const refusals: Array<[string, string, (s: Scenario) => void, Options?]> = [
  ["id", mismatch, s => { s.row.id = "other"; }],
  ["tenant", mismatch, s => { s.row.tenantId = "other"; }],
  ["workspace", mismatch, s => { s.row.workspaceId = "other"; }],
  ["requester", mismatch, s => { s.job.userId = "other"; }],
  ["absent requester", mismatch, s => { s.row.userId = null; }],
  ["agent", mismatch, s => { s.job.agent = "unrelated-agent"; }],
  ["prompt", mismatch, s => { s.job.prompt += "!"; }],
  ["awaiting", "RUN_NOT_ELIGIBLE", s => { s.row.status = "awaiting_approval"; }],
  ["unknown state", "RUN_NOT_ELIGIBLE", s => { s.row.status = "other"; }],
  ["finished", "RUN_NOT_ELIGIBLE", s => { s.row.finishedAt = new Date(); }],
  ["pending approval", "RUN_AWAITING_APPROVAL", s => { s.row.approvalStatus = "pending"; }],
  ["rejected", "RUN_APPROVAL_REJECTED", s => { s.row.approvalStatus = "rejected"; }],
  ["unknown approval", inconsistent, s => { s.row.approvalStatus = "other"; }],
  ["partial approval", inconsistent, s => { s.row.approvedBy = "other"; }],
  ["absent record", "RUN_APPROVAL_RECORD_MISSING", s => { s.row.approvalStatus = "approved"; }],
  ["queue cannot approve", "RUN_APPROVAL_REQUIRED", s => { s.job.metadata.executionAuthority = s.authority; }, { criticality: "critical" }],
  ["client confirmation", "RUN_APPROVAL_REQUIRED", s => { s.metadata.requiresConfirmation = true; }],
  ["high risk", "RUN_APPROVAL_REQUIRED", () => {}, { metadata: { riskTier: "high" } }],
  ["missing action", mismatch, s => { delete s.job.metadata.action; }],
  ["different action", "Queue action does not match the persisted Run action.", s => { s.job.metadata.action = "other"; }],
  ["conflicting alias", "RUN_ACTION_CONFLICT", s => { s.job.metadata.actionName = "other"; }],
  ["unregistered", "RUN_ACTION_REGISTRY_UNRESOLVED", s => { delete s.catalog[action]; }],
  ["ambiguous", "RUN_ACTION_REGISTRY_UNRESOLVED", s => { s.catalog[action.toUpperCase()] = { criticality: "low" }; }],
  ["unknown criticality", "RUN_ACTION_REGISTRY_UNRESOLVED", () => {}, { criticality: "other" }],
  ["version", mismatch, s => { s.job.metadata.actionVersion = "2"; }],
  ["input", mismatch, s => { s.job.metadata.actionInput = { amount: 8 }; }],
  ["risk", mismatch, s => { s.job.metadata.riskTier = "high"; }],
  ["purpose", mismatch, s => { s.job.metadata.purpose = "other"; }],
  ["ceiling", mismatch, s => { s.job.metadata.maxCostCents = 71; }],
  ["expired", "RUN_APPROVAL_EXPIRED", () => {}, { ...approved, offset: -RUN_APPROVED_START_TTL_MS - 60000 }],
  ["future", inconsistent, () => {}, { ...approved, offset: 3600000 }],
  ["wrong reviewer", inconsistent, s => { s.row.approvedBy = "other"; }, approved],
  ["different approval time", inconsistent, s => { s.authority.approval.approvedAt = "invalid"; }, approved],
  ["obsolete policy", inconsistent, s => { s.authority.policyVersion = "obsolete"; }, approved],
  ["revoked record", inconsistent, s => { Object.assign(s.authority, { rejection: { mode: "revoked" } }); }, approved],
  ["privilege downgrade", inconsistent, s => { s.authority.level = "user_confirmation"; }, approved],
  ["binding", "RUN_APPROVAL_BINDING_MISMATCH", s => { s.authority.bindingFingerprint = "different"; }, approved],
  ["approval binding", "RUN_APPROVAL_BINDING_MISMATCH", s => { s.authority.approval.bindingFingerprint = "different"; }, approved],
  ["both inputs changed after approval", "RUN_APPROVAL_BINDING_MISMATCH", s => {
    s.metadata.actionInput = s.job.metadata.actionInput = { amount: 10 };
  }, approved],
];
for (const [name, code, mutate, options] of refusals) {
  test("worker refuses before cancellation, profile and effects / " + name, async () => {
    const s = scenario(options);
    mutate(s);
    await denied(s, code);
  });
}

for (const status of ["running", "success", "error", "blocked"]) {
  test("duplicate delivery skips execution / " + status, async () => {
    const s = scenario();
    s.row.status = status;
    await s.invoke();
    assert.deepEqual(s.trace, ["read"]);
  });
}

const revisions: Array<[string, (row: Row) => void, string, boolean]> = [
  ["timestamp", row => { row.updatedAt = new Date(0); }, stale, false],
  ["revocation", row => { row.approvalStatus = "rejected"; }, stale, false],
  ["request with same revision", row => { row.request.metadata.purpose = "changed"; }, stale, false],
  ["already running", row => { row.status = "running"; }, "RUN_NOT_ELIGIBLE", true],
  ["requester changed", row => { row.userId = "other"; }, mismatch, true],
  ["reviewer changed", row => { row.approvedBy = "other"; }, inconsistent, true],
];
for (const [name, change, code, checked] of revisions) {
  test("second read blocks transition / " + name, async () => {
    const s = scenario(approved);
    const next = structuredClone(s.row);
    change(next);
    s.reads[1] = next;
    await denied(s, code, checked ? [...reread, "registry"] : reread);
  });
}

test("scoped run absent on first read", async () => {
  const s = scenario();
  s.reads[0] = null;
  await assert.rejects(s.invoke(), { name: "RunWorkerScopeError", stage: "preflight" });
  assert.deepEqual(s.trace, ["read"]);
});

test("scoped run disappears before transition", async () => {
  const s = scenario();
  s.reads[1] = null;
  await denied(s, stale, reread);
});

test("eligible low-risk run reaches exactly one attempted transition in this delivery", async () => {
  await intercepted(scenario(), transition);
});

test("privileged approval for critical action", async () => {
  await intercepted(scenario({ approved: true, criticality: "critical" }), transition);
});

test("user confirmation for low-risk request", async () => {
  await intercepted(scenario({ approved: true, metadata: { requiresConfirmation: true } }), transition);
});

test("canonical IMOB alias matches persisted action", async () => {
  const s = scenario();
  s.metadata.action = "property.create";
  s.metadata.domain = "imob";
  s.job.metadata.action = "realestate.register_property";
  s.catalog["property.create"] = { criticality: "low" };
  await intercepted(s, transition);
});

test("no action bypasses only the action policy", async () => {
  const s = scenario();
  delete s.metadata.action;
  delete s.job.metadata.action;
  await intercepted(s, [...first, "cancel?", "profile", "read", "registry", "running"]);
});

test("cancelled run uses stored metadata and ignores forged queue authority", async () => {
  const s = scenario({ cancel: true });
  s.metadata.fixtureMarker = "stored";
  s.job.metadata.fixtureMarker = "transport";
  s.job.metadata.executionAuthority = s.authority;
  await intercepted(s, [...first, "cancel?", "partial"]);
  const seen = s.cancellations[0] as Metadata;
  assert.equal(seen.fixtureMarker, "stored");
  assert.equal(seen.executionAuthority, undefined);
});

test("tenant policy denial stops at intercepted evidence writer", async () => {
  await intercepted(scenario({ deny: true }), [...policy, "evidence"]);
});

test("policy event failure precedes transition", async () => {
  await denied(scenario({ eventFailure: true }), "fixture: event unavailable", policy);
});

test("missing running transition result stops processing", async () => {
  const s = scenario({ nullTransition: true });
  await assert.rejects(s.invoke(), { name: "RunWorkerScopeError", stage: "running_transition" });
  assert.deepEqual(s.trace, transition);
});

test("registry now requires privileged authorization before running", async () => {
  const s = scenario({ secondCriticality: "critical" });
  await denied(s, "RUN_APPROVAL_REQUIRED", [...reread, "registry"]);
});

test("invalid persisted metadata cannot reach cancellation", async () => {
  const s = scenario({ cancel: true });
  Object.assign(s.row.request, { metadata: [] });
  await denied(s, "RUN_INVALID_EXECUTION_RECORD");
});

test("approved cancellation retains the transport signature and the stored approval", async () => {
  const s = scenario({ ...approved, cancel: true });
  s.job.metadata.intentSignature = "fixture-only";
  s.job.metadata.executionAuthority = { level: "none" };
  await intercepted(s, [...first, "cancel?", "partial"]);
  const seen = s.cancellations[0] as Metadata;
  assert.equal(seen.intentSignature, "fixture-only");
  assert.deepEqual(seen.executionAuthority, s.authority);
});

test("unapproved cancellation cannot override persisted intent signature", async () => {
  const s = scenario({ cancel: true });
  s.metadata.intentSignature = "stored-marker";
  s.job.metadata.intentSignature = "queue-marker";
  await intercepted(s, [...first, "cancel?", "partial"]);
  assert.equal((s.cancellations[0] as Metadata).intentSignature, "stored-marker");
});
