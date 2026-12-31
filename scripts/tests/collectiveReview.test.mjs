import test from "node:test";
import assert from "node:assert/strict";
import {prepareCollectiveCoordinator} from "../lib/collectiveCoordinator.ts";

function fixture() {
  const actor={tenantId:"t",workspaceId:"w",userId:"u"};
  const q={schemaVersion:"collective.request.v1",parentRunId:"r",questionRef:"doc-A",questionDigest:"a".repeat(64)};
  const profiles=Object.fromEntries(["imob","j360","fin-nexus","guardian"].map(k=>[k,
    {agentKey:k,assignmentId:"id-"+k,agentVersion:"v1"}]));
  const policy={profiles,policyVersion:"v1",createScope:"fixture.create",participateScope:"fixture.participate"};
  const run={...actor,id:"r",agent:"imob",agentVersion:"v1",assignmentId:"id-imob",status:"running",finishedAt:null};
  const state={actor,policy,run,members:[{id:"m"}],at:1000,seen:[],patch:{},missing:null,off:null};
  const tx={
    tenantMembership:{findMany:async({where,take})=>{
      assert.deepEqual(where,{tenantId:"t",userId:"u"});assert.equal(take,2);return state.members;}},
    run:{findFirst:async({where})=>{assert.deepEqual(where,{...actor,id:"r",agent:"imob"});return state.run;}},
    workspaceAgentAssignment:{findFirst:async({where})=>{
      const key=where.agentKey;
      assert.deepEqual(where,{id:"id-"+key,tenantId:"t",workspaceId:"w",agentKey:key,agentVersion:"v1",enabled:true});
      return state.off===key?null:{id:where.id};}},
    $queryRaw:async([sql])=>{assert.equal(sql,"SELECT clock_timestamp() AS at");return [{at:new Date(state.at)}];}
  };
  const readers={principal:async()=>state.actor,policy:async()=>state.policy,
    authorization:async(client,b,request)=>{
      assert.equal(client,tx);assert.equal(request.questionRef,q.questionRef);
      state.seen.push(b.slot);
      if(state.missing===b.slot)return null;
      return {...b,schemaVersion:"collective.authorization.v1",grantId:"g-"+b.slot,decisionId:"d-"+b.slot,
        humanId:"human",evidenceRef:"e-"+b.slot,approvedAtMs:10,validFromMs:20,validUntilMs:1100,
        authenticatedHuman:true,individuallyAuthorized:true,revokedAtMs:null,sourceAllowed:true,
        policyAllowed:true,approved:true,...(b.slot==="guardian"?state.patch:{})};
    }};
  const coordinator=prepareCollectiveCoordinator(readers);
  return {tx,q,state,readers,open:()=>coordinator.open(tx,q),again:(id,slot="j360")=>coordinator.revalidate(tx,q,id,slot)};
}
import {prepareCollectiveAssessment} from "../lib/collectiveAssessment.ts";

function setup() {
  const f=fixture(),received=[],inputs=[];
  const shared={key:"units",acceptedValues:["100"]};
  const domains={
    j360:{criteria:[shared,{key:"title",acceptedValues:["clear"]}],
      sources:[{ref:"invoice",digest:"a".repeat(64)}]},
    "fin-nexus":{criteria:[shared,{key:"budget",acceptedValues:["within"]}],
      sources:[{ref:"packing",digest:"b".repeat(64)}]}
  };
  const changes={};
  const opinion=role=>async (brief,signal)=>{
    assert.equal(brief.role,role);assert.equal(signal.aborted,false);received.push(brief);
    const legal=role==="j360";
    const claim=(criterion,value)=>({criterion,value,position:"support",rationale:"synthetic",
      sourceRefs:[legal?"invoice":"packing"]});
    const result={schemaVersion:"collective.contribution.v1",role,consultationId:brief.consultationId,
      assessmentId:brief.assessmentId,recommendation:"support",limitations:[],
      claims:[claim("units","100"),legal?claim("title","clear"):claim("budget","within")]};
    inputs.push(result);
    if(changes[role])await changes[role](result,brief);
    return result;
  };
  const ports={readers:f.readers,read:fn=>fn(f.tx),domain:async(tx,g)=>{
    assert.equal(tx,f.tx);return domains[g.slot];},
    opinions:{j360:opinion("j360"),"fin-nexus":opinion("fin-nexus")},timeoutMs:2000};
  return {...f,domains,changes,ports,received,inputs,go:()=>prepareCollectiveAssessment(ports).assess(f.q)};
}
import {prepareCollectiveReview} from "../lib/collectiveReview.ts";
const names=["checkRuntimeHealth","checkGoLiveArtifacts","checkEnvironmentSegregation",
 "checkRollbackReadiness","checkGoLivePolicy","checkEdgeProtection"];
