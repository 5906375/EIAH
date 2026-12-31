// No singleton, automatic route, enqueue, process startup or legacy fallback.
import {composeP1Pilot} from "./p1RunComposition.js";
import {trustedP1Ports,type P1ServerSources} from "./p1RunTrustedPorts.js";

type Args=Parameters<typeof composeP1Pilot>;
type Root=ReturnType<typeof composeP1Pilot>;
type Processor=Parameters<Root["bindBeforeConsume"]>[0];
type Actor=Readonly<Pick<Args[1],"tenantId"|"workspaceId"|"userId">>;
type Subject=Parameters<Root["settle"]>[0];

// This factory belongs to a private server bootstrap. Actor comes from the
// authenticated session. Only the scoped admission function belongs at ingress.
export function preparePrivateP1(db:Args[0],config:Args[1],sources:P1ServerSources){
  const {tenantId,workspaceId,userId,agent,writerRole}=config;
  const p=Object.freeze({tenantId,workspaceId,userId,agent,writerRole});
  const ports=trustedP1Ports(p,sources);
  const root=composeP1Pilot(db,p,ports);
  let draining=false, binding=false, bound=false;
  function active(){
    if(draining)throw new Error("P1_PILOT_DRAINING");
  }
  function scope(s:Subject){
    if(!s||s.tenantId!==tenantId||s.workspaceId!==workspaceId)
      throw new Error("P1_PILOT_SCOPE");
    return Object.freeze({tenantId,workspaceId,runId:s.runId});
  }
  async function admit(actor:Actor,input:Parameters<Root["admit"]>[0]){
    active();
    if(!actor||actor.userId!==userId||actor.tenantId!==tenantId||actor.workspaceId!==workspaceId)
      throw new Error("P1_PILOT_ACTOR");
    return root.admit({operationRef:input.operationRef,prompt:input.prompt});
  }
  async function publish(target:Parameters<Root["publish"]>[0]){
    active();
    return root.publish({...scope(target),intentId:target.intentId});
  }
  async function bindBeforeConsume(processor:Processor,client:Args[0],owns:()=>boolean){
    active();
    if(binding||bound||client!==db||typeof owns!=="function"||owns()!==true)
      throw new Error("P1_PILOT_WORKER_CONTEXT");
    binding=true;
    try{
      await db.$transaction(async tx=>{
        if(await ports.protections(tx,p)!==true)throw new Error("P1_PILOT_WRITER");
      });
      active();
      if(owns()!==true)throw new Error("RUN_WORKER_OWNERSHIP_LOST");
      const dispatch=root.bindBeforeConsume(processor);
      bound=true;
      // Pin the ownership reader at binding. Never accept a substitute from the job.
      const live=()=>owns()===true;
      return async (payload:Parameters<typeof dispatch>[0],delivery:NonNullable<Parameters<typeof dispatch>[1]>)=>{
        active();
        if(!delivery||!live())throw new Error("P1_PILOT_WORKER_CONTEXT");
        return dispatch(payload,delivery,live);
      };
    }finally{binding=false;}
  }
  return Object.freeze({
    admit,publish,bindBeforeConsume,
    stopIngressAndPublication(){draining=true;},
    settle:(s:Subject)=>{active();return root.settle(scope(s));},
    review:(s:Subject,command:string,sequence:bigint)=>root.review(scope(s),command,sequence),
    observe:(s:Subject,kind:Parameters<Root["observe"]>[1])=>root.observe(scope(s),kind)
  });
}
