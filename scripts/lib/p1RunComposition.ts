// No registration, workers, scheduling or network at import time.
// Only the trusted server composition root may supply ports. Never use request data as ports.
import {prepareP1WorkerPolicy,prepareP1RunPublisher,prepareP1RunRecovery,
  stageP1PilotInTx} from "../../apps/api/src/services/p1RunTransitionPersistence.js";
import {p1EffectId,p1MeterDigest,type P1ReadSeal,type P1EffectGate,
  type P1VerifySettlement} from "../../apps/api/src/services/p1RunEffects.js";
import type {P1GrantReader} from "../../apps/api/src/services/p1RunOutboxPublisher.js";
import type {DeliveryScope,DeliveryPolicy} from "../../apps/api/src/services/p1RunDelivery.js";

type Tx=Parameters<P1ReadSeal>[0];
type Db=Parameters<typeof prepareP1RunRecovery>[0];
type Scope=DeliveryScope;
type Pilot=Readonly<{tenantId:string;workspaceId:string;userId:string;agent:string;writerRole:string}>;
type Admission=Parameters<typeof stageP1PilotInTx>[1];
type Recovery=ReturnType<typeof prepareP1RunRecovery>;
type Check="admit"|"publish"|"worker"|"recover"|"effect";
export type P1PilotPorts=Readonly<{
  // All readers operate on this transaction. These trust roots must be independent
  // of the job, including the price/count seal and legacy admission register.
  authority:(tx:Tx,p:Pilot,stage:Check,runId:string|null,detail:string)=>Promise<boolean>;
  grant:P1GrantReader;
  legacy:Parameters<typeof prepareP1WorkerPolicy>[1];
  gate:P1EffectGate;
  seal:P1ReadSeal;
  // Verify effective privileges, trigger definitions, exclusive receipt writer,
  // billing guards, isolated plan cycle and absence of parallel quota projection.
  protections:(tx:Tx,p:Pilot)=>Promise<boolean>;
  audit:P1VerifySettlement;
  proof:Parameters<Recovery["observe"]>[2];
}>;
function must(ok:unknown,why:string):asserts ok { if (!ok) throw new Error("P1_PILOT_"+why); }
const key=(v:unknown)=>typeof v==="string" && !!v && v.trim()===v && !/[\x00-\x1f\x7f]/.test(v);
async function writer(tx:Tx,p:Pilot,ports:P1PilotPorts) {
  const rows=await tx.$queryRaw<{role:string;safe:boolean}[]>`
    SELECT current_user::text AS role, (
      NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
      AND current_setting('session_replication_role')='origin'
      AND NOT has_schema_privilege(current_user,'public','CREATE')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid IN
          ('public.guardrail_audit_ledger'::regclass,'public.billing_ledger'::regclass)
        AND (pg_has_role(current_user,c.relowner,'USAGE')
          OR has_any_column_privilege(current_user,c.oid,'UPDATE')
          OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
          OR NOT has_table_privilege(current_user,c.oid,'INSERT')))
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid=
        to_regclass('public.billing_one_p1_debit') AND indrelid='public.billing_ledger'::regclass
        AND indisunique AND indisvalid AND indisready)
      AND NOT EXISTS (SELECT 1 FROM (VALUES
        ('billing_ledger','p1_debit_identity'),('billing_ledger','p1_debit_confirmation'),
        ('billing_ledger','p1_no_truncate_billing'),('guardrail_audit_ledger','p1_protect_receipt'),
        ('guardrail_audit_ledger','p1_no_truncate_receipt'),('run_usage_breakdowns','p1_freeze_meter'),
        ('run_usage_breakdowns','p1_no_truncate_meter')) AS v(tbl,trg)
        WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g
          WHERE g.tgrelid=to_regclass('public.'||v.tbl) AND g.tgname::text=v.trg
            AND g.tgenabled IN ('O','A')))
    ) AS safe FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`;
  must(rows.length===1 && rows[0]?.safe===true && rows[0].role===p.writerRole &&
    await ports.protections(tx,p)===true,"WRITER");
}
async function counters(tx:Tx,s:Scope,m:NonNullable<Awaited<ReturnType<P1ReadSeal>>>) {
  const cycle={tenantId:s.tenantId,cycleStart:m.cycleStart,cycleEnd:m.cycleEnd};
  const plan=await tx.planQuota.findUniqueOrThrow({where:{projectId:s.workspaceId}});
  const t=await tx.tenantQuotaUsage.findUniqueOrThrow({where:{tenant_quota_usage_cycle_unique:cycle}});
  const w=await tx.workspaceQuotaUsage.findUniqueOrThrow({where:{
    workspace_quota_usage_cycle_unique:{...cycle,workspaceId:s.workspaceId}}});
  const policy=await tx.tenantQuotaPolicy.findFirstOrThrow({where:{tenantId:s.tenantId}});
  const local=await tx.workspaceQuotaGrant.findFirstOrThrow({where:{
    tenantId:s.tenantId,workspaceId:s.workspaceId,enabled:true}});
  const values=[plan.monthUsageCents,t.costCents,w.costCents,t.runs,w.runs];
  const limits=[plan.hardLimitCents,policy.monthlyCostCentsLimit,local.localCostCentsLimit,
    policy.monthlyRunsLimit,local.localRunLimit];
  must(values.every((v,i)=>Number.isSafeInteger(v)&&v>=0&&Number.isSafeInteger(limits[i])&&
    v<=(limits[i]??-1)),"LIMIT");
  return values;
}
export function composeP1Pilot(db:Db,config:Pilot,input:P1PilotPorts) {
  const {tenantId,workspaceId,userId,agent,writerRole}=config;
  const p=Object.freeze({tenantId,workspaceId,userId,agent,writerRole});
  const ports=Object.freeze({...input});
  must(Object.values(p).every(key) && [ports.authority,ports.grant,ports.gate,ports.legacy,
    ports.seal,ports.protections,ports.audit,ports.proof].every(x=>typeof x==="function"),"PORTS");
  function scoped(s:Scope) {
    must(s.tenantId===tenantId && s.workspaceId===workspaceId && key(s.runId),"SCOPE");
    return Object.freeze({tenantId,workspaceId,runId:s.runId});
  }
  async function check(tx:Tx,phase:Check,s:Scope|null,detail:string) {
    await writer(tx,p,ports);
    await tx.tenantMembership.findFirstOrThrow({where:{tenantId,userId},select:{id:true}});
    if (s) {
      const run=await tx.run.findFirstOrThrow({where:{tenantId,workspaceId,id:scoped(s).runId,userId,agent}});
      must(key(run.assignmentId) && key(run.agentVersion),"ASSIGNMENT");
      await tx.workspaceAgentAssignment.findFirstOrThrow({where:{tenantId,workspaceId,
        id:run.assignmentId!,agentKey:agent,agentVersion:run.agentVersion!,enabled:true},select:{id:true}});
    }
    must(await ports.authority(tx,p,phase,s?.runId??null,detail)===true,"DENIED");
  }
  const grants=(phase:"worker"|"publish"|"admit"):P1GrantReader=>async(tx,a)=>{
    must(a.userId===userId && a.agent===agent && a.action===null,"GRANT_SCOPE");
    await check(tx,phase,a,a.commandId);
    return ports.grant(tx,a);
  };
  const gate=(phase:"recover"|"effect"):P1EffectGate=>async(tx,s,kind)=>{
    await check(tx,phase,s,kind);
    return await ports.gate(tx,s,kind)===true;
  };
  const workerPolicy=prepareP1WorkerPolicy(grants("worker"),async(tx,s)=>{
    // Positive independent legacy evidence only. The shared policy checks history/outbox.
    const marker=await tx.guardrailAuditLedger.findFirst({where:{tenantId:s.tenantId,workspaceId:s.workspaceId,runId:s.runId,eventType:{startsWith:"run.p1."}},select:{id:true}});
    return !marker && await ports.legacy(tx,s)===true;
  },gate("effect"));
  const policy:DeliveryPolicy=async (client,payload,scope,delivery,owns)=>{
    must(client===db && owns(),"WORKER_CONTEXT");
    return workerPolicy(client,payload,scope,delivery,owns);
  };
  const snapshots=new WeakMap<Tx,{runId:string;ref:string;values:number[]}>();
  const read:P1ReadSeal=async(tx,s,command)=>{
    const seal=await ports.seal(tx,scoped(s),command);
    must(seal && seal.complete===true && seal.command===command && seal.tenantId===tenantId &&
      seal.workspaceId===workspaceId && seal.runId===s.runId,"SEAL");
    const m=structuredClone(seal);
    const run=await tx.run.findFirstOrThrow({where:{tenantId,workspaceId,id:s.runId}});
    const account=await tx.tenantBillingAccount.findUniqueOrThrow({where:{tenantId}});
    must(run.finishedAt && account.currency===m.currency && typeof account.cycleAnchorDay==="number","ACCOUNT");
    const {p1AccountCycle}=await import("../../apps/api/src/services/tenantBilling.js");
    const cycle=p1AccountCycle(run.finishedAt,account.cycleAnchorDay);
    must(cycle.cycleStart.getTime()===m.cycleStart.getTime() &&
      cycle.cycleEnd.getTime()===m.cycleEnd.getTime(),"CYCLE");
    const rows=await tx.runUsageBreakdown.findMany({where:{runId:s.runId}});
    must(rows.length>0 && rows.length===m.count && rows.every(r=>r.agent===agent &&
      !r.estimated && key(r.pricingVersion)) && p1MeterDigest(rows)===m.digest,"METER");
    const id=p1EffectId(s,"debit");
    const existing=await tx.guardrailAuditLedger.findUnique({where:{id:id+"-settlement"}});
    const delta=existing||m.cents===0?0:m.cents;
    const values=await counters(tx,s,m);
    snapshots.set(tx,{runId:s.runId,ref:id,values:values.map((v,i)=>v+(i<3?delta:Number(delta>0)))});
    return m;
  };
  const verify:P1VerifySettlement=async(tx,s,ref,m)=>{
    const snapshot=snapshots.get(tx);
    snapshots.delete(tx);
    must(snapshot && snapshot.runId===s.runId && (m.cents===0?ref.startsWith("zero-"):ref===snapshot.ref),"BINDING");
    const after=await counters(tx,s,m);
    must(after.every((v,i)=>v===snapshot.values[i]),"QUOTAS");
    return await ports.audit(tx,s,ref,m)===true;
  };
  const recovery=prepareP1RunRecovery(db,gate("recover"),read,verify);
  let bound=false;
  return Object.freeze({
    async admit(request:Pick<Admission,"operationRef"|"prompt">) {
      const {operationRef,prompt}=request;
      must(key(operationRef)&&typeof prompt==="string"&&!!prompt.trim(),"INPUT");
      return db.$transaction(async tx=>{
        await check(tx,"admit",null,operationRef);
        return stageP1PilotInTx(tx,{tenantId,workspaceId,userId,agent,operationRef,prompt},grants("admit"));
      },{isolationLevel:"Serializable"});
    },
    async publish(s:Scope & {intentId:string}) {
      const target={...scoped(s),intentId:s.intentId};
      must(key(target.intentId),"INTENT");
      await db.$transaction(tx=>check(tx,"publish",target,target.intentId));
      const send=await prepareP1RunPublisher(db,grants("publish"));
      return send(target);
    },
    // Pass the exact module used for dispatch, once per process, before consume.
    bindBeforeConsume(processor:{runProcessorContract:string;deliveryContract:string;
      bindRunDeliveryPolicy:(p:DeliveryPolicy)=>void;dispatchGovernedRun:typeof import("../../apps/api/src/runProcessor.js").dispatchGovernedRun}) {
      must(!bound && processor.runProcessorContract==="eiah.runs.v1" &&
        processor.deliveryContract==="eiah.delivery.v1" &&
        typeof processor.dispatchGovernedRun==="function" && typeof processor.bindRunDeliveryPolicy==="function","PROCESSOR");
      processor.bindRunDeliveryPolicy(policy);
      bound=true;
      return processor.dispatchGovernedRun;
    },
    settle:(s:Scope)=>recovery.settle(scoped(s)),
    review:(s:Scope,command:string,sequence:bigint)=>recovery.review(scoped(s),command,sequence),
    observe:(s:Scope,kind:Parameters<Recovery["observe"]>[1])=>recovery.observe(scoped(s),kind,ports.proof)
  });
}
