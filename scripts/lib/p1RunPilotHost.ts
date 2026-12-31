// Private entry point. No automatic import of the processor, HTTP route or consumer.
import {createHash} from "node:crypto";
import {preparePrivateP1} from "./p1RunPilotRuntime.js";
import type {P1ServerSources} from "./p1RunTrustedPorts.js";

type Pilot=Parameters<typeof preparePrivateP1>[1];
type App=ReturnType<typeof preparePrivateP1>;
type Handler=Awaited<ReturnType<App["bindBeforeConsume"]>>;
type Subject=Parameters<App["settle"]>[0];
type Actor=Parameters<App["admit"]>[0];
type Admission=Parameters<App["admit"]>[1];
type Signal=Readonly<{phase:string;state:string;run?:string;operation?:string;intent?:string;job?:string;command?:string;attempt?:string;receipt?:string}>;
type Inventory=Readonly<{active:number;waiting:number;delayed:number;reviews:number;
  pendingIntents:number;pendingSettlements:number;preserved:boolean;complete:boolean}>;
export type PilotDependencies<Request>=Readonly<{
  // Only the server supplies these readers. Never take an actor, decision or meter from the request.
  readers:P1ServerSources;
  authenticate:(request:Request)=>Promise<Actor|null>;
  owns:()=>boolean;
  report:(signal:Signal)=>void | Promise<void>;
  pause:()=>Promise<void>;
  inventory:()=>Promise<Inventory>;
  close:()=>Promise<void>;
  releaseIfOwner:()=>Promise<void>;
}>;
function ensure(value:unknown,reason:string):asserts value {
  if(!value)throw new Error("P1_HOST_"+reason);
}
function tag(x:unknown){
  return typeof x==="string"&&x.length ? createHash("sha256").update(x).digest("hex") : undefined;
}
function field(x:unknown,k:string):unknown{
  return x && typeof x==="object" ? (x as Record<string,unknown>)[k] : undefined;
}
export async function preparePilotHost<Request>(config:Pilot,deps:PilotDependencies<Request>){
  const p=Object.freeze({...config});
  const {authenticate,owns,report,pause,inventory,close,releaseIfOwner,readers}=deps;
  ensure([authenticate,owns,report,pause,inventory,close,releaseIfOwner].every(x=>typeof x==="function"),"DEPENDENCIES");
  ensure(readers,"READERS");
  const {decision,boundary,legacyRecord,meter,observation}=readers;
  ensure([decision,boundary,legacyRecord,meter,observation].every(x=>typeof x==="function"),"READERS");
  ensure(owns()===true,"OWNERSHIP");
  const processor=await import("../../apps/api/src/p1PilotProcessor.js");
  const db=processor.prismaGlobal;
  const app=preparePrivateP1(db,p,{
    decision:async(tx,c,d)=>{
      const result=await decision(tx,c,d);
      if(!result||result.allowed!==true||result.revokedAt!==null||result.accountEligible!==true)return null;
      return structuredClone(result);
    },
    boundary:async(tx,c)=>{
      const b=structuredClone(await boundary(tx,c));
      if(!b)return null;
      // Compare effective column privileges with the restricted writer exercised in the fixture.
      const rows=await tx.$queryRaw<{ok:boolean}[]>`WITH allowed(rel,cols) AS (VALUES
        ('plan_quotas',ARRAY['monthUsageCents','updatedAt']),
        ('tenant_quota_usage',ARRAY['cost_cents','runs','updated_at']),
        ('workspace_quota_usage',ARRAY['cost_cents','runs','updated_at']))
        SELECT count(*)=3 AND bool_and(
          NOT pg_has_role(current_user,t.relowner,'USAGE')
          AND NOT has_table_privilege(current_user,t.oid,'DELETE,TRUNCATE,TRIGGER')
          AND NOT has_any_column_privilege(current_user,t.oid,'INSERT')
          AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
               FROM pg_catalog.pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0
               AND NOT a.attisdropped AND has_column_privilege(current_user,t.oid,a.attnum,'UPDATE'))
              IS NOT DISTINCT FROM ARRAY(SELECT unnest(v.cols) ORDER BY 1)
        ) AS ok FROM allowed v JOIN pg_catalog.pg_class t ON t.relname::text=v.rel
        AND t.relnamespace='public'::regnamespace AND t.relkind='r'`;
      ensure(rows.length===1&&rows[0]?.ok===true,"QUOTA_ACL");
      return b;
    },
    legacyRecord:async(tx,s)=>structuredClone(await legacyRecord(tx,s)),
    meter:async(tx,s,k)=>structuredClone(await meter(tx,s,k)),
    observation:async(tx,s,k)=>structuredClone(await observation(tx,s,k))
  });
  let stopped=false,active=0,waiter:(()=>void)|undefined;
  function suspend(){
    stopped=true;
    app.stopIngressAndPublication();
  }
  async function signal(s:Signal){
    try{await report(Object.freeze(s));}catch{ suspend();throw new Error("P1_HOST_REPORT"); }
  }
  async function completed(event:Signal){
    // Never turn a completed effect into a retry on telemetry failure.
    try{await signal(event);}catch{console.error("P1_HOST_REPORT_FAILED_SUSPENDED");}
  }
  async function live(){
    if(stopped)throw new Error("P1_HOST_STOPPED");
    let held=false;
    try{held=owns()===true;}catch{held=false;}
    if(!held){suspend();await signal({phase:"ownership",state:"lost"});throw new Error("P1_HOST_OWNERSHIP");}
  }
  async function track<T>(phase:string,ids:Partial<Signal>,work:()=>Promise<T>){
    await live();
    ensure(!stopped,"STOPPED");
    active++;
    try{
      await signal({phase,state:"start",...ids});
      await live();
      ensure(!stopped&&owns()===true,"STOPPED");
      const result=await work();
      const status=field(result,"status")??field(result,"kind")??result;
      const state=typeof status==="string"&&["published","already_published","already_confirmed","reconciled","confirmed","zero_confirmed","observation_required","reconciliation_required","manual_finish_review","missing_evidence"].includes(status)?status:"returned";
      await completed({...ids,phase,state,run:tag(field(result,"runId"))??ids.run,
        job:tag(field(result,"jobId"))??ids.job,attempt:tag(field(result,"attemptRef"))??ids.attempt,receipt:tag(field(result,"ref"))??ids.receipt});
      return result;
    }catch(error){
      // A reporting fault after commit must never result in a second execution.
      try{await signal({...ids,phase,state:"check_required"});}catch{}
      throw error;
    }finally{active--;if(!active)waiter?.();}
  }
  const bound=await app.bindBeforeConsume(processor,db,owns);
  await live();
  const handle:Handler=async (payload,delivery)=>{
    ensure(field(payload,"tenantId")===p.tenantId&&field(payload,"workspaceId")===p.workspaceId,"WORKER_SCOPE");
    return track("worker",{
    run:tag(field(payload,"runId")),attempt:tag(field(payload,"p1AttemptRef")),job:tag(delivery.id)
  },()=>bound(payload,delivery));
  };
  function ingress(request:Request,input:Admission){
    const {operationRef,prompt}=input;
    return track("admit",{operation:tag(operationRef)},async()=>{
      const actor=await authenticate(request);
      ensure(actor,"AUTH");
      await live();
      ensure(!stopped&&owns()===true,"STOPPED");
      const admission=await app.admit(actor,{operationRef,prompt});
      await completed({phase:"outbox",state:"bound",intent:tag(admission.intentId),command:tag(admission.commandId),run:tag(admission.runId)});
      return admission;
    });
  }
  // Publication remains separate so a lost acknowledgement never reruns admission.
  function publish(s:Parameters<App["publish"]>[0]){
    const subject=Object.freeze({...s});
    return track("publish",{run:tag(subject.runId),intent:tag(subject.intentId)},()=>app.publish(subject));
  }
  function settle(s:Subject){
    const scope=Object.freeze({...s});
    const receipt=tag(processor.p1EffectId(scope,"debit")+"-settlement");
    return track("settle",{run:tag(scope.runId)},async()=>{
      const status=await app.settle(scope);
      if(["confirmed","zero_confirmed","already_confirmed"].includes(String(status))){
        await completed({phase:"settlement",state:String(status),run:tag(scope.runId),
          receipt});
      }
      return status;
    });
  }
  let stopping:Promise<Readonly<{state:string;inventory:Inventory}>>|undefined;
  let sealed=false;
  async function recovery<T>(work:()=>Promise<T>){
    ensure(!sealed,"RECOVERY_CLOSED");
    active++;
    try{return await work();}
    finally{active--;if(!active)waiter?.();}
  }
  async function drain(){
    suspend();
    sealed=true;
    await pause();
    if(active)await new Promise<void>(resolve=>{waiter=resolve;});
    const snapshot=Object.freeze({...await inventory()});
    const counts=[snapshot.active,snapshot.waiting,snapshot.delayed,snapshot.reviews,snapshot.pendingIntents,snapshot.pendingSettlements];
    ensure(snapshot.complete===true&&snapshot.preserved===true&&counts.every(n=>Number.isSafeInteger(n)&&n>=0)&&snapshot.active===0,"INVENTORY");
    const state=counts.some(n=>n>0)?"manual_review":"drained";
    await completed({phase:"suspension",state});
    await close();
    await releaseIfOwner();
    return Object.freeze({state,inventory:snapshot});
  }
  function once(){
    if(!stopping)stopping=Promise.resolve().then(drain);
    return stopping;
  }
  async function processJob(job:Parameters<typeof processor.captureRunDelivery>[0],token?:string){
    return handle(job.data,processor.captureRunDelivery(job,token));
  }
  return Object.freeze({ingress,publish,processJob,settle,isSuspended:()=>stopped,
    stop(){sealed=true;suspend();return once();},
    async review(...args:Parameters<App["review"]>){
      return recovery(async()=>{
      const result=await app.review(...args);
      const reason=result.disposition;
      await completed({phase:"review",state:typeof reason==="string"&&["observation_required","missing_evidence","manual_finish_review"].includes(reason)?reason:"review_required",run:tag(args[0].runId),command:tag(args[1]),receipt:tag(result.id)});
      return result;
      });
    },
    observe(...args:Parameters<App["observe"]>){
      return recovery(async()=>{
        const result=await app.observe(...args);
        const value=field(result,"status")??result;
        await completed({phase:"observe",run:tag(args[0].runId),
          state:value==="reconciled"?"reconciled":"check_required"});
        return result;
      });
    }});
}
