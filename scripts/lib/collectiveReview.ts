// ADR-002 v2-r3. Private, single-process shadow consultation. No execution adapter.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {prepareCollectiveCoordinator} from "./collectiveCoordinator.js";
import {prepareCollectiveAssessment,type CollectiveAssessmentPorts as Inputs,
  type CollectiveAggregation as Result} from "./collectiveAssessment.js";

type Plan=Awaited<ReturnType<ReturnType<typeof prepareCollectiveCoordinator>["open"]>>;
const checks=["checkRuntimeHealth","checkGoLiveArtifacts","checkEnvironmentSegregation",
  "checkRollbackReadiness","checkGoLivePolicy","checkEdgeProtection"] as const;
type Check=typeof checks[number];
type Scope=Pick<Result,"consultationId"|"parentRunId"|"tenantId"|"workspaceId"|"policyVersion">;
type Access=Scope & {purpose:"read"|"review";receiptDigest:string};
type Identity=Access & {subject:string; authenticated:boolean; allowed:boolean; human:boolean;
  evidenceRef:string; atMs:number; expiresMs:number};
type Status="verified"|"warning"|"missing"|"degraded";
type Evidence={status:Status;digest:string};
type GuardianReport={resultDigest:string;policyVersion:string;controls:Record<Check,Evidence>;
  consultation:Evidence;criticalVeto:boolean};
