import {test,after} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {sandbox,request,ingress,prepared} from "./support/p1CompositionFixture.mjs";
import {composeP1Pilot} from "../lib/p1RunComposition.js";
const restore=sandbox();
after(restore);
const source=()=>readFile(new URL("../lib/p1RunComposition.ts",import.meta.url),"utf8");

test("P1C-01 atomic pending intent only",async()=>{
  const a=await ingress();const r=await a.admit();assert.equal(r.replayed,false);assert.equal(a.f.control.transactions,1);assert.deepEqual(a.f.state.history.map(h=>h.sequence),[0n,1n]);assert.equal(a.f.state.intents.length,1);assert.equal(a.x.row().id,r.intentId);assert.equal(a.x.control.sends,0);assert.equal(r.operationalEligibility,"blocked");
});

test("P1C-02 stable replay",async()=>{
  const a=await ingress();const r=await a.admit();assert.deepEqual(await a.admit(),{...r,replayed:true});assert.equal(a.f.state.intents.length,1);assert.equal(a.f.state.history.length,2);
});

test("P1C-03 same operation divergent text",async()=>{
  const a=await ingress();await a.admit();await assert.rejects(a.pilot.admit({...request,prompt:"other"}),/initial_command_conflict/);assert.equal(a.f.state.intents.length,1);
});

test("P1C-04 lost intent never repaired",async()=>{
  const a=await ingress();await a.admit();a.f.state.intents.length=0;await assert.rejects(a.admit(),/PARTIAL_REPLAY/);assert.equal(a.f.state.intents.length,0);
});

test("P1C-05 payload extras never become authority",async()=>{
  const a=await ingress();const extra={...request,tenantId:"other",metadata:{action:"external"}};await a.pilot.admit(extra);assert.deepEqual(a.x.row().payload.metadata,{});assert.equal(a.x.row().payload.tenantId,a.config.tenantId);
});

test("P1C-06 empty prompt",async()=>{
  const a=await ingress();await assert.rejects(a.pilot.admit({...request,prompt:" "}),/PILOT_INPUT/);assert.equal(a.f.control.transactions,0);
});

test("P1C-07 missing seal reader",async()=>{
  const a=await ingress();assert.throws(()=>composeP1Pilot(a.db,a.config,{...a.ports,seal:null!}),/PILOT_PORTS/);
});

test("P1C-08 absent proof provider",async()=>{
  const a=await ingress();assert.throws(()=>composeP1Pilot(a.db,a.config,{...a.ports,proof:null!}),/PILOT_PORTS/);
});

