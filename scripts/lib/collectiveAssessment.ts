// ADR-002 v2-r3 §§4-7. Private consultative backend. No dispatcher, storage or Guardian verdict.
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { prepareCollectiveCoordinator, type CollectiveReaders,
  type CollectiveParticipantAuthorization as Grant } from "./collectiveCoordinator.js";

type Coordinator = ReturnType<typeof prepareCollectiveCoordinator>;
type Plan = Awaited<ReturnType<Coordinator["open"]>>;
type Tx = Parameters<Coordinator["open"]>[0];
type Role = Plan["contributors"][number];
type Source = Readonly<{ref:string; digest:string}>;
type Rule = Readonly<{key:string; acceptedValues:readonly string[]}>;
type Domain = Readonly<{criteria:readonly Rule[]; sources:readonly Source[]}>;
type Brief = Readonly<{
  consultationId:string; assessmentId:string; request:Plan["request"];
  role:Role; agentVersion:string; policyVersion:string; domain:Domain;
}>;
type ReadOpinion = (brief:Brief,signal:AbortSignal)=>Promise<unknown>;
/** Backend dependencies only. Each reader retrieves its own independent opinion.
 * domain() returns policy-selected criterion keys and the current authorized source
 * inventory for THIS grant. Keys shared across roles must use the same units and meaning.
 * read() opens a fresh scoped transaction on each call. No grant comes from a model.
 */
export type CollectiveAssessmentPorts = Readonly<{
  readers:CollectiveReaders;
  read:<T>(fn:(tx:Tx)=>Promise<T>)=>Promise<T>;
  domain:(tx:Tx,grant:Grant)=>Promise<Domain|null>;
  opinions:Readonly<Record<Role,ReadOpinion>>;
  timeoutMs:number;
}>;
type Position = "support"|"oppose"|"conditional"|"unknown";
type Claim = Readonly<{criterion:string; value:string; position:Position;
  rationale:string; sources:readonly Source[]; unsourced:boolean}>;
export type CollectiveContribution = Readonly<{
  schemaVersion:"collective.contribution.v1"; contributionId:string; brief:Brief;
  authorization:Grant; recommendation:Position; claims:readonly Claim[];
  limitations:readonly string[];
}>;
type Side = Readonly<{role:Role; contributionId:string; value:string; position:Position}>;
export type CollectiveDivergence = Readonly<{
  schemaVersion:"collective.divergence.v1"; consultationId:string; divergenceId:string;
  kind:"recommendation"|"criterion"; criterion:string|null; left:Side; right:Side;
}>;
type Finding = "outsidePolicy"|"missing"|"unsourced"|"uncertain"|"conflict"|"objection"|"conditional"|"documented";
export type GuardianCommitteeDecision = Readonly<{
  schemaVersion:"collective.committee.v1"; consultationId:string; assessmentId:string;
  contributionId:string; role:Role; policyVersion:string;
  findings:readonly Readonly<{criterion:string; status:Finding}>[];
  requiresReview:boolean; grantsExecution:false;
}>;
export type CollectiveAggregation = Readonly<{
  schemaVersion:"collective.aggregation.v1"; consultationId:string; parentRunId:string;
  tenantId:string; workspaceId:string; policyVersion:string; request:Plan["request"];
  controlDecisions:readonly Readonly<{slot:string;grantId:string;decisionId:string;agentVersion:string}>[];
  contributions:readonly CollectiveContribution[]; divergences:readonly CollectiveDivergence[];
  agreements:readonly string[]; missingSources:readonly Readonly<{role:Role;criterion:string}>[];
  recommendations:readonly Readonly<{role:Role;position:Position}>[];
  assessments:readonly GuardianCommitteeDecision[];
  requiresReview:boolean; next:"guardian"; grantsExecution:false; externalTools:false;
  businessWrites:false; promoteKnowledge:false; digest:string;
}>;

