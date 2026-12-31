import {after,test} from "node:test";
import assert from "node:assert/strict";
import {sample} from "./support/p1TrustedPortsFixture.mjs";
import {sandbox,request} from "./support/p1CompositionFixture.mjs";
import {trustedP1Ports} from "../lib/p1RunTrustedPorts.js";
const restore=sandbox();
after(restore);
test("P1T-01 eight frozen ports",async()=>{
  const a=await sample(17);
  assert.ok(Object.isFrozen(a.ports));assert.equal(Object.keys(a.ports).length,8);
});

test("P1T-02 missing observation source",async()=>{
  const a=await sample(17);
  assert.throws(()=>trustedP1Ports(a.p,{...a.sources,observation:null as never}),/P1_TRUST_SOURCES/);
});

test("P1T-03 authority grant and gate reread",async()=>{
  const a=await sample(17);
  assert.equal(await a.auth(),true);assert.equal((await a.grant()).allowed,true);assert.equal(await a.gate(),true);assert.deepEqual(a.state.seen,["worker","grant","gate"]);
});

test("P1T-04 deny tenantId",async()=>{
  const a=await sample(17);
  a.state.access.tenantId="other";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-05 deny workspaceId",async()=>{
  const a=await sample(17);
  a.state.access.workspaceId="other";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-06 deny userId",async()=>{
  const a=await sample(17);
  a.state.access.userId="other";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-07 deny agent",async()=>{
  const a=await sample(17);
  a.state.access.agent="other";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-08 deny writerRole",async()=>{
  const a=await sample(17);
  a.state.access.writerRole="owner";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-09 deny allowed",async()=>{
  const a=await sample(17);
  a.state.access.allowed=false;await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-10 deny revokedAt",async()=>{
  const a=await sample(17);
  a.state.access.revokedAt=a.state.clock;await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-11 deny stage",async()=>{
  const a=await sample(17);
  a.state.access.stage="admit";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-12 deny runId",async()=>{
  const a=await sample(17);
  a.state.access.runId="other";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-13 deny detail",async()=>{
  const a=await sample(17);
  a.state.access.detail="other";await assert.rejects(a.auth(),/P1_TRUST_DENIED/);
});

test("P1T-14 deny accountEligible",async()=>{
  const a=await sample(17);
  a.state.access.accountEligible=false;await assert.rejects(a.auth(),/P1_TRUST_ACCOUNT/);
});

test("P1T-15 expiry inclusive",async()=>{
  const a=await sample(17);
  a.state.access.validUntil=a.state.clock;await assert.rejects(a.auth(),/P1_TRUST_EXPIRED/);
});

test("P1T-16 future policy",async()=>{
  const a=await sample(17);
  a.state.access.validFrom=new Date("2040-01-01T00:00:00Z");await assert.rejects(a.auth(),/P1_TRUST_EXPIRED/);
});

test("P1T-17 no membership",async()=>{
  const a=await sample(17);
  a.state.members=[];await assert.rejects(a.auth(),/P1_TRUST_MEMBER/);
});

test("P1T-18 duplicate membership",async()=>{
  const a=await sample(17);
  a.state.members.push({...a.state.members[0]!});await assert.rejects(a.auth(),/P1_TRUST_MEMBER/);
});

test("P1T-19 role changed",async()=>{
  const a=await sample(17);
  a.state.access.role="owner";await assert.rejects(a.auth(),/P1_TRUST_MEMBER/);
});

test("P1T-20 custom role changed",async()=>{
  const a=await sample(17);
  a.state.access.customRoleId="another";await assert.rejects(a.auth(),/P1_TRUST_MEMBER/);
});

test("P1T-21 disabled assignment",async()=>{
  const a=await sample(17);
  a.state.assigned=false;await assert.rejects(a.auth(),/P1_TRUST_ASSIGNMENT/);
});

test("P1T-22 account changed",async()=>{
  const a=await sample(17);
  a.state.account="suspended";await assert.rejects(a.auth(),/P1_TRUST_ACCOUNT/);
});

test("P1T-23 run version changed",async()=>{
  const a=await sample(17);
  a.state.run.agentVersion="v2";await assert.rejects(a.auth(),/P1_TRUST_RUN/);
});

