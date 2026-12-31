// ADR-002 v2-r3 §§2,4,5,7. Private backend only. No side effects or automatic binding.
import { createHash } from "node:crypto";
import type { P1PilotPorts } from "./p1RunComposition.js";

type Tx = Parameters<P1PilotPorts["authority"]>[0];
type Principal = Readonly<{tenantId:string; workspaceId:string; userId:string}>;
const roles = ["j360","fin-nexus","guardian"] as const;
type Participant = typeof roles[number];
type Slot = "imob" | Participant;
type Profile = Readonly<{agentKey:string; agentVersion:string; assignmentId:string}>;
export type CollectivePolicy = Readonly<{
  policyVersion:string; createScope:string; participateScope:string;
  profiles:Readonly<Record<Slot,Profile>>;
}>;
export type CollectiveConsultationRequest = Readonly<{
  schemaVersion:"collective.request.v1"; parentRunId:string; questionRef:string; questionDigest:string;
}>;
type Binding = Principal & Profile & Readonly<{
  consultationId:string; parentRunId:string; policyVersion:string; slot:Slot; scope:string;
  membershipId:string; purpose:"create"|"participate"; requestDigest:string;
}>;
export type CollectiveParticipantAuthorization = Binding & Readonly<{
  schemaVersion:"collective.authorization.v1"; grantId:string; decisionId:string;
  humanId:string; evidenceRef:string; approvedAtMs:number; validFromMs:number;
  validUntilMs:number; revokedAtMs:null; authenticatedHuman:true; individuallyAuthorized:true;
  sourceAllowed:true; policyAllowed:true; approved:true;
}>;
/** Inject only at the authenticated server boundary. The reader verifies approval,
 * policy, current account, source digest/access and revocation from trusted records.
 * Pins (including IMOB's actual key) belong to the backend, never the request.
 * Run each evaluation in a fresh backend transaction. This plan grants no tool access.
 */