function requireValue(ok:unknown,code:string):asserts ok {
  if(!ok) throw new Error("COLLECTIVE_42_"+code);
}
function record(v:unknown,keys:readonly string[]):asserts v is Record<string,unknown> {
  requireValue(v && typeof v==="object" && Object.getPrototypeOf(v)===Object.prototype &&
    Reflect.ownKeys(v).length===keys.length && keys.every(k=>{
      const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable && "value" in d;
    }),"SHAPE");
}
function list(v:unknown,max:number):unknown[] {
  requireValue(Array.isArray(v) && Object.getPrototypeOf(v)===Array.prototype && v.length<=max &&
    Reflect.ownKeys(v).length===v.length+1,"LIST");
  return Array.from({length:v.length},(_,i)=>{
    const d=Object.getOwnPropertyDescriptor(v,i);
    requireValue(d && "value" in d && d.enumerable,"LIST");return d.value as unknown;
  });
}
function text(v:unknown,max=256):string {
  requireValue(typeof v==="string" && v.length>0 && v.length<=max && v===v.trim() &&
    !/[\u0000-\u001f\u007f]/.test(v) && v===v.normalize("NFC"),"TEXT");
  return v;
}
function unique(items:string[]) {
  requireValue(new Set(items).size===items.length,"DUPLICATE");
  return items.sort();
}
function position(v:unknown):Position {
  requireValue(v==="support"||v==="oppose"||v==="conditional"||v==="unknown","POSITION");
  return v;
}
function compare(a:string,b:string){return a<b?-1:a>b?1:0;}
function digest(v:unknown):string {
  // Canonical key order even when trusted providers return different property order.
  return createHash("sha256").update(JSON.stringify(v,(_k,x)=>
    x && typeof x==="object" && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])) : x)).digest("hex");
}
function freeze<T>(v:T):T {
  if(v && typeof v==="object"){
    for(const child of Object.values(v))freeze(child);
    Object.freeze(v);
  }
  return v;
}
function domainOf(raw:unknown):Domain {
  record(raw,["criteria","sources"]);
  const criteria=list(raw.criteria,32).map(rule=>{
    record(rule,["key","acceptedValues"]);
    const acceptedValues=unique(list(rule.acceptedValues,32).map(x=>text(x,512)));
    requireValue(acceptedValues.length,"NO_RULE");
    return {key:text(rule.key,128),acceptedValues};
  }).sort((a,b)=>compare(a.key,b.key));
  unique(criteria.map(c=>c.key));
  requireValue(criteria.length,"NO_CRITERIA");
  const sources=list(raw.sources,64).map(s=>{
    record(s,["ref","digest"]);
    const ref=text(s.ref), hash=text(s.digest,64);
    requireValue(/^[a-f0-9]{64}$/.test(hash),"SOURCE_DIGEST");
    return {ref,digest:hash};
  }).sort((a,b)=>compare(a.ref,b.ref));
  unique(sources.map(s=>s.ref));
  return freeze({criteria,sources});
}
function grantFor(p:Plan,role:Role) {
  const grant=p.authorizations.find(g=>g.slot===role);
  requireValue(grant && grant.agentKey===role && grant.purpose==="participate","ROLE");
  return grant;
}
function briefFor(p:Plan,role:Role,domain:Domain):Brief {
  const g=grantFor(p,role);
  return freeze({consultationId:p.consultationId,request:p.request,role,agentVersion:g.agentVersion,
    policyVersion:g.policyVersion,domain,assessmentId:digest(["assessment.v1",g,domain])});
}
function contribution(raw:unknown,brief:Brief,authorization:Grant):CollectiveContribution {
  record(raw,["schemaVersion","consultationId","assessmentId","role","recommendation","claims","limitations"]);
  requireValue(raw.schemaVersion==="collective.contribution.v1" && raw.consultationId===brief.consultationId &&
    raw.assessmentId===brief.assessmentId && raw.role===brief.role,"BINDING");
  const claims=list(raw.claims,32).map(item=>{
    record(item,["criterion","value","position","rationale","sourceRefs"]);
    const criterion=text(item.criterion,128);
    requireValue(brief.domain.criteria.some(r=>r.key===criterion),"CRITERION");
    const sources=unique(list(item.sourceRefs,64).map(x=>text(x))).map(ref=>{
      const source=brief.domain.sources.find(s=>s.ref===ref);
      requireValue(source,"UNAUTHORIZED_SOURCE");return source;
    });
    return {criterion,value:text(item.value,512),position:position(item.position),
      rationale:text(item.rationale,2048),sources,unsourced:sources.length===0};
  }).sort((a,b)=>compare(a.criterion,b.criterion));
  requireValue(claims.length,"EMPTY");
  unique(claims.map(c=>c.criterion));
  const limitations=unique(list(raw.limitations,32).map(x=>text(x,1024)));
  const body={schemaVersion:"collective.contribution.v1" as const,brief,authorization,
    recommendation:position(raw.recommendation),claims,limitations};
  return freeze({...body,contributionId:digest(body)});
}
function side(c:CollectiveContribution,item?:Claim):Side {
  return {role:c.brief.role,contributionId:c.contributionId,
    value:item?.value??c.recommendation,position:item?.position??c.recommendation};
}
function committee(c:CollectiveContribution,disputes:CollectiveDivergence[]):GuardianCommitteeDecision {
  const {role,assessmentId,consultationId,policyVersion,domain}=c.brief;
  const findings=domain.criteria.map(({key:criterion,acceptedValues})=>{
    const claim=c.claims.find(x=>x.criterion===criterion);
    const status:Finding=!claim?"missing":claim.unsourced?"unsourced":claim.position==="unknown"?"uncertain":
      disputes.some(d=>d.criterion===criterion)?"conflict":claim.position==="oppose"?"objection":
      claim.position==="conditional"?"conditional":acceptedValues.includes(claim.value)?"documented":"outsidePolicy";
    return {criterion,status};
  });
  return {schemaVersion:"collective.committee.v1",consultationId,assessmentId,role,policyVersion,
    contributionId:c.contributionId,findings,grantsExecution:false,
    requiresReview:c.limitations.length>0 || c.recommendation!=="support" ||
      findings.some(f=>f.status!=="documented") || disputes.some(d=>d.kind==="recommendation")};
}
function aggregate(p:Plan,a:CollectiveContribution,b:CollectiveContribution):CollectiveAggregation {
  const {consultationId,request}=p;
  const {tenantId,workspaceId,policyVersion,parentRunId}=a.authorization;
  const divergences:CollectiveDivergence[]=[],agreements:string[]=[];
  function disagree(criterion:string|null,left:Side,right:Side) {
    const kind=criterion===null?"recommendation":"criterion";
    divergences.push({schemaVersion:"collective.divergence.v1",consultationId,kind,criterion,left,right,
      divergenceId:digest(["divergence.v1",consultationId,kind,criterion,left,right])});
  }
  if(a.recommendation!==b.recommendation)disagree(null,side(a),side(b));
  for(const x of a.claims) {
    const y=b.claims.find(c=>c.criterion===x.criterion);
    if(!y)continue;
    if(x.value!==y.value || x.position!==y.position)disagree(x.criterion,side(a,x),side(b,y));
    else if(!x.unsourced && !y.unsourced && x.position!=="unknown")agreements.push(x.criterion);
  }
  const contributions=[a,b];
  const assessments=contributions.map(c=>committee(c,divergences));
  const body={
    schemaVersion:"collective.aggregation.v1",consultationId,parentRunId,tenantId,workspaceId,policyVersion,
    request,contributions,divergences,agreements,assessments,
    controlDecisions:p.authorizations.map(({slot,grantId,decisionId,agentVersion})=>
      ({slot,grantId,decisionId,agentVersion})),
    recommendations:contributions.map(c=>({role:c.brief.role,position:c.recommendation})),
    missingSources:contributions.flatMap(c=>c.claims.filter(x=>x.unsourced)
      .map(x=>({role:c.brief.role,criterion:x.criterion}))),
    requiresReview:assessments.some(a=>a.requiresReview),next:"guardian",grantsExecution:false,
    externalTools:false,businessWrites:false,promoteKnowledge:false
  } as const;
  return freeze({...body,digest:digest(body)});
}