test("P1T-24 revocation between checks",async()=>{
  const a=await sample(17);
  assert.equal(await a.auth(),true);a.state.access.revokedAt=a.state.clock;await assert.rejects(a.gate(),/P1_TRUST_DENIED/);
});

test("P1T-25 stale revision",async()=>{
  const a=await sample(17);
  a.g.revision="stale";await assert.rejects(a.grant(),/P1_TRUST_GRANT/);
});

test("P1T-26 grant not bound to digest",async()=>{
  const a=await sample(17);
  a.state.access.grant={...a.g,digest:"other"};await assert.rejects(a.grant(),/P1_TRUST_GRANT/);
});

test("P1T-27 foreign scope",async()=>{
  const a=await sample(17);
  await assert.rejects(a.ports.gate(a.tx,{...a.s,tenantId:"foreign"},"debit"),/P1_TRUST_SCOPE/);assert.deepEqual(a.state.seen,[]);
});

test("P1T-28 matching privileges and catalog",async()=>{
  const a=await sample(17);
  assert.equal(await a.protect(),true);
});

test("P1T-29 unsafe role",async()=>{
  const a=await sample(17);
  a.state.safe=false;await assert.rejects(a.protect(),/P1_TRUST_ROLE_ACL/);
});

test("P1T-30 role mismatch",async()=>{
  const a=await sample(17);
  a.state.role="owner";await assert.rejects(a.protect(),/P1_TRUST_ROLE_ACL/);
});

test("P1T-31 missing catalog definition",async()=>{
  const a=await sample(17);
  a.state.catalog.pop();await assert.rejects(a.protect(),/P1_TRUST_CATALOG/);
});

test("P1T-32 changed function definition",async()=>{
  const a=await sample(17);
  a.state.catalog[1]!.definition="changed";await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-33 require exclusiveReceiptWriter",async()=>{
  const a=await sample(17);
  a.state.boundary.exclusiveReceiptWriter=false;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-34 require exclusiveDebitWriter",async()=>{
  const a=await sample(17);
  a.state.boundary.exclusiveDebitWriter=false;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-35 require noParallelProjection",async()=>{
  const a=await sample(17);
  a.state.boundary.noParallelProjection=false;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-36 require billingGuards",async()=>{
  const a=await sample(17);
  a.state.boundary.billingGuards=false;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-37 require quotaColumnsRestricted",async()=>{
  const a=await sample(17);
  a.state.boundary.quotaColumnsRestricted=false;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-38 require meterIndependent",async()=>{
  const a=await sample(17);
  a.state.boundary.meterIndependent=false;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-39 expired boundary",async()=>{
  const a=await sample(17);
  a.state.boundary.validUntil=a.state.clock;await assert.rejects(a.protect(),/P1_TRUST_BOUNDARY/);
});

test("P1T-40 positive legacy evidence",async()=>{
  const a=await sample(17);
  assert.equal(await a.legacy(),true);
});

test("P1T-41 reject legacy reference",async()=>{
  const a=await sample(17);
  a.state.legacy.registryRef="";assert.equal(await a.legacy(),false);
});

test("P1T-42 reject legacy agent",async()=>{
  const a=await sample(17);
  a.state.legacy.agent="other";assert.equal(await a.legacy(),false);
});

test("P1T-43 reject legacy cutover",async()=>{
  const a=await sample(17);
  a.state.legacy.cutover=a.state.legacy.admittedAt;assert.equal(await a.legacy(),false);
});

test("P1T-44 reject legacy creation",async()=>{
  const a=await sample(17);
  a.state.legacy.admittedAt=new Date("2028-01-01T00:00:00Z");assert.equal(await a.legacy(),false);
});

test("P1T-45 valid independent seal",async()=>{
  const a=await sample(17);
  assert.deepEqual(await a.seal(),a.state.seal);assert.notEqual(await a.seal(),a.state.seal);
});

test("P1T-46 zero with a measured row",async()=>{
  const a=await sample(0);
  assert.equal((await a.seal())?.cents,0);assert.equal(await a.audit(),true);
});

test("P1T-47 empty is not zero",async()=>{
  const a=await sample(0);
  a.state.usage=[];await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-48 reject meter source",async()=>{
  const a=await sample(17);
  a.state.seal.sourceRef="";await assert.rejects(a.seal(),/P1_TRUST_METER/);
});

