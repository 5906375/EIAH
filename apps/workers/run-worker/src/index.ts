import { assertRunIdentity, resolveOwnedRunQueue } from "@eiah/core/queue/runQueue";
import {
  consume as consumeLegacyRunQueue,
  type RunQueuePayload
} from "@eiah/core/queue/runQueue";
import { requireRedisUrl } from "@eiah/core";
import { resolveWorkerTopology } from "@eiah/core/queue/workerTopology";
import { acquireWorkerOwnershipLease } from "@eiah/core/queue/workerOwnershipLease";
import { randomUUID } from "crypto";
import { Prisma, RunStatus, getPrismaForTenant } from "@repo/db";
import type {
  OrchestratorRunEvent,
  RunEventStore
} from "../../../../packages/core/src/orchestrator/runEventStore.js";

// IMPORTS DIRETOS DO SOURCE DO CORE (FUNCIONAM EM RUNTIME)
import { AgentOrchestrator } from "../../../../packages/core/src/orchestrator/agentOrchestrator.js";
import { DefaultPlanManager } from "../../../../packages/core/src/orchestrator/planManager.js";
import { CompositeRunEventStore } from "../../../../packages/core/src/orchestrator/runEventStore.js";
import { ConsoleTelemetryBridge } from "../../../../packages/core/src/orchestrator/telemetryBridge.js";
import { assertTenantAccess } from "../../../../packages/core/src/security/rbac.js";
import {
  rateLimit,
  createFixedWindowRateLimiter,
} from "../../../../packages/core/src/actions/guardrails.js";
import { tenantRateLimitKey } from "../../../../packages/core/src/security/internalRateLimit.js";

// IMPORT DIRETO (porque @eiah/core/logging não está exportado via package.json)
import { createLogger } from "../../../../packages/core/src/logging/logger.js";
import { createRunWorkerHealth } from "./health";

// ✅ Nova importação dedicada para publish/subscribe direto
import Redis from "ioredis";

const logger = createLogger({ component: "run-worker" });

let redisPub: Redis | null = null;

function getRedisPublisher() {
  if (!redisPub) {
    redisPub = new Redis(requireRedisUrl(process.env.REDIS_URL, "run-worker:redisPublisher"));
  }
  return redisPub;
}

const redisChannelFor = (event: { runId?: string; tenantId?: string; workspaceId?: string }) =>
  `run-events:${event.tenantId ?? "unknown"}:${event.workspaceId ?? "unknown"}:${event.runId ?? "unknown"}`;


class RedisRunEventStore implements RunEventStore {
  async record(event: OrchestratorRunEvent): Promise<void> {
    try {
      const eventWithTimestamp = {
        ...event,
        createdAt: new Date().toISOString()
      };

      await getRedisPublisher().publish(
        redisChannelFor(event),
        JSON.stringify(eventWithTimestamp)
      );
    } catch (err) {
      logger.error({ err, event }, "run-worker.redis_publish_failed");
    }
  }
}

class PrismaRunEventStore implements RunEventStore {
  constructor(private readonly db: ReturnType<typeof getPrismaForTenant>) { }

  async record(event: OrchestratorRunEvent): Promise<void> {
    try {
      const payload =
        event.payload === undefined
          ? Prisma.DbNull
          : event.payload === null
            ? Prisma.JsonNull
            : (event.payload as Prisma.InputJsonValue);

      await this.db.runEvent.create({
        data: {
          runId: event.runId,
          tenantId: event.tenantId,
          workspaceId: event.workspaceId,
          userId: event.userId ?? null,
          type: event.type,
          payload
        }
      });
    } catch (err) {
      logger.error({ err, event }, "run-worker.prisma_run_event_failed");
    }
  }
}

async function updateRunStatus(
  db: ReturnType<typeof getPrismaForTenant>,
  runId: string,
  status: RunStatus
) {
  try {
    await db.run.update({
      where: { id: runId },
      data: { status }
    });
  } catch (err) {
    logger.warn({ err, runId, status }, "run-worker.update_run_status_failed");
  }
}

const runRateLimiter = createFixedWindowRateLimiter({
  limit: 20,
  windowMs: 1_000
});

async function executeRun(input: {
  objective: string;
  runId: string;
  tenantId: string;
  workspaceId: string;
  metadata?: Record<string, unknown>;
}) {
  logger.info({ input }, "run-worker.executeRun");

  await rateLimit({
    limiter: runRateLimiter,
    keyResolver: (context) =>
      tenantRateLimitKey(context.tenantId, context.workspaceId, context.action)
  }).before({
    action: "run.execute",
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    runId: input.runId,
    logger: (event, payload) =>
      logger.info({ event, payload }, "run-worker.rateLimit")
  });

  const db = getPrismaForTenant(input.tenantId, input.workspaceId);

  const eventStore = new CompositeRunEventStore([
    new RedisRunEventStore(),
    new PrismaRunEventStore(db)
  ]);

  const orchestrator = new AgentOrchestrator({
    planManager: new DefaultPlanManager(),
    act: async (step, context) => {
      const actionName = step.action;
      const action = actionName ? context.actions[actionName] : null;
      if (!action) {
        throw new Error(`Action '${actionName ?? "undefined"}' não registrada.`);
      }
      return action.handler({
        action: action.name,
        input: step.params,
        runId: context.input.runId,
        stepId: step.id,
        tenantId: context.input.tenantId,
        workspaceId: context.input.workspaceId,
        metadata: context.input.metadata,
        logger: (event, payload) => logger.info({ event, payload })
      });
    },
    logger: (event, data) => logger.info({ event, data }),
    eventStore,
    telemetry: new ConsoleTelemetryBridge()
  });

  await updateRunStatus(db, input.runId, "running");
  await eventStore.record({
    runId: input.runId,
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    type: "run.started",
    payload: { objective: input.objective }
  });

  try {
    const result = await orchestrator.run({
      objective: input.objective,
      runId: input.runId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      metadata: input.metadata,
      actions: {}
    });

    await updateRunStatus(db, input.runId, "success");
    await eventStore.record({
      runId: input.runId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      type: "run.completed",
      payload: { result }
    });

    return result;
  } catch (err) {
    await updateRunStatus(db, input.runId, "error");
    await eventStore.record({
      runId: input.runId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      type: "run.failed",
      payload: { message: (err as Error)?.message }
    });
    throw err;
  } finally {
    await db.$disconnect().catch(() => undefined);
  }
}

