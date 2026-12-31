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
test("C04 isolated immutable briefs and fresh grants",async()=>{
  const f=setup(),r=await f.go();
  assert.deepEqual(f.state.seen,Array(2).fill(["imob","j360","fin-nexus","guardian"]).flat());
  assert.equal(f.received.length,2);
  for(const b of f.received) {
    assert.deepEqual(Object.keys(b).sort(),["agentVersion","assessmentId","consultationId","domain","policyVersion","request","role"]);
    assert.throws(()=>b.domain.criteria.pop(),TypeError);
    assert.equal(b.domain.sources[0].ref,b.role==="j360"?"invoice":"packing");
  }
  assert.notEqual(f.received[0].assessmentId,f.received[1].assessmentId);
  assert.equal(r.contributions[0].authorization.agentVersion,"v1");
  assert.equal(r.controlDecisions.length,4);
});
for(const [k,v] of Object.entries({schemaVersion:"v0",role:"fin-nexus",consultationId:"foreign",
  assessmentId:"stale",recommendation:"approved",claims:[],limitations:[" "],tools:true,
  authorization:{},humanId:"admin",tenantId:"other",approve:true,grantsExecution:true})) {
  test("C04 reject envelope "+k,async()=>{
    const f=setup();f.changes.j360=x=>{x[k]=v};await assert.rejects(f.go(),/COLLECTIVE_42_/);
  });
}
for(const [k,v] of Object.entries({criterion:"unlisted",position:"approved",value:"",sourceRefs:["packing"],
  rationale:" ",unsourced:false,sourceDigest:"forged",tool:"debit",policyVersion:"v9"})) {
  test("C04 reject claim "+k,async()=>{
    const f=setup();f.changes.j360=x=>{x.claims[0][k]=v};await assert.rejects(f.go(),/COLLECTIVE_42_/);
  });
}
for(const [k,change] of Object.entries({
  criteria:x=>x.claims.push(x.claims[0]),source:x=>x.claims[0].sourceRefs.push("invoice"),
  limitations:x=>x.limitations=["a","a"],sparse:x=>{delete x.claims[0]},
  getter:x=>Object.defineProperty(x,"role",{get(){throw Error("getter executed")}}),
  size:x=>x.limitations=Array(33).fill("x"),null:x=>{x.claims[0]=null}
}))test("C04 reject "+k,async()=>{
  const f=setup();f.changes.j360=change;await assert.rejects(f.go(),/COLLECTIVE_42_/);
});
test("C05 100 vs 96 units and opposite recommendations preserved",async()=>{
  const f=setup();f.changes["fin-nexus"]=x=>{x.claims[0].value="96";x.recommendation="oppose"};
  const r=await f.go();
  assert.deepEqual(r.divergences.map(x=>x.kind),["recommendation","criterion"]);
  const d=r.divergences[1];
  assert.equal(d.criterion,"units");assert.equal(d.left.value,"100");assert.equal(d.right.value,"96");
  assert.equal(d.left.contributionId,r.contributions[0].contributionId);
  assert.equal(d.right.contributionId,r.contributions[1].contributionId);
  assert.notEqual(d.divergenceId,r.divergences[0].divergenceId);
  assert.deepEqual(r.agreements,[]);assert.equal(r.requiresReview,true);
  for(const a of r.assessments)assert.ok(a.findings.some(x=>x.status==="conflict"));
});
test("C05 equal values divergent position",async()=>{
  const f=setup();f.changes.j360=x=>{x.claims[0].position="conditional"};
  const r=await f.go();assert.equal(r.divergences[0].criterion,"units");assert.deepEqual(r.agreements,[]);
});
test("C05 unsourced disagreement and limitations retained",async()=>{
  const f=setup();f.changes.j360=x=>{x.claims[0].sourceRefs=[];x.claims[0].value="98";x.limitations=["no origin"]};
  const r=await f.go();assert.equal(r.divergences.length,1);
  assert.deepEqual(r.missingSources,[{role:"j360",criterion:"units"}]);
  assert.deepEqual(r.contributions[0].limitations,["no origin"]);
  assert.equal(r.assessments[0].findings.find(x=>x.criterion==="units").status,"unsourced");
});
test("C05 equal unsourced values never count as agreement",async()=>{
  const f=setup();f.changes.j360=x=>{x.claims[0].sourceRefs=[]};
  const r=await f.go();assert.deepEqual(r.agreements,[]);assert.equal(r.requiresReview,true);
});
test("C06 replay independent of timing and order",async()=>{
  const f=setup(),r=await f.go();
  f.changes.j360=async x=>{await new Promise(resolve=>setTimeout(resolve,8));x.claims.reverse()};
  f.domains.j360.criteria.reverse();const repeat=await f.go();
  assert.deepEqual(r,repeat);assert.deepEqual(r.agreements,["units"]);
  assert.equal(r.divergences.length,0);assert.match(r.digest,/^[0-9a-f]{64}$/);
  assert.equal(r.requiresReview,false);assert.equal(r.next,"guardian");
  assert.deepEqual(r.contributions.map(c=>c.brief.role),["j360","fin-nexus"]);
  for(const k of ["externalTools","businessWrites","promoteKnowledge","grantsExecution"])assert.equal(r[k],false);
  assert.ok(r.assessments.every(a=>a.grantsExecution===false));assert.equal("approved" in r,false);
});
test("C06 immutable output, limitations change digest",async()=>{
  const f=setup(),r=await f.go();f.inputs[0].claims[0].value="999";
  assert.equal(r.contributions[0].claims.find(x=>x.criterion==="units").value,"100");
  assert.throws(()=>{r.contributions[0].claims[0].sources[0].ref="other"},TypeError);
  f.changes.j360=x=>{x.limitations=["one source"]};
  const changed=await f.go();assert.notEqual(r.digest,changed.digest);assert.ok(changed.requiresReview);
});
for(const role of ["j360","fin-nexus","guardian","imob"])test("C06 missing grant "+role,async()=>{
  const f=setup();f.state.missing=role;await assert.rejects(f.go(),/DENIED/);assert.equal(f.received.length,0);
});
for(const [name,change] of Object.entries({
  revocation:f=>{f.state.patch.revokedAtMs=980},expiry:f=>{f.state.at=1100},
  membership:f=>{f.state.members=[]},policy:f=>{f.state.policy.policyVersion="v2"},
  disabled:f=>{f.state.off="fin-nexus"},source:f=>{f.domains.j360.sources=[]},
  rule:f=>{f.domains.j360.criteria[1].acceptedValues=["other"]},
  proof:f=>{f.state.patch.decisionId="changed"},scope:f=>{f.state.run.workspaceId="elsewhere"}
}))test("C06 mid-flight "+name,async()=>{
  const f=setup();f.changes.j360=()=>change(f);await assert.rejects(f.go(),/COLLECTIVE_/);
});
test("C06 required reader timeout aborts without partial aggregation",async()=>{
  const f=setup();f.ports.timeoutMs=40;let signal;
  f.ports.opinions.j360=(_,s)=>{signal=s;return new Promise(()=>{})};
  await assert.rejects(f.go(),/TIMEOUT/);assert.equal(signal.aborted,true);
});
test("C06 no fallback after reader fault",async()=>{
  const f=setup();f.ports.opinions.j360=async()=>{throw Error("offline")};await assert.rejects(f.go(),/offline/);
});
test("C06 no source collision across domains",async()=>{
  const f=setup();f.domains.j360.sources[0].ref="packing";await assert.rejects(f.go(),/SOURCE_CONFLICT/);
});
for(const [name,change] of Object.entries({
  noReader:f=>{delete f.ports.opinions.j360},duplicateReader:f=>{f.ports.opinions.j360=f.ports.opinions["fin-nexus"]},
  unbounded:f=>{f.ports.timeoutMs=Infinity},noCriteria:f=>{f.domains.j360.criteria=[]},
  badDigest:f=>{f.domains.j360.sources[0].digest="invalid"},noPolicy:f=>{f.domains.j360=null},
  emptyRule:f=>{f.domains.j360.criteria[1].acceptedValues=[]},duplicate:f=>{f.domains.j360.criteria.push(f.domains.j360.criteria[0])}
}))test("C07 invalid domain configuration "+name,async()=>{
  const f=setup();change(f);await assert.rejects(async()=>f.go(),/COLLECTIVE_42_/);assert.equal(f.received.length,0);
});
for(const [status,change] of Object.entries({
  missing:x=>{x.claims.pop()},unsourced:x=>{x.claims[1].sourceRefs=[]},
  uncertain:x=>{x.claims[1].position="unknown"},objection:x=>{x.claims[1].position="oppose"},
  conditional:x=>{x.claims[1].position="conditional"},outsidePolicy:x=>{x.claims[1].value="unclear"}
}))test("C07 specific domain finding "+status,async()=>{
  const f=setup();f.changes.j360=change;const r=await f.go();
  assert.equal(r.assessments[0].findings.find(x=>x.criterion==="title").status,status);
  assert.ok(r.assessments[0].requiresReview);assert.equal(r.assessments[1].requiresReview,false);
  assert.deepEqual(r.recommendations.map(x=>x.position),["support","support"]);
  assert.equal(r.requiresReview,true);assert.equal(r.next,"guardian");
});
