import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PrismaClient } from "@repo/db";
import type { getRun } from "./runs";

type Snapshot = NonNullable<Awaited<ReturnType<typeof getRun>>>;
type Database = Pick<PrismaClient, "$transaction" | "$executeRaw">;
type Inspect = (row: Snapshot, now: Date) => void;

export interface RunExecutionLease {
  start(): Promise<Snapshot>;
  checkpoint(): Promise<void>;
  close(): Promise<void>;
}

// An expired holder requires reconciliation. Never steal a lease or replay effects here.
export async function reserveRunExecution(db: Database, initial: Snapshot, inspect: Inspect, control?: import("./p1RunDelivery").DeliveryControl): Promise<RunExecutionLease> {
  const { id, tenantId, workspaceId } = initial;
  const holder = randomUUID();
  const scope = { id, tenantId, workspaceId };
  let lost = false;
  let closed = false;
  let started = false;
  const ensure = () => {
    if (lost || closed || (control && !control.owns())) throw new Error("RUN_EXECUTION_LEASE_LOST");
  };

  async function transition(start: boolean): Promise<Snapshot> {
    ensure();
    return db.$transaction(async tx => {
      // Same row locking order as the P1 store. Do not mutate P1 history here.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM runs r JOIN workspaces w
          ON w.id = r.workspace_id AND w.tenant_id = r.tenant_id
        WHERE r.id = ${id} AND r.tenant_id = ${tenantId} AND r.workspace_id = ${workspaceId}
        FOR UPDATE OF r FOR SHARE OF w`;
      if (locked.length !== 1) throw new Error("RUN_EXECUTION_SCOPE_CHANGED");
      const history = await tx.$queryRaw<{ present: number }[]>`
        SELECT 1 AS present FROM run_state_transitions WHERE run_id = ${id} LIMIT 1`;
      if (control?.isP1 && !history.length) throw new Error("RUN_P1_ORIGIN_REQUIRED");
      if (history.length && !control?.isP1) throw new Error("RUN_P1_TRANSITION_REQUIRED");
      const row = await tx.run.findFirst({ where: scope });
      if (!row || row.status !== "pending" || row.finishedAt !== null ||
          row.updatedAt.getTime() !== initial.updatedAt.getTime() ||
          row.approvalStatus !== initial.approvalStatus || row.approvedBy !== initial.approvedBy ||
          row.approvedAt?.getTime() !== initial.approvedAt?.getTime() ||
          row.agent !== initial.agent || row.userId !== initial.userId ||
          !isDeepStrictEqual(row.request, initial.request)) throw new Error("RUN_EXECUTION_REVISION_CHANGED");
      const count = start
        ? await tx.$executeRaw`
            UPDATE run_execution_locks SET expires_at = timezone('UTC',clock_timestamp()) + interval '90 seconds'
            WHERE tenant_id = ${tenantId} AND workspace_id = ${workspaceId} AND run_id = ${id}
              AND holder_id = ${holder} AND expires_at > timezone('UTC',clock_timestamp())`
        : await tx.$executeRaw`
            INSERT INTO run_execution_locks (id,tenant_id,workspace_id,run_id,holder_id,expires_at)
            VALUES (${randomUUID()},${tenantId},${workspaceId},${id},${holder},
                    timezone('UTC',clock_timestamp()) + interval '90 seconds')
            ON CONFLICT (tenant_id,workspace_id,run_id) DO NOTHING`;
      if (count !== 1) throw new Error(start ? "RUN_EXECUTION_LEASE_LOST" : "RUN_EXECUTION_LOCK_OCCUPIED");
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      if (!clock || !Number.isFinite(clock.now.getTime())) throw new Error("RUN_EXECUTION_CLOCK");
      ensure();
      inspect(row, clock.now);
      if (control) {
        await control.check(tx,row,start,holder);
        ensure();
      }
      if (!start) return row;
      if (!control?.isP1) {
      const changed = await tx.run.updateMany({
        where: { ...scope, status: "pending", finishedAt: null,
          updatedAt: initial.updatedAt, approvalStatus: initial.approvalStatus },
        data: { status: "running", startedAt: clock.now, errorCode: null, finishedAt: null },
      });
      if (changed.count !== 1) throw new Error("RUN_EXECUTION_CAS_FAILED");
      }
      const current = await tx.run.findFirst({ where: scope });
      if (!current || current.status !== "running") throw new Error("RUN_EXECUTION_START_FAILED");
      ensure();
      return current;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  await transition(false);
  async function checkpoint() {
    ensure();
    try {
      const renewed = await db.$executeRaw`
        UPDATE run_execution_locks SET expires_at = timezone('UTC',clock_timestamp()) + interval '90 seconds'
        WHERE tenant_id = ${tenantId} AND workspace_id = ${workspaceId} AND run_id = ${id}
          AND holder_id = ${holder} AND expires_at > timezone('UTC',clock_timestamp())`;
      if (renewed !== 1) throw new Error("RUN_EXECUTION_LEASE_LOST");
      ensure();
    } catch (error) {
      lost = true;
      throw error;
    }
  }
  let beat: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (!beat && !closed && !lost) {
      beat = checkpoint().catch(() => { lost = true; }).finally(() => { beat = undefined; });
    }
  }, 25000);
  timer.unref();
  return {
    checkpoint,
    async start() {
      if (started) throw new Error("RUN_EXECUTION_ALREADY_STARTED");
      started = true;
      return transition(true);
    },
    async close() {
      clearInterval(timer);
      await beat;
      ensure();
      closed = true;
      // Leave unfinished running executions for explicit reconciliation.
      const removed = await db.$executeRaw`
        DELETE FROM run_execution_locks l USING runs r
        WHERE l.tenant_id = ${tenantId} AND l.workspace_id = ${workspaceId} AND l.run_id = ${id}
          AND l.holder_id = ${holder} AND l.expires_at > timezone('UTC',clock_timestamp())
          AND r.id = l.run_id AND r.tenant_id = l.tenant_id AND r.workspace_id = l.workspace_id
          AND r.status <> 'running'`;
      if (removed !== 1) throw new Error("RUN_EXECUTION_RECONCILIATION_REQUIRED");
    },
  };
}
