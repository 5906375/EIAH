import assert from "node:assert/strict";
import test from "node:test";
import { resolveWorkerTopology } from "../../../../packages/core/src/queue/workerTopology";
import { startApiConsumer, resolveApiBindHost } from "../services/apiConsumerBootstrap";

const environment = {
  NODE_ENV: "development", EIAH_ENVIRONMENT_ID: "eiah-runtime-validation", SERVICE_ROLE: "api",
  RUN_QUEUE_CONSUMER_MODE: "disabled", RUN_ATIVO_CONSUMER_MODE: "disabled",
  IMOB_POST_RUN_MUTATION_WORKER_ENABLED: "false", RUN_EVENTS_OUTBOX_PROCESSOR_ENABLED: "false",
};

test("Access bootstrap does not construct IMOB or outbox consumers when disabled", () => {
  const topology = resolveWorkerTopology(environment);
  const calls: string[] = [];
  const construct = (name: string) => () => { calls.push(name); throw new Error("unexpected consumer"); };
  assert.equal(startApiConsumer(topology, "imobPostRunMutations", construct("Worker")), undefined);
  assert.equal(startApiConsumer(topology, "runEventsOutbox", construct("XREADGROUP")), undefined);
  assert.deepEqual(calls, []);
  assert.equal(topology.consumes.runs, false);
  assert.equal(topology.consumes.runAtivoUniversal, false);
});

test("enabling only one consumer preserves its startup return and does not start the other", () => {
  const topology = resolveWorkerTopology({ ...environment, RUN_EVENTS_OUTBOX_PROCESSOR_ENABLED: "true" });
  const resource = { close: () => undefined };
  const calls: string[] = [];
  assert.equal(startApiConsumer(topology, "runEventsOutbox", () => { calls.push("outbox"); return resource; }), resource);
  startApiConsumer(topology, "imobPostRunMutations", () => { calls.push("imob"); });
  assert.deepEqual(calls, ["outbox"]);
});

test("startup failures of enabled consumers propagate", () => {
  const topology = resolveWorkerTopology({ ...environment, IMOB_POST_RUN_MUTATION_WORKER_ENABLED: "true" });
  assert.throws(() => startApiConsumer(topology, "imobPostRunMutations", () => { throw new Error("startup failed"); }), /startup failed/);
});

test("optional local binding accepts only loopback and preserves the default", () => {
  assert.equal(resolveApiBindHost(undefined), undefined);
  assert.equal(resolveApiBindHost("127.0.0.1"), "127.0.0.1");
  assert.equal(resolveApiBindHost("::1"), "::1");
  for (const value of ["", "0.0.0.0", "production.example", "127.0.0.1.evil"]) {
    assert.throws(() => resolveApiBindHost(value), /loopback/);
  }
});
