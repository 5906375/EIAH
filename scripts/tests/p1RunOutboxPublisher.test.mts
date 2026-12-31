import {test,after} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {isolate,setup} from "./support/p1OutboxFixture.mjs";
import {persistP1RunTransition} from "../../apps/api/src/services/p1RunTransitionPersistence.js";

const restore=isolate();
after(restore);
type F=Awaited<ReturnType<typeof setup>>;
function pristine(x:F){
  assert.equal(x.control.sends,0);
  assert.equal(x.row().attempts,0);
  assert.equal(x.row().state,"pending");
  assert.equal(x.row().published_at,null);
  assert.equal(x.receipts().length,0);
}
function uncertain(x:F){
  assert.equal(x.row().attempts,1);
  assert.equal(x.row().state,"pending");
  assert.equal(x.row().published_at,null);
  assert.deepEqual(x.receipts().map(m=>m.eventType),["run.p1.publish.attempt.v1"]);
}
function confirmed(x:F){
  assert.equal(x.control.sends,1);
  assert.equal(x.control.violation,false);
  assert.equal(x.row().state,"published");
  assert.equal(x.row().attempts,1);
  assert.ok(x.row().published_at instanceof Date);
  const records=x.receipts();
  assert.deepEqual(records.map(m=>m.eventType),["run.p1.publish.attempt.v1","run.p1.publish.confirmed.v1"]);
  assert.deepEqual(records[0]!.metadata,records[1]!.metadata);
  assert.equal(records[1]!.metadata.attemptRef,x.control.job?.data.p1AttemptRef);
  assert.doesNotMatch(JSON.stringify(records),/private-fixture/);
}
async function lost(){
  const x=await setup();
  x.control.fault="ack";
  assert.equal((await x.invoke()).status,"reconciliation_required");
  uncertain(x);
  x.control.fault="";
  return x;
}

test("PUB-01 deterministic identity and two authority reads",async()=>{
  const x=await setup();
  const r=await x.invoke();
  assert.equal(r.status,"published");
  assert.equal(r.jobId,"p1-run-"+createHash("sha256").update(JSON.stringify([
    "v1",x.target.tenantId,x.target.workspaceId,x.target.runId,x.command.commandId,x.target.intentId])).digest("hex"));
  assert.equal(x.control.grants,2);confirmed(x);
});

test("PUB-02 different command different job",async()=>{
  const a=await setup(),b=await setup({},{},"dispatch-2");
  assert.notEqual((await a.invoke()).jobId,(await b.invoke()).jobId);confirmed(a);confirmed(b);
});

test("PUB-03 published replay without queue read",async()=>{
  const x=await setup();await x.invoke();
  const n=x.control.reads;
  assert.equal((await x.invoke()).status,"already_published");
  assert.equal(x.control.reads,n);confirmed(x);
});

test("PUB-04 transition replay follows persisted state",async()=>{
  const x=await setup();
  assert.equal((await x.replay()).publishIntent?.state,"pending");await x.invoke();
  const r=await x.replay();assert.equal(r.replayed,true);assert.equal(r.publishIntent?.state,"published");
  assert.equal(x.f.state.history.length,2);confirmed(x);
});

test("PUB-05 unknown state",async()=>{
  const x=await setup();x.row().state="sent";await assert.rejects(x.replay(),/invalid_persisted_publish_state/);assert.equal(x.control.sends,0);
});

test("PUB-06 pending with date",async()=>{
  const x=await setup();x.row().published_at=new Date();await assert.rejects(x.replay(),/invalid_persisted_publish_state/);assert.equal(x.control.sends,0);
});

test("PUB-07 published without date",async()=>{
  const x=await setup();x.row().state="published";await assert.rejects(x.replay(),/invalid_persisted_publish_state/);assert.equal(x.control.sends,0);
});

test("PUB-08 isolate tenantId",async()=>{
  const x=await setup();await assert.rejects(x.invoke({tenantId:"elsewhere"}),/run_scope_mismatch|scoped_row_missing/);pristine(x);
});

test("PUB-09 isolate workspaceId",async()=>{
  const x=await setup();await assert.rejects(x.invoke({workspaceId:"elsewhere"}),/run_scope_mismatch|scoped_row_missing/);pristine(x);
});

