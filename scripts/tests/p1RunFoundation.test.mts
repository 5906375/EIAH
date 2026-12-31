// Run in a dedicated Node 22.17+ test process with tsx. This suite never opens a database.
import {test, after} from "node:test";
import {registerHooks} from "node:module";
import assert from "node:assert/strict";
import {fixture,input,scope,type Input} from "./support/p1FoundationFixture.mjs";
import {createP1Run,createP1RunInTx,inspectP1OriginInTx,persistP1RunTransitionInTx,
  persistP1RunTransition} from "../../apps/api/src/services/p1RunTransitionPersistence.js";

// Replace only the lazy Run factory. Keep P1 persistence, canonicalization and history reconstruction real.
const shim="data:text/javascript,"+encodeURIComponent(
  "export const createRunRecord = params => params.prisma.fixtureCreate(params);");
const hook=registerHooks({
  resolve(specifier,context,next){
    if(specifier==="./runs.js" && context.parentURL?.split("?")[0]?.endsWith("/services/p1RunTransitionPersistence.ts"))
      return {shortCircuit:true,url:shim};
    return next(specifier,context);
  }
});
after(()=>hook.deregister());
type F=ReturnType<typeof fixture>;
async function initialized(){
  const f=fixture();
  await createP1Run(f.db,input());
  return f;
}
const command=()=>({
  schemaVersion:"p1-run-transition-command.v1" as const,commandId:"next-1",...scope,expectedSequence:0,
  expected:{status:"pending",finishedAt:null},next:{status:"running",finishedAt:null},
  committedAt:"2026-01-01T00:00:01.000Z",producerId:"worker",operationRef:"start",publish:null
});

