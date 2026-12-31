import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runProcessorContract, dispatchGovernedRun } from "../runProcessor";
import { startRunQueueWorker, startRunQueueBullMqWorker } from "../workers/runWorker";

test("bridge contract version", () => {
  assert.equal(runProcessorContract, "eiah.runs.v1");
});
test("BullMQ startup denied without ownership", () => {
  assert.throws(() => startRunQueueBullMqWorker(() => false), { message: "RUN_WORKER_OWNERSHIP_REQUIRED" });
});
test("alternate startup denied without ownership", async () => {
  await assert.rejects(startRunQueueWorker(() => false), { message: "RUN_WORKER_OWNERSHIP_REQUIRED" });
});
test("bridge rejects missing scope before execution", async () => {
  const partial = { runId: "r", tenantId: "t", agent: "a", prompt: "p" };
  await assert.rejects(dispatchGovernedRun(partial as unknown as Parameters<typeof dispatchGovernedRun>[0]),
    { message: "RUN_QUEUE_PAYLOAD_INVALID" });
});

// Source contracts only. These do not establish runtime parity or Redis fencing.
const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const standalone = () => source("../../../workers/run-worker/src/index.ts");
const api = () => source("../index.ts");
function ordered(text: string, ...tokens: string[]) {
  let cursor = 0;
  for (const token of tokens) {
    const pos = text.indexOf(token, cursor);
    assert.ok(pos >= 0, "Missing or out of order: " + token);
    cursor = pos + token.length;
  }
}
test("source: bridge delegates to canonical processor", () => {
  ordered(source("../runProcessor.ts"), "assertRunIdentity(payload)", "await processRunPayload(payload, undefined, delivery, owns)", "else await processRunPayload(payload)");
});
test("source: distribution entry and standalone artifact", () => {
  assert.ok(source("../../tsup.config.ts").includes("src/runProcessor.ts"));
  assert.ok(standalone().includes("../../../api/dist/runProcessor.js"));
});
test("source: standalone checks contract before acquisition", () => {
  ordered(standalone(), "await import(artifact.href)", 'canonical.runProcessorContract !== "eiah.runs.v1"',
    "RUN_PROCESSOR_CONTRACT_REQUIRED", "acquireWorkerOwnershipLease(", "opening = consumeLegacyRunQueue(");
});
test("source: no direct legacy execution fallback", () => {
  assert.doesNotMatch(standalone(), /\bawait\s+executeRun\s*\(/);
});
test("source: standalone rechecks ownership after rate limiting", () => {
  ordered(standalone(), "opening = consumeLegacyRunQueue(", "if (stopping || ownershipLost)",
    "assertRunIdentity(job)", "await rateLimit(", "if (stopping || ownershipLost)", "if (!delivery)", "await dispatch(job, delivery, () => !stopping && !ownershipLost)");
});
test("source: standalone drains before conditional release", () => {
  ordered(standalone(), "const stopConsumer =", "stopping = true", "return closing ??=",
    "await active?.close()", "if (!ownershipLost) await lease.release()", "lease.stop()", "leaseRedis.quit()");
});
test("source: API shutdown drains before releasing ownership", () => {
  ordered(api(), "runWorkerInstance = startRunQueueBullMqWorker(", "shutdownCoordinator.register(",
    "acceptRunJobs = false", "await runWorkerInstance?.close()", "await lease.release()", "lease.stop()");
});
test("source: both API consumers guard each delivery", () => {
  const worker = source("../workers/runWorker.ts");
  ordered(worker, "function startRunQueueWorker(", "return consume(async (payload, delivery)", "if (!ownsRuns())",
    "assertRunIdentity(payload)", "await processRunPayload(payload, undefined, delivery, ownsRuns)", "function startRunQueueBullMqWorker(",
    "new Worker(", "if (!ownsRuns())", "assertRunIdentity(payload)", "await processRunPayload(payload, undefined, captureRunDelivery(job, lockToken), ownsRuns)");
});
