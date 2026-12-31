// In-memory extension of the publisher fixture. No server, queue or application startup.
import assert from "node:assert/strict";
import {setup} from "./p1OutboxFixture.mjs";
import {scope} from "./p1FoundationFixture.mjs";
import {prepareP1WorkerPolicy} from "../../../apps/api/src/services/p1RunTransitionPersistence.js";
import {reserveRunExecution} from "../../../apps/api/src/services/runExecutionLease.js";
type Row=Record<string,any>;
type Reserve=Parameters<typeof reserveRunExecution>;
type Policy=Parameters<ReturnType<typeof prepareP1WorkerPolicy>>;
export async function scenario(early=false){
  const x=await setup();
  if(early)x.control.fault="ack";
  assert.equal((await x.invoke()).status,early?"reconciliation_required":"published");
  const job=x.control.job!;
  assert.ok(job);
  const data=structuredClone(job.data);
  const flags={owner:true,legacy:false,denied:0,grants:0,deferred:0,held:"",locked:true,
    failFields:false,inspections:0,expires:60000};
  const delivery={id:job.id,queueName:x.port.queueName,jobName:x.port.jobName,attempts:1,retained:true,
    async defer():Promise<never>{flags.deferred++;throw Error("simulated_defer")}};
  const tx=x.f.tx as unknown as Row;
  const state=x.f.state;
  const lookup=({where}:Row)=>{
    const h=state.history.find(r=>r.command_id===where.commandId);
    return h?{...h,commandId:h.command_id,runId:h.run_id,tenantId:h.tenant_id,workspaceId:h.workspace_id,
      producerId:h.producer_id,operationRef:h.operation_ref}:null;
  };
  tx.runStateTransition.findUnique=async(q:Row)=>lookup(q);
  tx.runStateTransition.findUniqueOrThrow=async(q:Row)=>{const row=lookup(q);assert.ok(row);return row};
  tx.runPublishOutbox.findFirst=async()=>state.intents[0]??null;
  tx.guardrailAuditLedger.findFirst=async()=>x.receipts()[0]??null;
  tx.run.findFirst=tx.run.findFirstOrThrow;
  tx.run.update=async({where,data:fields}:Row)=>{
    assert.equal(where.id,scope.runId);
    assert.equal(where.tenantId,scope.tenantId);
    assert.equal(where.workspaceId,scope.workspaceId);
    if(flags.failFields)throw Error("fixture_fields");
    return structuredClone(Object.assign(x.run(),fields));
  };
  const query=tx.$queryRaw.bind(tx),execute=tx.$executeRaw.bind(tx);
  const clock=()=>new Date(Math.max(Date.now(),Date.parse("2026-01-01T00:00:02Z")));
  tx.$queryRaw=async(parts:TemplateStringsArray,...v:unknown[])=>{
    const sql=parts.join("?").replace(/\s+/g," ");
    if(sql.includes("FROM run_execution_locks")){
      assert.deepEqual(v.slice(0,3),[scope.tenantId,scope.workspaceId,scope.runId]);
      assert.match(sql,/expires_at\s*>/);
      return flags.locked&&flags.held===v[3]?[{now:clock()}]:[];
    }
    if(sql.includes("SELECT clock_timestamp() AS now"))return [{now:clock()}];
    if(sql.includes("SELECT 1 AS present"))return state.history.length?[{present:1}]:[];
    return query(parts,...v);
  };
  tx.$executeRaw=async(parts:TemplateStringsArray,...v:unknown[])=>{
    const sql=parts.join("?").replace(/\s+/g," ");
    if(sql.includes("INSERT INTO run_execution_locks")){
      if(flags.held)return 0;
      flags.held=String(v[4]);return 1;
    }
    if(sql.includes("UPDATE run_execution_locks"))return flags.locked&&flags.held===v[3]?1:0;
    if(sql.includes("DELETE FROM run_execution_locks")){
      if(!flags.locked||flags.held!==v[3]||x.run().status==="running")return 0;
      flags.held="";return 1;
    }
    return execute(parts,...v);
  };
  const db={$executeRaw:tx.$executeRaw,async $transaction<T>(body:(t:typeof x.f.tx)=>Promise<T>){
    const held=flags.held;
    try{return await x.f.transaction(body)}catch(e){flags.held=held;throw e}
  }} as unknown as Reserve[0];
  const policy=prepareP1WorkerPolicy(async(_,input)=>{
    assert.equal(input.runId,scope.runId);
    assert.equal(input.commandId,x.command.commandId);
    flags.grants++;
    return {allowed:flags.denied!==flags.grants,criticality:"low",validUntil:new Date(clock().getTime()+flags.expires)};
  },async()=>flags.legacy);
  const inspect=(s=scope)=>policy(db,data as Policy[1],s,delivery,()=>flags.owner);
  const reserve=async()=>{
    const ctl=await inspect();
    if(ctl==="terminal"||!ctl.isP1||!ctl.finish)throw Error("expected_live_p1");
    const lease=await reserveRunExecution(db,structuredClone(x.run()) as Reserve[1],()=>{flags.inspections++},ctl);
    const finish=(status:"success"|"error"|"blocked"="success",fields:Row={costCents:11},s=scope)=>
      ctl.finish!({...s,status},fields);
    return {lease,finish};
  };
  const legacy=()=>{
    state.history.length=0;state.markers.length=0;state.intents.length=0;
    delivery.id="legacy";delete data.p1IntentJobId;delete data.p1AttemptRef;
  };
  return {...x,scope,db,data,delivery,flags,state,inspect,reserve,legacy};
}