test("P1-01 initial pending is atomic and ineligible",async()=>{
  const f=await initialized();
  assert.deepEqual(f.writes,["run","zero","marker"]);
  assert.equal(f.control.transactions,1);
  assert.equal(f.state.run?.approvalStatus,"not_required");
  const z=f.state.history[0]!;
  assert.equal(z.sequence,0n);assert.equal(z.previous_status,null);assert.equal(z.finished_at,null);
  assert.equal(z.declared_at.getTime(),f.state.run?.createdAt.getTime());
  assert.equal(z.command_id,f.state.markers[0]!.id);
  assert.match(z.command_digest,/^sha256:[0-9a-f]{64}$/);
  assert.equal(f.state.intents.length,0);
  const result=await inspectP1OriginInTx(f.tx,scope);
  assert.equal(result.mode,"p1");assert.equal(result.operationalEligibility,"blocked");
});
test("P1-02 awaiting approval cannot self-approve",async()=>{
  const f=fixture();
  const forged={...input(),status:"awaiting_approval",approvedBy:"other",approvalStatus:"approved",id:"other"} as Input;
  const result=await createP1Run(f.db,forged);
  assert.equal(result.operationalEligibility,"blocked");assert.equal(result.replayed,false);
  assert.equal(f.state.run?.approvalStatus,"pending");assert.equal(f.state.run?.approvedBy,null);
  assert.equal(f.state.history[0]!.status,"awaiting_approval");assert.equal(f.state.intents.length,0);
});
test("P1-03 caller transaction composes creation and transition",async()=>{
  const f=fixture();
  await f.transaction(async tx=>{
    await createP1RunInTx(tx,input());
    const result=await persistP1RunTransitionInTx(tx,command(),null);
    assert.equal(result.transition.sequence,1);assert.equal(result.operationalEligibility,"blocked");
    const check=await inspectP1OriginInTx(tx,scope);
    assert.ok(check.mode==="p1");assert.equal(check.lastSequence,1);
  });
  assert.equal(f.control.transactions,1);assert.equal(f.state.run?.status,"running");
});
test("P1-04 identical replay survives key reordering",async()=>{
  const f=await initialized();
  const r=await createP1Run(f.db,{...input(),request:{metadata:{b:2,a:1},prompt:"fixture"}});
  assert.equal(r.replayed,true);assert.equal(r.runId,scope.runId);
  assert.deepEqual(f.writes,["run","zero","marker"]);
});
test("P1-05 replay after a later transition does not reset status",async()=>{
  const f=await initialized();
  await persistP1RunTransition(f.db,command(),null);
  const r=await createP1Run(f.db,input());
  assert.equal(r.replayed,true);assert.equal(f.state.run?.status,"running");
  assert.equal(f.state.history.length,2);
});
test("P1-06 changed request conflicts",async()=>{
  const f=await initialized();
  await assert.rejects(createP1Run(f.db,{...input(),request:{prompt:"changed"}}),/p1_initial_command_conflict/);
  assert.equal(f.writes.length,3);
});
test("P1-07 no evidence remains unclassified despite request metadata",async()=>{
  const f=fixture();
  f.state.run={id:scope.runId,tenantId:scope.tenantId,workspaceId:scope.workspaceId,request:{metadata:{mode:"p1"}}};
  assert.deepEqual(await inspectP1OriginInTx(f.tx,scope),{mode:"unclassified",operationalEligibility:"blocked"});
  assert.deepEqual(f.writes,[]);
});
test("P1-08 existing history without marker cannot be initialized again",async()=>{
  const f=await initialized();f.state.markers=[];
  await assert.rejects(createP1Run(f.db,input()),/p1_initial_evidence_missing_or_concurrent/);
  assert.equal(f.writes.length,3);
});
test("P1-09 transaction client required",async()=>{
  const f=fixture();
  await assert.rejects(createP1RunInTx(f.db as unknown as F["tx"],input()),/interactive_transaction_required/);
  assert.deepEqual(f.writes,[]);
});
test("P1-10 rollback of caller transaction after creation",async()=>{
  const f=fixture();
  await assert.rejects(f.transaction(async tx=>{await createP1RunInTx(tx,input());throw Error("caller_aborted")}),/caller_aborted/);
  assert.deepEqual(f.state,fixture().state);
});
test("P1-11 CAS failure prevents history advance",async()=>{
  const f=await initialized();f.control.fail="cas";
  await assert.rejects(persistP1RunTransition(f.db,command(),null),/concurrent_state_conflict/);
  assert.equal(f.state.history.length,1);assert.equal(f.state.run?.status,"pending");
});
test("P1-12 replay of transition preserves a single intent",async()=>{
  const f=await initialized();
  const c={...command(),publish:{destination:"runQueue" as const,intentId:"i-1",payloadRef:"r-1"}};
  const a=await persistP1RunTransition(f.db,c,scope);
  const b=await persistP1RunTransition(f.db,c,scope);
  assert.equal(a.replayed,false);assert.equal(b.replayed,true);
  assert.equal(f.state.intents.length,1);assert.equal(f.state.history.length,2);
});

test("P1-13 reject invalid tenantId",async()=>{
  const f=fixture();
  const bad={...input(),tenantId:""} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-14 reject invalid workspaceId",async()=>{
  const f=fixture();
  const bad={...input(),workspaceId:" ws"} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-15 reject invalid agent",async()=>{
  const f=fixture();
  const bad={...input(),agent:""} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-16 reject invalid operationRef",async()=>{
  const f=fixture();
  const bad={...input(),operationRef:"x\ny"} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-17 reject invalid userId",async()=>{
  const f=fixture();
  const bad={...input(),userId:" "} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-18 reject invalid status",async()=>{
  const f=fixture();
  const bad={...input(),status:"running"} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-19 reject invalid requireCanonicalImobAction",async()=>{
  const f=fixture();
  const bad={...input(),requireCanonicalImobAction:"yes"} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-20 reject invalid request",async()=>{
  const f=fixture();
  const bad={...input(),request:[]} as unknown as Input;
  await assert.rejects(createP1Run(f.db,bad),/invalid_p1_initial_input/);
  assert.deepEqual(f.writes,[]);
});

