import assert from "node:assert/strict";
import test from "node:test";
import { reserveRunExecution } from "../services/runExecutionLease";

type Reserve = typeof reserveRunExecution;
type Snapshot = Parameters<Reserve>[1];
const scope = { id: "run-a", tenantId: "tenant-a", workspaceId: "workspace-a" };
const key = [scope.tenantId, scope.workspaceId, scope.id];
const lost = "RUN_EXECUTION_LEASE_LOST";
const reconcile = "RUN_EXECUTION_RECONCILIATION_REQUIRED";
const occupied = "RUN_EXECUTION_LOCK_OCCUPIED";

// Simulated single-row transactions. These tests do not establish PostgreSQL isolation.
function fixture() {
  const initial = {
    ...scope, status: "pending", finishedAt: null, updatedAt: new Date(1000),
    approvalStatus: "not_required", approvedAt: null, approvedBy: null,
    userId: "user", agent: "EIAH", request: { prompt: "review" },
  } as unknown as Snapshot;
  type Lock = { holder: string; expires: number };
  const state = {
    now: 10000, row: structuredClone(initial), lock: null as Lock | null,
    p1: false, scopeFound: true, cas: 1, hideStarted: false, invalidClock: false,
    failRenew: false, renewals: 0, writes: 0, inspected: [] as number[],
  };
  async function execute(parts: TemplateStringsArray, ...values: unknown[]) {
    const sql = parts.join("?").replace(/\s+/g," ").trim();
    if (sql.startsWith("INSERT INTO run_execution_locks")) {
      assert.match(sql,/ON CONFLICT \(tenant_id,workspace_id,run_id\) DO NOTHING/);
      assert.deepEqual(values.slice(1,4),key);
      assert.equal(typeof values[4],"string");
      if (state.lock) return 0;
      state.lock = { holder: String(values[4]), expires: state.now + 90000 };
      return 1;
    }
    assert.match(sql,/holder_id = \?/);
    assert.match(sql,/expires_at > timezone\('UTC',clock_timestamp\(\)\)/);
    assert.deepEqual(values.slice(0,3),key);
    if (!state.lock || state.lock.holder !== values[3] || state.lock.expires <= state.now) return 0;
    if (sql.startsWith("UPDATE run_execution_locks")) {
      if (state.failRenew) throw new Error("renew unavailable");
      state.renewals++;
      state.lock.expires = state.now + 90000;
      return 1;
    }
    assert.match(sql,/DELETE FROM run_execution_locks/);
    assert.match(sql,/r.status <> 'running'/);
    if (state.row.status === "running") return 0;
    state.lock = null;
    return 1;
  }
  const tx = {
    $executeRaw: execute,
    async $queryRaw(parts: TemplateStringsArray, ...args: unknown[]) {
      const sql = parts.join("?").replace(/\s+/g," ");
      if (sql.includes("FROM runs r")) {
        assert.match(sql,/FOR UPDATE OF r FOR SHARE OF w/);
        assert.match(sql,/w.tenant_id = r.tenant_id/);
        assert.deepEqual(args,[scope.id,scope.tenantId,scope.workspaceId]);
        return state.scopeFound ? [{ id: scope.id }] : [];
      }
      if (sql.includes("FROM run_state_transitions")) {
        assert.deepEqual(args,[scope.id]);
        return state.p1 ? [{ present: 1 }] : [];
      }
      assert.match(sql,/clock_timestamp\(\) AS now/);
      return [{ now: new Date(state.invalidClock ? NaN : state.now) }];
    },
    run: {
      async findFirst(input: { where: unknown }) {
        assert.deepEqual(input.where,scope);
        return state.hideStarted && state.row.status === "running" ? null : structuredClone(state.row);
      },
      async updateMany(input: { where: unknown; data: unknown }) {
        assert.deepEqual(input.where,{ ...scope, status: "pending", finishedAt: null,
          updatedAt: initial.updatedAt, approvalStatus: initial.approvalStatus });
        assert.deepEqual(input.data,{ status: "running", startedAt: new Date(state.now),
          finishedAt: null, errorCode: null });
        state.writes++;
        if (state.cas === 1) Object.assign(state.row,input.data);
        return { count: state.cas };
      },
    },
  };
  let tail = Promise.resolve();
  const db = {
    $executeRaw: execute,
    async $transaction<T>(fn: (client: typeof tx) => Promise<T>, options: {isolationLevel:string}) {
      assert.equal(options.isolationLevel,"ReadCommitted");
      const prev = tail;
      let unlock!: () => void;
      tail = new Promise<void>(resolve => { unlock = resolve; });
      await prev;
      const prior = structuredClone({ lock: state.lock, row: state.row });
      try { return await fn(tx); }
      catch (error) { Object.assign(state,prior); throw error; }
      finally { unlock(); }
    },
  } as unknown as Parameters<Reserve>[0];
  const reserve = (inspect: Parameters<Reserve>[2] = (_row,clock) => {
    state.inspected.push(clock.getTime());
  }) => reserveRunExecution(db,structuredClone(initial),inspect);
  return { state, reserve };
}

