import {test} from "node:test";
import assert from "node:assert/strict";
import {captureRunDelivery} from "../../packages/core/src/queue/runQueue.js";
function sample(age=0,token="fixture"){
  const moves:Array<[number,string]>=[];
  const job={id:"real",name:"run",queueName:"runs",timestamp:Date.now()-age,
    data:{id:"spoof",p1IntentJobId:"spoof",queueName:"other"},
    opts:{attempts:1,removeOnComplete:false,removeOnFail:false},
    async moveToDelayed(when:number,key:string){moves.push([when,key])}};
  const capture=()=>captureRunDelivery(job as unknown as Parameters<typeof captureRunDelivery>[0],token);
  return {job,moves,capture};
}
test("P1Q-01 uses envelope",async()=>{
  const x=sample(),d=x.capture();assert.equal(d.id,"real");assert.equal(d.queueName,"runs");assert.equal(d.jobName,"run");assert.equal(d.attempts,1);assert.ok(d.retained&&Object.isFrozen(d));
});
test("P1Q-02 removeOnComplete",async()=>{
  const x=sample();x.job.opts.removeOnComplete=true;assert.equal(x.capture().retained,false);
});
test("P1Q-03 removeOnFail",async()=>{
  const x=sample();x.job.opts.removeOnFail=true;assert.equal(x.capture().retained,false);
});
test("P1Q-04 missing lock",async()=>{
  const x=sample(0,"");await assert.rejects(x.capture().defer(),/RECONCILIATION_REQUIRED/);assert.equal(x.moves.length,0);
});
test("P1Q-05 expired",async()=>{
  const x=sample(31000);await assert.rejects(x.capture().defer(),/RECONCILIATION_REQUIRED/);assert.equal(x.moves.length,0);
});
test("P1Q-06 future",async()=>{
  const x=sample(-60000);await assert.rejects(x.capture().defer(),/RECONCILIATION_REQUIRED/);assert.equal(x.moves.length,0);
});
test("P1Q-07 invalid timestamp",async()=>{
  const x=sample(NaN);await assert.rejects(x.capture().defer(),/RECONCILIATION_REQUIRED/);assert.equal(x.moves.length,0);
});
test("P1Q-08 defer once with token",async()=>{
  const x=sample(),before=Date.now();
  await assert.rejects(x.capture().defer(),(e:unknown)=>e instanceof Error && e.constructor.name==="DelayedError");
  assert.equal(x.moves.length,1);assert.equal(x.moves[0]![1],"fixture");
  assert.ok(x.moves[0]![0]>=before+1000&&x.moves[0]![0]<=Date.now()+1000);
});
