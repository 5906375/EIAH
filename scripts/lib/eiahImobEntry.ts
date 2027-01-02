// Private EIAH backend composition. No routes, environment defaults, Run handlers or boot code.
import {createHash,verify,type KeyObject} from "node:crypto";
import {readFile,realpath,lstat} from "node:fs/promises";
import {performance} from "node:perf_hooks";
import {isAbsolute} from "node:path";
import {prepareCollectiveFrontDoor,type CollectiveBackend} from "./collectiveFrontDoor.js";
import {prepareCollectiveCoordinator,type CollectivePolicy} from "./collectiveCoordinator.js";
import {prepareImobEvidence,type ImobEvidence} from "./imobCollectiveDomain.js";
import {getGuardianGoLiveArtifactPaths,getGuardianEnvironmentSegregationArtifactPaths,
  getGuardianEdgeProtectionArtifactPaths} from "../../packages/core/src/actions/guardianChecklistTools.js";

type Context=Parameters<typeof prepareCollectiveFrontDoor>[0];
type Tx=Parameters<CollectiveBackend["gate"]>[0];
type Actor=Context["authContext"];
type Vote=Parameters<ReturnType<typeof prepareCollectiveFrontDoor>["decide"]>[2];
const slots=["imob","j360","fin-nexus","guardian"] as const;
const scopes=["imob.collective.create","imob.collective.participate",
  "imob.collective.read","imob.collective.review"] as const;
