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
  return {q,state,readers,open:()=>coordinator.open(tx,q),again:(id,slot="j360")=>coordinator.revalidate(tx,q,id,slot)};
}
test("C01 stable identity, authorized plan, no business capabilities",async()=>{
  const f=fixture(),a=await f.open(),b=await f.open();
  assert.deepEqual(a,b);assert.deepEqual(a.contributors,["j360","fin-nexus"]);
  assert.equal(a.guardian,"guardian");assert.deepEqual(a.authorizations.map(g=>g.purpose),["create","participate","participate","participate"]);
  assert.deepEqual(a.authorizations.map(g=>g.scope),["fixture.create",...Array(3).fill("fixture.participate")]);
  for(const k of ["externalTools","businessWrites","promoteKnowledge"])assert.equal(a[k],false);
  assert.throws(()=>{a.authorizations[0].approved=false},TypeError);
  f.q.questionDigest="b".repeat(64);
  assert.notEqual((await f.open()).consultationId,a.consultationId);
});
for(const [field,value] of Object.entries({schemaVersion:"v2",questionRef:" ",questionDigest:"x",parentRunId:"",
  tenantId:"t",userId:"u",participants:["j360"],tools:true,approved:true,policy:{},grant:{}})){
  test("C01 invalid input "+field,async()=>{const f=fixture();f.q[field]=value;
    await assert.rejects(f.open(),/COLLECTIVE_(SHAPE|IDENTITY|REQUEST)/);assert.equal(f.state.seen.length,0);});
}
for(const field of ["tenantId","workspaceId","userId","agent","agentVersion","assignmentId","id","status","finishedAt"]){
  test("C01 persisted parent mismatch "+field,async()=>{const f=fixture();f.state.run[field]="other";
    await assert.rejects(f.open(),/COLLECTIVE_PARENT/);});
}
for(const field of ["tenantId","workspaceId","userId","parentRunId","scope","purpose","policyVersion","requestDigest",
 "consultationId","assignmentId","agentVersion","agentKey","slot","membershipId"]){
  test("C02 grant mismatch "+field,async()=>{const f=fixture();f.state.patch[field]="other";
    await assert.rejects(f.open(),/COLLECTIVE_BINDING/);});
}
for(const [field,value] of Object.entries({authenticatedHuman:false,individuallyAuthorized:false,sourceAllowed:false,
  policyAllowed:false,approved:1,revokedAtMs:999,validUntilMs:1000,validFromMs:1001,approvedAtMs:1001,
  decisionId:"",evidenceRef:"",humanId:"",grantId:"g-j360",validity:"ignored"})){
  test("C02 deny "+field,async()=>{const f=fixture();f.state.patch[field]=value;
    await assert.rejects(f.open(),/COLLECTIVE_/);});
}
for(const slot of ["imob","j360","fin-nexus","guardian"]){
  test("C02 required "+slot,async()=>{const f=fixture();f.state.missing=slot;
    await assert.rejects(f.open(),/COLLECTIVE_DENIED/);f.state.missing=null;f.state.off=slot;
    await assert.rejects(f.open(),/COLLECTIVE_ASSIGNMENT/);});
}
test("C02 principal, membership and ambiguous identity",async()=>{
  const f=fixture();f.state.members=[];await assert.rejects(f.open(),/MEMBERSHIP/);
  f.state.members=[{id:"m"},{id:"n"}];await assert.rejects(f.open(),/MEMBERSHIP/);
  f.state.actor=null;await assert.rejects(f.open(),/PRINCIPAL/);
});
test("C03 revalidate all including Guardian and source",async()=>{
  const f=fixture(),a=await f.open();f.state.seen=[];
  assert.equal((await f.again(a.consultationId)).slot,"j360");
  assert.deepEqual(f.state.seen,["imob","j360","fin-nexus","guardian"]);
  f.state.patch.sourceAllowed=false;await assert.rejects(f.again(a.consultationId),/DENIED/);
  f.state.patch={revokedAtMs:900};await assert.rejects(f.again(a.consultationId),/DENIED/);
});
test("C03 stale policy, forbidden slot and expiry",async()=>{
  const f=fixture(),a=await f.open();
  await assert.rejects(f.again(a.consultationId,"imob"),/SLOT/);
  f.state.policy.policyVersion="v2";await assert.rejects(f.again(a.consultationId),/STALE/);
  f.state.at=1100;await assert.rejects(f.open(),/EXPIRED/);
});
test("C03 no alternative roster or implicit permissions",async()=>{
  const f=fixture();f.state.policy.profiles.guardian.agentKey="other";await assert.rejects(f.open(),/PROFILE/);
  f.state.policy.participateScope="fixture.create";await assert.rejects(f.open(),/SCOPES/);
  assert.throws(()=>prepareCollectiveCoordinator({}),/READERS/);
});