test("two simultaneous reservations admit one holder under simulated row serialization", async () => {
  const {reserve,state} = fixture();
  const results = await Promise.allSettled([reserve(), reserve()]);
  assert.equal(results.filter(x => x.status === "fulfilled").length,1);
  for (const result of results) {
    if (result.status === "rejected") assert.equal(result.reason.message,occupied);
    else await result.value.close();
  }
  assert.equal(state.lock,null);
  assert.equal(state.writes,0);
});

test("expired holder is never silently replaced", async () => {
  const {reserve,state} = fixture();
  state.lock = { holder:"stale", expires:state.now-1 };
  await assert.rejects(reserve(),{message:occupied});
  assert.equal(state.lock.holder,"stale");
});

test("scope mismatch prevents acquisition", async () => {
  const {reserve,state} = fixture();
  state.scopeFound = false;
  await assert.rejects(reserve(),{message:"RUN_EXECUTION_SCOPE_CHANGED"});
  assert.equal(state.lock,null);
});

test("P1 history blocks reservation", async () => {
  const {reserve,state} = fixture();
  state.p1 = true;
  await assert.rejects(reserve(),{message:"RUN_P1_TRANSITION_REQUIRED"});
  assert.equal(state.lock,null);
});

test("invalid database clock rolls back acquisition", async () => {
  const {reserve,state} = fixture();
  state.invalidClock = true;
  await assert.rejects(reserve(),{message:"RUN_EXECUTION_CLOCK"});
  assert.equal(state.lock,null);
});

test("initial authority refusal rolls back reservation", async () => {
  const {reserve,state} = fixture();
  await assert.rejects(reserve(() => { throw new Error("denied"); }),{message:"denied"});
  assert.equal(state.lock,null);
});

test("start rechecks authority on database time and rejects a second start", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.now += 2000;
  assert.equal((await lease.start()).status,"running");
  assert.deepEqual(state.inspected,[10000,12000]);
  await assert.rejects(lease.start(),{message:"RUN_EXECUTION_ALREADY_STARTED"});
  assert.equal(state.writes,1);
  state.row.status = "success";
  await lease.close();
  assert.equal(state.lock,null);
  await assert.rejects(lease.checkpoint(),{message:lost});
});

test("P1 history appearing before start blocks transition", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.p1 = true;
  await assert.rejects(lease.start(),{message:"RUN_P1_TRANSITION_REQUIRED"});
  assert.equal(state.writes,0);
  await lease.close();
});

test("changed revision between reservation and start", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.row.updatedAt = new Date(9000);
  await assert.rejects(lease.start(),{message:"RUN_EXECUTION_REVISION_CHANGED"});
  assert.equal(state.writes,0);
  await lease.close();
});

