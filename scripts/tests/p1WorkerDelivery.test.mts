import {test,after} from "node:test";
import assert from "node:assert/strict";
import {isolate} from "./support/p1OutboxFixture.mjs";
import {scenario} from "./support/p1WorkerFixture.mjs";
import {inspectDelivery} from "../../apps/api/src/services/p1RunDelivery.js";

const restore=isolate();
after(restore);
type Case=Awaited<ReturnType<typeof scenario>>;
function unchanged(x:Case){
  assert.equal(x.run().status,"pending");
  assert.equal(x.run().finishedAt,null);
  assert.equal(x.state.history.length,2);
  assert.equal(x.control.sends,1);
}
test("P1W-01 real job id",async()=>{
  const x=await scenario();x.delivery.id="other";await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-02 transported job id",async()=>{
  const x=await scenario();x.data.p1IntentJobId="other";await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-03 missing reference",async()=>{
  const x=await scenario();delete x.data.p1AttemptRef;await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-04 malformed reference",async()=>{
  const x=await scenario();x.data.p1AttemptRef="bad";await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-05 other attempt",async()=>{
  const x=await scenario();x.data.p1AttemptRef="0".repeat(36);await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-06 attempt limit",async()=>{
  const x=await scenario();x.delivery.attempts=2;await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-07 retention",async()=>{
  const x=await scenario();x.delivery.retained=false;await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-08 other queue",async()=>{
  const x=await scenario();x.delivery.queueName="elsewhere";await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-09 other job name",async()=>{
  const x=await scenario();x.delivery.jobName="elsewhere";await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-10 altered prompt",async()=>{
  const x=await scenario();x.data.prompt="other";await assert.rejects(x.inspect(),/BINDING_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-11 additional payload",async()=>{
  const x=await scenario();x.data.extra=true;await assert.rejects(x.inspect(),/BINDING_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-12 missing attempt",async()=>{
  const x=await scenario();x.state.markers.splice(1,1);await assert.rejects(x.inspect(),/RECEIPT_REQUIRED/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-13 missing confirmation",async()=>{
  const x=await scenario();x.state.markers.pop();await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-14 other receipt scope",async()=>{
  const x=await scenario();x.receipts()[1]!.workspaceId="other";await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-15 wrong receipt event",async()=>{
  const x=await scenario();x.receipts()[1]!.eventType="wrong";await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-16 wrong binding",async()=>{
  const x=await scenario();x.receipts()[0]!.metadata.binding="other";await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-17 wrong digest",async()=>{
  const x=await scenario();x.receipts()[1]!.metadata.digest="other";await assert.rejects(x.inspect(),/RECEIPT_CONFLICT/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-18 lost ownership",async()=>{
  const x=await scenario();x.flags.owner=false;await assert.rejects(x.inspect(),/OWNERSHIP_LOST/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-19 no downgrade",async()=>{
  const x=await scenario();x.delivery.id="legacy";delete x.data.p1AttemptRef;delete x.data.p1IntentJobId;x.flags.legacy=true;await assert.rejects(x.inspect(),/DELIVERY_MISMATCH/);unchanged(x);assert.equal(x.flags.grants,0);
});
test("P1W-20 scope tenantId",async()=>{
  const x=await scenario();await assert.rejects(x.inspect({...x.scope,tenantId:"other"}),/run_scope_mismatch/);unchanged(x);
});
test("P1W-21 scope workspaceId",async()=>{
  const x=await scenario();await assert.rejects(x.inspect({...x.scope,workspaceId:"other"}),/run_scope_mismatch/);unchanged(x);
});
test("P1W-22 scope runId",async()=>{
  const x=await scenario();await assert.rejects(x.inspect({...x.scope,runId:"other"}),/run_scope_mismatch/);unchanged(x);
});
test("P1W-23 early then confirmed",async()=>{
  const x=await scenario(true);
  await assert.rejects(x.inspect(),/simulated_defer/);unchanged(x);
  assert.equal(x.flags.deferred,1);assert.equal(x.flags.grants,0);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciled");
  const ctl=await x.inspect();assert.ok(ctl!=="terminal"&&ctl.isP1);unchanged(x);
});
test("P1W-24 early divergent payload",async()=>{
  const x=await scenario(true);x.data.prompt="other";await assert.rejects(x.inspect(),/BINDING_MISMATCH/);assert.equal(x.flags.deferred,0);unchanged(x);
});
test("P1W-25 policy disabled",async()=>{
  const x=await scenario();await assert.rejects(inspectDelivery(x.db,x.data as Parameters<typeof inspectDelivery>[1],x.scope,x.delivery,()=>true),/RUN_P1_TRANSITION_REQUIRED/);unchanged(x);
});
test("P1W-26 unclassified denied",async()=>{
  const x=await scenario();x.legacy();await assert.rejects(x.inspect(),/LEGACY_ORIGIN_REQUIRED/);
});
test("P1W-27 legacy proof and revocation",async()=>{
  const x=await scenario();x.legacy();x.flags.legacy=true;
  const ctl=await x.inspect();assert.ok(ctl!=="terminal"&&!ctl.isP1);
  x.flags.legacy=false;await assert.rejects(ctl.check(x.f.tx,x.run() as Parameters<typeof ctl.check>[1],false,"held"),/LEGACY_ORIGIN_REQUIRED/);
});
test("P1W-28 legacy refuses attempt",async()=>{
  const x=await scenario();x.legacy();x.flags.legacy=true;x.data.p1AttemptRef="old";await assert.rejects(x.inspect(),/LEGACY_ORIGIN_REQUIRED/);
});
test("P1W-29 legacy refuses reserved prefix",async()=>{
  const x=await scenario();x.legacy();x.flags.legacy=true;x.delivery.id="p1-run-invalid";await assert.rejects(x.inspect(),/LEGACY_ORIGIN_REQUIRED/);
});
test("P1W-30 legacy refuses outbox",async()=>{
  const x=await scenario();x.legacy();x.flags.legacy=true;x.state.intents.push({id:"old"});await assert.rejects(x.inspect(),/LEGACY_ORIGIN_REQUIRED/);
});
test("P1W-31 legacy refuses receipt",async()=>{
  const x=await scenario();x.legacy();x.flags.legacy=true;x.state.markers.push({eventType:"run.p1.publish.attempt.v1"});await assert.rejects(x.inspect(),/LEGACY_ORIGIN_REQUIRED/);
});
test("P1W-32 reservation denied",async()=>{
  const x=await scenario();x.flags.denied=1;await assert.rejects(x.reserve(),/grant_required/);unchanged(x);assert.equal(x.flags.held,"");
});
test("P1W-33 expired grant",async()=>{
  const x=await scenario();x.flags.expires=-10000;await assert.rejects(x.reserve(),/grant_required|GRANT_EXPIRED/);unchanged(x);
});
test("P1W-34 second reservation",async()=>{
  const x=await scenario();const {lease}=await x.reserve();try{await assert.rejects(x.reserve(),/LOCK_OCCUPIED/);unchanged(x)}finally{await lease.close()}
});
test("P1W-35 start revoked grant",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.flags.denied=2;await assert.rejects(lease.start(),/grant_required/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-36 start revision",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.run().updatedAt=new Date(0);await assert.rejects(lease.start(),/REVISION_CHANGED/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-37 start receipt drift",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.receipts()[1]!.metadata.binding="changed";await assert.rejects(lease.start(),/RECEIPT_CONFLICT/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-38 start rollback history",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.f.control.fail="transition";await assert.rejects(lease.start(),/fixture_transition/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-39 start rollback fields",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.flags.failFields=true;await assert.rejects(lease.start(),/fixture_fields/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-40 start lost owner",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.flags.owner=false;await assert.rejects(lease.start(),/LEASE_LOST/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-41 start lost lock",async()=>{
  const x=await scenario();const {lease}=await x.reserve();
  try{x.flags.locked=false;await assert.rejects(lease.start(),/LEASE_LOST/);unchanged(x)}
  finally{x.flags.owner=true;x.flags.locked=true;await lease.close()}
});
test("P1W-42 finish and replay success",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{
    await lease.start();assert.equal(x.flags.inspections,2);assert.equal(x.flags.grants,2);
    await assert.rejects(lease.start(),/ALREADY_STARTED/);
    await assert.rejects(x.inspect(),/RECONCILIATION_REQUIRED/);
    await finish("success");assert.equal(x.run().status,"success");assert.equal(x.run().costCents,11);
    assert.deepEqual(x.state.history.map(r=>r.sequence),[0n,1n,2n,3n]);
    assert.deepEqual(x.state.history[3]!.finished_at,x.run().finishedAt);
    assert.equal(await x.inspect(),"terminal");assert.equal(x.control.sends,1);
    await assert.rejects(finish("error"),/FINISH_CONFLICT/);assert.equal(x.state.history.length,4);
  }finally{await lease.close()}assert.equal(x.flags.held,"");
});
test("P1W-43 finish and replay blocked",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{
    await lease.start();assert.equal(x.flags.inspections,2);assert.equal(x.flags.grants,2);
    await assert.rejects(lease.start(),/ALREADY_STARTED/);
    await assert.rejects(x.inspect(),/RECONCILIATION_REQUIRED/);
    await finish("blocked");assert.equal(x.run().status,"blocked");assert.equal(x.run().costCents,11);
    assert.deepEqual(x.state.history.map(r=>r.sequence),[0n,1n,2n,3n]);
    assert.deepEqual(x.state.history[3]!.finished_at,x.run().finishedAt);
    assert.equal(await x.inspect(),"terminal");assert.equal(x.control.sends,1);
    await assert.rejects(finish("error"),/FINISH_CONFLICT/);assert.equal(x.state.history.length,4);
  }finally{await lease.close()}assert.equal(x.flags.held,"");
});
test("P1W-44 finish and replay error",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{
    await lease.start();assert.equal(x.flags.inspections,2);assert.equal(x.flags.grants,2);
    await assert.rejects(lease.start(),/ALREADY_STARTED/);
    await assert.rejects(x.inspect(),/RECONCILIATION_REQUIRED/);
    await finish("error");assert.equal(x.run().status,"error");assert.equal(x.run().costCents,11);
    assert.deepEqual(x.state.history.map(r=>r.sequence),[0n,1n,2n,3n]);
    assert.deepEqual(x.state.history[3]!.finished_at,x.run().finishedAt);
    assert.equal(await x.inspect(),"terminal");assert.equal(x.control.sends,1);
    await assert.rejects(finish("error"),/FINISH_CONFLICT/);assert.equal(x.state.history.length,4);
  }finally{await lease.close()}assert.equal(x.flags.held,"");
});
test("P1W-45 before start blocked",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();try{await finish("blocked");assert.equal(await x.inspect(),"terminal");assert.equal(x.state.history.length,3)}finally{await lease.close()}
});
test("P1W-46 before start error",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();try{await finish("error");assert.equal(await x.inspect(),"terminal");assert.equal(x.state.history.length,3)}finally{await lease.close()}
});
test("P1W-47 no early success",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();try{await assert.rejects(finish(),/FINISH_REVISION/);unchanged(x)}finally{await lease.close()}
});
test("P1W-48 finish fields rollback",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{await lease.start();x.flags.failFields=true;await assert.rejects(finish(),/fixture_fields/);
    assert.equal(x.run().status,"running");assert.equal(x.state.history.length,3);assert.equal(x.run().finishedAt,null)}
  finally{x.flags.owner=true;x.flags.locked=true;await assert.rejects(lease.close(),/RECONCILIATION_REQUIRED/)}
});
test("P1W-49 finish history rollback",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{await lease.start();x.f.control.fail="transition";await assert.rejects(finish(),/fixture_transition/);
    assert.equal(x.run().status,"running");assert.equal(x.state.history.length,3);assert.equal(x.run().finishedAt,null)}
  finally{x.flags.owner=true;x.flags.locked=true;await assert.rejects(lease.close(),/RECONCILIATION_REQUIRED/)}
});
test("P1W-50 finish forbidden fields",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{await lease.start();;await assert.rejects(finish("success",{status:"pending"}),/INVALID_FINAL_FIELDS/);
    assert.equal(x.run().status,"running");assert.equal(x.state.history.length,3);assert.equal(x.run().finishedAt,null)}
  finally{x.flags.owner=true;x.flags.locked=true;await assert.rejects(lease.close(),/RECONCILIATION_REQUIRED/)}
});
test("P1W-51 finish wrong scope",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{await lease.start();;await assert.rejects(finish("error",{},{...x.scope,tenantId:"other"}),/FINISH_SCOPE/);
    assert.equal(x.run().status,"running");assert.equal(x.state.history.length,3);assert.equal(x.run().finishedAt,null)}
  finally{x.flags.owner=true;x.flags.locked=true;await assert.rejects(lease.close(),/RECONCILIATION_REQUIRED/)}
});
test("P1W-52 finish lost lock",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{await lease.start();x.flags.locked=false;await assert.rejects(finish(),/LEASE_LOST/);
    assert.equal(x.run().status,"running");assert.equal(x.state.history.length,3);assert.equal(x.run().finishedAt,null)}
  finally{x.flags.owner=true;x.flags.locked=true;await assert.rejects(lease.close(),/RECONCILIATION_REQUIRED/)}
});
test("P1W-53 finish lost ownership",async()=>{
  const x=await scenario();const {lease,finish}=await x.reserve();
  try{await lease.start();x.flags.owner=false;await assert.rejects(finish(),/OWNERSHIP_LOST/);
    assert.equal(x.run().status,"running");assert.equal(x.state.history.length,3);assert.equal(x.run().finishedAt,null)}
  finally{x.flags.owner=true;x.flags.locked=true;await assert.rejects(lease.close(),/RECONCILIATION_REQUIRED/)}
});
