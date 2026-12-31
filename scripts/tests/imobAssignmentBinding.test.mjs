import {test,after} from "node:test";
import assert from "node:assert/strict";
import {sandbox,ingress,request} from "./support/p1CompositionFixture.mts";
import {assertRunAssignmentBinding as check} from "../../apps/api/src/services/runExecutionAuthority.ts";
const restore=sandbox();
after(restore);
const pair={agentVersion:"v1",assignmentId:"assignment"};
const run={agent:"imob",...pair};
test("IMOB exact pair",()=>check(run,{...run},false));
test("IMOB absent pair",()=>assert.throws(()=>check(run,{agent:"imob"},false),/BINDING_MISMATCH/));
test("tagged job absent pair",()=>assert.throws(()=>check({...run,agent:"EIAH"},{agent:"EIAH",p1AttemptRef:"x"},false),/BINDING_MISMATCH/));
for(const key of Object.keys(pair)){
  for(const bad of [null,""," ","other",42]){
    test("reject job "+key+" "+JSON.stringify(bad),()=>assert.throws(()=>check(run,{...run,[key]:bad},true),/BINDING_MISMATCH/));
  }
  test("missing job "+key,()=>{const j={...run};delete j[key];assert.throws(()=>check(run,j,true),/BINDING_MISMATCH/)});
}
test("pilot ingress takes binding only from Run, publishes once",async()=>{
  const a=await ingress();
  const r=await a.pilot.admit({...request,assignmentId:"fake",agentVersion:"fake"});
  assert.equal((await a.admit()).replayed,true);
  const data=a.x.row().payload;
  for(const k of Object.keys(pair))assert.equal(data[k],pair[k]);
  assert.equal((await a.publish(r)).status,"published");
  assert.equal(a.x.control.sends,1);
  check(a.x.run(),a.x.control.job.data,true);
});
for(const key of Object.keys(pair)){
  test("stale before publication "+key,async()=>{
    const a=await ingress(),r=await a.admit();
    a.x.run()[key]="other";
    await assert.rejects(a.x.invoke({intentId:r.intentId,runId:r.runId}),/RUN_ASSIGNMENT_BINDING_MISMATCH/);
    assert.equal(a.x.control.sends,0);
  });
}
