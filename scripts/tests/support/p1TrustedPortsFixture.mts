import {createHash} from "node:crypto";
import {trustedP1Ports,type P1ServerSources} from "../../lib/p1RunTrustedPorts.js";
import {preparePrivateP1} from "../../lib/p1RunPilotRuntime.js";
import {p1EffectId,p1MeterDigest} from "../../../apps/api/src/services/p1RunEffects.js";
import {scope,input} from "./p1FoundationFixture.mjs";
import {ingress,request} from "./p1CompositionFixture.mjs";

type Row=Record<string,any>;
type Tx=Parameters<P1ServerSources["decision"]>[0];
type Db=Parameters<typeof preparePrivateP1>[0];
const start=new Date("2030-01-01T00:00:00Z"),end=new Date("2030-02-01T00:00:00Z");
export async function sample(cents=17){
  const s={...scope},p={tenantId:s.tenantId,workspaceId:s.workspaceId,userId:input().userId!,
    agent:input().agent,writerRole:"local_writer"};
  const clock=new Date("2030-01-10T00:00:00Z");
  const run={id:s.runId,...p,assignmentId:"assignment",agentVersion:"v1",createdAt:new Date("2029-01-01T00:00:00Z"),updatedAt:clock};
  const member={id:"member",role:"operator",customRoleId:null};
  const catalog=Array.from({length:8},(_,i)=>({item:i?"trigger"+i:"billing_one_p1_debit",definition:"definition"+i}));
  const expected=createHash("sha256").update(JSON.stringify(catalog.map(r=>[r.item,r.definition]))).digest("hex");
  const boundary={...p,catalogDigest:expected,exclusiveReceiptWriter:true,exclusiveDebitWriter:true,
    noParallelProjection:true,billingGuards:true,quotaColumnsRestricted:true,meterIndependent:true,
    planCycleStart:new Date(start),planCycleEnd:new Date(end),validUntil:new Date(end)};
  const usage=[{...s,id:"usage",agent:p.agent,agentVersion:"v1",requestId:"req",meterType:"tokens",
    requestClass:"local",provider:"local",model:"model",pricingVersion:"v1",estimated:false,
    promptTokens:2,completionTokens:3,totalTokens:5,cachedTokens:0,currency:"BRL",amountCents:cents,
    traceId:null,createdAt:clock}];
  const seal={...s,command:"finish",complete:true as const,count:1,cents,currency:"BRL",
    cycleStart:new Date(start),cycleEnd:new Date(end),sourceRef:"independent",pricingVersion:"v1",
    digest:p1MeterDigest(structuredClone(usage) as unknown as Parameters<typeof p1MeterDigest>[0])};
  const k=p1EffectId(s,"debit"),ref=cents?k:"zero-local";
  const receipt={...s,id:k+"-settlement",eventType:"run.p1.settlement.v1",metadata:{...seal,ref,binding:"local",
    cycleStart:start.toISOString(),cycleEnd:end.toISOString()}};
  const debit={...s,id:k,requestId:k,amountCents:cents,currency:"BRL",entryType:"debit"};
  const g={...s,commandId:"cmd",intentId:"intent",revision:clock.toISOString(),digest:"digest",
    userId:p.userId,agent:p.agent,action:null};
  const state={safe:true,role:p.writerRole,assigned:true,members:[member],account:"active",clock,
    access:{} as Row,seen:[] as string[],catalog,boundary,usage,seal,receipt,debit,entries:cents?[debit]:[],
    legacy:{...s,userId:p.userId,agent:p.agent,admittedAt:new Date(run.createdAt),cutover:new Date(start),registryRef:"old"},
    observation:{...s,effectId:"effect",outcome:"confirmed" as const,ref:"proof",fingerprint:"fp"},
    owns:true,binds:0,calls:0,transactions:0,run};
  const sources:P1ServerSources={
    async decision(_tx,who,d){
      state.seen.push(d.stage);
      return {...who,...d,membershipId:"member",role:"operator",customRoleId:null,assignmentId:"assignment",
        agentVersion:"v1",billingStatus:"active",accountEligible:true,allowed:true,validFrom:new Date(start),
        validUntil:new Date("2099-01-01T00:00:00Z"),revokedAt:null,criticality:"low",...state.access};
    },
    boundary:async()=>state.boundary,legacyRecord:async()=>state.legacy,
    meter:async()=>state.seal,observation:async()=>state.observation
  };
  const sql=async (parts:TemplateStringsArray)=>{
    const q=parts.join("?");
    if(q.includes("pg_catalog.pg_roles"))return [{role:state.role,safe:state.safe}];
    if(q.includes("pg_get_triggerdef"))return state.catalog;
    if(q.includes("clock_timestamp()"))return [{at:state.clock}];
    throw Error("unexpected_sql");
  };
  const tx={$queryRaw:sql,tenantMembership:{findMany:async()=>state.members},
    workspaceAgentAssignment:{findFirst:async()=>state.assigned?{id:"assignment"}:null},
    tenantBillingAccount:{findUnique:async()=>({status:state.account})},run:{findFirst:async()=>state.run},
    runUsageBreakdown:{findMany:async()=>state.usage},guardrailAuditLedger:{findUnique:async()=>state.receipt},
    billingLedger:{findMany:async()=>state.entries}} as unknown as Tx;
  const db={$transaction:async(work:(t:Tx)=>Promise<unknown>)=>{state.transactions++;return work(tx)}} as unknown as Db;
  const ports=trustedP1Ports(p,sources),runtime=preparePrivateP1(db,p,sources);
  const processor={runProcessorContract:"eiah.runs.v1",deliveryContract:"eiah.delivery.v1",
    bindRunDeliveryPolicy(){state.binds++},async dispatchGovernedRun(){state.calls++}};
  async function integrated(){
    const a=await ingress(),t=a.tx as Row;
    const original=t.$queryRaw.bind(t);
    t.$queryRaw=async(parts:TemplateStringsArray,...args:unknown[])=>
      /pg_catalog.pg_roles|pg_get_triggerdef|clock_timestamp/.test(parts.join("?"))?sql(parts):original(parts,...args);
    t.run.findFirst=async({where}:Row)=>a.f.state.run && Object.entries(where).every(([k,v])=>a.f.state.run?.[k]===v)?a.f.state.run:null;
    t.tenantMembership.findMany=async()=>state.members;
    t.workspaceAgentAssignment.findFirst=async()=>state.assigned?{id:"assignment"}:null;
    t.tenantBillingAccount.findUnique=async()=>({status:state.account});
    const rt=preparePrivateP1(a.db,p,sources);
    return {a,admit:()=>rt.admit(p,request)};
  }
  return {state,p,s,g,tx,db,ports,runtime,sources,processor,integrated,
    auth:()=>ports.authority(tx,p,"worker",s.runId,"cmd"),grant:()=>ports.grant(tx,g),
    gate:()=>ports.gate(tx,s,"debit"),protect:()=>ports.protections(tx,p),
    legacy:()=>ports.legacy(tx,s),seal:()=>ports.seal(tx,s,"finish"),
    audit:()=>ports.audit(tx,s,ref,seal),proof:()=>ports.proof(tx,s,"effect","fp"),
    bind:()=>runtime.bindBeforeConsume(processor,db,()=>state.owns)};
}