test("P1T-49 reject meter command",async()=>{
  const a=await sample(17);
  a.state.seal.command="other";await assert.rejects(a.seal(),/P1_TRUST_METER/);
});

test("P1T-50 incomplete seal",async()=>{
  const a=await sample(17);
  Object.assign(a.state.seal,{complete:false});await assert.rejects(a.seal(),/P1_TRUST_METER/);
});

test("P1T-51 reject meter cycle",async()=>{
  const a=await sample(17);
  a.state.boundary.planCycleStart=a.state.clock;await assert.rejects(a.seal(),/P1_TRUST_PLAN_CYCLE/);
});

test("P1T-52 reject meter price",async()=>{
  const a=await sample(17);
  a.state.usage[0]!.pricingVersion="old";await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-53 reject meter estimated",async()=>{
  const a=await sample(17);
  a.state.usage[0]!.estimated=true;await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-54 reject meter digest",async()=>{
  const a=await sample(17);
  a.state.seal.digest="other";await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-55 reject meter amount",async()=>{
  const a=await sample(17);
  a.state.seal.cents=18;await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-56 reject meter currency",async()=>{
  const a=await sample(17);
  a.state.seal.currency="USD";await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-57 reject meter count",async()=>{
  const a=await sample(17);
  a.state.seal.count=2;await assert.rejects(a.seal(),/P1_TRUST_METER_MISMATCH/);
});

test("P1T-58 single matching debit",async()=>{
  const a=await sample(17);
  assert.equal(await a.audit(),true);
});

test("P1T-59 duplicate debit",async()=>{
  const a=await sample(17);
  a.state.entries.push({...a.state.debit,id:"second"});assert.equal(await a.audit(),false);
});

test("P1T-60 debit on zero",async()=>{
  const a=await sample(0);
  a.state.entries.push(a.state.debit);assert.equal(await a.audit(),false);
});

test("P1T-61 receipt scope",async()=>{
  const a=await sample(17);
  a.state.receipt.workspaceId="foreign";await assert.rejects(a.audit(),/P1_TRUST_RECEIPT/);
});

test("P1T-62 receipt digest",async()=>{
  const a=await sample(17);
  a.state.receipt.metadata.digest="changed";await assert.rejects(a.audit(),/P1_TRUST_RECEIPT/);
});

test("P1T-63 independent observation",async()=>{
  const a=await sample(17);
  assert.deepEqual(await a.proof(),{ref:"proof",fingerprint:"fp"});
});

test("P1T-64 withhold proof uncertain",async()=>{
  const a=await sample(17);
  Object.assign(a.state.observation,{outcome:"unknown"});assert.equal(await a.proof(),null);
});

test("P1T-65 withhold proof foreign",async()=>{
  const a=await sample(17);
  Object.assign(a.state.observation,{workspaceId:"other"});assert.equal(await a.proof(),null);
});

test("P1T-66 withhold proof fingerprint",async()=>{
  const a=await sample(17);
  Object.assign(a.state.observation,{fingerprint:"other"});assert.equal(await a.proof(),null);
});

test("P1T-67 withhold proof key",async()=>{
  const a=await sample(17);
  Object.assign(a.state.observation,{effectId:"other"});assert.equal(await a.proof(),null);
});

test("P1T-68 ingress refuses wrong user",async()=>{
  const a=await sample(17);
  await assert.rejects(a.runtime.admit({...a.p,userId:"other"},request),/P1_PILOT_ACTOR/);assert.equal(a.state.transactions,0);
});

test("P1T-69 composition creates one intent",async()=>{
  const a=await sample(17);
  const {a:x,admit}=await a.integrated();const result=await admit();assert.equal(result.replayed,false);assert.equal(x.f.state.intents.length,1);assert.equal(x.x.control.sends,0);
});

test("P1T-70 ingress replay",async()=>{
  const a=await sample(17);
  const {a:x,admit}=await a.integrated();await admit();assert.equal((await admit()).replayed,true);assert.equal(x.f.state.history.length,2);assert.equal(x.f.state.intents.length,1);
});

test("P1T-71 denied before creation",async()=>{
  const a=await sample(17);
  const {a:x,admit}=await a.integrated();a.state.access.allowed=false;await assert.rejects(admit,/P1_TRUST_DENIED/);assert.equal(x.f.state.run,null);assert.equal(x.f.state.intents.length,0);
});

