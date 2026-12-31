import {test,after} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {effects} from "./support/p1EffectsFixture.mjs";
import {isolate} from "./support/p1OutboxFixture.mjs";
import {prepareP1RunRecovery} from "../../apps/api/src/services/p1RunTransitionPersistence.js";
const restore=isolate();
after(restore);
type Fixture=Awaited<ReturnType<typeof effects>>;
const denied=/RUN_P1_EFFECT_RECONCILIATION_REQUIRED/;
const empty={tenant:0,workspace:0,tenantRuns:0,workspaceRuns:0};
const applied={tenant:11,workspace:11,tenantRuns:1,workspaceRuns:1};
const receipts=(f:Fixture)=>f.x.state.markers.filter(m=>m.eventType==="run.p1.settlement.v1");
const reviews=(f:Fixture)=>f.x.state.markers.filter(m=>m.eventType==="run.p1.interruption.v1");
async function unchanged(f:Fixture){
  assert.deepEqual(f.state,{quota:0,rows:[]});assert.deepEqual(f.quotas,empty);
  assert.equal(receipts(f).length,0);assert.equal((await f.list()).find(r=>r.kind==="debit")?.state,"pending");
}
async function interrupted(attempt=true){
  const f=await effects(),a=await f.start();
  try{if(attempt)await a.before("action")}
  finally{await assert.rejects(a.lease.close(),/RECONCILIATION_REQUIRED/)}
  f.x.flags.held=""; // model expiry only after closing the timer
  return f;
}
const sql=()=>readFile(new URL("../lib/p1RunProtection.sql",import.meta.url),"utf8");
test("P1S-01 closed zero receipt no debit",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);assert.equal(await f.settle(),"zero_confirmed");
  assert.equal(f.flags.writeCalls,0);assert.deepEqual(f.state,{quota:0,rows:[]});assert.deepEqual(f.quotas,empty);
  assert.equal(receipts(f).length,1);assert.match(receipts(f)[0]!.metadata.ref,/^zero-[a-f0-9]{64}$/);
});
test("P1S-02 zero replay and review",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);await f.settle();assert.equal(await f.settle(),"already_confirmed");
  assert.equal(await f.observe("post-review"),"reconciled");assert.equal(await f.inspect(),"terminal");
  assert.equal(receipts(f).length,1);assert.equal(f.flags.writeCalls,0);
});
test("P1S-03 zero rejects no measurement",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.usage.length=0;await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-04 zero rejects missing proof",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.missingSeal=true;await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-05 zero rejects partial rows",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.usage.pop();await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-06 zero rejects not closed",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.complete=false;await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-07 zero rejects different command",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.command="wrong";await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-08 zero rejects other tenant",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.tenantId="wrong";await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-09 zero rejects other workspace",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.workspaceId="wrong";await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-10 zero rejects other run",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.runId="wrong";await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-11 zero rejects wrong digest",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.digest="0".repeat(64);await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-12 zero rejects wrong currency",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.currency="USD";await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-13 zero rejects wrong amount",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.cents=1;await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-14 zero rejects invalid window",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.faults.override.cycleEnd=new Date(0);await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-15 zero rejects estimated row",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.usage[0]!.estimated=true;f.faults.override.digest=f.fingerprint(f.usage);await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-16 zero rejects duplicate meter",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.usage[0]!.requestId=f.usage[1]!.requestId;f.faults.override.digest=f.fingerprint(f.usage);await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-17 zero rejects pricing missing",async()=>{
  const f=await effects();f.zero();await f.complete("success",0);f.usage[0]!.pricingVersion="";f.faults.override.digest=f.fingerprint(f.usage);await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-18 reordered meter same proof",async()=>{
  const f=await effects();await f.complete();f.usage.reverse();assert.equal(await f.settle(),"confirmed");assert.deepEqual(f.quotas,applied);
});
test("P1S-19 same total altered split",async()=>{
  const f=await effects();await f.complete();f.usage[0]!.amountCents--;f.usage[1]!.amountCents++;await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-20 positive replay all quotas",async()=>{
  const f=await effects();await f.complete();await f.settle();await f.settle();assert.deepEqual(f.quotas,applied);assert.equal(f.state.quota,11);
  assert.equal(f.state.rows.length,1);assert.equal(receipts(f).length,1);
});
test("P1S-21 missing plan",async()=>{
  const f=await effects();await f.complete();f.faults.missing="plan";await assert.rejects(f.settle(),/fixture_missing_quota/);await unchanged(f);
});
test("P1S-22 rollback after plan",async()=>{
  const f=await effects();await f.complete();f.faults.fail="plan";await assert.rejects(f.settle(),/fixture_quota_update/);await unchanged(f);
});
test("P1S-23 missing tenant",async()=>{
  const f=await effects();await f.complete();f.faults.missing="tenant";await assert.rejects(f.settle(),/fixture_missing_quota/);await unchanged(f);
});
test("P1S-24 rollback after tenant",async()=>{
  const f=await effects();await f.complete();f.faults.fail="tenant";await assert.rejects(f.settle(),/fixture_quota_update/);await unchanged(f);
});
test("P1S-25 missing workspace",async()=>{
  const f=await effects();await f.complete();f.faults.missing="workspace";await assert.rejects(f.settle(),/fixture_missing_quota/);await unchanged(f);
});
test("P1S-26 rollback after workspace",async()=>{
  const f=await effects();await f.complete();f.faults.fail="workspace";await assert.rejects(f.settle(),/fixture_quota_update/);await unchanged(f);
});
test("P1S-27 hard cap",async()=>{
  const f=await effects();await f.complete();f.faults.cap=10;await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-28 expired billing cycle",async()=>{
  const f=await effects();await f.complete();f.faults.now=new Date("2100-01-01T00:00:00Z");await assert.rejects(f.settle(),denied);await unchanged(f);
});
test("P1S-29 failure after settlement evidence",async()=>{
  const f=await effects();await f.complete();f.faults.failReceipt=true;await assert.rejects(f.settle(),/fixture_receipt/);await unchanged(f);
});
test("P1S-30 corrupted evidence replay",async()=>{
  const f=await effects();await f.complete();await f.settle();receipts(f)[0]!.metadata.binding="bad";await assert.rejects(f.settle(),denied);assert.equal(f.flags.writeCalls,1);
});
test("P1S-31 no attempt no restart",async()=>{
  const f=await interrupted(false);const r=await f.review();assert.equal(r.disposition,"missing_evidence");assert.equal(f.x.run().status,"running");assert.equal(r.operationalEligibility,"blocked");
});
test("P1S-32 uncertain replay no dispatch",async()=>{
  const f=await interrupted();const r=await f.review();assert.equal(r.disposition,"observation_required");assert.equal(r.uncertain.length,1);assert.equal((await f.review()).replayed,true);assert.equal(reviews(f).length,1);assert.equal(f.flags.observeCalls,0);
});
test("P1S-33 proof requires manual finish",async()=>{
  const f=await interrupted();await f.observe("action");assert.equal((await f.review()).disposition,"manual_finish_review");assert.equal(f.x.run().status,"running");assert.equal(f.flags.writeCalls,0);
});
test("P1S-34 live lease refuses review",async()=>{
  const f=await interrupted();f.flags.busy=true;await assert.rejects(f.review(),denied);assert.equal(reviews(f).length,0);
});
test("P1S-35 stale command and sequence",async()=>{
  const f=await interrupted();await assert.rejects(f.review("other"),denied);await assert.rejects(f.review(undefined,999n),denied);assert.equal(reviews(f).length,0);
});
test("P1S-36 authorized private composition",async()=>{
  const f=await effects();await f.complete();const p=prepareP1RunRecovery(f.db,f.gate,f.seal,f.verify);assert.equal(await p.settle(f.s),"confirmed");assert.deepEqual(f.quotas,applied);
});
test("P1S-37 SQL text proposal rollback",async()=>{
  const text=await sql();assert.ok(text.trimEnd().endsWith("ROLLBACK;"));assert.doesNotMatch(text,/^\s*COMMIT\b/im);
  for(const token of ['BEGIN;', 'ROLLBACK;'])assert.ok(text.includes(token),token);
});
test("P1S-38 SQL text unique debit",async()=>{
  const text=await sql();assert.ok(text.trimEnd().endsWith("ROLLBACK;"));assert.doesNotMatch(text,/^\s*COMMIT\b/im);
  for(const token of ['CREATE UNIQUE INDEX billing_one_p1_debit', 'NEW.p1_debit_run:=NEW.run_id', 'BEFORE INSERT ON public.billing_ledger'])assert.ok(text.includes(token),token);
});
test("P1S-39 SQL text confirmation",async()=>{
  const text=await sql();assert.ok(text.trimEnd().endsWith("ROLLBACK;"));assert.doesNotMatch(text,/^\s*COMMIT\b/im);
  for(const token of ['DEFERRABLE INITIALLY DEFERRED', 'P1 settlement incomplete', 'run.p1.settlement.v1'])assert.ok(text.includes(token),token);
});
test("P1S-40 SQL text immutability",async()=>{
  const text=await sql();assert.ok(text.trimEnd().endsWith("ROLLBACK;"));assert.doesNotMatch(text,/^\s*COMMIT\b/im);
  for(const token of ['BEFORE UPDATE OR DELETE ON public.guardrail_audit_ledger', 'BEFORE TRUNCATE ON public.guardrail_audit_ledger', 'BEFORE TRUNCATE ON public.billing_ledger', 'BEFORE INSERT OR UPDATE OR DELETE ON public.run_usage_breakdowns'])assert.ok(text.includes(token),token);
});
