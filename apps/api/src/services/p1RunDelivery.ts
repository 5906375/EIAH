// Explicit composition only. No configuration from job data or environment.
import type { Prisma, PrismaClient, Run } from "@repo/db";
import type { RunDelivery, RunQueuePayload } from "@eiah/core/queue/runQueue";
import type { finalizeRunRecord } from "./runs";

type Tx = Prisma.TransactionClient;
export type DeliveryScope = Readonly<{ tenantId: string; workspaceId: string; runId: string }>;
export type FinishWrite = NonNullable<Parameters<typeof finalizeRunRecord>[1]>;
export type DeliveryControl = {
  isP1: boolean;
  check(tx: Tx, run: Run, start: boolean, holder: string): Promise<void>;
  finish?: FinishWrite;
  beforeEffect?: import("./p1RunEffects.js").P1EffectBoundary;
  owns: () => boolean;
};
export type DeliveryPolicy = (
  db: Pick<PrismaClient, "$transaction">, payload: RunQueuePayload, scope: DeliveryScope,
  delivery: RunDelivery, owns: () => boolean
) => Promise<DeliveryControl | "terminal">;

let configured: DeliveryPolicy | undefined;
// No caller in the default bootstrap. Binding is local to this processor instance.
export function bindRunDeliveryPolicy(policy: DeliveryPolicy) {
  if (configured || typeof policy !== "function") throw new Error("RUN_DELIVERY_POLICY_INVALID");
  configured = policy;
}
export async function inspectDelivery(
  db: Pick<PrismaClient, "$transaction">, payload: RunQueuePayload, scope: DeliveryScope,
  delivery?: RunDelivery, owns?: () => boolean
) {
  const tagged = Object.hasOwn(payload,"p1IntentJobId") || Object.hasOwn(payload,"p1AttemptRef") ||
    delivery?.id.startsWith("p1-run-");
  if (!configured) {
    if (tagged) throw new Error("RUN_P1_TRANSITION_REQUIRED");
    return undefined;
  }
  if (!delivery || !owns || !owns()) throw new Error("RUN_DELIVERY_CONTEXT_REQUIRED");
  const control = await configured(db,payload,scope,delivery,owns);
  if (control !== "terminal" && (!control || (control.isP1 && typeof control.finish !== "function") ||
      (tagged && !control.isP1))) throw new Error("RUN_DELIVERY_POLICY_INVALID");
  return control;
}