export type CollectiveReaders = Readonly<{
  principal:(tx:Tx)=>Promise<Principal|null>;
  policy:(tx:Tx,actor:Principal)=>Promise<CollectivePolicy|null>;
  authorization:(tx:Tx,binding:Binding,request:CollectiveConsultationRequest)=>
    Promise<CollectiveParticipantAuthorization|null>;
}>;
function check(ok:unknown,code:string):asserts ok {
  if(!ok) throw new Error("COLLECTIVE_"+code);
}
function exact(value:unknown,names:readonly string[]):asserts value is Record<string,unknown> {
  check(value && typeof value==="object" && Object.getPrototypeOf(value)===Object.prototype &&
    Reflect.ownKeys(value).length===names.length && names.every(k=>{
      const d=Object.getOwnPropertyDescriptor(value,k);
      return d?.enumerable && "value" in d;
    }),"SHAPE");
}
function key(s:unknown):asserts s is string {
  check(typeof s==="string" && s.length>0 && s.length<=256 && s===s.trim() &&
    !/[\u0000-\u001f\u007f]/.test(s),"IDENTITY");
}
function request(raw:unknown):CollectiveConsultationRequest {
  exact(raw,["schemaVersion","parentRunId","questionRef","questionDigest"]);
  const {schemaVersion,parentRunId,questionRef,questionDigest}=raw;
  key(parentRunId); key(questionRef);
  check(schemaVersion==="collective.request.v1" && typeof questionDigest==="string" &&
    /^[a-f0-9]{64}$/.test(questionDigest),"REQUEST");
  return Object.freeze({schemaVersion,parentRunId,questionRef,questionDigest} as const);
}
// Fixed positional tuples of validated primitives; no caller-selected object ordering.
const hash=(parts:readonly unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const slots:readonly Slot[]=["imob",...roles];
function validatePolicy(p:CollectivePolicy|null) {
  check(p,"POLICY");
  key(p.policyVersion); key(p.createScope); key(p.participateScope);
  check(p.createScope!==p.participateScope,"SCOPES");
  exact(p.profiles,slots);
  const ids=new Set<string>();
  for(const slot of slots) {
    const a=p.profiles[slot];
    exact(a,["agentKey","agentVersion","assignmentId"]);
    key(a.agentKey); key(a.agentVersion); key(a.assignmentId);
    check(slot==="imob" ? !roles.some(r=>r===a.agentKey) : a.agentKey===slot,"PROFILE");
    check(!ids.has(a.assignmentId),"DUPLICATE_ASSIGNMENT");
    ids.add(a.assignmentId);
    Object.freeze(a);
  }
  Object.freeze(p.profiles);
  return Object.freeze(p);
}
function proof(a:CollectiveParticipantAuthorization|null,b:Binding) {
  check(a,"DENIED");
  exact(a,[...Object.keys(b),"schemaVersion","grantId","decisionId","humanId","evidenceRef",
    "approvedAtMs","validFromMs","validUntilMs","revokedAtMs","authenticatedHuman",
    "individuallyAuthorized","sourceAllowed","policyAllowed","approved"]);
  check(a.schemaVersion==="collective.authorization.v1" &&
    (Object.keys(b) as (keyof Binding)[]).every(k=>a[k]===b[k]),"BINDING");
  for(const v of [a.grantId,a.decisionId,a.humanId,a.evidenceRef]) key(v);
  check(a.approved===true && a.authenticatedHuman===true && a.individuallyAuthorized===true &&
    a.sourceAllowed===true && a.policyAllowed===true && a.revokedAtMs===null,"DENIED");
  check([a.approvedAtMs,a.validFromMs,a.validUntilMs].every(x=>Number.isSafeInteger(x)&&x>0),"TIME");
  return Object.freeze({...a});
}
export function prepareCollectiveCoordinator(readers:CollectiveReaders) {
  const {principal,policy,authorization}=readers;
  check([principal,policy,authorization].every(f=>typeof f==="function"),"READERS");
  async function evaluate(tx:Tx,raw:unknown) {
    const q=request(raw);
    const actor=await principal(tx);
    check(actor,"PRINCIPAL");
    exact(actor,["tenantId","workspaceId","userId"]);
    const {tenantId,workspaceId,userId}=actor;
    key(tenantId); key(workspaceId); key(userId);
    const who=Object.freeze({tenantId,workspaceId,userId});
    const p=validatePolicy(structuredClone(await policy(tx,who)));
    const imob=p.profiles.imob;
    const members=await tx.tenantMembership.findMany({where:{tenantId,userId},take:2,select:{id:true}});
    const member=members[0];
    check(members.length===1 && member,"MEMBERSHIP");
    key(member.id);
    const run=await tx.run.findFirst({where:{id:q.parentRunId,tenantId,workspaceId,userId,agent:imob.agentKey},
      select:{id:true,tenantId:true,workspaceId:true,userId:true,agent:true,assignmentId:true,agentVersion:true,status:true,finishedAt:true}});
    check(run && run.id===q.parentRunId && run.tenantId===tenantId && run.workspaceId===workspaceId &&
      run.userId===userId && run.agent===imob.agentKey && run.agentVersion===imob.agentVersion &&
      run.assignmentId===imob.assignmentId && run.finishedAt===null &&
      (run.status==="pending" || run.status==="running"),"PARENT");
    const requestDigest=hash([q.schemaVersion,q.parentRunId,q.questionRef,q.questionDigest]);
    // One parent may have several questions. Same content + same context = same ID.
    const consultationId=hash(["collective.v1",tenantId,workspaceId,userId,member.id,requestDigest,
      p.policyVersion,p.createScope,p.participateScope,slots.map(s=>{
        const a=p.profiles[s]; return [s,a.agentKey,a.agentVersion,a.assignmentId];
      })]);
    const grants:CollectiveParticipantAuthorization[]=[];
    for(const slot of slots) {
      const a=p.profiles[slot];
      const assignment=await tx.workspaceAgentAssignment.findFirst({where:{tenantId,workspaceId,
        id:a.assignmentId,agentKey:a.agentKey,agentVersion:a.agentVersion,enabled:true},select:{id:true}});
      check(assignment?.id===a.assignmentId,"ASSIGNMENT");
      const b:Binding=Object.freeze({...who,...a,slot,consultationId,requestDigest,
        parentRunId:q.parentRunId,membershipId:member.id,policyVersion:p.policyVersion,
        scope:slot==="imob"?p.createScope:p.participateScope,
        purpose:slot==="imob"?"create" as const:"participate" as const});
      grants.push(proof(await authorization(tx,b,q),b));
    }
    check(new Set(grants.map(g=>g.grantId)).size===slots.length,"SHARED_GRANT");
    const clock=await tx.$queryRaw<{at:Date}[]>`SELECT clock_timestamp() AS at`;
    const at=clock[0]?.at;
    check(clock.length===1 && at instanceof Date && Number.isFinite(at.getTime()),"CLOCK");
    const now=at.getTime();
    check(grants.every(g=>g.approvedAtMs<=now && g.validFromMs<=now && now<g.validUntilMs),"EXPIRED");
    return Object.freeze({consultationId,request:q,authorizations:Object.freeze(grants),
      contributors:Object.freeze(["j360","fin-nexus"] as const),guardian:"guardian" as const,
      externalTools:false as const,businessWrites:false as const,promoteKnowledge:false as const});
  }
  return Object.freeze({
    open:evaluate,
    // Re-read all grants, including Guardian. Never accept a serialized plan as authority.
    async revalidate(tx:Tx,raw:unknown,expectedId:string,slot:Participant) {
      check(roles.includes(slot),"SLOT");
      const current=await evaluate(tx,raw);
      check(current.consultationId===expectedId,"STALE");
      const grant=current.authorizations.find(g=>g.slot===slot);
      check(grant,"DENIED");
      return grant;
    }
  });
}
