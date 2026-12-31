// Backend-only composition for an isolated EIAH/IMOB consultation. No router,
// worker, credential, public endpoint, automatic activation or general dispatcher.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {realpath} from "node:fs/promises";
import {isAbsolute,resolve} from "node:path";
import {prepareCollectiveCoordinator} from "./collectiveCoordinator.js";
import {resumeCollectiveReview,type CollectiveReviewPorts as Ports,
  type CollectiveConsultationReceipt as Receipt,type CollectiveRatification as Decision} from "./collectiveReview.js";
import type {prepareP1RunRecovery} from "../../apps/api/src/services/p1RunTransitionPersistence.js";
import {readCollectiveGuardianChecks} from "../../packages/core/src/actions/guardian.js";

type Db=Parameters<typeof prepareP1RunRecovery>[0];
type Tx=Parameters<Ports["inputs"]["readers"]["principal"]>[0];
type Plan=Awaited<ReturnType<ReturnType<typeof prepareCollectiveCoordinator>["open"]>>;
type Result=Receipt["aggregation"];
type Ref=Pick<Receipt,"consultationId"|"tenantId"|"workspaceId"|"parentRunId">;
type Action="consult"|"inspect"|"decide"|"recover";
type Entry=Receipt|Decision;
type Session={tenantId:string;workspaceId:string;userId:string};
type Claim={schemaVersion:"collective.attempt.v1";previous:string|null;authorization:string};
type Body=Entry|Claim;
type Stream={seq:number;last:string|null;head:string|null;records:Entry[];pending:Claim|null};
type Context=Readonly<{authContext:Session;prisma:Db}>;
type Opinion=Ports["inputs"]["opinions"]["j360"];
type Domain=Ports["inputs"]["domain"];
type Report=Awaited<ReturnType<Ports["guardian"]>>;
type Grant=Plan["authorizations"][number];
// Created per authenticated server session. Every reader is trusted server code,
// never a model field. The gate must check current vertical/invitation, operation,
// parent access, retention, sealed evidence root and restricted append-only writer.
export type CollectiveBackend={
  readers:Ports["inputs"]["readers"];domain:Domain;
  gate:(tx:Tx,who:Readonly<Session>,op:Action,scope:Readonly<Ref>)=>Promise<boolean>;
  access:(tx:Tx,q:Parameters<Ports["access"]>[0])=>ReturnType<Ports["access"]>;
  authoritySubject:string;
  limits:Ports["limits"];timeoutMs:number;
  opinions:Ports["inputs"]["opinions"];
  evidenceRoot:string;
  localHealth:(signal:AbortSignal)=>ReturnType<Parameters<typeof readCollectiveGuardianChecks>[1]>;
  guardianDecision:(result:Result,signal:AbortSignal)=>Promise<Omit<Report,"controls">>;
};
function must(x:unknown,label:string):asserts x{if(!x)throw Error("COLLECTIVE_05_"+label);}
function hash(x:unknown):string{
  return createHash("sha256").update(JSON.stringify(x,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest("hex");
}
function key(x:unknown){must(typeof x==="string" && x.length>0 && x.length<=256 &&
  x===x.trim() && !/[\x00-\x1f\x7f]/.test(x),"KEY");}
function hex(x:unknown){must(typeof x==="string" && /^[a-f0-9]{64}$/.test(x),"DIGEST");}
function ref(s:Ref):Readonly<Ref>{
  const {consultationId,tenantId,workspaceId,parentRunId}=s;
  hex(consultationId);key(tenantId);key(workspaceId);key(parentRunId);
  return Object.freeze({consultationId,tenantId,workspaceId,parentRunId});
}
const kind="collective.shadow.v1.";
function streamKey(s:Ref){return {tenantId:s.tenantId,workspaceId:s.workspaceId,runId:s.parentRunId,eventType:kind+s.consultationId};}
function slot(s:Ref,n:number){return "co5-"+hash(s)+"-"+String(n).padStart(10,"0");}
function pack(s:Ref,st:Stream,body:Body){
  const event={seq:st.seq,prior:st.last,scope:s,body};
  return {event,seal:hash(event)};
}
async function load(tx:Tx,s:Ref):Promise<Stream>{
  const rows=await tx.guardrailAuditLedger.findMany({where:streamKey(s),orderBy:{id:"asc"}});
  const st:Stream={seq:0,last:null,head:null,records:[],pending:null};
  for(const row of rows){
    must(row.id===slot(s,st.seq)&&typeof row.metadata==="string","SEQUENCE");
    const raw=JSON.parse(row.metadata) as ReturnType<typeof pack>;
    const body=raw.event.body;
    must(hash(raw)===hash(pack(s,st,body)),"CHAIN");
    if(body.schemaVersion==="collective.attempt.v1"){
      must(!st.pending && body.previous===st.head,"ATTEMPT");hex(body.authorization);st.pending=body;
    }else{
      must(hash(ref(body))===hash(s),"BINDING");
      if(body.schemaVersion==="collective.receipt.v1"){
        must(st.pending && st.pending.previous===body.previous &&
          st.pending.authorization===hash(body.grants),"UNCLAIMED");
        st.pending=null;st.head=body.digest;
      }else must(!st.pending && body.schemaVersion==="collective.ratification.v1","HISTORY");
      st.records.push(body);
    }
    st.seq++;st.last=raw.seal;
  }
  return st;
}
// A fixed primary key per stream position rejects competing successors. No upsert,
// truncate, update, automatic retries or use of a mutable object-store key.
async function append(tx:Tx,s:Ref,st:Stream,body:Body){
  const envelope=pack(s,st,body);
  await tx.guardrailAuditLedger.create({data:{...streamKey(s),id:slot(s,st.seq),
    severity:"info",message:body.schemaVersion,metadata:JSON.stringify(envelope)}});
  return envelope.seal;
}
const steps={checkRuntimeHealth:"runtime_health",checkGoLiveArtifacts:"go_live_artifacts",
  checkEnvironmentSegregation:"environment_segregation",checkRollbackReadiness:"rollback_readiness",
  checkGoLivePolicy:"policy_guardrails",checkEdgeProtection:"edge_protection"} as const;
async function guardian(p:CollectiveBackend,r:Result,signal:AbortSignal){
  const root=p.evidenceRoot;
  must(isAbsolute(root)&&root===resolve(root)&&root!=="/"&&await realpath(root)===root,"ROOT");
  must(!signal.aborted,"TIMEOUT");
  const results=await readCollectiveGuardianChecks(root,()=>p.localHealth(signal),signal);
  const controls={} as Report["controls"];
  for(const k of Object.keys(steps) as (keyof typeof steps)[]){
    const e=results[k];must(e.step===steps[k],"HANDLER");
    controls[k]={status:e.status,digest:hash(e)};
  }
  must(!signal.aborted,"TIMEOUT");
  const ruling=await p.guardianDecision(r,signal);
  must(ruling && !("controls" in ruling),"GUARDIAN");
  return {...ruling,controls};
}
export function prepareCollectiveFrontDoor(ctx:Context,p:CollectiveBackend){
  const db=ctx.prisma;
  const {tenantId,workspaceId,userId}=ctx.authContext;
  [tenantId,workspaceId,userId,p.authoritySubject].forEach(key);
  const who=Object.freeze({tenantId,workspaceId,userId});
  const {durationMs,participants,attempts,budgetCents}=p.limits;
  must(Number.isSafeInteger(durationMs)&&durationMs>0&&durationMs<=60000&&Number.isSafeInteger(p.timeoutMs)&&
    p.timeoutMs>0&&p.timeoutMs<=durationMs&&participants===4&&attempts===1&&budgetCents===0,"LIMIT");
  const left=p.opinions.j360,right=p.opinions["fin-nexus"];
  must(left!==right&&[left,right,p.gate,p.access,p.domain,p.localHealth,p.guardianDecision,
    p.readers.authorization,p.readers.policy,p.readers.principal].every(x=>typeof x==="function"),"PORT");
  const principal=async(tx:Tx)=>{
    const current=await p.readers.principal(tx);
    must(current && hash(current)===hash(who),"PRINCIPAL");return current;
  };
  const readers={...p.readers,principal};
  const coordinator=prepareCollectiveCoordinator(readers);
  async function run<T>(op:Action,task:(live:()=>number,outer:AbortSignal)=>Promise<T>){
    const end=performance.now()+durationMs;
    const stop=new AbortController();
    const live=()=>{const ms=Math.floor(end-performance.now());must(ms>0&&!stop.signal.aborted,"TIMEOUT");return ms;};
    let timer:ReturnType<typeof setTimeout>|undefined;
    const limit=new Promise<never>((_,fail)=>{timer=setTimeout(()=>{stop.abort();fail(Error("COLLECTIVE_05_TIMEOUT_"+op));},durationMs);});
    try{return await Promise.race([task(live,stop.signal),limit]);}
    finally{clearTimeout(timer);stop.abort();}
  }
  function session(op:Action,live:()=>number,outer:AbortSignal){
    async function txRun<T>(fn:(tx:Tx)=>Promise<T>):Promise<T>{
      const ms=live();
      return db.$transaction(async tx=>{live();const result=await fn(tx);live();return result;},
        {isolationLevel:"Serializable",maxWait:ms,timeout:ms});
    }
    async function check(tx:Tx,s:Ref){
      must(s.tenantId===tenantId&&s.workspaceId===workspaceId,"SCOPE");
      await principal(tx);
      must(await p.gate(tx,who,op,s)===true,"GATE");
      const acl=await tx.$queryRaw<{ok:boolean}[]>`
        SELECT NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole)
        AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
        AND has_table_privilege(current_user,c.oid,'SELECT')
        AND has_table_privilege(current_user,c.oid,'INSERT')
        AND NOT has_any_column_privilege(current_user,c.oid,'UPDATE')
        AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
        AND NOT has_schema_privilege(current_user,'public','CREATE')
        AND to_regclass('guardrail_audit_ledger')=c.oid AS ok
        FROM pg_class c JOIN pg_roles r ON r.rolname=current_user
        WHERE c.oid='public.guardrail_audit_ledger'::regclass`;
      must(acl.length===1&&acl[0]?.ok===true,"LEDGER_ACL");live();
    }
    async function scoped<T>(s:Ref,fn:(tx:Tx)=>Promise<T>){
      return txRun(async tx=>{await check(tx,s);return fn(tx);});
    }
    function review(s:Ref,st:Stream,plan?:Plan){
      const read=<T>(fn:(tx:Tx)=>Promise<T>)=>scoped(s,fn);
      async function current(tx:Tx){
        must(plan,"PLAN");
        const now=await coordinator.open(tx,plan.request);
        must(hash(now)===hash(plan),"STALE");return now;
      }
      function isolated(f:Opinion):Opinion{
        return async (b,signal)=>{
          await read(async tx=>{
            const currentPlan=await current(tx);
            const grant=currentPlan.authorizations.find(a=>a.slot===b.role);
            must(grant&&b.consultationId===s.consultationId,"BINDING");
            await source(tx,grant,b.domain);
          });
          live();must(!signal.aborted,"TIMEOUT");return f(b,signal);
        };
      }
      const ports:Ports={authoritySubject:p.authoritySubject,limits:{durationMs,participants,attempts,budgetCents},
        inputs:{read,readers,domain:p.domain,opinions:{j360:isolated(left),"fin-nexus":isolated(right)},timeoutMs:p.timeoutMs},
        guardian:async(r,signal)=>{
          await read(current);live();
          const ctl=new AbortController(),abort=()=>ctl.abort();
          signal.addEventListener("abort",abort,{once:true});outer.addEventListener("abort",abort,{once:true});
          try{must(!signal.aborted&&!outer.aborted,"TIMEOUT");return await guardian(p,r,ctl.signal);}
          finally{signal.removeEventListener("abort",abort);outer.removeEventListener("abort",abort);ctl.abort();}
        },
        access:async q=>read(async tx=>{
          const result=await p.access(tx,q);
          must(result?.subject===userId,"SUBJECT");return result;
        }),nowMs:Date.now};
      return resumeCollectiveReview(ports,st.records);
    }
    return {review,scoped,txRun};
  }
  async function source(tx:Tx,g:Grant,expected:Result["contributions"][number]["brief"]["domain"]){
    const d=await p.domain(tx,g);must(d,"SOURCE");
    const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
    must(hash({criteria:d.criteria.map(x=>({key:x.key,acceptedValues:[...x.acceptedValues].sort()}))
      .sort((a,b)=>cmp(a.key,b.key)),sources:[...d.sources].sort((a,b)=>cmp(a.ref,b.ref))})===hash(expected),"SOURCE");
  }
  async function authorize(tx:Tx,r:Receipt,purpose:"read"|"review"){
    const q=Object.freeze({...ref(r),policyVersion:r.policyVersion,receiptDigest:r.digest,purpose});
    const a=await p.access(tx,q);
    const now=Date.now();
    must(a&&a.subject===userId&&a.allowed===true&&a.authenticated===true&&
      (Object.keys(q) as (keyof typeof q)[]).every(k=>q[k]===a[k])&&
      Number.isSafeInteger(a.atMs)&&Number.isSafeInteger(a.expiresMs)&&a.atMs>0&&a.atMs<=now&&now<a.expiresMs,"ACCESS");
    key(a.evidenceRef);
    if(purpose==="review")must(a.human===true&&a.subject===p.authoritySubject,"DECISOR");
    return a;
  }
  function consult(raw:unknown,previous:string|null=null){
    return run("consult",async(live,outer)=>{
      if(previous!==null)hex(previous);
      const {txRun,scoped,review}=session("consult",live,outer);
      const plan=await txRun(tx=>coordinator.open(tx,raw));
      const s=ref({...who,consultationId:plan.consultationId,parentRunId:plan.request.parentRunId});
      const {st,replay,claim}=await scoped(s,async tx=>{
        must(hash(await coordinator.open(tx,plan.request))===hash(plan),"STALE");
        const st=await load(tx,s);
        must(!st.pending,"REVIEW_REQUIRED");
        const head=st.records.find((x):x is Receipt=>x.schemaVersion==="collective.receipt.v1"&&x.digest===st.head);
        if(head)await authorize(tx,head,"read");
        if(previous!==st.head){
          must(head && head.previous===previous,"CONFLICT");
          return {st,replay:head.digest,claim:null};
        }
        const claim=await append(tx,s,st,{schemaVersion:"collective.attempt.v1",previous,
          authorization:hash(plan.authorizations)});
        return {st,replay:null,claim};
      });
      live();
      const api=review(s,st,plan);
      if(replay!==null){
        const {item}=await api.inspect(replay);
        await scoped(s,async tx=>{
          const latest=await load(tx,s);
          must(latest.last===st.last&&hash(await coordinator.open(tx,plan.request))===hash(plan),"STALE");
          for(const c of item.aggregation.contributions){
            const grant=plan.authorizations.find(g=>g.slot===c.brief.role);
            must(grant,"GRANT");await source(tx,grant,c.brief.domain);
          }
          await authorize(tx,item,"read");
        });
        return item;
      }
      const item=await api.consult(plan.request,previous);
      await scoped(s,async tx=>{
        const current=await load(tx,s);
        must(current.last===claim && current.pending && hash(item.grants)===current.pending.authorization &&
          hash(ref(item))===hash(s) && hash(await coordinator.open(tx,plan.request))===hash(plan),"STALE");
        for(const c of item.aggregation.contributions)await source(tx,c.authorization,c.brief.domain);
        await authorize(tx,item,"read");live();await append(tx,s,current,item);
      });
      return item;
    });
  }
  function inspect(reference:Ref,id:string){
    return run("inspect",async(live,outer)=>{
      const s=ref(reference);hex(id);
      const {scoped,review}=session("inspect",live,outer);
      const state=await scoped(s,tx=>load(tx,s));
      const result=await review(s,state).inspect(id);
      return Object.freeze({...result,reviewRequired:!!state.pending});
    });
  }
  function decide(reference:Ref,id:string,decision:Parameters<ReturnType<typeof resumeCollectiveReview>["decide"]>[1]){
    return run("decide",async(live,outer)=>{
      const s=ref(reference);hex(id);
      const {scoped,review}=session("decide",live,outer);
      const st=await scoped(s,tx=>load(tx,s));
      must(!st.pending&&st.head===id,"REVIEW_REQUIRED");
      const target=st.records.find((x):x is Receipt=>x.schemaVersion==="collective.receipt.v1"&&x.digest===id);
      must(target,"TARGET");
      const d=await review(s,st).decide(id,decision);
      await scoped(s,async tx=>{
        const current=await load(tx,s);
        must(current.last===st.last&&!current.pending&&current.head===id,"CONFLICT");
        const a=await authorize(tx,target,"review");
        if(!current.records.some(x=>x.digest===d.digest)){
          must(d.actor===a.subject && d.evidenceRef===a.evidenceRef,"SESSION_CHANGED");
          await append(tx,s,current,d);
        }
      });
      return d;
    });
  }
  // Operational summary for authorized recovery readers. No raw prompts,
  // model content, human justifications or grants, and no retry capability.
  function recover(reference:Ref){
    return run("recover",async(live,outer)=>{
      const s=ref(reference);
      const {scoped,review}=session("recover",live,outer);
      const st=await scoped(s,tx=>load(tx,s));
      review(s,st);
      const trace=st.records.map(e=>e.schemaVersion==="collective.receipt.v1"?
        {receipt:e.digest,previous:e.previous,state:e.guardian.state,
          assessments:e.aggregation.assessments.map(a=>a.assessmentId)}:
        {decision:e.digest,receipt:e.receiptDigest,previous:e.previous});
      return {scope:s,trace,head:st.head,lastSeal:st.last,
        status:st.pending?"review_required":st.head?"recorded":"absent",retry:false,grantsExecution:false};
    });
  }
  return Object.freeze({consult,inspect,decide,recover});
}