test("P1-21 block inconsistent missing zero",async()=>{
  const f=await initialized();
  f.state.history=[];
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-22 block inconsistent missing marker",async()=>{
  const f=await initialized();
  f.state.markers=[];
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-23 block inconsistent duplicate evidence",async()=>{
  const f=await initialized();
  f.state.markers.push(f.state.markers[0]!);
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-24 block inconsistent initial sequence",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.sequence=1n;
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-25 block inconsistent producer",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.producer_id="other";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-26 block inconsistent previous state",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.previous_status="pending";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-27 block inconsistent initial time",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.declared_at=new Date(0);
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_p1_origin/);
  assert.equal(f.writes.length,3);
});

test("P1-28 block inconsistent digest",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.command_digest="other";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/p1_origin_evidence_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-29 block inconsistent marker hash",async()=>{
  const f=await initialized();
  f.state.markers[0]!.metadata.inputHash="0".repeat(64);
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/p1_origin_evidence_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-30 block inconsistent operation substitution",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.operation_ref="op-02";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/p1_origin_evidence_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-31 block inconsistent current status",async()=>{
  const f=await initialized();
  f.state.run!.status="running";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/current_run_state_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-32 block inconsistent history tenant",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.tenant_id="other";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_transition_identity/);
  assert.equal(f.writes.length,3);
});

test("P1-33 block inconsistent history workspace",async()=>{
  const f=await initialized();
  const z=f.state.history[0]!; z.workspace_id="other";
  await assert.rejects(inspectP1OriginInTx(f.tx,scope),/invalid_transition_identity/);
  assert.equal(f.writes.length,3);
});

test("P1-34 isolate tenantId",async()=>{
  const f=await initialized();
  await assert.rejects(inspectP1OriginInTx(f.tx,{...scope,tenantId:"other"}),/run_scope_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-35 isolate workspaceId",async()=>{
  const f=await initialized();
  await assert.rejects(inspectP1OriginInTx(f.tx,{...scope,workspaceId:"other"}),/run_scope_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-36 isolate runId",async()=>{
  const f=await initialized();
  await assert.rejects(inspectP1OriginInTx(f.tx,{...scope,runId:"other"}),/run_scope_mismatch/);
  assert.equal(f.writes.length,3);
});

test("P1-37 rollback on run failure",async()=>{
  const f=fixture();f.control.fail="run";
  await assert.rejects(createP1Run(f.db,input()),/fixture_run/);
  assert.deepEqual(f.state,fixture().state);
});

test("P1-38 rollback on zero failure",async()=>{
  const f=fixture();f.control.fail="zero";
  await assert.rejects(createP1Run(f.db,input()),/fixture_zero/);
  assert.deepEqual(f.state,fixture().state);
});

test("P1-39 rollback on marker failure",async()=>{
  const f=fixture();f.control.fail="marker";
  await assert.rejects(createP1Run(f.db,input()),/fixture_marker/);
  assert.deepEqual(f.state,fixture().state);
});

test("P1-40 restore initial state on transition failure",async()=>{
  const f=await initialized();const initial=structuredClone(f.state);f.control.fail="transition";
  const c={...command(),publish:{destination:"runQueue" as const,intentId:"i-1",payloadRef:"r-1"}};
  await assert.rejects(persistP1RunTransition(f.db,c,scope),/fixture_transition/);
  assert.deepEqual(f.state,initial);
});

test("P1-41 restore initial state on intent failure",async()=>{
  const f=await initialized();const initial=structuredClone(f.state);f.control.fail="intent";
  const c={...command(),publish:{destination:"runQueue" as const,intentId:"i-1",payloadRef:"r-1"}};
  await assert.rejects(persistP1RunTransition(f.db,c,scope),/fixture_intent/);
  assert.deepEqual(f.state,initial);
});