test("approval revocation with unchanged timestamp", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.row.approvalStatus = "rejected";
  await assert.rejects(lease.start(),{message:"RUN_EXECUTION_REVISION_CHANGED"});
  assert.equal(state.writes,0);
  await lease.close();
});

test("material change with unchanged timestamp", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.row.request = { prompt:"different" };
  await assert.rejects(lease.start(),{message:"RUN_EXECUTION_REVISION_CHANGED"});
  assert.equal(state.writes,0);
  await lease.close();
});

test("authority refusal at start rolls back renewal", async () => {
  const {reserve,state} = fixture();
  let count = 0;
  const lease = await reserve(() => { if (++count === 2) throw new Error("expired"); });
  const prior = structuredClone(state.lock);
  state.now += 500;
  await assert.rejects(lease.start(),{message:"expired"});
  assert.deepEqual(state.lock,prior);
  assert.equal(state.writes,0);
  await lease.close();
});

test("zero-row conditional update fails closed", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.cas = 0;
  await assert.rejects(lease.start(),{message:"RUN_EXECUTION_CAS_FAILED"});
  assert.equal(state.row.status,"pending");
  await lease.close();
});

test("missing readback after start rolls back status", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.hideStarted = true;
  await assert.rejects(lease.start(),{message:"RUN_EXECUTION_START_FAILED"});
  assert.equal(state.row.status,"pending");
  await lease.close();
});

test("running run cannot be unlocked by close", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  await lease.start();
  await assert.rejects(lease.close(),{message:reconcile});
  assert.ok(state.lock);
});

test("checkpoint renews only the current holder", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  const prior = structuredClone(state.lock);
  state.now += 1000;
  await lease.checkpoint();
  assert.equal(state.lock?.holder,prior?.holder);
  assert.equal(state.lock?.expires,state.now+90000);
  await lease.close();
});

test("expiry exactly at start prevents execution and release", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.now += 90000;
  await assert.rejects(lease.start(),{message:lost});
  await assert.rejects(lease.close(),{message:reconcile});
  assert.equal(state.writes,0);
  assert.ok(state.lock);
});

test("foreign holder survives failed renewal and close", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.lock = {holder:"other",expires:state.now+90000};
  await assert.rejects(lease.checkpoint(),{message:lost});
  await assert.rejects(lease.close(),{message:lost});
  assert.equal(state.lock.holder,"other");
});

test("renewal exception permanently disables this lease", async () => {
  const {reserve,state} = fixture();
  const lease = await reserve();
  state.failRenew = true;
  await assert.rejects(lease.checkpoint(),{message:"renew unavailable"});
  state.failRenew = false;
  await assert.rejects(lease.start(),{message:lost});
  await assert.rejects(lease.close(),{message:lost});
  assert.equal(state.writes,0);
});

test("a closed reservation cannot delete its successor", async () => {
  const {reserve,state} = fixture();
  const first = await reserve();
  const holder = state.lock?.holder;
  await first.close();
  const next = await reserve();
  assert.notEqual(state.lock?.holder,holder);
  await assert.rejects(first.close(),{message:lost});
  assert.ok(state.lock);
  await next.close();
});

test("heartbeat at 25 seconds coalesces overlapping ticks and stops after close", async t => {
  const { reserve, state } = fixture();
  let tick!: () => void;
  let stopped = false;
  const timer = { unref() { return timer; } };
  t.mock.method(globalThis,"setInterval",(callback: () => void, delay: number) => {
    assert.equal(delay,25000);
    tick = callback;
    return timer;
  });
  t.mock.method(globalThis,"clearInterval",(handle: unknown) => {
    assert.equal(handle,timer);
    stopped = true;
  });
  const lease = await reserve();
  tick();
  tick();
  await lease.close();
  assert.equal(state.renewals,1);
  assert.equal(stopped,true);
  tick();
  assert.equal(state.renewals,1);
});
