// Private composition only. Readers are installed by the trusted server root,
// never resolved from HTTP, job payloads, environment defaults or the ledger under audit.
import {createHash} from "node:crypto";
import type {P1PilotPorts} from "./p1RunComposition.js";
import {p1EffectId,p1MeterDigest} from "../../apps/api/src/services/p1RunEffects.js";

type Ports=P1PilotPorts;
type Tx=Parameters<Ports["authority"]>[0];
type Pilot=Parameters<Ports["authority"]>[1];
type Scope=Parameters<Ports["legacy"]>[1];
type Stage=Parameters<Ports["authority"]>[2];
type Grant=Parameters<Ports["grant"]>[1];
type Meter=Parameters<Ports["audit"]>[3];
type Decision=Readonly<{stage:Stage|"grant"|"gate";runId:string|null;detail:string;
  grant?:Readonly<Grant>}>;
type RecordScope=Readonly<{tenantId:string;workspaceId:string;runId:string}>;
type Access=Pilot & Decision & {membershipId:string;role:string;customRoleId:string|null;
  assignmentId:string;agentVersion:string;billingStatus:string;accountEligible:boolean;allowed:boolean;
  validFrom:Date;validUntil:Date;revokedAt:Date|null;criticality:"low"|"medium"|"high"|"critical"|null};
type Boundary=Pilot & {catalogDigest:string;exclusiveReceiptWriter:boolean;exclusiveDebitWriter:boolean;
  noParallelProjection:boolean;billingGuards:boolean;quotaColumnsRestricted:boolean;
  meterIndependent:boolean;planCycleStart:Date;planCycleEnd:Date;validUntil:Date};
export type P1ServerSources=Readonly<{
  // Re-read trusted policy and revocation state for each invocation; never cache a grant.
  decision:(tx:Tx,p:Pilot,d:Decision)=>Promise<Access|null>;
  // Approved baseline from an independent review, never learned on first use.
  boundary:(tx:Tx,p:Pilot)=>Promise<Boundary|null>;
  legacyRecord:(tx:Tx,s:Scope)=>Promise<(RecordScope & {userId:string;agent:string;
    admittedAt:Date;cutover:Date;registryRef:string})|null>;
  // Independent accounting producer supplies the expected digest and total.
  meter:(tx:Tx,s:Scope,command:string)=>Promise<(Meter & {sourceRef:string;pricingVersion:string})|null>;
  observation:(tx:Tx,s:Scope,key:string)=>Promise<(RecordScope & {effectId:string;
    outcome:"confirmed"|"unknown";ref:string;fingerprint:string})|null>;
}>;
function must(v:unknown,why:string):asserts v {
  if(!v) throw new Error("P1_TRUST_"+why);
}
const key=(v:unknown):v is string=>typeof v==="string" && v.length>0 && v===v.trim() && !/[\x00-\x1f\x7f]/.test(v);
const time=(v:Date)=>v instanceof Date && Number.isFinite(v.getTime());
const scope=(a:Scope,b:Scope)=>key(a.runId)&&a.tenantId===b.tenantId&&a.workspaceId===b.workspaceId&&a.runId===b.runId;
const pilot=(a:Pilot,b:Pilot)=>a.tenantId===b.tenantId&&a.workspaceId===b.workspaceId&&
  a.userId===b.userId&&a.agent===b.agent&&a.writerRole===b.writerRole;