test("P1T-72 no implicit binding",async()=>{
  const a=await sample(17);
  assert.equal(a.state.binds,0);assert.equal(a.state.transactions,0);
});

test("P1T-73 one binding",async()=>{
  const a=await sample(17);
  await a.bind();await assert.rejects(a.bind(),/P1_PILOT_WORKER_CONTEXT/);assert.equal(a.state.binds,1);
});

test("P1T-74 wrong client",async()=>{
  const a=await sample(17);
  await assert.rejects(a.runtime.bindBeforeConsume(a.processor,{...a.db},()=>true),/P1_PILOT_WORKER_CONTEXT/);assert.equal(a.state.binds,0);
});

test("P1T-75 invalid processor",async()=>{
  const a=await sample(17);
  a.processor.deliveryContract="bad";await assert.rejects(a.bind(),/P1_PILOT_PROCESSOR/);assert.equal(a.state.binds,0);
});

test("P1T-76 lost before binding",async()=>{
  const a=await sample(17);
  a.state.owns=false;await assert.rejects(a.bind(),/P1_PILOT_WORKER_CONTEXT/);assert.equal(a.state.binds,0);
});

test("P1T-77 lost during preflight",async()=>{
  const a=await sample(17);
  let n=0;await assert.rejects(a.runtime.bindBeforeConsume(a.processor,a.db,()=>++n===1),/RUN_WORKER_OWNERSHIP_LOST/);assert.equal(a.state.binds,0);
});

test("P1T-78 binding contention in memory",async()=>{
  const a=await sample(17);
  const r=await Promise.allSettled([a.bind(),a.bind()]);assert.deepEqual(r.map(x=>x.status),["fulfilled","rejected"]);assert.equal(a.state.binds,1);
});

test("P1T-79 dispatch loses ownership",async()=>{
  const a=await sample(17);
  const dispatch=await a.bind();a.state.owns=false;await assert.rejects(dispatch({} as never,{} as never),/P1_PILOT_WORKER_CONTEXT/);assert.equal(a.state.calls,0);
});

test("P1T-80 delivery mandatory",async()=>{
  const a=await sample(17);
  const dispatch=await a.bind();await assert.rejects(dispatch({} as never,undefined as never),/P1_PILOT_WORKER_CONTEXT/);assert.equal(a.state.calls,0);
});

test("P1T-81 stopped ingress publish settlement",async()=>{
  const a=await sample(17);
  a.runtime.stopIngressAndPublication();await assert.rejects(a.runtime.admit(a.p,request),/DRAINING/);await assert.rejects(a.runtime.publish({...a.s,intentId:"intent"}),/DRAINING/);assert.throws(()=>a.runtime.settle(a.s),/DRAINING/);assert.equal(a.state.transactions,0);
});

test("P1T-82 stop blocks next delivery",async()=>{
  const a=await sample(17);
  const dispatch=await a.bind();a.runtime.stopIngressAndPublication();await assert.rejects(dispatch({} as never,{} as never),/DRAINING/);assert.equal(a.state.calls,0);
});

test("P1T-83 live dispatcher delegates once",async()=>{
  const a=await sample(),dispatch=await a.bind();
  await dispatch({} as never,{} as never);
  assert.equal(a.state.calls,1);assert.equal(a.state.binds,1);
});
test("P1T-84 missing observation remains unresolved",async()=>{
  const a=await sample();
  const ports=trustedP1Ports(a.p,{...a.sources,observation:async()=>null});
  assert.equal(await ports.proof(a.tx,a.s,"effect","fp"),null);
});
test("P1T-85 missing seal cannot authorize zero",async()=>{
  const a=await sample(0);
  const ports=trustedP1Ports(a.p,{...a.sources,meter:async()=>null});
  await assert.rejects(ports.seal(a.tx,a.s,"finish"),/P1_TRUST_METER/);
});
test("P1T-86 late denial rolls back staged admission",async()=>{
  const a=await sample();
  const {a:x,admit}=await a.integrated();
  a.state.access.grant={...a.g,digest:"wrong"};
  await assert.rejects(admit,/P1_TRUST_GRANT/);
  assert.ok(a.state.seen.includes("grant"));
  assert.equal(x.f.state.run,null);assert.equal(x.f.state.intents.length,0);
  assert.equal(x.f.state.history.length,0);assert.equal(x.x.control.sends,0);
});
