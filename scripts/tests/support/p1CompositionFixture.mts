// Dedicated test process. In-memory roles and calendar are not PostgreSQL evidence.
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import type {AsyncLocalStorage} from "node:async_hooks";
import {isolate,setup} from "./p1OutboxFixture.mjs";
import {effects} from "./p1EffectsFixture.mjs";
import {scope,input} from "./p1FoundationFixture.mjs";
import {composeP1Pilot,type P1PilotPorts} from "../../lib/p1RunComposition.js";
import type {DeliveryPolicy} from "../../../apps/api/src/services/p1RunDelivery.js";
type Row=Record<string,any>;
type DB=Parameters<typeof composeP1Pilot>[0];
type TX=Parameters<P1PilotPorts["grant"]>[0];
export const request={operationRef:"pilot-1",prompt:"local prompt"};
export function sandbox(){
  const restore=isolate();
  const url="data:text/javascript,"+encodeURIComponent(
    'export function p1AccountCycle(at,anchor){if(anchor!==1)throw Error("mock_anchor");return {cycleStart:new Date("2025-01-01T00:00:00Z"),cycleEnd:new Date("2100-01-01T00:00:00Z")}}');
  const hook=registerHooks({resolve(spec,ctx,next){
    if(spec.endsWith("/services/tenantBilling.js") && ctx.parentURL?.includes("p1RunComposition"))
      return {shortCircuit:true,url};
    return next(spec,ctx);
  }});
  return ()=>{hook.deregister();restore()};
}
function wire(db:DB,client:TX,override:Partial<P1PilotPorts>={}){
  const tx=client as unknown as Row;
  const config={tenantId:scope.tenantId,workspaceId:scope.workspaceId,userId:input().userId!,
    agent:input().agent,writerRole:"local_writer"};
  const flags={safe:true,role:config.writerRole,protect:true,deny:"",allowed:true,ttl:60000,
    member:true,assignment:true,legacy:false,audit:true,proof:false,gate:true,currency:"BRL",
    anchor:1,tenantCost:100,workspaceCost:100,tenantRuns:10,workspaceRuns:10,trace:[] as string[]};
  const raw=tx.$queryRaw.bind(tx);
  tx.$queryRaw=async (parts:TemplateStringsArray,...v:unknown[])=>{
    if(parts.join("?").includes("pg_catalog.pg_roles"))return [{role:flags.role,safe:flags.safe}];
    return raw(parts,...v);
  };
  tx.tenantMembership={async findFirstOrThrow({where}:Row){
    assert.deepEqual(where,{tenantId:config.tenantId,userId:config.userId});
    if(!flags.member)throw Error("mock_member");return {id:"m"};
  }};
  tx.workspaceAgentAssignment={async findFirstOrThrow({where}:Row){
    assert.deepEqual(where,{tenantId:config.tenantId,workspaceId:config.workspaceId,
      id:"assignment",agentKey:config.agent,agentVersion:"v1",enabled:true});
    if(!flags.assignment)throw Error("mock_assignment");return {id:"assignment"};
  }};
  tx.tenantBillingAccount={findUniqueOrThrow:async()=>({currency:flags.currency,cycleAnchorDay:flags.anchor})};
  tx.tenantQuotaPolicy={findFirstOrThrow:async()=>({monthlyCostCentsLimit:flags.tenantCost,monthlyRunsLimit:flags.tenantRuns})};
  tx.workspaceQuotaGrant={async findFirstOrThrow({where}:Row){
    assert.deepEqual(where,{tenantId:scope.tenantId,workspaceId:scope.workspaceId,enabled:true});
    return {localRunLimit:flags.workspaceRuns,localCostCentsLimit:flags.workspaceCost};
  }};
  const ports:P1PilotPorts={
    authority:async(t,p,stage)=>{assert.equal(t,client);assert.deepEqual(p,config);flags.trace.push(stage);return flags.deny!==stage},
    protections:async()=>flags.protect,legacy:async()=>flags.legacy,gate:async()=>flags.gate,
    grant:async()=>({allowed:flags.allowed,criticality:"low",validUntil:new Date(Date.now()+flags.ttl)}),
    proof:async(_tx,_s,_k,fingerprint)=>flags.proof?{ref:"local",fingerprint}:null,
    audit:async()=>flags.audit,seal:async()=>null,...override};
  const pilot=composeP1Pilot(db,config,ports);
  let policy:DeliveryPolicy|undefined;
  const processor={runProcessorContract:"eiah.runs.v1",deliveryContract:"eiah.delivery.v1",
    dispatchGovernedRun:async()=>{},bindRunDeliveryPolicy(p:DeliveryPolicy){policy=p}};
  function bind(){assert.equal(pilot.bindBeforeConsume(processor),processor.dispatchGovernedRun);
    assert.ok(policy);return policy}
  return {flags,config,ports,pilot,processor,bind,tx,db};
}
export async function ingress(){
  const x=await setup(),f=x.f;
  Object.assign(f.state,{run:null,markers:[],history:[],intents:[]});
  f.writes.length=0;f.control.transactions=0;
  const ctx=wire(f.db,f.tx),tx=ctx.tx;
  const create=tx.fixtureCreate.bind(tx);
  tx.fixtureCreate=async(data:Row)=>{
    const r=await create(data);
    Object.assign(x.run(),{assignmentId:"assignment",agentVersion:"v1",updatedAt:new Date()});return r;
  };
  tx.runPublishOutbox.findFirst=async(q:Row)=>f.state.intents.length?tx.runPublishOutbox.findFirstOrThrow(q):null;
  const transport=(globalThis as unknown as Record<symbol,AsyncLocalStorage<object>>)[Symbol.for("eiah.test.0318.transport")]!;
  const admit=()=>ctx.pilot.admit(request);
  const publish=(s:Parameters<typeof ctx.pilot.publish>[0])=>transport.run(x.port,()=>ctx.pilot.publish(s));
  return {...ctx,x,f,admit,publish};
}
export async function prepared(cents=11,mode:"success"|"running"|"attempt"|"pending"="success"){
  const f=await effects(),x=f.x;
  Object.assign(x.run(),{assignmentId:"assignment",agentVersion:"v1"});
  if(cents===0)f.zero();
  for(const r of f.usage)r.agent=input().agent;
  // Close the synthetic expectation before injecting any measurement faults.
  const digest=f.fingerprint(structuredClone(f.usage));
  const ctx=wire(f.db,x.f.tx,{seal:async(t,s,c)=>{
    const m=await f.seal(t,s,c);return m?{...m,digest,...f.faults.override}:null;
  }});
  if(mode==="success")await f.complete("success",cents);
  else if(mode!=="pending"){
    const a=await f.start();
    try{if(mode==="attempt")await a.before("action")}
    finally{await assert.rejects(a.lease.close(),/RECONCILIATION_REQUIRED/)}
    x.flags.held="";
  }
  const latest=x.state.history.at(-1)!;
  const review=()=>ctx.pilot.review(f.s,String(latest.command_id),BigInt(latest.sequence));
  const settle=()=>ctx.pilot.settle(f.s);
  const inspect=()=>ctx.bind()(f.db,x.data as Parameters<DeliveryPolicy>[1],f.s,x.delivery,()=>x.flags.owner);
  function clean(){
    assert.deepEqual(f.state,{rows:[],quota:0});
    assert.deepEqual(f.quotas,{tenant:0,workspace:0,tenantRuns:0,workspaceRuns:0});
    assert.equal(x.state.markers.filter(r=>r.eventType==="run.p1.settlement.v1").length,0);
  }
  return {...ctx,x,f,review,settle,inspect,clean};
}
