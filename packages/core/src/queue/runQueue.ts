import type {
  JobsOptions,
  Queue,
  QueueEvents,
  Worker,
  ConnectionOptions,
  QueueOptions,
  WorkerOptions,
  QueueEventsOptions,
  Job,
} from "bullmq";
import { createLogger, bindLogger } from "../logging";
import {
  QueueName,
  RunJobName,
  type RunJobPayload,
} from "@eiah/contracts";
import { requireRedisUrl } from "../config/redis";

type BullModule = typeof import("bullmq");

const DEFAULT_QUEUE_NAME = QueueName.RUNS;
const DEFAULT_JOB_NAME = RunJobName;
const DLQ_SUFFIX = "-dlq";
const DEFAULT_CONCURRENCY = Number(process.env.RUN_QUEUE_CONCURRENCY ?? "1");
const queueLogger = createLogger({ component: "run-queue" });

export type RunQueuePayload = RunJobPayload;

export function assertRunIdentity(payload: RunQueuePayload): asserts payload is RunQueuePayload & {
  runId: string; tenantId: string; workspaceId: string; agent: string; prompt: string;
} {
  if (!payload || [payload.runId, payload.tenantId, payload.workspaceId, payload.agent, payload.prompt]
      .some(value => typeof value !== "string" || !value.trim())) {
    throw new Error("RUN_QUEUE_PAYLOAD_INVALID");
  }
}

export type RunQueuePublishOptions = JobsOptions;

export type RunQueueConsumer = (payload: RunQueuePayload, delivery: RunDelivery) => Promise<void> | void;

let bullmqModulePromise: Promise<BullModule> | null = null;
let queuePromise: Promise<Queue> | null = null;
let dlqQueuePromise: Promise<Queue> | null = null;