test("PUB-10 isolate runId",async()=>{
  const x=await setup();await assert.rejects(x.invoke({runId:"elsewhere"}),/run_scope_mismatch|scoped_row_missing/);pristine(x);
});

test("PUB-11 isolate intentId",async()=>{
  const x=await setup();await assert.rejects(x.invoke({intentId:"elsewhere"}),/run_scope_mismatch|scoped_row_missing/);pristine(x);
});

test("PUB-12 payload rejects agent",async()=>{
  const x=await setup({agent:"wrong"});await assert.rejects(x.invoke(),/payload_mismatch/);pristine(x);
});

test("PUB-13 payload rejects userId",async()=>{
  const x=await setup({userId:"wrong"});await assert.rejects(x.invoke(),/payload_mismatch/);pristine(x);
});

test("PUB-14 payload rejects prompt",async()=>{
  const x=await setup({prompt:"different"});await assert.rejects(x.invoke(),/payload_mismatch/);pristine(x);
});

test("PUB-15 payload rejects metadata",async()=>{
  const x=await setup({metadata:{a:3}});await assert.rejects(x.invoke(),/payload_mismatch/);pristine(x);
});

test("PUB-16 payload rejects approvalStatus",async()=>{
  const x=await setup({approvalStatus:"approved"});await assert.rejects(x.invoke(),/payload_mismatch/);pristine(x);
});

test("PUB-17 payload rejects p1AttemptRef",async()=>{
  const x=await setup({p1AttemptRef:"injected"});await assert.rejects(x.invoke(),/payload_mismatch/);pristine(x);
});

test("PUB-18 grant denied",async()=>{
  const x=await setup();x.control.denyAt=1;await assert.rejects(x.invoke(),/grant_required/);pristine(x);
});

test("PUB-19 grant expired",async()=>{
  const x=await setup();x.control.expires=-1;await assert.rejects(x.invoke(),/grant_required/);pristine(x);
});

test("PUB-20 approval pending",async()=>{
  const x=await setup();x.run().approvalStatus="pending";await assert.rejects(x.invoke(),/not_eligible/);pristine(x);
});

test("PUB-21 approval rejected",async()=>{
  const x=await setup();x.run().approvalStatus="rejected";await assert.rejects(x.invoke(),/not_eligible/);pristine(x);
});

test("PUB-22 missing approval proof",async()=>{
  const x=await setup();x.run().approvalStatus="approved";await assert.rejects(x.invoke(),/authority_denied/);pristine(x);
});

test("PUB-23 origin missing",async()=>{
  const x=await setup();x.f.state.markers.length=0;await assert.rejects(x.invoke(),/invalid_p1_origin/);pristine(x);
});

test("PUB-24 digest changed",async()=>{
  const x=await setup();x.f.state.history[1]!.command_digest="invalid";await assert.rejects(x.invoke(),/command_id_reused_with_different_payload/);pristine(x);
});

test("PUB-25 outbox mutated",async()=>{
  const x=await setup();x.row().payload.prompt="tampered";await assert.rejects(x.invoke(),/command_id_reused_with_different_payload|persisted_intent_mismatch/);pristine(x);
});

test("PUB-26 wrong destination",async()=>{
  const x=await setup();x.row().destination="other";await assert.rejects(x.invoke(),/invalid_intent/);pristine(x);
});

test("PUB-27 claim lost",async()=>{
  const x=await setup();x.control.fault="claimCAS";await assert.rejects(x.invoke(),/claim_conflict/);pristine(x);
});

test("PUB-28 attempt write failure rolls back",async()=>{
  const x=await setup();x.control.fault="attemptWrite";await assert.rejects(x.invoke(),/write_failed/);pristine(x);
});

test("PUB-29 confirmation required",async()=>{
  const x=await setup({},{requiresConfirmation:true});await assert.rejects(x.invoke(),/authority_denied/);pristine(x);
});

test("PUB-30 unresolved criticality",async()=>{
  const x=await setup({},{action:"demo"});x.control.criticality="unknown";await assert.rejects(x.invoke(),/grant_required/);pristine(x);
});

