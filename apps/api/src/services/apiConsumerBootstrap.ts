import type { WorkerTopology } from "@eiah/core/queue/workerTopology";

/** Side-effect boundary: a disabled consumer never invokes its constructor/start callback. */
export function startApiConsumer<T>(
  topology: Pick<WorkerTopology, "apiConsumers">,
  consumer: keyof WorkerTopology["apiConsumers"],
  start: () => T,
): T | undefined {
  if (!topology.apiConsumers[consumer]) return undefined;
  return start();
}

/** Optional binding for isolated local validation; default binding is preserved. */
export function resolveApiBindHost(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value === "127.0.0.1" || value === "::1") return value;
  throw new Error("API_BIND_HOST must be a loopback address when configured");
}
