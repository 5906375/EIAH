import process from "node:process";

export function destroyResidualNetworkSockets(ports: number[]) {
  const handles = (process as any)._getActiveHandles?.() as unknown[] | undefined;
  if (!handles) return 0;

  let destroyed = 0;
  for (const handle of handles) {
    const remotePort = (handle as any)?.remotePort;
    const remoteAddress = (handle as any)?.remoteAddress;
    if (!ports.includes(remotePort) || remoteAddress !== "127.0.0.1") continue;

    if (typeof (handle as any)?.unref === "function") {
      (handle as any).unref();
    }
    if (typeof (handle as any)?.destroy === "function") {
      (handle as any).destroy();
      destroyed += 1;
    }
  }

  return destroyed;
}

export function hasOnlyStdIoHandles() {
  const resources = typeof (process as any).getActiveResourcesInfo === "function"
    ? (((process as any).getActiveResourcesInfo() as unknown[] | undefined) ?? [])
    : [];

  return resources.length > 0 && resources.every((resource) => resource === "PipeWrap");
}

export function finalizeHttpContractCleanup(ports: number[] = [5433, 6379]) {
  destroyResidualNetworkSockets(ports);
  if (hasOnlyStdIoHandles()) {
    setImmediate(() => process.exit(process.exitCode ?? 0));
  }
}

/** Fecha os recursos da API reutilizando os mesmos owners do shutdown da main, sem encerrar o processo. */
export async function closeHttpContractResources() {
  const closers: Array<() => Promise<unknown>> = [
    async () => (await import("../../services/runEvents")).closeRunEventsTransport(),
    async () => (await import("../../services/runEventStream")).closeRunEventStream(),
    async () => (await import("../../services/memory")).closeMemoryResources(),
    async () => (await import("../../services/imob/intake/imobContractDraftService")).closeDraftStoreResources(),
    async () => (await import("@eiah/core/queue/runQueue")).closeRunQueueConnections(),
    async () => (await import("@eiah/core/policy/TenantPolicyStore")).closeTenantPolicyStoreResources(),
    async () => (await import("@eiah/core/security/killSwitch")).closeCriticalKillSwitchRedis(),
    async () => (await import("@repo/db")).closePrismaResources(),
  ];
  const errors: unknown[] = [];
  for (const close of closers) {
    try { await close(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "Falha no cleanup do contrato HTTP");
}