export function prepareCollectiveAssessment(ports:CollectiveAssessmentPorts) {
  const {read,domain,timeoutMs}=ports;
  const opinions=Object.freeze({...ports.opinions});
  const coordinator=prepareCollectiveCoordinator(ports.readers);
  requireValue(Number.isSafeInteger(timeoutMs) && timeoutMs>0 && timeoutMs<=2147483647,"TIMEOUT_CONFIG");
  requireValue([read,domain,opinions.j360,opinions["fin-nexus"]].every(f=>typeof f==="function") &&
    opinions.j360!==opinions["fin-nexus"],"READERS");
  async function snapshot(q:unknown) {
    return read(async tx=>{
      const plan=await coordinator.open(tx,q);
      const legal=briefFor(plan,"j360",domainOf(await domain(tx,grantFor(plan,"j360"))));
      const financial=briefFor(plan,"fin-nexus",domainOf(await domain(tx,grantFor(plan,"fin-nexus"))));
      for(const a of legal.domain.sources) {
        const b=financial.domain.sources.find(s=>s.ref===a.ref);
        requireValue(!b || b.digest===a.digest,"SOURCE_CONFLICT");
      }
      return {plan,legal,financial};
    });
  }
  async function assess(raw:unknown):Promise<CollectiveAggregation> {
    const controllers={j360:new AbortController(),"fin-nexus":new AbortController()};
    function stop(){for(const c of Object.values(controllers))c.abort();}
    const deadline=performance.now()+timeoutMs;
    function active() {
      requireValue(!controllers.j360.signal.aborted && performance.now()<deadline,"TIMEOUT");
    }
    async function run() {
      const initial=await snapshot(raw);
      const {plan,legal,financial}=initial;
      const pin=digest(initial);
      // Isolated readers get no peer result, credential, transaction or tool capability.
      async function collect(brief:Brief) {
        active();
        const opinion=await opinions[brief.role](brief,controllers[brief.role].signal);
        active();
        return contribution(opinion,brief,grantFor(plan,brief.role));
      }
      const [a,b]=await Promise.all([collect(legal),collect(financial)]);
      active();
      const final=await snapshot(plan.request);
      requireValue(digest(final)===pin,"STALE");
      const output=aggregate(plan,a,b);
      active();
      return output;
    }
    let timer:ReturnType<typeof setTimeout>|undefined;
    const limit=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{reject(new Error("COLLECTIVE_42_TIMEOUT"));stop();},timeoutMs);
    });
    try {return await Promise.race([run(),limit]);}
    finally {if(timer!==undefined)clearTimeout(timer);stop();}
  }
  return Object.freeze({assess});
}