async function now(tx:Tx){
  const rows=await tx.$queryRaw<{at:Date}[]>`SELECT clock_timestamp() AS at`;
  must(rows.length===1&&rows[0]&&time(rows[0].at),"CLOCK");
  return rows[0].at;
}
// Fingerprint actual definitions, including function bodies and index predicate.
// The caller must also independently verify effective grants and competing writers.
export async function p1ProtectionDigest(tx:Tx){
  const rows=await tx.$queryRaw<{item:string;definition:string}[]>`
    SELECT c.relname::text||'.'||t.tgname::text AS item,
      t.tgenabled::text||':'||pg_catalog.pg_get_triggerdef(t.oid)||':'||
      pg_catalog.pg_get_functiondef(t.tgfoid) AS definition
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND NOT t.tgisinternal AND c.relname IN
      ('guardrail_audit_ledger','billing_ledger','run_usage_breakdowns')
    UNION ALL SELECT 'billing_one_p1_debit',pg_catalog.pg_get_indexdef(i.indexrelid)
    FROM pg_catalog.pg_index i WHERE i.indexrelid=to_regclass('public.billing_one_p1_debit')
      AND i.indrelid='public.billing_ledger'::regclass AND i.indisvalid AND i.indisready
      AND i.indisunique AND i.indpred IS NOT NULL
    ORDER BY 1`;
  must(rows.length>=8&&rows.some(r=>r.item==="billing_one_p1_debit")&&
    rows.every(r=>key(r.item)&&typeof r.definition==="string"&&r.definition.trim()),"CATALOG");
  return createHash("sha256").update(JSON.stringify(rows.map(r=>[r.item,r.definition]))).digest("hex");
}
export function trustedP1Ports(config:Pilot,input:P1ServerSources):Ports{
  const {tenantId,workspaceId,userId,agent,writerRole}=config;
  const p=Object.freeze({tenantId,workspaceId,userId,agent,writerRole});
  const {decision,boundary,legacyRecord,meter,observation}=input;
  must(Object.values(p).every(key)&&[decision,boundary,legacyRecord,meter,observation].every(f=>typeof f==="function"),"SOURCES");
  function scoped(s:Scope){
    must(s.tenantId===tenantId&&s.workspaceId===workspaceId&&key(s.runId),"SCOPE");
    return Object.freeze({tenantId,workspaceId,runId:s.runId});
  }
  async function protect(tx:Tx){
    const roles=await tx.$queryRaw<{role:string;safe:boolean}[]>`SELECT current_user::text AS role,
      (NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND
       NOT has_schema_privilege(current_user,'public','CREATE') AND
       NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid IN
         ('public.guardrail_audit_ledger'::regclass,'public.billing_ledger'::regclass,'public.run_usage_breakdowns'::regclass)
         AND (pg_has_role(current_user,c.relowner,'USAGE') OR has_any_column_privilege(current_user,c.oid,'UPDATE')
           OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER'))) AND
       NOT has_any_column_privilege(current_user,'public.run_usage_breakdowns','INSERT')) AS safe
      FROM pg_catalog.pg_roles WHERE rolname=current_user`;
    must(roles.length===1&&roles[0]?.role===writerRole&&roles[0]?.safe===true,"ROLE_ACL");
    const a=await boundary(tx,p);
    must(a&&pilot(p,a)&&a.exclusiveReceiptWriter===true&&a.exclusiveDebitWriter===true&&
      a.noParallelProjection===true&&a.billingGuards===true&&a.quotaColumnsRestricted===true&&
      a.meterIndependent===true&&time(a.planCycleStart)&&time(a.planCycleEnd)&&a.planCycleStart<a.planCycleEnd&&
      time(a.validUntil)&&a.catalogDigest===await p1ProtectionDigest(tx)&&a.validUntil>await now(tx),"BOUNDARY");
    return a;
  }
  async function authorize(tx:Tx,d:Decision){
    must(key(d.detail)&&(key(d.runId)||(d.runId===null&&d.stage==="admit")),"SUBJECT");
    const a=await decision(tx,p,Object.freeze(d));
    must(a&&pilot(a,p)&&a.allowed===true&&a.revokedAt===null&&a.stage===d.stage&&a.detail===d.detail&&
      a.runId===d.runId&&key(a.membershipId)&&key(a.role)&&key(a.assignmentId)&&key(a.agentVersion)&&key(a.billingStatus),"DENIED");
    const members=await tx.tenantMembership.findMany({where:{tenantId,userId},take:2});
    const m=members[0];
    must(members.length===1&&m&&m.id===a.membershipId&&m.role===a.role&&m.customRoleId===a.customRoleId,"MEMBER");
    const assignment=await tx.workspaceAgentAssignment.findFirst({where:{id:a.assignmentId,tenantId,
      workspaceId,agentKey:agent,agentVersion:a.agentVersion,enabled:true}});
    must(assignment,"ASSIGNMENT");
    const account=await tx.tenantBillingAccount.findUnique({where:{tenantId}});
    must(account&&a.accountEligible===true&&account.status===a.billingStatus,"ACCOUNT");
    if(d.runId!==null){
      const run=await tx.run.findFirst({where:{id:d.runId,tenantId,workspaceId,userId,agent}});
      must(run&&run.assignmentId===a.assignmentId&&run.agentVersion===a.agentVersion,"RUN");
      if(d.grant){
        const g=a.grant,b=d.grant;
        must(g&&scope(g,b)&&g.agent===agent&&g.userId===userId&&g.action===null&&
          g.commandId===b.commandId&&g.intentId===b.intentId&&g.digest===b.digest&&
          g.revision===b.revision&&run.updatedAt.toISOString()===b.revision,"GRANT");
      }
    }
    const at=await now(tx);
    must(time(a.validFrom)&&time(a.validUntil)&&a.validFrom<=at&&at<a.validUntil,"EXPIRED");
    return a;
  }
  const ports:Ports={
    async protections(tx,target){must(pilot(p,target),"ROLE");await protect(tx);return true;},
    async authority(tx,target,stage,runId,detail){
      must(pilot(p,target),"PILOT");await authorize(tx,{stage,runId,detail});return true;
    },
    async grant(tx,g){
      scoped(g);
      must(g.agent===agent&&g.userId===userId&&g.action===null&&[g.intentId,g.commandId,g.digest,g.revision].every(key),"GRANT_SCOPE");
      const a=await authorize(tx,{stage:"grant",runId:g.runId,detail:g.commandId,grant:Object.freeze({...g})});
      must(a.criticality===null||["low","medium","high","critical"].includes(a.criticality),"CRITICALITY");
      return {allowed:true,criticality:a.criticality,validUntil:new Date(a.validUntil.getTime())};
    },
    async gate(tx,s,kind){await authorize(tx,{stage:"gate",runId:scoped(s).runId,detail:kind});return true;},
    async legacy(tx,s){
      await protect(tx);
      const id=scoped(s),a=await legacyRecord(tx,id);
      if(!a||!scope(id,a)||a.userId!==userId||a.agent!==agent||!key(a.registryRef)||
        !time(a.admittedAt)||!time(a.cutover)||a.admittedAt>=a.cutover||a.cutover>await now(tx))return false;
      const run=await tx.run.findFirst({where:{tenantId,workspaceId,id:id.runId,userId,agent}});
      return !!run&&run.createdAt.getTime()===a.admittedAt.getTime();
    },
    async seal(tx,s,command){
      const id=scoped(s),a=await meter(tx,id,command);
      must(a&&scope(id,a)&&key(command)&&a.command===command&&a.complete===true&&key(a.sourceRef)&&
        key(a.pricingVersion)&&time(a.cycleStart)&&time(a.cycleEnd)&&a.cycleStart<a.cycleEnd&&
        Number.isSafeInteger(a.cents)&&a.cents>=0&&Number.isSafeInteger(a.count)&&a.count>0,"METER");
      const b=await protect(tx);
      must(a.cycleStart.getTime()===b.planCycleStart.getTime()&&a.cycleEnd.getTime()===b.planCycleEnd.getTime(),"PLAN_CYCLE");
      const rows=await tx.runUsageBreakdown.findMany({where:{runId:id.runId}});
      must(rows.length===a.count&&rows.every(r=>scope(id,r)&&r.agent===agent&&!r.estimated&&
        r.currency===a.currency&&r.pricingVersion===a.pricingVersion&&Number.isSafeInteger(r.amountCents)&&r.amountCents>=0)&&
        rows.reduce((sum,r)=>sum+r.amountCents,0)===a.cents&&p1MeterDigest(rows)===a.digest,"METER_MISMATCH");
      return structuredClone(a);
    },
    async audit(tx,s,ref,m){
      const id=scoped(s),k=p1EffectId(id,"debit");
      const receipt=await tx.guardrailAuditLedger.findUnique({where:{id:k+"-settlement"}});
      const data=receipt?.metadata as Record<string,unknown>|null;
      must(receipt&&receipt.tenantId===tenantId&&receipt.workspaceId===workspaceId&&receipt.runId===id.runId&&
        receipt.eventType==="run.p1.settlement.v1"&&data&&data.ref===ref&&data.command===m.command&&
        data.cents===m.cents&&data.count===m.count&&data.digest===m.digest&&data.currency===m.currency&&
        data.cycleStart===m.cycleStart.toISOString()&&data.cycleEnd===m.cycleEnd.toISOString(),"RECEIPT");
      const entries=await tx.billingLedger.findMany({where:{runId:id.runId,entryType:"debit"},take:2});
      const e=entries[0];
      return m.cents===0 ? entries.length===0&&key(data.binding)&&ref==="zero-"+data.binding :
        ref===k&&entries.length===1&&!!e&&e.id===k&&e.requestId===k&&e.tenantId===tenantId&&
        e.workspaceId===workspaceId&&e.amountCents===m.cents&&e.currency===m.currency;
    },
    async proof(tx,s,k,fingerprint){
      const id=scoped(s),a=await observation(tx,id,k);
      if(!a||!scope(id,a)||a.effectId!==k||a.outcome!=="confirmed"||!key(a.ref)||
         !key(fingerprint)||a.fingerprint!==fingerprint)return null;
      return {ref:a.ref,fingerprint};
    }
  };
  return Object.freeze(ports);
}