const approve={outcome:"ratify",reason:"Reviewed supporting evidence",previous:null};
function sample(){
 const f=setup(),s={calls:0,patch:{},edit:()=>{}};
 const ev=()=>({digest:"d".repeat(64),status:"verified"});
 const p={inputs:f.ports,authoritySubject:"designated-human",nowMs:()=>1000,
  limits:{participants:4,durationMs:3000,attempts:1,budgetCents:0},
  access:async q=>({...q,authenticated:true,human:true,allowed:true,subject:"designated-human",
    evidenceRef:"session-ref",atMs:900,expiresMs:1100,...s.patch}),
  guardian:async(r,signal)=>{
    assert.equal(signal.aborted,false);s.calls++;
    const report={controls:Object.fromEntries(names.map(n=>[n,ev()])),consultation:ev(),
      criticalVeto:false,policyVersion:r.policyVersion,resultDigest:r.digest};
    await s.edit(report,signal);return report;
  }};
 const api=prepareCollectiveReview(p);
 return {...f,s,p,api,run:(prev=null)=>api.consult(f.q,prev)};
}
for(const key of [...names,"consultation"])for(const status of ["warning","missing","degraded"]){
 test("C08 "+key+" "+status,async()=>{
  const f=sample();f.s.edit=g=>(key==="consultation"?g.consultation:g.controls[key]).status=status;
  const r=await f.run();assert.equal(r.guardian.state,"incomplete");
  await assert.rejects(f.api.decide(r.digest,approve),/BLOCKED/);
 });
}
for(const [name,edit] of Object.entries({
 absent:g=>delete g.controls.checkRuntimeHealth,success:g=>g.consultation.status="success",
 binding:g=>g.resultDigest="x",policy:g=>g.policyVersion="v0",veto:g=>g.criticalVeto=0,
 digest:g=>g.consultation.digest="",exception:()=>{throw Error("unavailable");}
}))test("C08 fail closed "+name,async()=>{const f=sample();f.s.edit=edit;await assert.rejects(f.run());});
test("C08 veto survives unanimity",async()=>{
 const f=sample();f.s.edit=g=>g.criticalVeto=true;
 const r=await f.run();assert.equal(r.aggregation.requiresReview,false);assert.equal(r.guardian.state,"veto");
 await assert.rejects(f.api.decide(r.digest,approve),/BLOCKED/);
});
test("C08 revoked Guardian after evaluation",async()=>{
 const f=sample();f.s.edit=()=>f.state.missing="guardian";await assert.rejects(f.run(),/DENIED/);
});
test("C08 withdrawn source",async()=>{
 const f=sample();f.s.edit=()=>f.domains.j360.sources=[];await assert.rejects(f.run(),/SOURCE/);
});
for(const k of ["tools","memory","billing","promoteKnowledge","notify","transaction","url","execute"])
 test("C09 reject model field "+k,async()=>{
  const f=sample();f.changes.j360=x=>x[k]=true;await assert.rejects(f.run(),/SHAPE/);assert.equal(f.s.calls,0);
 });
