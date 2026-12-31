import { test } from "node:test";
import assert from "node:assert/strict";
import { assertRunIdentity, resolveOwnedRunQueue, type RunQueuePayload } from "./runQueue";

const valid = { runId: "run-a", tenantId: "tenant-a", workspaceId: "ws-a", agent: "agent-a", prompt: "check" };
const input = (data: unknown) => data as RunQueuePayload;
test("identity accepts frozen input without rewriting it", () => {
  const payload = Object.freeze({ ...valid, metadata: { trace: "trace-a" } });
  assertRunIdentity(input(payload));
  assert.deepEqual(payload, { ...valid, metadata: { trace: "trace-a" } });
});
for (const field of Object.keys(valid)) {
  for (const [kind, value] of [["missing", undefined], ["blank", "   "], ["numeric", 42]] as const) {
    test(`identity rejects ${kind} ${field}`, () => {
      const payload: Record<string, unknown> = { ...valid };
      if (value === undefined) delete payload[field];
      else payload[field] = value;
      assert.throws(() => assertRunIdentity(input(payload)), { message: "RUN_QUEUE_PAYLOAD_INVALID" });
    });
  }
}
test("identity rejects a null job", () => {
  assert.throws(() => assertRunIdentity(input(null)), { message: "RUN_QUEUE_PAYLOAD_INVALID" });
});

// Only URL parsing. Never instantiate Redis, Worker or Queue.
const url = "redis://127.0.0.1:16379/4";
function isolated(fn: () => void) {
  const names = ["REDIS_URL", "RUN_QUEUE_REDIS_URL", "RUN_QUEUE_NAME", "BULLMQ_REDIS_URL", "QUEUE_REDIS_URL"];
  const previous = names.map(k => process.env[k]);
  try {
    for (const k of names) delete process.env[k];
    process.env.REDIS_URL = url;
    process.env.RUN_QUEUE_NAME = "runs-contract";
    fn();
  } finally {
    names.forEach((k,i) => {
      const value = previous[i];
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    });
  }
}
for (const override of [false, true]) {
  test(`owned queue resolves host, port, db and name, override=${override}`, () => isolated(() => {
    if (override) process.env.RUN_QUEUE_REDIS_URL = url;
    const target = resolveOwnedRunQueue(url);
    assert.equal(target.name, "runs-contract");
    const { host, port, db } = target.connection as { host?: string; port?: number; db?: number };
    assert.deepEqual({ host, port, db }, { host: "127.0.0.1", port: 16379, db: 4 });
  }));
}
for (const name of ["", "  ", " runs", "runs "]) {
  test(`invalid queue name ${JSON.stringify(name)}`, () => isolated(() => {
    process.env.RUN_QUEUE_NAME = name;
    assert.throws(() => resolveOwnedRunQueue(url), { message: "RUN_QUEUE_NAME_INVALID" });
  }));
}
const mismatch = { message: "RUN_QUEUE_OWNERSHIP_ENDPOINT_MISMATCH" };
test("missing ownership endpoint", () => isolated(() => {
  assert.throws(() => resolveOwnedRunQueue(""), mismatch);
}));
test("override selects another Redis database", () => isolated(() => {
  process.env.RUN_QUEUE_REDIS_URL = url.replace("/4", "/5");
  assert.throws(() => resolveOwnedRunQueue(url), mismatch);
}));
test("override agrees with owner but differs from REDIS_URL", () => isolated(() => {
  process.env.RUN_QUEUE_REDIS_URL = url;
  process.env.REDIS_URL = url.replace("/4", "/6");
  assert.throws(() => resolveOwnedRunQueue(url), mismatch);
}));
