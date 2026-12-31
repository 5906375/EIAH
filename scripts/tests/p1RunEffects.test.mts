import {test,after} from "node:test";
import assert from "node:assert/strict";
import {isolate} from "./support/p1OutboxFixture.mjs";
import {effects} from "./support/p1EffectsFixture.mjs";
import {p1EffectId,reserveP1Effect,stageP1Finish} from "../../apps/api/src/services/p1RunEffects.js";
import {scope} from "./support/p1FoundationFixture.mjs";
const restore=isolate();
after(restore);
const denied=/RUN_P1_EFFECT_RECONCILIATION_REQUIRED/;
const digest="a".repeat(64);
import {readFile} from "node:fs/promises";
const sourceText=(name:string)=>readFile(new URL("../../apps/api/src/"+name+".ts",import.meta.url),"utf8");
test("P1E-01 stable identity",async()=>{
  const k=p1EffectId(scope,"debit");assert.match(k,/^p1fx-[a-f0-9]{64}$/);assert.equal(k,p1EffectId({...scope},"debit"));assert.notEqual(k,p1EffectId(scope,"action"));
});
test("P1E-02 isolate tenantId",async()=>{
  assert.notEqual(p1EffectId(scope,"action"),p1EffectId({...scope,tenantId:"other"},"action"));assert.throws(()=>p1EffectId({...scope,tenantId:" "},"action"),denied);
});
test("P1E-03 isolate workspaceId",async()=>{
  assert.notEqual(p1EffectId(scope,"action"),p1EffectId({...scope,workspaceId:"other"},"action"));assert.throws(()=>p1EffectId({...scope,workspaceId:" "},"action"),denied);
});
test("P1E-04 isolate runId",async()=>{
  assert.notEqual(p1EffectId(scope,"action"),p1EffectId({...scope,runId:"other"},"action"));assert.throws(()=>p1EffectId({...scope,runId:" "},"action"),denied);
});
test("P1E-05 one attempt action",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("action");
    await assert.rejects(a.before("action"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="action"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-06 one attempt executor",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("executor");
    await assert.rejects(a.before("executor"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="executor"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-07 one attempt mcp",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("mcp");
    await assert.rejects(a.before("mcp"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="mcp"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-08 one attempt publish-action",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("publish-action");
    await assert.rejects(a.before("publish-action"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="publish-action"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-09 one attempt capability",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("capability");
    await assert.rejects(a.before("capability"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="capability"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-10 one attempt orchestrator",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("orchestrator");
    await assert.rejects(a.before("orchestrator"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="orchestrator"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-11 one attempt memory",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("memory");
    await assert.rejects(a.before("memory"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="memory"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-12 one attempt scl",async()=>{
  const f=await effects(),a=await f.start();
  try{
    
    await a.before("scl");
    await assert.rejects(a.before("scl"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="scl"&&v.state==="uncertain").length,1);
    await a.finish();
  }finally{await a.lease.close()}
});
test("P1E-13 one attempt ativo",async()=>{
  const f=await effects(),a=await f.start();
  try{
    await a.finish();
    await a.before("ativo");
    await assert.rejects(a.before("ativo"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="ativo"&&v.state==="uncertain").length,1);
    
  }finally{await a.lease.close()}
});
test("P1E-14 one attempt imob",async()=>{
  const f=await effects(),a=await f.start();
  try{
    await a.finish();
    await a.before("imob");
    await assert.rejects(a.before("imob"),denied);
    assert.equal((await f.list()).filter(v=>v.kind==="imob"&&v.state==="uncertain").length,1);
    
  }finally{await a.lease.close()}
});
test("P1E-15 ownership lost",async()=>{
  const f=await effects(),a=await f.start();
  const old=f.x.receipts()[1]!.metadata.binding;
  try{f.x.flags.owner=false;await assert.rejects(a.before("action"),/OWNERSHIP_LOST/);assert.deepEqual(await f.list(),[])}
  finally{f.x.flags.owner=true;f.x.flags.locked=true;f.flags.allow=true;f.x.receipts()[1]!.metadata.binding=old;try{await a.finish()}finally{await a.lease.close()}}
});
test("P1E-16 expired lease",async()=>{
  const f=await effects(),a=await f.start();
  const old=f.x.receipts()[1]!.metadata.binding;
  try{f.x.flags.locked=false;await assert.rejects(a.before("action"),/LEASE_LOST/);assert.deepEqual(await f.list(),[])}
  finally{f.x.flags.owner=true;f.x.flags.locked=true;f.flags.allow=true;f.x.receipts()[1]!.metadata.binding=old;try{await a.finish()}finally{await a.lease.close()}}
});
test("P1E-17 gate revoked",async()=>{
  const f=await effects(),a=await f.start();
  const old=f.x.receipts()[1]!.metadata.binding;
  try{f.flags.allow=false;await assert.rejects(a.before("action"),denied);assert.deepEqual(await f.list(),[])}
  finally{f.x.flags.owner=true;f.x.flags.locked=true;f.flags.allow=true;f.x.receipts()[1]!.metadata.binding=old;try{await a.finish()}finally{await a.lease.close()}}
});
test("P1E-18 receipt changed",async()=>{
  const f=await effects(),a=await f.start();
  const old=f.x.receipts()[1]!.metadata.binding;
  try{f.x.receipts()[1]!.metadata.binding="changed";await assert.rejects(a.before("action"),/RECEIPT_CONFLICT/);assert.deepEqual(await f.list(),[])}
  finally{f.x.flags.owner=true;f.x.flags.locked=true;f.flags.allow=true;f.x.receipts()[1]!.metadata.binding=old;try{await a.finish()}finally{await a.lease.close()}}
});
test("P1E-19 legacy remains separate",async()=>{
  const f=await effects();f.x.legacy();f.x.flags.legacy=true;const c=await f.inspect();assert.ok(c!=="terminal"&&!c.isP1&&!c.beforeEffect);assert.deepEqual(await f.list(),[]);
});
test("P1E-20 running redelivery is refused",async()=>{
  const f=await effects(),a=await f.start();try{await assert.rejects(f.inspect(),/RUN_EXECUTION_RECONCILIATION_REQUIRED/);await a.finish()}finally{await a.lease.close()}
});
test("P1E-21 rollback finish and due rows",async()=>{
  const f=await effects(),a=await f.start();
  try{f.x.control.fault="confirmWrite";await assert.rejects(a.finish(),/write_failed/);
    assert.equal(f.x.run().status,"running");assert.deepEqual(await f.list(),[]);
    f.x.control.fault="";await a.finish();assert.equal((await f.list()).length,2)
  }finally{await a.lease.close()}
});
test("P1E-22 negative cents rolled back",async()=>{
  const f=await effects();await assert.rejects(stageP1Finish(f.x.f.tx,f.s,"cmd","success",-1),denied);assert.deepEqual(await f.list(),[]);
});
test("P1E-23 terminal replay pending review",async()=>{
  const f=await effects();await f.complete();await assert.rejects(f.inspect(),denied);assert.equal(f.x.run().status,"success");assert.equal(f.x.state.history.length,4);
});
test("P1E-24 blocked charge due",async()=>{
  const f=await effects();await f.complete("blocked");assert.equal(await f.settle(),"confirmed");
});
test("P1E-25 error review only",async()=>{
  const f=await effects();await f.complete("error",0);assert.deepEqual((await f.list()).map(v=>v.kind),["post-review"]);await assert.rejects(f.settle(),denied);
});
test("P1E-26 zero success stays pending",async()=>{
  const f=await effects();await f.complete("success",0);await assert.rejects(f.settle(),denied);await assert.rejects(f.observe("post-review"),denied);assert.equal(f.flags.writeCalls,0);
});
test("P1E-27 no proof no repeat",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  assert.equal(await f.observe("action",async()=>null),"reconciliation_required");assert.equal((await f.list())[0]!.state,"uncertain");
});
test("P1E-28 proof and replay",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  assert.equal(await f.observe("action"),"reconciled");assert.equal(await f.observe("action"),"already_confirmed");assert.equal(f.flags.observeCalls,1);
});
test("P1E-29 reject wrong fingerprint",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  await assert.rejects(f.observe("action",async()=>({ref:"ok",fingerprint:"bad"})),denied);
});
test("P1E-30 reject blank proof",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  await assert.rejects(f.observe("action",async(_t,_s,_k,fingerprint)=>({ref:" ",fingerprint})),denied);
});
test("P1E-31 revoked after observation",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  f.flags.revokeAt=f.flags.checks+2;await assert.rejects(f.observe("action"),denied);assert.equal((await f.list())[0]!.state,"uncertain");
});
test("P1E-32 tampered scope",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  f.x.state.markers.find(r=>r.id===p1EffectId(f.s,"action")+"-attempt")!.workspaceId="other";await assert.rejects(f.list(),denied);
});
test("P1E-33 replay after full reconciliation",async()=>{
  const f=await effects(),a=await f.start();
  try{await a.before("action");await a.finish()}finally{await a.lease.close()}
  await f.settle();await assert.rejects(f.observe("post-review"),denied);await f.observe("action");await f.observe("post-review");assert.equal(await f.inspect(),"terminal");assert.equal(f.x.state.history.length,4);
});
test("P1E-34 late attempt after review",async()=>{
  const f=await effects();await f.complete();await f.settle();await f.observe("post-review");await assert.rejects(reserveP1Effect(f.x.f.tx,f.s,"ativo","finish",digest,f.gate),denied);
});
test("P1E-35 serialized replay only one debit",async()=>{
  const f=await effects();await f.complete();assert.deepEqual(await Promise.all([f.settle(),f.settle()]),["confirmed","already_confirmed"]);assert.equal(f.state.quota,11);assert.equal(f.state.rows.length,1);assert.equal(f.flags.writeCalls,1);assert.ok(f.flags.serializable);
});
test("P1E-36 active lease",async()=>{
  const f=await effects();await f.complete();f.flags.busy=true;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-37 gate denied",async()=>{
  const f=await effects();await f.complete();f.flags.allow=false;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-38 command mismatch",async()=>{
  const f=await effects();await f.complete();f.x.state.history.at(-1)!.command_id="other";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-39 producer mismatch",async()=>{
  const f=await effects();await f.complete();f.x.state.history.at(-1)!.producer_id="other";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-40 cost mismatch",async()=>{
  const f=await effects();await f.complete();f.x.run().costCents=99;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-41 no usage",async()=>{
  const f=await effects();await f.complete();f.usage.length=0;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-42 negative usage",async()=>{
  const f=await effects();await f.complete();f.usage[0]!.amountCents=-1;f.usage[1]!.amountCents=12;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-43 mixed currency",async()=>{
  const f=await effects();await f.complete();f.usage[0]!.currency="USD";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-44 wrong sum",async()=>{
  const f=await effects();await f.complete();f.usage[0]!.amountCents=12;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-45 existing debit without proof",async()=>{
  const f=await effects();await f.complete();f.state.rows.push({id:"unknown"});await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,0);assert.equal(f.state.quota,0);
});
test("P1E-46 rollback quota verification",async()=>{
  const f=await effects();await f.complete();f.flags.verify=false;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-47 rollback authority revoked",async()=>{
  const f=await effects();await f.complete();f.flags.revokeAt=2;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-48 rollback writer interrupted",async()=>{
  const f=await effects();await f.complete();f.flags.failAfterWrite=true;await assert.rejects(f.settle(),/fixture_after_write/);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-49 rollback receipt write",async()=>{
  const f=await effects();await f.complete();f.x.control.fault="confirmWrite";await assert.rejects(f.settle(),/write_failed/);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-50 rollback wrong workspaceId",async()=>{
  const f=await effects();await f.complete();f.flags.damage="workspaceId";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-51 rollback wrong amountCents",async()=>{
  const f=await effects();await f.complete();f.flags.damage="amountCents";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-52 rollback wrong currency",async()=>{
  const f=await effects();await f.complete();f.flags.damage="currency";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-53 rollback wrong requestId",async()=>{
  const f=await effects();await f.complete();f.flags.damage="requestId";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-54 rollback wrong id",async()=>{
  const f=await effects();await f.complete();f.flags.damage="id";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);assert.deepEqual(f.state,{rows:[],quota:0});assert.equal((await f.list()).find(v=>v.kind==="debit")!.state,"pending");
});
test("P1E-55 receipt with missing debit",async()=>{
  const f=await effects();await f.complete();await f.settle();f.state.rows.length=0;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);
});
test("P1E-56 no reissue on changed quota",async()=>{
  const f=await effects();await f.complete();await f.settle();f.state.quota=0;await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);
});
test("P1E-57 worker billing separation structural",async()=>{
  const source=await sourceText("workers/runWorker");
  assert.match(source,/control\?\.isP1\s*\?\s*false\s*:\s*await chargeRun\(/);
  assert.match(source,/!deferDebit && typeof derivedCostCents/);
});
test("P1E-58 billing entry points structural",async()=>{
  const source=await sourceText("services/billing");
  for(const name of ["chargeRunFromBreakdown","chargeRun"]){
    const i=source.indexOf("export async function "+name+"(");assert.ok(i>=0);
    const part=source.slice(i).split("\nexport ")[0]!;
    const deny=part.indexOf("RUN_P1_TRANSACTIONAL_DEBIT_REQUIRED");
    assert.ok(deny>0 && part.indexOf("client.run.findUnique(")>deny);
  }
});
test("P1E-59 worker boundaries structural",async()=>{
  const source=await sourceText("workers/runWorker");
  for(const kind of ["action","executor","mcp","publish-action","capability","orchestrator","memory","scl","ativo","imob"]){
    assert.ok(source.includes('guardP1Effect("'+kind+'")'));
  }
  assert.match(source,/if \(control\?\.isP1\) throw error;/);
});
test("P1E-60 transaction order structural",async()=>{
  const source=await sourceText("services/p1RunTransitionPersistence");
  const i=source.indexOf("async finish(params,fields)");assert.ok(i>=0);
  const part=source.slice(i);
  const update=part.indexOf("await tx.run.update("),due=part.indexOf("await stageP1Finish(");
  assert.ok(update>0 && due>update && part.indexOf("await lock(tx,id)",due)>due);
});