export type CollectiveGuardianDecision=Readonly<GuardianReport & {
  schemaVersion:"collective.guardian.v1";state:"veto"|"incomplete"|"review"|"eligible";
  grantsExecution:false;
}>;
export type CollectiveConsultationReceipt=Readonly<Scope & {
  schemaVersion:"collective.receipt.v1";digest:string;previous:string|null;aggregation:Result;
  grants:Plan["authorizations"];guardian:CollectiveGuardianDecision;grantsExecution:false;
}>;
type Outcome="ratify"|"reject"|"reevaluate";
type HumanInput={outcome:Outcome;reason:string;previous:string|null};
export type CollectiveRatification=Readonly<HumanInput & Access & {
  schemaVersion:"collective.ratification.v1";actor:string;function:"result-review";
  atMs:number;evidenceRef:string;resultDigest:string;digest:string;grantsExecution:false;
}>;
// Inject only server-owned readers. Guardian supplies normalized evidence from the existing
// profile and a distinct per-consultation ruling. No network or handler dispatch here.
export type CollectiveReviewPorts={
  inputs:Inputs; guardian:(result:Result,signal:AbortSignal)=>Promise<GuardianReport>;
  access:(request:Readonly<Access>)=>Promise<Identity|null>;
  authoritySubject:string;nowMs:()=>number;
  limits:{durationMs:number;participants:number;attempts:number;budgetCents:number};
};
function ensure(ok:unknown,reason:string):asserts ok {
  if(!ok)throw Error("COLLECTIVE_43_"+reason);
}
function shape(x:unknown,keys:readonly string[]){
  ensure(x && typeof x==="object" && Object.getPrototypeOf(x)===Object.prototype &&
    Reflect.ownKeys(x).length===keys.length && keys.every(k=>{
      const d=Object.getOwnPropertyDescriptor(x,k);return d?.enumerable && "value" in d;
    }),"SHAPE");
}
function hex(x:unknown){ensure(typeof x==="string" && /^[0-9a-f]{64}$/.test(x),"DIGEST");}
function text(x:unknown){
  ensure(typeof x==="string" && x.trim()===x && x.length>0 && x.length<=1024 &&
    !/[\x00-\x1f\x7f]/.test(x),"TEXT");
}
function digest(v:unknown):string {
  // Canonical key order even when trusted providers return different property order.
  return createHash("sha256").update(JSON.stringify(v,(_k,x)=>
    x && typeof x==="object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])) : x)).digest("hex");
}
function freeze<T>(v:T):T {
  if(v && typeof v==="object"){
    for(const child of Object.values(v))freeze(child);
    Object.freeze(v);
  }
  return v;
}
function signed<T extends object>(body:T){return freeze({...body,digest:digest(body)});}
function verify<T extends {digest:string}>(item:T){
  const {digest:pin,...body}=item;
  ensure(digest(body)===pin,"INTEGRITY");return item;
}
function verdict(r:Result,g:GuardianReport):CollectiveGuardianDecision{
  shape(g,["resultDigest","policyVersion","controls","consultation","criticalVeto"]);
  ensure(g.resultDigest===r.digest && g.policyVersion===r.policyVersion &&
    typeof g.criticalVeto==="boolean","GUARDIAN_BINDING");
  shape(g.controls,checks);
  let complete=true;
  for(const e of [g.consultation,...checks.map(k=>g.controls[k])]){
    shape(e,["status","digest"]);hex(e.digest);
    ensure(["verified","warning","missing","degraded"].includes(e.status),"STATUS");
    if(e.status!=="verified")complete=false;
  }
  return freeze({...g,schemaVersion:"collective.guardian.v1" as const,grantsExecution:false as const,
    state:g.criticalVeto?"veto" as const:!complete?"incomplete" as const:
      r.requiresReview?"review" as const:"eligible" as const});
}
function scope(r:Scope):Scope{
  const {tenantId,workspaceId,parentRunId,consultationId,policyVersion}=r;
  return {tenantId,workspaceId,parentRunId,consultationId,policyVersion};
}
export function prepareCollectiveReview(p:CollectiveReviewPorts){
  return resumeCollectiveReview(p,[]);
}
// Trusted backend ledger snapshots only. Never hydrate from client input.
export function resumeCollectiveReview(p:CollectiveReviewPorts,
  records:readonly (CollectiveConsultationReceipt|CollectiveRatification)[]){
  const {inputs,guardian,access,authoritySubject,nowMs,limits}=p;
  const {durationMs,participants,attempts,budgetCents}=limits;
  text(authoritySubject);
  ensure([guardian,access,nowMs].every(f=>typeof f==="function"),"PORT");
  // IMOB + J360 + FinNexus + Guardian. One local, zero-cost attempt per call, no automatic retries.
  ensure(Number.isSafeInteger(durationMs)&&durationMs>=inputs.timeoutMs&&durationMs<=60000 &&
    participants===4 && attempts===1 && budgetCents===0,"LIMIT");
  const assess=prepareCollectiveAssessment(inputs);
  const coordinator=prepareCollectiveCoordinator(inputs.readers);
  const {read,domain}=inputs;
  const receipts=new Map<string,CollectiveConsultationReceipt>();
  const decisions=new Map<string,CollectiveRatification>();
  const heads=new Map<string,string>(),reviews=new Map<string,string>();
  const busy=new Set<string>();
  for(const raw of records){
    const row=freeze(structuredClone(raw));
    verify(row);hex(row.digest);
    ensure(row.grantsExecution===false,"STORED_EXECUTION");
    const head=heads.get(row.consultationId)??null;
    if(row.schemaVersion==="collective.receipt.v1"){
      const r=verify(row.aggregation);
      const {schemaVersion,state,grantsExecution,...report}=row.guardian;
      ensure(row.previous===head && !receipts.has(row.digest) &&
        digest(scope(r))===digest(scope(row)) &&
        r.grantsExecution===false && r.externalTools===false && r.businessWrites===false &&
        r.promoteKnowledge===false && digest(verdict(r,report))===digest(row.guardian),"STORED_RECEIPT");
      receipts.set(row.digest,row);heads.set(row.consultationId,row.digest);
    }else{
      ensure(row.schemaVersion==="collective.ratification.v1" && row.receiptDigest===head,"STORED_TARGET");
      const receipt=receipts.get(row.receiptDigest);
      ensure(receipt && row.resultDigest===receipt.aggregation.digest &&
        digest(scope(receipt))===digest(scope(row)) && row.actor===authoritySubject &&
        row.function==="result-review" && row.purpose==="review" &&
        ["reject","ratify","reevaluate"].includes(row.outcome) &&
        (row.outcome!=="ratify" || receipt.guardian.state==="eligible") &&
        !decisions.has(row.digest) && row.previous===(reviews.get(row.receiptDigest)??null),"STORED_DECISION");
      text(row.reason);text(row.evidenceRef);
      decisions.set(row.digest,row);reviews.set(row.receiptDigest,row.digest);
    }
  }
  async function bounded<T>(work:(live:()=>void,signal:AbortSignal)=>Promise<T>){
    const controller=new AbortController(),end=performance.now()+durationMs;
    const live=()=>ensure(!controller.signal.aborted&&performance.now()<end,"TIMEOUT");
    let timer:ReturnType<typeof setTimeout>|undefined;
    const timeout=new Promise<never>((_,fail)=>{
      timer=setTimeout(()=>{controller.abort();fail(Error("COLLECTIVE_43_TIMEOUT"));},durationMs);
    });
    try{return await Promise.race([work(live,controller.signal),timeout]);}
    finally{clearTimeout(timer);controller.abort();}
  }
  async function authorize(item:CollectiveConsultationReceipt,purpose:Access["purpose"]){
    verify(item);verify(item.aggregation);
    const req=freeze({...scope(item.aggregation),purpose,receiptDigest:item.digest});
    const a=structuredClone(await access(req));
    const now=nowMs();
    ensure(a && a.allowed===true && a.authenticated===true &&
      (Object.keys(req) as (keyof Access)[]).every(k=>a[k]===req[k]) &&
      [now,a.atMs,a.expiresMs].every(x=>Number.isSafeInteger(x)&&x>0) &&
      a.atMs<=now && now<a.expiresMs,"ACCESS");
    text(a.subject);text(a.evidenceRef);
    if(purpose==="review")ensure(a.human===true && a.subject===authoritySubject,"HUMAN");
    return {req,a,now};
  }
  function get(id:string){
    hex(id);const r=receipts.get(id);ensure(r,"RECEIPT");return r;
  }
  async function consult(raw:unknown,previous:string|null=null){
    if(previous!==null)hex(previous);
    return bounded(async(live,signal)=>{
      const plan=await read(tx=>coordinator.open(tx,raw));
      const id=plan.consultationId;
      const head=heads.get(id)??null;
      if(head!==previous){
        ensure(head,"CONFLICT");
        const old=get(head);
        ensure(old.previous===previous,"CONFLICT");
        await authorize(old,"read");live();
        ensure(heads.get(id)===head,"CONFLICT");return old;
      }
      if(previous){
        const old=get(previous);
        await authorize(old,"read");
        ensure(old.consultationId===id,"CONFLICT");
      }
      live();ensure(!busy.has(id)&& (heads.get(id)??null)===head,"BUSY");busy.add(id);
      try{
        const r=verify(await assess.assess(plan.request));
        // Do not start a further stage after the deadline.
        async function fresh(){
          await read(async tx=>{
            live();const current=await coordinator.open(tx,plan.request);live();
            ensure(digest(current)===digest(plan)&&r.consultationId===id,"STALE");
            for(const c of r.contributions){
              ensure(plan.authorizations.some(a=>digest(a)===digest(c.authorization)),"STALE");
              live();const d=await domain(tx,c.authorization);
              ensure(d,"SOURCE");
              const normalized={criteria:d.criteria.map(x=>({key:x.key,acceptedValues:[...x.acceptedValues].sort()}))
                .sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0),
                sources:[...d.sources].sort((a,b)=>a.ref<b.ref?-1:a.ref>b.ref?1:0)};
              ensure(digest(normalized)===digest(c.brief.domain),"SOURCE");
            }
          });
          live();
        }
        live();await fresh();
        const ruling=verdict(r,structuredClone(await guardian(r,signal)));
        live();await fresh();
        const item:CollectiveConsultationReceipt=signed({...scope(r),schemaVersion:"collective.receipt.v1" as const,
          previous,aggregation:r,grants:plan.authorizations,guardian:ruling,grantsExecution:false as const});
        const reader=await authorize(item,"read");live();await fresh();
        ensure(nowMs()<reader.a.expiresMs,"ACCESS");
        live();ensure((heads.get(id)??null)===head,"CONFLICT");
        receipts.set(item.digest,item);heads.set(id,item.digest);return item;
      }finally{busy.delete(id);}
    });
  }
  function inspect(id:string){
    return bounded(async live=>{
      const item=get(id);await authorize(item,"read");live();
      const history:CollectiveRatification[]=[];
      let key=reviews.get(id);
      while(key){
        const entry=decisions.get(key);ensure(entry,"HISTORY");
        history.push(verify(entry));key=entry.previous??undefined;
      }
      return freeze({item,current:heads.get(item.consultationId)===id,history});
    });
  }
  function decide(id:string,input:HumanInput){
    return bounded(async live=>{
      shape(input,["outcome","reason","previous"]);
      const {outcome,reason,previous}=input;text(reason);
      ensure(["ratify","reject","reevaluate"].includes(outcome),"OUTCOME");
      if(previous!==null)hex(previous);
      const item=get(id);
      const {req,a,now}=await authorize(item,"review");live();
      ensure(heads.get(item.consultationId)===id&&!busy.has(item.consultationId),"SUPERSEDED");
      ensure(outcome!=="ratify"||item.guardian.state==="eligible","BLOCKED");
      const head=reviews.get(id)??null;
      if(head!==previous){
        const old=head?decisions.get(head):undefined;
        ensure(old&&old.previous===previous&&old.actor===a.subject&&old.outcome===outcome&&
          old.reason===reason,"CONFLICT");return verify(old);
      }
      const entry:CollectiveRatification=signed({...req,schemaVersion:"collective.ratification.v1" as const,
        actor:a.subject,function:"result-review" as const,atMs:now,evidenceRef:a.evidenceRef,
        outcome,reason,previous,resultDigest:item.aggregation.digest,grantsExecution:false as const});
      live();decisions.set(entry.digest,entry);reviews.set(id,entry.digest);return entry;
    });
  }
  return Object.freeze({consult,inspect,decide});
}
