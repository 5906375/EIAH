// Worker-only entry. Do not import the HTTP bootstrap here.
import { processRunPayload } from "./workers/runWorker";
import { assertRunIdentity } from "@eiah/core/queue/runQueue";
import type { RunQueuePayload } from "@eiah/core/queue/runQueue";

export const runProcessorContract = "eiah.runs.v1" as const;
export async function dispatchGovernedRun(payload: RunQueuePayload, delivery?: import("@eiah/core/queue/runQueue").RunDelivery, owns?: () => boolean): Promise<void> {
  assertRunIdentity(payload);
  if (delivery) await processRunPayload(payload, undefined, delivery, owns);
  else await processRunPayload(payload);
}

export const deliveryContract = "eiah.delivery.v1" as const;
export { bindRunDeliveryPolicy } from "./services/p1RunDelivery";