type Slot=typeof slots[number];
const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
function requireOk(x:unknown,reason:string):asserts x {
  if(!x)throw Error("IMOB_"+reason);
}
function key(x:unknown):asserts x is string {
  requireOk(typeof x==="string" && /^[a-zA-Z0-9._:-]{1,96}$/.test(x),"ID");
}
function hex(x:unknown):asserts x is string {
  requireOk(typeof x==="string" && /^[a-f0-9]{64}$/.test(x),"DIGEST");
}
function time(n:number){requireOk(Number.isSafeInteger(n)&&n>0,"CLOCK");}
function exact(value:unknown,names:string[]) {
  requireOk(value && typeof value==="object" && Object.getPrototypeOf(value)===Object.prototype &&
    Reflect.ownKeys(value).length===names.length && names.every(k=>{
      const d=Object.getOwnPropertyDescriptor(value,k);
      return d?.enumerable && "value" in d;
    }),"INPUT");
}
export type ImobPermit={
  actor:Actor; membershipId:string; sessionRef:string; authority:string; parentRunId:string;
  policy:CollectivePolicy; environment:"isolated"; previous:string|null;
  questionRef:string; questionDigest:string; controlsDigest:string;
  approvalId:string; approvedAtMs:number; fromMs:number; untilMs:number;
  grants:Record<Slot,{id:string;untilMs:number}>;
  timeoutMs:number; limits:CollectiveBackend["limits"]; retention:"discard-at-close";
};
type Approval={permit:ImobPermit; signature:string};
type DecisionProof={id:string;atMs:number;untilMs:number;signature:string};
type Live={
  actor:Actor; sessionRef:string; memberId:string; authenticatedHuman:true;
  active:true; imob:true; permissions:readonly string[]; authorizedDigest:string;
  approvalId:string; revokedAtMs:null; revokedGrants:readonly string[]; validUntilMs:number;
  decisionRef:string|null;
};
// Server-only. live() reads the current permission, membership, source and revocation records.
// A dedicated interactive issuer verifies the person. No header, key or policy supplied by a caller.
export type ImobTrust={
  approved:Approval; trustedKey:KeyObject; authority:string; root:string;
  live:(tx:Tx)=>Promise<Live|null>;
  evidence:(tx:Tx)=>Promise<ImobEvidence|null>;
  decision:(tx:Tx,receipt:string)=>Promise<DecisionProof|null>;
  health:CollectiveBackend["localHealth"];
};
export async function sealImobControls(root:string) {
  requireOk(isAbsolute(root)&&root!=="/"&&await realpath(root)===root,"ROOT");
  const paths=new Map([...getGuardianGoLiveArtifactPaths(root),...getGuardianEnvironmentSegregationArtifactPaths(root),
    ...getGuardianEdgeProtectionArtifactPaths(root)].map(p=>[p.relativePath,p.absolutePath] as const));
  const manifest=await Promise.all(Array.from(paths,async ([name,file])=>{
    const st=await lstat(file);
    requireOk(st.isFile()&&st.size<=4194304&&await realpath(file)===file,"ARTIFACT");
    return [name,createHash("sha256").update(await readFile(file)).digest("hex")];
  }));
  return hash(manifest);
}
// Domain-separated signatures. No permission or signature from a Runs operation is accepted.
export function permitMaterial(p:ImobPermit) {
  const {tenantId,workspaceId,userId}=p.actor;
  const {policyVersion,profiles,createScope,participateScope}=p.policy;
  const {durationMs,participants,attempts,budgetCents}=p.limits;
  return Buffer.from(JSON.stringify(["eiah.imob.collective.grant.v1",p.environment,tenantId,workspaceId,userId,
    p.membershipId,p.sessionRef,p.authority,p.parentRunId,p.questionRef,p.questionDigest,p.controlsDigest,
    p.previous,p.approvalId,p.approvedAtMs,p.fromMs,p.untilMs,policyVersion,createScope,participateScope,scopes,
    slots.map(s=>[s,profiles[s].agentKey,profiles[s].agentVersion,profiles[s].assignmentId,p.grants[s].id,p.grants[s].untilMs]),
    durationMs,p.timeoutMs,participants,attempts,budgetCents,p.retention]));
}
export function reviewMaterial(p:ImobPermit,consultationId:string,receipt:string,
    v:Vote,d:Omit<DecisionProof,"signature">) {
  return Buffer.from(JSON.stringify(["eiah.imob.collective.review.v1",
    createHash("sha256").update(permitMaterial(p)).digest("hex"),consultationId,receipt,
    v.outcome,v.reason,v.previous,d.id,d.atMs,d.untilMs]));
}
function verifyProof(pub:KeyObject,material:Buffer,signature:string) {
  requireOk(pub.type==="public"&&pub.asymmetricKeyType==="ed25519"&&typeof signature==="string"&&
    /^[A-Za-z0-9_-]{86}$/.test(signature),"PROOF");
  const bytes=Buffer.from(signature,"base64url");
  requireOk(bytes.toString("base64url")===signature && verify(null,material,pub,bytes),"SIGNATURE");
  return createHash("sha256").update(bytes).digest("hex");
}
export function prepareEiahImobEntry(ctx:Context,trust:ImobTrust) {
  const {permit:p,signature}=structuredClone(trust.approved);
  const {trustedKey,authority,live,evidence,decision,root,health}=trust;
  const {tenantId,workspaceId,userId}=ctx.authContext;
  const who={tenantId,workspaceId,userId};
  const db=ctx.prisma;
  const same=(a:Actor)=>a.tenantId===tenantId && a.workspaceId===workspaceId && a.userId===userId;
  [tenantId,workspaceId,userId,p.membershipId,p.sessionRef,p.authority,p.parentRunId,p.questionRef,
    p.approvalId,p.policy.policyVersion].forEach(key);
  [p.controlsDigest,p.questionDigest].forEach(hex);
  if(p.previous!==null)hex(p.previous);
  requireOk(p.environment==="isolated" && p.retention==="discard-at-close" && same(p.actor) &&
    userId===authority && p.authority===authority && p.policy.createScope===scopes[0] &&
    p.policy.participateScope===scopes[1],"SCOPE");
  [p.approvedAtMs,p.fromMs,p.untilMs].forEach(time);
  requireOk(p.approvedAtMs<=p.fromMs && p.fromMs<p.untilMs,"TIME");
  exact(p.grants,[...slots]);
  exact(p.limits,["durationMs","participants","attempts","budgetCents"]);
  for(const s of slots){
    const grant=p.grants[s];
    key(grant.id);time(grant.untilMs);
    requireOk(p.policy.profiles[s].agentKey===s && grant.untilMs>p.fromMs && grant.untilMs<=p.untilMs,"PROFILE");
  }
  requireOk(new Set(slots.map(s=>p.grants[s].id)).size===4,"GRANTS");
  const approvalHash=verifyProof(trustedKey,permitMaterial(p),signature);
  // Preserve the existing coordinator's stream algorithm. Namespace its policy by the
  // signed context. A fresh human-approved successor can change only "previous".
  const streamPolicy={...p.policy,policyVersion:"imob-"+createHash("sha256")
    .update(permitMaterial({...p,previous:null})).update(trustedKey.export({type:"spki",format:"der"})).digest("hex")};
  const request={schemaVersion:"collective.request.v1" as const,parentRunId:p.parentRunId,
    questionRef:p.questionRef,questionDigest:p.questionDigest};
  const minEnd=Math.min(...slots.map(s=>p.grants[s].untilMs));
  async function current(tx:Tx,review=false) {
    const r=await live(tx);
    requireOk(r && same(r.actor) && r.sessionRef===p.sessionRef && r.memberId===p.membershipId &&
      r.active===true && r.imob===true && r.authenticatedHuman===true &&
      r.approvalId===p.approvalId && r.revokedAtMs===null && r.authorizedDigest===p.questionDigest &&
      Array.isArray(r.permissions) && scopes.slice(0,review?4:3).every(s=>r.permissions.includes(s)) &&
      Array.isArray(r.revokedGrants) && slots.every(s=>!r.revokedGrants.includes(p.grants[s].id)),"DENIED");
    const clock=await tx.$queryRaw<{at:Date}[]>`SELECT clock_timestamp() AS at`;
    const stamp=clock[0]?.at;
    requireOk(stamp instanceof Date,"CLOCK");
    const now=stamp.getTime();
    time(now);time(r.validUntilMs);
    const end=Math.min(r.validUntilMs,minEnd);
    requireOk(clock.length===1 && now>=p.fromMs && now<end,"EXPIRED");
    return {now,end,decisionRef:r.decisionRef};
  }
  async function source(tx:Tx) {
    await current(tx);
    const data=await evidence(tx);
    requireOk(data,"NO_SOURCE");
    const prepared=prepareImobEvidence(data);
    requireOk(prepared.questionRef===p.questionRef&&prepared.questionDigest===p.questionDigest,"SOURCE");
    return prepared;
  }
  const readers:CollectiveBackend["readers"]={
    principal:async tx=>{await current(tx);return {...who};},
    policy:async(tx,a)=>{requireOk(same(a),"ACTOR");await current(tx);return streamPolicy;},
    authorization:async(tx,b,q)=>{
      requireOk(same(b)&&b.membershipId===p.membershipId && b.parentRunId===p.parentRunId &&
        q.questionRef===p.questionRef && q.questionDigest===p.questionDigest,"BIND");
      await current(tx);
      return {...b,schemaVersion:"collective.authorization.v1",grantId:p.grants[b.slot].id,
        decisionId:p.approvalId,humanId:authority,evidenceRef:approvalHash,approvedAtMs:p.approvedAtMs,
        validFromMs:p.fromMs,validUntilMs:p.grants[b.slot].untilMs,revokedAtMs:null,authenticatedHuman:true,
        individuallyAuthorized:true,sourceAllowed:true,policyAllowed:true,approved:true};
    }};
  const coordinator=prepareCollectiveCoordinator(readers);
  type Input={operation:"consult"|"recover"}|{operation:"inspect";receipt:string}|
    {operation:"decide";receipt:string;vote:Vote};
  async function handle(input:Input) {
    requireOk(input && typeof input==="object" && "value" in (Object.getOwnPropertyDescriptor(input,"operation")??{}),"INPUT");
    const op=input.operation;
    requireOk(["consult","recover","inspect","decide"].includes(op),"OPERATION");
    exact(input,op==="decide"?["operation","receipt","vote"]:op==="inspect"?["operation","receipt"]:["operation"]);
    if(input.operation==="decide")exact(input.vote,["outcome","reason","previous"]);
    const raw=structuredClone(input);
    if("receipt" in raw)hex(raw.receipt);
    if(raw.operation==="decide"){
      exact(raw.vote,["outcome","reason","previous"]);
      requireOk(["ratify","reevaluate","reject"].includes(raw.vote.outcome) && typeof raw.vote.reason==="string" &&
        raw.vote.reason.length<=256 && raw.vote.reason.trim().length>0,"VOTE");
      if(raw.vote.previous!==null)hex(raw.vote.previous);
    }
    const {durationMs,attempts,budgetCents,participants}=p.limits;
    requireOk(Number.isSafeInteger(durationMs)&&durationMs>0&&durationMs<=60000&&participants===4&&
      attempts===1&&budgetCents===0&&Number.isSafeInteger(p.timeoutMs)&&p.timeoutMs>0&&p.timeoutMs<=durationMs,"LIMIT");
    const end=performance.now()+durationMs;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const fail=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error("IMOB_TIMEOUT")),durationMs);
    });
    const start=async()=>{
      const initial=await db.$transaction(async tx=>{
        const plan=await coordinator.open(tx,request);
        const prepared=await source(tx);
        return {plan,prepared};
      },{isolationLevel:"Serializable",maxWait:durationMs,timeout:durationMs});
      requireOk(performance.now()<end,"TIMEOUT");
      requireOk(await sealImobControls(root)===p.controlsDigest,"CONTROLS");
      return initial;
    };
    const {plan,prepared}=await Promise.race([start(),fail]).finally(()=>clearTimeout(timer));
    const ref={tenantId,workspaceId,parentRunId:p.parentRunId,consultationId:plan.consultationId};
    async function controls(){requireOk(await sealImobControls(root)===p.controlsDigest,"CONTROLS");}
    let verifiedReview:string|undefined;
    const backend:CollectiveBackend={readers,authoritySubject:authority,limits:p.limits,timeoutMs:p.timeoutMs,
      evidenceRoot:root,localHealth:health,opinions:prepared.opinions,
      domain:async(tx,g)=>(await source(tx)).domain(tx,g),
      guardianDecision:async(r,signal)=>{await controls();return prepared.guardianDecision(r,signal);},
      gate:async(tx,a,action,s)=>{
        requireOk((action===op || (op==="decide" && action==="inspect")) && same(a) && s.consultationId===ref.consultationId &&
          s.parentRunId===ref.parentRunId && s.tenantId===tenantId && s.workspaceId===workspaceId,"CONTEXT");
        const fresh=await coordinator.open(tx,request);
        requireOk(fresh.consultationId===ref.consultationId,"REBOUND");
        await source(tx);
        await current(tx,op==="decide");
        return true;
      },
      access:async(tx,q)=>{
        requireOk(q.consultationId===ref.consultationId&&q.policyVersion===streamPolicy.policyVersion &&
          q.tenantId===tenantId&&q.workspaceId===workspaceId&&q.parentRunId===p.parentRunId,"RECEIPT");
        let evidenceRef=approvalHash;
        const review=q.purpose==="review";
        const d=review?await decision(tx,q.receiptDigest):null;
        const state=await current(tx,review);
        let expiresMs=state.end;
        if(review){
          requireOk(raw.operation==="decide"&&q.receiptDigest===raw.receipt&&d&&d.id===state.decisionRef,"REVIEW");
          key(d.id);time(d.atMs);time(d.untilMs);
          requireOk(d.atMs>=p.fromMs&&d.atMs<=state.now&&state.now<d.untilMs&&d.untilMs<=p.untilMs,"REVIEW_TIME");
          evidenceRef=verifyProof(trustedKey,reviewMaterial(p,ref.consultationId,raw.receipt,raw.vote,d),d.signature);
          requireOk(verifiedReview===undefined || verifiedReview===evidenceRef,"REVIEW_CHANGED");
          verifiedReview=evidenceRef;
          expiresMs=Math.min(expiresMs,d.untilMs);
        }
        return {...q,subject:userId,authenticated:true,human:true,allowed:true,evidenceRef,
          atMs:p.fromMs,expiresMs};
      }};
    const compose=()=> {
      const left=Math.floor(end-performance.now());
      requireOk(left>0,"TIMEOUT");
      return prepareCollectiveFrontDoor({authContext:who,prisma:db},{...backend,
        limits:{...backend.limits,durationMs:left},timeoutMs:Math.min(p.timeoutMs,left)});
    };
    const entry=compose();
    const bound=(item:Awaited<ReturnType<typeof entry.consult>>)=>{
      requireOk(item.grants.length===4 && item.grants.every(g=>g.evidenceRef===approvalHash &&
        g.decisionId===p.approvalId) && item.previous===p.previous,"APPROVAL_CHANGED");
      return item;
    };
    switch(raw.operation){
      case "consult":return bound(await entry.consult(request,p.previous));
      case "inspect":{
        const result=await entry.inspect(ref,raw.receipt);
        bound(result.item);
        return result;
      }
      case "decide":{
        const info=await entry.inspect(ref,raw.receipt);
        requireOk(info.current&&!info.reviewRequired,"SUPERSEDED");
        bound(info.item);
        const result=await compose().decide(ref,raw.receipt,raw.vote);
        requireOk(verifiedReview && result.evidenceRef===verifiedReview,"REVIEW_CHANGED");
        return result;
      }
      case "recover":return entry.recover(ref);
    }
  }
  return Object.freeze({handle});
}