async function loadBullMQ(): Promise<BullModule> {
  if (!bullmqModulePromise) {
    bullmqModulePromise = import("bullmq").catch((error) => {
      throw new Error(
        `BullMQ failed to load. Install it with "pnpm add bullmq" and ensure dependencies are available. Original error: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    });
  }

  return bullmqModulePromise;
}

function resolveQueueName() {
  const name = process.env.RUN_QUEUE_NAME ?? DEFAULT_QUEUE_NAME;
  if (!name.trim() || name.trim() !== name) throw new Error("RUN_QUEUE_NAME_INVALID");
  return name;
}

function resolveJobName() {
  return process.env.RUN_QUEUE_JOB_NAME ?? DEFAULT_JOB_NAME;
}

function resolveDlqQueueName() {
  return `${resolveQueueName()}${DLQ_SUFFIX}`;
}

function resolveDlqJobName() {
  return `${resolveJobName()}${DLQ_SUFFIX}`;
}

// A consumer must use the same endpoint as its ownership lease.
export function resolveOwnedRunQueue(ownershipUrl: string) {
  const override = process.env.RUN_QUEUE_REDIS_URL;
  if (!ownershipUrl || (override !== undefined && override !== ownershipUrl)) {
    throw new Error("RUN_QUEUE_OWNERSHIP_ENDPOINT_MISMATCH");
  }
  const connection = resolveConnection();
  if (!connection) throw new Error("RUN_QUEUE_CONNECTION_REQUIRED");
  return { name: resolveQueueName(), connection };
}

function resolveConnection(): ConnectionOptions | undefined {
  if (process.env.RUN_QUEUE_REDIS_URL !== undefined && process.env.REDIS_URL !== undefined &&
      process.env.RUN_QUEUE_REDIS_URL !== process.env.REDIS_URL) {
    throw new Error("RUN_QUEUE_OWNERSHIP_ENDPOINT_MISMATCH");
  }
  const url = requireRedisUrl(
    process.env.RUN_QUEUE_REDIS_URL ??
      process.env.REDIS_URL ??
      process.env.BULLMQ_REDIS_URL ??
      process.env.QUEUE_REDIS_URL,
    "runQueue:resolveConnection"
  );

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    queueLogger.warn({ reason: "RUN_QUEUE_REDIS_URL_INVALID" }, "run-queue.invalid_redis_url");
    throw new Error(`runQueue:resolveConnection: invalid Redis URL "${url}"`);
  }

  const isTls = parsed.protocol === "rediss:";

  const connectionOptions: ConnectionOptions = {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
  };

  if (parsed.password) {
    connectionOptions.password = parsed.password;
  }

  if (parsed.username) {
    connectionOptions.username = parsed.username;
  }

  if (parsed.pathname && parsed.pathname !== "/") {
    const dbParsed = Number(parsed.pathname.replace("/", ""));
    if (!Number.isNaN(dbParsed)) {
      connectionOptions.db = dbParsed;
    }
  }

  if (isTls) {
    connectionOptions.tls = {};
  }

  return connectionOptions;
}

async function getQueue() {
  if (!queuePromise) {
    queuePromise = (async () => {
      const { Queue } = await loadBullMQ();
      const connection = resolveConnection();
      const options: QueueOptions | undefined = connection ? { connection } : undefined;
      return new Queue(resolveQueueName(), options);
    })();
  }

  return queuePromise;
}

async function getDlqQueue() {
  if (!dlqQueuePromise) {
    dlqQueuePromise = (async () => {
      const { Queue } = await loadBullMQ();
      const connection = resolveConnection();
      const options: QueueOptions | undefined = connection ? { connection } : undefined;
      return new Queue(resolveDlqQueueName(), options);
    })();
  }

  return dlqQueuePromise;
}

export async function publishRun(
  payload: RunQueuePayload,
  options: RunQueuePublishOptions = {}
) {
  const queue = (await getQueue()) as Queue<RunQueuePayload>;
  await queue.add(
    resolveJobName(),
    payload,
    {
      removeOnComplete: true,
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 250,
      },
      ...options,
    }
  );
}

export async function consume(handler: RunQueueConsumer, options: { concurrency?: number } = {}) {
  const { Worker } = await loadBullMQ();
  const connection = resolveConnection();
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;

  const worker = new Worker<RunQueuePayload>(
    resolveQueueName(),
    async (job, lockToken) => {
      await handler(job.data, captureRunDelivery(job, lockToken));
    },
    connection
      ? ({ connection, concurrency } satisfies WorkerOptions)
      : ({ concurrency } as WorkerOptions)
  );

  worker.on("error", (error: Error) => {
    queueLogger.error(
      {
        err: error,
      },
      "run-queue.worker_error"
    );
  });

  worker.on("failed", async (job: Job<RunQueuePayload> | undefined, err: Error) => {
    if (!job) {
      queueLogger.error(
        {
          err,
        },
        "run-queue.job_failed_missing"
      );
      return;
    }
    bindLogger(queueLogger, {
      jobId: job.id,
      runId: job.data?.runId,
      tenantId: job.data?.tenantId,
      workspaceId: job.data?.workspaceId,
    }).error(
      {
        err,
      },
      "run-queue.job_failed"
    );

    if (isFinalAttempt(job)) {
      await moveJobToDlq(job, err);
    }
  });

  return worker;
}

export async function createRunQueueEvents() {
  const { QueueEvents } = await loadBullMQ();
  const connection = resolveConnection();
  const eventOptions: QueueEventsOptions | undefined = connection ? { connection } : undefined;
  const events = new QueueEvents(resolveQueueName(), eventOptions);

  events.on("failed", ({ jobId, failedReason }: { jobId?: string; failedReason?: string }) => {
    bindLogger(queueLogger, { jobId }).error(
      {
        reason: failedReason ?? "unknown",
      },
      "run-queue.job_failed_event"
    );
  });

  return events;
}

export function resetRunQueueCache() {
  bullmqModulePromise = null;
  queuePromise = null;
  dlqQueuePromise = null;
}

export async function closeRunQueueConnections() {
  const [queue, dlq] = await Promise.all([
    queuePromise ? queuePromise.catch(() => null) : Promise.resolve(null),
    dlqQueuePromise ? dlqQueuePromise.catch(() => null) : Promise.resolve(null),
  ]);

  await Promise.allSettled([queue?.close(), dlq?.close()]);
  resetRunQueueCache();
}

function isFinalAttempt(job: Job) {
  const maxAttempts = job.opts?.attempts ?? 1;
  return job.attemptsMade >= maxAttempts;
}

async function moveJobToDlq(job: Job<RunQueuePayload>, err: Error) {
  try {
    const dlq = (await getDlqQueue()) as Queue<RunQueuePayload & Record<string, unknown>>;
    await dlq.add(
      resolveDlqJobName(),
      {
        ...job.data,
        failedReason: err.message,
        failedAt: new Date().toISOString(),
        attemptsMade: job.attemptsMade,
      },
      {
        removeOnComplete: true,
      }
    );
  } catch (dlqError) {
    queueLogger.error(
      {
        err: dlqError,
        jobId: job.id,
      },
      "run-queue.dlq_enqueue_failed"
    );
  }
}

function jobCountsToObject(counts: Record<string, number | undefined>) {
  return {
    waiting: counts.waiting ?? 0,
    active: counts.active ?? 0,
    completed: counts.completed ?? 0,
    failed: counts.failed ?? 0,
    delayed: counts.delayed ?? 0,
    paused: counts.paused ?? 0,
    waitingChildren: counts["waiting-children"] ?? 0,
  };
}

export async function drainRunQueue(options: { includeDelayed?: boolean } = {}) {
  const queue = (await getQueue()) as Queue<RunQueuePayload>;
  await queue.drain(options.includeDelayed ?? true);
  await queue.clean(0, 1000, "failed");
  await queue.clean(0, 1000, "completed");
}

export async function drainRunDlq(options: { includeDelayed?: boolean } = {}) {
  const queue = (await getDlqQueue()) as Queue<RunQueuePayload>;
  await queue.drain(options.includeDelayed ?? true);
  await queue.clean(0, 1000, "failed");
  await queue.clean(0, 1000, "completed");
}

export async function getRunQueueCounts() {
  const queue = (await getQueue()) as Queue<RunQueuePayload>;
  const counts = await queue.getJobCounts(
    "waiting",
    "waiting-children",
    "active",
    "completed",
    "failed",
    "delayed",
    "paused"
  );
  return jobCountsToObject(counts);
}

export async function getRunDlqCounts() {
  const queue = (await getDlqQueue()) as Queue<RunQueuePayload>;
  const counts = await queue.getJobCounts(
    "waiting",
    "waiting-children",
    "active",
    "completed",
    "failed",
    "delayed",
    "paused"
  );
  return jobCountsToObject(counts);
}

export async function probeRunQueue() {
  const [primary, dlq] = await Promise.all([getRunQueueCounts(), getRunDlqCounts()]);

  return {
    name: resolveQueueName(),
    queue: primary,
    dlq,
    dlqCount: dlq.failed ?? 0,
    timestamp: Date.now(),
  };
}

/**
 * Redrive da DLQ → reenvia jobs para a fila principal.
 *
 * Sprint 1 requirement: redrive básico.
 */
export async function redriveRunQueue() {
  const dlq = (await getDlqQueue()) as Queue<RunQueuePayload>;
  const queue = (await getQueue()) as Queue<RunQueuePayload>;

  const failedJobs = await dlq.getJobs(["failed", "waiting", "active", "delayed"]);

  if (!failedJobs.length) {
    queueLogger.info(
      { queue: resolveQueueName(), dlq: resolveDlqQueueName() },
      "run-queue.redrive.empty"
    );
    return { redriven: 0 };
  }

  let count = 0;

  for (const job of failedJobs) {
    // P1 evidence must not be discarded by the generic DLQ redrive.
    if (job.id?.startsWith("p1-run-") || Object.prototype.hasOwnProperty.call(job.data ?? {}, "p1AttemptRef") || Object.prototype.hasOwnProperty.call(job.data ?? {}, "p1IntentJobId")) continue;
    try {
      // Reenfileirar
      await queue.add(resolveJobName(), job.data, {
        attempts: 3,
        backoff: { type: "exponential", delay: 250 },
        removeOnComplete: true,
      });

      // Remover do DLQ
      await job.remove();

      count++;
    } catch (err) {
      queueLogger.error(
        {
          err,
          jobId: job.id,
          queue: resolveQueueName(),
          dlqQueue: resolveDlqQueueName(),
        },
        "run-queue.redrive.failed_job"
      );
    }
  }

  queueLogger.info(
    {
      queue: resolveQueueName(),
      dlqQueue: resolveDlqQueueName(),
      count,
    },
    "run-queue.redrive.completed"
  );

  return { redriven: count };
}

// Passive P1 port. Only a fresh read of the stored job is evidence of acceptance.
export async function openP1RunTransport() {
  const queue = (await getQueue()) as Queue<RunQueuePayload>;
  const name = resolveJobName();
  const check = (id: string) => {
    if (!/^p1-run-[a-f0-9]{64}$/.test(id)) throw new Error("invalid_p1_job_id");
  };
  return {
    queueName: queue.name, jobName: name,
    async send(id: string, payload: RunQueuePayload, attemptRef: string) {
      check(id);
      assertRunIdentity(payload);
      await queue.add(name, { ...payload, p1IntentJobId: id, p1AttemptRef: attemptRef } as RunQueuePayload,
        { jobId: id, attempts: 1, removeOnComplete: false, removeOnFail: false });
    },
    async observe(id: string) {
      check(id);
      const job = await queue.getJob(id);
      if (!job) return null;
      if (job.id !== id || job.name !== name || job.opts.attempts !== 1 ||
          job.opts.removeOnComplete !== false || job.opts.removeOnFail !== false)
        throw new Error("p1_job_contract_mismatch");
      return { id, data: job.data, state: await job.getState() };
    },
  };
}

// Created at the BullMQ boundary, never reconstructed from payload fields.
export type RunDelivery = Readonly<{
  id: string; queueName: string; jobName: string; attempts: number | undefined;
  retained: boolean; defer: () => Promise<never>;
}>;
export function captureRunDelivery(job: Job<RunQueuePayload>, lockToken?: string): RunDelivery {
  return Object.freeze({
    id: job.id ?? "", queueName: job.queueName, jobName: job.name,
    attempts: job.opts.attempts,
    retained: job.opts.removeOnComplete === false && job.opts.removeOnFail === false,
    async defer(): Promise<never> {
      // Bound the early-delivery window by the original job timestamp.
      const now = Date.now();
      if (!lockToken || !Number.isFinite(job.timestamp) || job.timestamp > now ||
          now - job.timestamp >= 30000) throw new Error("RUN_P1_RECONCILIATION_REQUIRED");
      const { DelayedError } = await import("bullmq");
      await job.moveToDelayed(now + 1000, lockToken);
      throw new DelayedError();
    },
  });
}