test("P1C-09 rollback role",async()=>{
  const a=await ingress();a.flags.role="other";await assert.rejects(a.admit(),/PILOT_WRITER/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-10 rollback unsafe privileges",async()=>{
  const a=await ingress();a.flags.safe=false;await assert.rejects(a.admit(),/PILOT_WRITER/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-11 rollback missing protections",async()=>{
  const a=await ingress();a.flags.protect=false;await assert.rejects(a.admit(),/PILOT_WRITER/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-12 rollback authority",async()=>{
  const a=await ingress();a.flags.deny="admit";await assert.rejects(a.admit(),/PILOT_DENIED/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-13 rollback membership",async()=>{
  const a=await ingress();a.flags.member=false;await assert.rejects(a.admit(),/mock_member/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-14 rollback disabled assignment",async()=>{
  const a=await ingress();a.flags.assignment=false;await assert.rejects(a.admit(),/mock_assignment/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-15 rollback grant",async()=>{
  const a=await ingress();a.flags.allowed=false;await assert.rejects(a.admit(),/grant_required/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-16 rollback expired grant",async()=>{
  const a=await ingress();a.flags.ttl=-1000;await assert.rejects(a.admit(),/grant_required/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-17 rollback failed intent",async()=>{
  const a=await ingress();a.f.control.fail="intent";await assert.rejects(a.admit(),/fixture_intent/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-18 rollback failed origin",async()=>{
  const a=await ingress();a.f.control.fail="marker";await assert.rejects(a.admit(),/fixture_marker/);assert.deepEqual(a.f.state,{run:null,markers:[],history:[],intents:[]});assert.equal(a.x.control.sends,0);
});

test("P1C-19 one publication and replay",async()=>{
  const a=await ingress();const r=await a.admit();assert.equal((await a.publish(r)).status,"published");assert.equal((await a.publish(r)).status,"already_published");assert.equal(a.x.control.sends,1);assert.equal(a.x.receipts().length,2);
});

test("P1C-20 revoked before publish",async()=>{
  const a=await ingress();const r=await a.admit();a.flags.deny="publish";await assert.rejects(a.publish(r),/PILOT_DENIED/);assert.equal(a.x.control.sends,0);assert.equal(a.x.row().attempts,0);
});

test("P1C-21 other tenant",async()=>{
  const a=await ingress();const r=await a.admit();await assert.rejects(a.publish({...r,tenantId:"other"}),/PILOT_SCOPE/);assert.equal(a.x.control.sends,0);
});

test("P1C-22 lost ACK observation only",async()=>{
  const a=await ingress();const r=await a.admit();a.x.control.fault="ack";assert.equal((await a.publish(r)).status,"reconciliation_required");a.x.control.fault="";assert.equal((await a.publish(r)).status,"reconciled");assert.equal(a.x.control.sends,1);
});

test("P1C-23 single binding",async()=>{
  const a=await ingress();a.bind();assert.throws(()=>a.bind(),/PILOT_PROCESSOR/);
});

test("P1C-24 invalid runProcessorContract",async()=>{
  const a=await ingress();a.processor.runProcessorContract="old";assert.throws(()=>a.bind(),/PILOT_PROCESSOR/);
});

test("P1C-25 invalid deliveryContract",async()=>{
  const a=await ingress();a.processor.deliveryContract="old";assert.throws(()=>a.bind(),/PILOT_PROCESSOR/);
});

test("P1C-26 ownership",async()=>{
  const a=await prepared(11,"pending");a.x.flags.owner=false;await assert.rejects(a.inspect(),/WORKER_CONTEXT/);
});

test("P1C-27 marked delivery",async()=>{
  const a=await prepared(11,"pending");const c=await a.inspect();assert.ok(c!=="terminal" && c.isP1);
});

test("P1C-28 missing legacy proof",async()=>{
  const a=await prepared(11,"pending");a.x.legacy();await assert.rejects(a.inspect(),/LEGACY_ORIGIN_REQUIRED/);
});

test("P1C-29 positive legacy proof",async()=>{
  const a=await prepared(11,"pending");a.x.legacy();a.flags.legacy=true;const c=await a.inspect();assert.ok(c!=="terminal"&&!c.isP1);
});

test("P1C-30 payload mismatch",async()=>{
  const a=await prepared(11,"pending");a.x.data.prompt="other";await assert.rejects(a.inspect(),/BINDING_MISMATCH/);
});

test("P1C-31 positive settlement and replay",async()=>{
  const a=await prepared();assert.equal(await a.settle(),"confirmed");assert.equal(await a.settle(),"already_confirmed");assert.equal(a.f.state.quota,11);assert.deepEqual(a.f.quotas,{tenant:11,workspace:11,tenantRuns:1,workspaceRuns:1});assert.equal(a.f.flags.writeCalls,1);
});

test("P1C-32 zero proof and replay",async()=>{
  const a=await prepared(0);assert.equal(await a.settle(),"zero_confirmed");assert.equal(await a.settle(),"already_confirmed");assert.equal(a.f.flags.writeCalls,0);assert.equal(a.f.quotas.tenantRuns,0);assert.equal(a.f.quotas.workspaceRuns,0);
});

test("P1C-33 no net change absent seal",async()=>{
  const a=await prepared();a.f.faults.missingSeal=true;await assert.rejects(a.settle(),/PILOT_SEAL/);a.clean();
});

test("P1C-34 no net change incomplete seal",async()=>{
  const a=await prepared();a.f.faults.override.complete=false;await assert.rejects(a.settle(),/PILOT_SEAL/);a.clean();
});

test("P1C-35 no net change other command",async()=>{
  const a=await prepared();a.f.faults.override.command="bad";await assert.rejects(a.settle(),/PILOT_SEAL/);a.clean();
});

test("P1C-36 no net change wrong currency",async()=>{
  const a=await prepared();a.flags.currency="USD";await assert.rejects(a.settle(),/PILOT_ACCOUNT/);a.clean();
});

test("P1C-37 no net change cycle mismatch",async()=>{
  const a=await prepared();a.f.faults.override.cycleEnd=new Date(0);await assert.rejects(a.settle(),/PILOT_CYCLE/);a.clean();
});

test("P1C-38 no net change missing row",async()=>{
  const a=await prepared();a.f.usage.pop();await assert.rejects(a.settle(),/PILOT_METER/);a.clean();
});

test("P1C-39 no net change estimate",async()=>{
  const a=await prepared();a.f.usage[0]!.estimated=true;await assert.rejects(a.settle(),/PILOT_METER/);a.clean();
});

test("P1C-40 no net change price version",async()=>{
  const a=await prepared();a.f.usage[0]!.pricingVersion="other";await assert.rejects(a.settle(),/PILOT_METER/);a.clean();
});

test("P1C-41 no net change tamper",async()=>{
  const a=await prepared();a.f.usage[0]!.amountCents++;await assert.rejects(a.settle(),/PILOT_METER/);a.clean();
});

test("P1C-42 no net change tenant cost",async()=>{
  const a=await prepared();a.flags.tenantCost=10;await assert.rejects(a.settle(),/PILOT_LIMIT/);a.clean();
});

test("P1C-43 no net change workspace cost",async()=>{
  const a=await prepared();a.flags.workspaceCost=10;await assert.rejects(a.settle(),/PILOT_LIMIT/);a.clean();
});

test("P1C-44 no net change tenant runs",async()=>{
  const a=await prepared();a.flags.tenantRuns=0;await assert.rejects(a.settle(),/PILOT_LIMIT/);a.clean();
});

test("P1C-45 no net change workspace runs",async()=>{
  const a=await prepared();a.flags.workspaceRuns=0;await assert.rejects(a.settle(),/PILOT_LIMIT/);a.clean();
});

test("P1C-46 no net change failed audit",async()=>{
  const a=await prepared();a.flags.audit=false;await assert.rejects(a.settle(),/RECONCILIATION_REQUIRED/);a.clean();
});

test("P1C-47 no net change revoked recovery",async()=>{
  const a=await prepared();a.flags.deny="recover";await assert.rejects(a.settle(),/PILOT_DENIED/);a.clean();
});

test("P1C-48 no net change gate denied",async()=>{
  const a=await prepared();a.flags.gate=false;await assert.rejects(a.settle(),/RECONCILIATION_REQUIRED/);a.clean();
});

test("P1C-49 missing seal cannot imply zero",async()=>{
  const a=await prepared(0);a.f.faults.missingSeal=true;await assert.rejects(a.settle(),/PILOT_SEAL/);a.clean();
});

test("P1C-50 scope before recovery",async()=>{
  const a=await prepared();assert.throws(()=>a.pilot.settle({...a.f.s,workspaceId:"other"}),/PILOT_SCOPE/);a.clean();
});

test("P1C-51 interrupted without evidence",async()=>{
  const a=await prepared(11,"running");assert.equal((await a.review()).disposition,"missing_evidence");assert.equal(a.x.run().status,"running");a.clean();
});

test("P1C-52 uncertain effect stays pending",async()=>{
  const a=await prepared(11,"attempt");assert.equal(await a.pilot.observe(a.f.s,"action"),"reconciliation_required");assert.equal((await a.review()).disposition,"observation_required");assert.equal((await a.review()).replayed,true);assert.equal(a.x.control.sends,1);a.clean();
});

test("P1C-53 proof still requires manual finish",async()=>{
  const a=await prepared(11,"attempt");a.flags.proof=true;assert.equal(await a.pilot.observe(a.f.s,"action"),"reconciled");assert.equal((await a.review()).disposition,"manual_finish_review");assert.equal(a.x.run().status,"running");a.clean();
});

test("P1C-54 active lease",async()=>{
  const a=await prepared(11,"attempt");a.f.flags.busy=true;await assert.rejects(a.review(),/RECONCILIATION_REQUIRED/);a.clean();
});

test("P1C-55 worker authority rechecked before reservation",async()=>{
  const a=await prepared(11,"pending");const c=await a.inspect();assert.ok(c!=="terminal"&&c.isP1);
  a.flags.deny="worker";
  await assert.rejects(c.check(a.x.f.tx,a.x.run() as Parameters<typeof c.check>[1],false,"holder"),/PILOT_DENIED/);
  assert.equal(a.x.run().status,"pending");assert.equal(a.x.state.history.length,2);
});
test("P1C-56 worker grant declined before start",async()=>{
  const a=await prepared(11,"pending");const c=await a.inspect();assert.ok(c!=="terminal"&&c.isP1);
  a.flags.allowed=false;
  await assert.rejects(c.check(a.x.f.tx,a.x.run() as Parameters<typeof c.check>[1],false,"holder"),/grant_required/);
  assert.equal(a.x.run().status,"pending");assert.equal(a.x.state.history.length,2);
});
test("P1C-57 wrong worker client",async()=>{
  const a=await prepared(11,"pending"),policy=a.bind();
  await assert.rejects(policy({} as typeof a.db,a.x.data as Parameters<typeof policy>[1],a.f.s,a.x.delivery,()=>true),/WORKER_CONTEXT/);
  assert.equal(a.x.run().status,"pending");
});
test("P1C-58 source writer restrictions",async()=>{
  const s=await source();for(const k of ["rolsuper","rolbypassrls","has_any_column_privilege","billing_one_p1_debit","p1_protect_receipt","ports.protections"])assert.ok(s.includes(k),k);
});

test("P1C-59 source explicit transaction",async()=>{
  const s=await source();assert.ok(s.includes('isolationLevel:"Serializable"'));assert.doesNotMatch(s,/\b(?:publishRun|chargeRun|incrementWorkspaceUsageFromEvent)\s*\(/);
});

test("P1C-60 source calendar reuse",async()=>{
  const s=await readFile(new URL("../../apps/api/src/services/tenantBilling.ts",import.meta.url),"utf8");assert.ok(s.includes("normalizeAnchorDay(anchor) !== anchor"));assert.ok(s.includes("return computeCycleWindow(at, anchor)"));
});