async function bootstrap() {
  const topology = resolveWorkerTopology(process.env);
  logger.info(
    {
      environmentId: topology.environmentId,
      serviceRole: topology.serviceRole,
      runQueueConsumerMode: topology.runQueueConsumerMode,
      runAtivoConsumerMode: topology.runAtivoConsumerMode,
      consumes: topology.consumes,
    },
    "worker.topology_resolved"
  );

  if (!topology.consumes.runs) {
    logger.info(
      { serviceRole: topology.serviceRole, mode: topology.runQueueConsumerMode },
      "run-worker.disabled"
    );
    return;
  }

  // Acquire ownership lease before starting the queue consumer
  // Validate the distribution before claiming Redis ownership. No legacy fallback.
  const endpoint = requireRedisUrl(process.env.REDIS_URL, "run-worker");
  resolveOwnedRunQueue(endpoint);
  const artifact = new URL("../../../api/dist/runProcessor.js", import.meta.url);
  const canonical = await import(artifact.href) as {
    runProcessorContract?: string; deliveryContract?: string;
    dispatchGovernedRun?: (data: RunQueuePayload, delivery: import("@eiah/core/queue/runQueue").RunDelivery, owns: () => boolean) => Promise<void>;
  };
  const dispatch = canonical.dispatchGovernedRun;
  if (canonical.runProcessorContract !== "eiah.runs.v1" || typeof dispatch !== "function" || canonical.deliveryContract !== "eiah.delivery.v1") {
    throw new Error("RUN_PROCESSOR_CONTRACT_REQUIRED");
  }
  let stopping = false;
  let ownershipLost = false;
  const leaseOwnerId = "run-worker-" + randomUUID();
  const leaseRedis = new Redis(requireRedisUrl(process.env.REDIS_URL, "run-worker:ownershipLease"));
  let workerInstance: Awaited<ReturnType<typeof consumeLegacyRunQueue>> | null = null;

  const lease = await acquireWorkerOwnershipLease({
    environmentId: topology.environmentId,
    queue: "runs",
    ownerId: leaseOwnerId,
    redis: leaseRedis,
    onLeaseLost: () => {
      ownershipLost = true;
      stopping = true;
      void stopConsumer().catch(() => { process.exitCode = 1; });
    },
  });

  if (!lease.acquired) {
    logger.warn(
      { ownerId: leaseOwnerId },
      "run-worker.ownership_not_acquired — another instance holds the lease; exiting"
    );
    void leaseRedis.quit().catch(() => undefined);
    return;
  }

  let opening: ReturnType<typeof consumeLegacyRunQueue> | undefined;
  let closing: Promise<void> | undefined;
  const stopConsumer = () => {
    stopping = true;
    return closing ??= (async () => {
      try {
        const active = workerInstance ?? (await opening?.catch(() => undefined));
        await active?.close();
        if (!ownershipLost) await lease.release();
      } finally {
        lease.stop();
        await leaseRedis.quit().catch(() => undefined);
      }
    })();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void stopConsumer().then(() => process.exit(0), () => process.exit(1));
    });
  }
  try {
    opening = consumeLegacyRunQueue(async (job: RunQueuePayload, delivery) => {
      if (stopping || ownershipLost) throw new Error("RUN_WORKER_OWNERSHIP_LOST");
      assertRunIdentity(job);
      const input = { ...job, objective: job.prompt };
      await rateLimit({
    limiter: runRateLimiter,
    keyResolver: (context) =>
      tenantRateLimitKey(context.tenantId, context.workspaceId, context.action)
  }).before({
    action: "run.execute",
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    runId: input.runId,
    logger: (event, payload) =>
      logger.info({ event, payload }, "run-worker.rateLimit")
  });
      if (stopping || ownershipLost) throw new Error("RUN_WORKER_OWNERSHIP_LOST");
      if (!delivery) throw new Error("RUN_DELIVERY_CONTEXT_REQUIRED");
      await dispatch(job, delivery, () => !stopping && !ownershipLost);
    });
    workerInstance = await opening;
    if (stopping || ownershipLost) { await stopConsumer(); return; }
  } catch (error) {
    await stopConsumer();
    throw error;
  }

  createRunWorkerHealth("run-queue");
  logger.info({ ownerId: leaseOwnerId }, "run-worker online: Consumindo somente runQueue com ownership lease");
}

bootstrap().catch((error) => {
  logger.error({ err: error }, "run-worker.bootstrap_failed");
  process.exit(1);
});
