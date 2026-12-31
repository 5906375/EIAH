// Memory only. Reuse the published job, transaction snapshots and lease from the worker fixture.
import assert from "node:assert/strict";
import {scenario} from "./p1WorkerFixture.mjs";
import {prepareP1WorkerPolicy} from "../../../apps/api/src/services/p1RunTransitionPersistence.js";
import {reserveRunExecution} from "../../../apps/api/src/services/runExecutionLease.js";
import {inspectP1Effects,reconcileP1Observation,settleP1Debit,reviewP1Interruption,p1MeterDigest,p1EffectId,type P1ReadSeal,type P1VerifySettlement,type P1EffectGate} from "../../../apps/api/src/services/p1RunEffects.js";

type Row=Record<string,any>;
type Debit=Parameters<typeof settleP1Debit>;
type Observe=Parameters<typeof reconcileP1Observation>;
export async function effects(){
  const x=await scenario();
  const s=x.scope, tx=x.f.tx as unknown as Row;
  const state={rows:[] as Row[],quota:0};
  const flags={allow:true,checks:0,revokeAt:0,writeCalls:0,observeCalls:0,verify:true,
    failAfterWrite:false,damage:"",busy:false,serializable:false};
  const cycle={cycleStart:new Date("2025-01-01T00:00:00Z"),cycleEnd:new Date("2100-01-01T00:00:00Z")};
  const quotas={tenant:0,workspace:0,tenantRuns:0,workspaceRuns:0};
  const faults={missingSeal:false,override:{} as Row,missing:"",fail:"",cap:1000,now:new Date(),failReceipt:false};
  function sample(amountCents:number,i:number){
    return {...s,id:"meter-"+i,requestId:"req-"+i,meterType:"run",amountCents,currency:"BRL",
      agent:"fixture",agentVersion:null,model:"fixture",provider:"local",pricingVersion:"v1",requestClass:"local",
      estimated:false,totalTokens:0,promptTokens:0,completionTokens:0,cachedTokens:0};
  }
  // Independent synthetic expectation, never regenerated from mutated observations.
  const expected=[sample(7,1),sample(4,2)];
  const usage=structuredClone(expected);
  function zero(){for(const item of [...expected,...usage])item.amountCents=0}
  const fingerprint=(items:typeof usage)=>p1MeterDigest(items as unknown as Parameters<typeof p1MeterDigest>[0]);
  const seal:P1ReadSeal=async(t,scope,command)=>{
    assert.equal(t,x.f.tx);assert.deepEqual(scope,s);
    return faults.missingSeal?null:{...s,...cycle,command,complete:true as const,count:expected.length,
      cents:expected.reduce((n,r)=>n+r.amountCents,0),currency:"BRL",digest:fingerprint(expected),...faults.override};
  };
  const gate:P1EffectGate=async()=>++flags.checks!==flags.revokeAt && flags.allow;
  const raw=tx.$queryRaw.bind(tx);
  tx.$queryRaw=async(parts:TemplateStringsArray,...values:unknown[])=>{
    if(parts.join("?").includes("SELECT clock_timestamp() AS at"))return [{at:faults.now}];
    if(parts.join("?").includes("SELECT id FROM run_execution_locks")){
      assert.deepEqual(values,[s.tenantId,s.workspaceId,s.runId]);
      return flags.busy||x.flags.held?[{id:"busy"}]:[];
    }
    return raw(parts,...values);
  };
  const original=tx.runStateTransition.findFirstOrThrow.bind(tx.runStateTransition);
  tx.runStateTransition.findFirstOrThrow=async({where,orderBy}:Row)=>{
    if (!orderBy) return original({where});
    assert.deepEqual(where,s);assert.equal(orderBy.sequence,"desc");
    const h=x.state.history.at(-1)!;
    return {sequence:BigInt(h.sequence),producerId:h.producer_id,commandId:h.command_id,status:h.status,finishedAt:h.finished_at};
  };
  tx.runUsageBreakdown={async findMany({where}:Row){
    assert.deepEqual(where,{runId:s.runId});return structuredClone(usage);
  }};
  tx.billingLedger={
    async findMany({where}:Row){
      assert.deepEqual(where,{runId:s.runId,entryType:"debit"});return structuredClone(state.rows);
    },
    async create({data}:Row){
      flags.writeCalls++;
      const row:Row=structuredClone(data);
      if(flags.damage)row[flags.damage]="different";
      state.rows.push(row);
      if(flags.failAfterWrite)throw Error("fixture_after_write");
      return row;
    }
  };
  const create=tx.guardrailAuditLedger.create.bind(tx.guardrailAuditLedger);
  tx.guardrailAuditLedger.create=async(q:Row)=>{
    if(faults.failReceipt&&q.data.id.endsWith("-confirmed"))throw Error("fixture_receipt");
    return create(q);
  };
  function quota(name:"plan"|"tenant"|"workspace",key:Row){
    const snapshot=()=>name==="plan"?{monthUsageCents:state.quota,hardLimitCents:faults.cap}:
      {costCents:quotas[name],runs:name==="tenant"?quotas.tenantRuns:quotas.workspaceRuns};
    return {
      async findUniqueOrThrow({where}:Row){
        assert.deepEqual(where,key);
        if(faults.missing===name)throw Error("fixture_missing_quota");
        return snapshot();
      },
      async update({where,data}:Row){
        assert.deepEqual(where,key);
        if(name==="plan")state.quota+=data.monthUsageCents.increment;
        else {
          quotas[name]+=data.costCents.increment;
          if(name==="tenant")quotas.tenantRuns+=data.runs.increment;
          else quotas.workspaceRuns+=data.runs.increment;
        }
        if(faults.fail===name)throw Error("fixture_quota_update");
        return snapshot();
      }
    };
  }
  tx.planQuota=quota("plan",{projectId:s.workspaceId});
  tx.tenantQuotaUsage=quota("tenant",{tenant_quota_usage_cycle_unique:{...cycle,tenantId:s.tenantId}});
  tx.workspaceQuotaUsage=quota("workspace",{workspace_quota_usage_cycle_unique:{...cycle,tenantId:s.tenantId,workspaceId:s.workspaceId}});
  // Serialize simulated transactions only. No database-level contention is asserted.
  let tail=Promise.resolve();
  const db={async $transaction<T>(fn:(t:typeof x.f.tx)=>Promise<T>,opts?:{isolationLevel?:string}){
    let release!:()=>void;
    const old=tail;tail=new Promise<void>(r=>{release=r});await old;
    const before=structuredClone(state),prior=structuredClone(quotas);
    if(opts)flags.serializable=opts.isolationLevel==="Serializable";
    try{return await x.f.transaction(fn)}
    catch(err){Object.assign(state,before);Object.assign(quotas,prior);throw err}
    finally{release()}
  }} as unknown as Debit[0];
  const verify:P1VerifySettlement=async(t,scope,id,m)=>
    t===x.f.tx&&scope===s&&flags.verify&&(m.cents===0?id.startsWith("zero-"):id===p1EffectId(s,"debit"))&&
    state.quota===m.cents&&quotas.tenant===m.cents&&quotas.workspace===m.cents&&
    quotas.tenantRuns===Number(m.cents>0)&&quotas.workspaceRuns===Number(m.cents>0);
  const settle=()=>settleP1Debit(db,s,gate,seal,verify);
  const review=(command=String(x.state.history.at(-1)!.command_id),seq=BigInt(x.state.history.at(-1)!.sequence))=>
    reviewP1Interruption(db,s,gate,command,seq);
  const observe=(kind:Observe[2],proof?:Observe[4])=>reconcileP1Observation(db,s,kind,gate,
    proof??(async(_t,_s,_k,fingerprint)=>{flags.observeCalls++;return {fingerprint,ref:"local-proof"}}));
  const policy=prepareP1WorkerPolicy(async()=>({allowed:true,criticality:"low",validUntil:new Date(Date.now()+60000)}),
    async()=>x.flags.legacy,gate);
  const inspect=()=>policy(x.db,x.data as Parameters<typeof policy>[1],s,x.delivery,()=>x.flags.owner);
  async function start(){
    const c=await inspect();
    if(c==="terminal"||!c.isP1||!c.finish||!c.beforeEffect)throw Error("fixture_policy");
    const lease=await reserveRunExecution(x.db,structuredClone(x.run()) as Parameters<typeof reserveRunExecution>[1],()=>{},c);
    try{await lease.start()}catch(e){await lease.close();throw e}
    const finish=(status:"success"|"error"|"blocked"="success",costCents=11)=>c.finish!({...s,status},{costCents});
    return {lease,finish,before:c.beforeEffect};
  }
  async function complete(status:"success"|"error"|"blocked"="success",cents=11){
    const a=await start();
    try{await a.finish(status,cents)}finally{await a.lease.close()}
  }
  const list=()=>inspectP1Effects(x.f.tx,s);
  return {db,seal,verify,zero,quotas,faults,review,fingerprint,x,s,state,flags,usage,settle,observe,inspect,start,complete,list,gate};
}