test("PUB-31 revoked grant",async()=>{
  const x=await setup();x.control.denyAt=2;
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciliation_required");assert.equal(x.control.sends,0);
});

test("PUB-32 changed revision",async()=>{
  const x=await setup();x.control.beforeRead=()=>{x.run().updatedAt=new Date("2026-01-01T00:00:02Z")};
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciliation_required");assert.equal(x.control.sends,0);
});

test("PUB-33 observation unavailable",async()=>{
  const x=await setup();x.control.fault="read";
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciliation_required");assert.equal(x.control.sends,0);
});

test("PUB-34 recover confirmCAS",async()=>{
  const x=await setup();x.control.fault="confirmCAS";
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciled");confirmed(x);
});

test("PUB-35 recover confirmWrite",async()=>{
  const x=await setup();x.control.fault="confirmWrite";
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciled");confirmed(x);
});

test("PUB-36 recover ack",async()=>{
  const x=await setup();x.control.fault="ack";
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);
  x.control.fault="";assert.equal((await x.invoke()).status,"reconciled");confirmed(x);
});

test("PUB-37 interruption before acceptance",async()=>{
  const x=await setup();x.control.fault="before";
  await x.invoke();x.control.fault="";
  assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-38 no redrive removed",async()=>{
  const x=await lost();x.control.job=null;assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-39 no redrive failed",async()=>{
  const x=await lost();x.control.job!.state="failed";assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-40 no redrive unknown",async()=>{
  const x=await lost();x.control.job!.state="unknown";assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-41 no redrive wrong attempt",async()=>{
  const x=await lost();x.control.job!.data.p1AttemptRef="obsolete";assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-42 no redrive wrong identity",async()=>{
  const x=await lost();x.control.job!.id="old";assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-43 no redrive different data",async()=>{
  const x=await lost();x.control.job!.data.prompt="wrong";assert.equal((await x.invoke()).status,"reconciliation_required");uncertain(x);assert.equal(x.control.sends,1);
});

test("PUB-44 matching completed",async()=>{
  const x=await lost();x.control.job!.state="completed";assert.equal((await x.invoke()).status,"reconciled");confirmed(x);
});

test("PUB-45 matching active",async()=>{
  const x=await lost();x.control.job!.state="active";assert.equal((await x.invoke()).status,"reconciled");confirmed(x);
});

test("PUB-46 matching delayed",async()=>{
  const x=await lost();x.control.job!.state="delayed";assert.equal((await x.invoke()).status,"reconciled");confirmed(x);
});

test("PUB-47 conflicting receipt",async()=>{
  const x=await lost();x.receipts()[0]!.metadata.binding="other";await assert.rejects(x.invoke(),/receipt_conflict/);assert.equal(x.control.sends,1);
});

test("PUB-48 published missing receipt",async()=>{
  const x=await setup();await x.invoke();x.f.state.markers.pop();await assert.rejects(x.invoke(),/receipt_missing/);assert.equal(x.control.sends,1);
});

test("PUB-49 distinct queue on recovery",async()=>{
  const x=await lost();x.port.queueName="other";await assert.rejects(x.invoke(),/receipt_conflict/);assert.equal(x.control.sends,1);
});

test("PUB-50 no fresh publication after history advances",async()=>{
  const x=await setup();
  await persistP1RunTransition(x.f.db,{...x.command,commandId:"advance",expectedSequence:1,
    committedAt:"2026-01-01T00:00:02.000Z",next:{status:"running",finishedAt:null},publish:null},null);
  await assert.rejects(x.invoke(),/publish_stale/);pristine(x);
});

test("PUB-51 competing invocations serialized model",async()=>{
  const x=await setup();
  const results=await Promise.all([x.invoke(),x.invoke(),x.invoke()]);
  assert.equal(results.filter(r=>r.status==="published").length,1);
  assert.equal(new Set(results.map(r=>r.jobId)).size,1);confirmed(x);
});

test("PUB-52 two recoveries one confirmation",async()=>{
  const x=await lost();
  await Promise.all([x.invoke(),x.invoke()]);confirmed(x);
  assert.equal((await x.invoke()).status,"already_published");
});
