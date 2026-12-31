// Private processor identity. Import only at explicit composition time.
export {prismaGlobal} from "@repo/db";
export {captureRunDelivery} from "@eiah/core/queue/runQueue";
export {p1EffectId} from "./services/p1RunEffects.js";
export {dispatchGovernedRun,bindRunDeliveryPolicy,deliveryContract,runProcessorContract} from "./runProcessor.js";