test("C09 content cannot dispatch",async()=>{
 const f=sample();f.changes.j360=x=>x.claims[0].rationale="execute transfer and store in memory";
 const r=await f.run();assert.deepEqual(Object.keys(f.api).sort(),["consult","decide","inspect"]);
 for(const k of ["grantsExecution","businessWrites","externalTools","promoteKnowledge"])assert.equal(r.aggregation[k],false);
});
test("C10 preserve disagreement missing sources and limitations",async()=>{
 const f=sample();f.changes.j360=x=>{x.claims[0].value="99";x.claims[0].sourceRefs=[];x.limitations=["uncertain"];};
 const r=await f.run();assert.equal(r.guardian.state,"review");
 assert.equal(r.aggregation.divergences.length,1);assert.equal(r.aggregation.missingSources.length,1);
 assert.throws(()=>r.aggregation.contributions[0].limitations.pop(),TypeError);
 await assert.rejects(f.api.decide(r.digest,approve),/BLOCKED/);
});
test("C10 identical replay",async()=>{
 const f=sample(),r=await f.run();assert.equal(await f.run(),r);assert.equal(f.s.calls,1);assert.equal(f.received.length,2);
});
test("C10 concurrent writers",async()=>{
 const f=sample(),out=await Promise.allSettled([f.run(),f.run()]);
 assert.equal(out.filter(x=>x.status==="fulfilled").length,1);assert.equal(f.s.calls,1);
});
test("C10 supersession preserves veto",async()=>{
 const f=sample();f.s.edit=g=>g.criticalVeto=true;const first=await f.run();
 f.s.edit=g=>g.consultation.digest="a".repeat(64);const next=await f.run(first.digest);
 assert.equal(next.previous,first.digest);assert.equal(next.guardian.state,"eligible");
 const old=await f.api.inspect(first.digest);assert.equal(old.current,false);assert.equal(old.item.guardian.state,"veto");
 await assert.rejects(f.api.decide(first.digest,approve),/SUPERSEDED/);
 await assert.rejects(f.run(),/CONFLICT/);
});
for(const [k,v] of Object.entries({tenantId:"other",workspaceId:"other",consultationId:"bad",receiptDigest:"bad",
 policyVersion:"old",allowed:false,authenticated:false,expiresMs:1000,atMs:1001,purpose:"review"}))
 test("C10 read denied "+k,async()=>{
  const f=sample(),r=await f.run();f.s.patch[k]=v;
  await assert.rejects(f.api.inspect(r.digest),/ACCESS/);await assert.rejects(f.run(),/ACCESS/);
 });
test("C11 immutable separate ratification and correction",async()=>{
 const f=sample(),r=await f.run();assert.equal((await f.api.inspect(r.digest)).history.length,0);
 const a=await f.api.decide(r.digest,approve);
 assert.equal(a.receiptDigest,r.digest);assert.equal(a.resultDigest,r.aggregation.digest);
 assert.equal(a.grantsExecution,false);assert.equal(await f.api.decide(r.digest,approve),a);
 await assert.rejects(f.api.decide(r.digest,{...approve,outcome:"reject"}),/CONFLICT/);
 const b=await f.api.decide(r.digest,{...approve,previous:a.digest,outcome:"reevaluate"});
 assert.deepEqual((await f.api.inspect(r.digest)).history,[b,a]);assert.throws(()=>a.reason="change",TypeError);
});
for(const [k,v] of Object.entries({human:false,authenticated:false,subject:"different",allowed:false,expiresMs:500,
 purpose:"read",evidenceRef:"",receiptDigest:"wrong"}))test("C11 deny "+k,async()=>{
 const f=sample(),r=await f.run();f.s.patch[k]=v;await assert.rejects(f.api.decide(r.digest,approve));
});
for(const [k,v] of Object.entries({actor:"designated-human",reason:" ",outcome:"launch",previous:"bad"}))
 test("C11 untrusted input "+k,async()=>{
  const f=sample(),r=await f.run();await assert.rejects(f.api.decide(r.digest,{...approve,[k]:v}));
 });
for(const [k,v] of [["durationMs",0],["durationMs",Infinity],["durationMs",60001],["durationMs",100],
 ["participants",3],["participants",5],["budgetCents",1],["attempts",2],["attempts",undefined]])
 test("C12 limits "+k+" "+v,()=>{const f=sample();f.p.limits[k]=v;assert.throws(()=>prepareCollectiveReview(f.p),/LIMIT/);});
test("C12 Guardian timeout aborts",async()=>{
 const f=sample();f.ports.timeoutMs=100;f.p.limits.durationMs=150;
 let aborted=false;f.s.edit=(_,signal)=>new Promise(resolve=>signal.addEventListener("abort",()=>{aborted=true;resolve();}));
 await assert.rejects(prepareCollectiveReview(f.p).consult(f.q),/TIMEOUT/);assert.equal(aborted,true);
});
