// Private P1 composition only. No scheduler, provider, queue or global client.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@repo/db";
import type { DeliveryScope } from "./p1RunDelivery.js";

type Tx = Prisma.TransactionClient;
type Db = Pick<PrismaClient, "$transaction">;
type Scope = DeliveryScope;
type Kind = "action"|"executor"|"mcp"|"publish-action"|"capability"|"orchestrator"|"memory"|"scl"|
  "debit"|"ativo"|"imob"|"post-review";
type Phase = "due"|"attempt"|"confirmed";
type Detail = { command: string; digest: string; cents: number|null };
type Proof = { ref: string; fingerprint: string };
const version = "run.p1.effect.v1";
const hash = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
function requireEffect(ok: unknown): asserts ok {
  if (!ok) throw new Error("RUN_P1_EFFECT_RECONCILIATION_REQUIRED");
}
export function p1EffectId(s:Scope, kind:Kind) {
  for (const v of [s.tenantId,s.workspaceId,s.runId,kind]) requireEffect(typeof v==="string" && v && v.trim()===v);
  // One slot per kind for the first pilot. A second step is denied, never silently coalesced.
  return "p1fx-"+hash([version,s.tenantId,s.workspaceId,s.runId,kind]);
}
function fields(s:Scope,kind:Kind,phase:Phase,d:Detail,ref:string|null=null) {
  const key=p1EffectId(s,kind);
  const fingerprint=hash([key,d.command,d.digest,d.cents]);
  return {id:key+"-"+phase,tenantId:s.tenantId,workspaceId:s.workspaceId,runId:s.runId,
    eventType:version+"."+phase,message:"P1 effect "+phase,severity:"info",
    metadata:{kind,command:d.command,digest:d.digest,cents:d.cents,fingerprint,ref}};
}
async function read(tx:Tx,s:Scope,kind:Kind,phase:Phase) {
  const id=p1EffectId(s,kind)+"-"+phase;
  const row=await tx.guardrailAuditLedger.findUnique({where:{id}});
  if (!row) return null;
  const m=row.metadata as unknown as Detail & {kind:Kind;fingerprint:string;ref:string|null};
  requireEffect(m && m.kind===kind && typeof m.command==="string" && m.command.length>0 &&
    typeof m.digest==="string" && /^[0-9a-f]{64}$/.test(m.digest) &&
    (m.cents===null || (Number.isSafeInteger(m.cents) && m.cents>=0)) &&
    (phase==="confirmed" ? typeof m.ref==="string" && !!m.ref.trim() : m.ref===null));
  const e=fields(s,kind,phase,m,m.ref);
  requireEffect(row.id===id && row.tenantId===s.tenantId && row.workspaceId===s.workspaceId &&
    row.runId===s.runId && row.eventType===e.eventType && m.fingerprint===e.metadata.fingerprint);
  return m;
}
async function append(tx:Tx,s:Scope,kind:Kind,phase:Phase,d:Detail,ref:string|null=null) {
  await tx.guardrailAuditLedger.create({data:fields(s,kind,phase,d,ref)});
}
export type P1EffectGate = (tx:Tx,scope:Scope,kind:Kind) => Promise<boolean>;
export type P1EffectBoundary = (kind:Exclude<Kind,"debit"|"post-review">) => Promise<void>;
export async function stageP1Finish(tx:Tx,s:Scope,command:string,status:string,cents:number|null) {
  requireEffect(cents===null || (Number.isSafeInteger(cents) && cents>=0));
  const d={command,cents,digest:hash([version,command,status,cents])};
  // Do not infer which conditional notifications are due from a terminal status alone.
  await append(tx,s,"post-review","due",d);
  if (status==="success" || (status==="blocked" && cents!==null && cents>0))
    await append(tx,s,"debit","due",d);
}
export async function reserveP1Effect(tx:Tx,s:Scope,kind:Parameters<P1EffectBoundary>[0],
  command:string,binding:string,gate:P1EffectGate) {
  requireEffect(await gate(tx,s,kind)===true);
  requireEffect(kinds.includes(kind) && !["debit","post-review"].includes(kind));
  requireEffect(!await read(tx,s,"post-review","confirmed"));
  const d={command,digest:binding,cents:null};
  if (await read(tx,s,kind,"attempt") || await read(tx,s,kind,"confirmed"))
    throw new Error("RUN_P1_EFFECT_RECONCILIATION_REQUIRED");
  await append(tx,s,kind,"attempt",d);
}
const kinds:Kind[]=["action","executor","mcp","publish-action","capability","orchestrator","memory","scl",
  "debit","ativo","imob","post-review"];
export async function inspectP1Effects(tx:Tx,s:Scope) {
  const result: Array<{kind:Kind;key:string;fingerprint:string;state:string;ref:string|null}> = [];
  for (const kind of kinds) {
    const due=await read(tx,s,kind,"due");
    const attempt=await read(tx,s,kind,"attempt");
    const done=await read(tx,s,kind,"confirmed");
    const source=due??attempt;
    requireEffect(!(due && attempt) && (!done || (source && done.fingerprint===source.fingerprint)));
    if (source) result.push({kind,key:p1EffectId(s,kind),fingerprint:source.fingerprint,
      state:done?"confirmed":attempt?"uncertain":"pending",ref:done?.ref??null});
  }
  return result;
}
async function locked(tx:Tx,s:Scope) {
  const rows=await tx.$queryRaw<{id:string}[]>`
    SELECT r.id FROM runs r JOIN workspaces w ON w.id=r.workspace_id AND w.tenant_id=r.tenant_id
    WHERE r.id=${s.runId} AND r.tenant_id=${s.tenantId} AND r.workspace_id=${s.workspaceId}
    FOR UPDATE OF r FOR SHARE OF w`;
  requireEffect(rows.length===1);
  const run=await tx.run.findFirstOrThrow({where:{id:s.runId,tenantId:s.tenantId,workspaceId:s.workspaceId}});
  const latest=await tx.runStateTransition.findFirstOrThrow({where:s,orderBy:{sequence:"desc"}});
  requireEffect(latest.status===run.status && latest.producerId==="p1-worker.v1" &&
    latest.finishedAt?.getTime()===run.finishedAt?.getTime());
  // A terminal transition may precede actual release of the worker lock.
  // Never close review or settle while a worker still has a live reservation.
  const held=await tx.$queryRaw<{id:string}[]>`SELECT id FROM run_execution_locks
    WHERE tenant_id=${s.tenantId} AND workspace_id=${s.workspaceId} AND run_id=${s.runId}
    AND expires_at>timezone('UTC',clock_timestamp()) FOR UPDATE`;
  requireEffect(held.length===0);
  return {run,latest};
}
// Trusted composition must verify P1 origin, authorization, evidence and DB permissions.
// Observe existing evidence only. Never call a provider or retry delivery here.
export async function reconcileP1Observation(db:Db,s:Scope,kind:Exclude<Kind,"debit">,gate:P1EffectGate,
  observe:(tx:Tx,scope:Scope,key:string,fingerprint:string)=>Promise<Proof|null>) {
  return db.$transaction(async tx=>{
    const {run,latest}=await locked(tx,s);
    requireEffect(await gate(tx,s,kind)===true);
    const d=await read(tx,s,kind,kind==="post-review"?"due":"attempt");
    requireEffect(d && kinds.includes(kind));
    if (kind==="post-review") {
      requireEffect(run.finishedAt && latest.commandId===d.command);
      const all=await inspectP1Effects(tx,s);
      requireEffect(!all.some(x=>x.kind!==kind && x.state!=="confirmed"));
    }
    const done=await read(tx,s,kind,"confirmed");
    if (done) { requireEffect(done.fingerprint===d.fingerprint); return "already_confirmed"; }
    const proof=await observe(tx,s,p1EffectId(s,kind),d.fingerprint);
    if (!proof) return "reconciliation_required";
    requireEffect(proof.fingerprint===d.fingerprint && typeof proof.ref==="string" &&
      proof.ref.trim().length>0 && proof.ref.length<=180 && await gate(tx,s,kind)===true);
    await append(tx,s,kind,"confirmed",d,proof.ref);
    return "reconciled";
  });
}
// Trusted server input from an independently closed meter. Never derive expected
// count or digest from the rows under review, job payload or client request.
export type P1MeterSeal = Readonly<Scope & {
  command:string; complete:true; count:number; digest:string; currency:string;
  cents:number; cycleStart:Date; cycleEnd:Date
}>;
export type P1ReadSeal = (tx:Tx,s:Scope,command:string)=>Promise<P1MeterSeal|null>;
type Meter = Prisma.RunUsageBreakdownGetPayload<Record<never, never>>;
export function p1MeterDigest(rows:readonly Meter[]) {
  const tuples=rows.map(r=>[r.tenantId,r.workspaceId,r.runId,r.id,r.requestId,r.meterType,
    r.requestClass,r.agent,r.agentVersion,r.provider,r.model,r.pricingVersion,
    r.promptTokens,r.completionTokens,r.cachedTokens,r.totalTokens,r.amountCents,r.currency,r.estimated]);
  return hash(["p1.meter.v1",tuples.map(x=>JSON.stringify(x)).sort()]);
}
function measure(rows:Meter[],s:Scope,c:string,seal:P1MeterSeal|null,cents:number,at:Date) {
  requireEffect(seal && seal.complete===true && seal.command===c &&
    seal.tenantId===s.tenantId && seal.workspaceId===s.workspaceId && seal.runId===s.runId &&
    rows.length>0 && rows.length===seal.count && seal.digest===p1MeterDigest(rows) &&
    seal.cents===cents && /^[A-Z]{3}$/.test(seal.currency) &&
    seal.cycleStart<=at && at<seal.cycleEnd);
  const seen=new Set<string>();
  let sum=0;
  for (const row of rows) {
    const key=JSON.stringify([row.requestId,row.meterType]);
    requireEffect(row.tenantId===s.tenantId && row.workspaceId===s.workspaceId && row.runId===s.runId &&
      row.estimated===false && row.currency===seal.currency && !seen.has(key) &&
      [row.id,row.requestId,row.meterType,row.pricingVersion].every(v=>typeof v==="string" && v.trim().length>0) &&
      Number.isSafeInteger(row.amountCents) && row.amountCents>=0);
    seen.add(key);
    sum+=row.amountCents;
    requireEffect(Number.isSafeInteger(sum));
  }
  requireEffect(sum===cents);
  return seal;
}
// Pre-provisioned quota rows only. Missing cycle, cap or scope aborts the transaction.
async function applyQuotas(tx:Tx,s:Scope,m:P1MeterSeal) {
  const cycle={tenantId:s.tenantId,cycleStart:m.cycleStart,cycleEnd:m.cycleEnd};
  const tenant={tenant_quota_usage_cycle_unique:cycle};
  const workspace={workspace_quota_usage_cycle_unique:{...cycle,workspaceId:s.workspaceId}};
  const plan={projectId:s.workspaceId};
  const p=await tx.planQuota.findUniqueOrThrow({where:plan});
  const t=await tx.tenantQuotaUsage.findUniqueOrThrow({where:tenant});
  const w=await tx.workspaceQuotaUsage.findUniqueOrThrow({where:workspace});
  requireEffect([p.monthUsageCents,t.costCents,w.costCents,t.runs,w.runs].every(v=>Number.isSafeInteger(v)&&v>=0));
  requireEffect(p.monthUsageCents+m.cents<=p.hardLimitCents);
  const inc={costCents:{increment:m.cents},runs:{increment:1}};
  const a=await tx.planQuota.update({where:plan,data:{monthUsageCents:{increment:m.cents}}});
  const b=await tx.tenantQuotaUsage.update({where:tenant,data:inc});
  const z=await tx.workspaceQuotaUsage.update({where:workspace,data:inc});
  requireEffect(a.monthUsageCents===p.monthUsageCents+m.cents && b.costCents===t.costCents+m.cents &&
    z.costCents===w.costCents+m.cents && b.runs===t.runs+1 && z.runs===w.runs+1);
}
// The gate must verify origin, database protections, grant and quota applicability.
// The reader must attest the applicable, still open cycle for a new charge.
export type P1VerifySettlement=(tx:Tx,s:Scope,ref:string,seal:P1MeterSeal)=>Promise<boolean>;
export async function settleP1Debit(db:Db,s:Scope,gate:P1EffectGate,readSeal:P1ReadSeal,
  verifyQuotas:P1VerifySettlement) {
  return db.$transaction(async tx=>{
    const {run,latest}=await locked(tx,s);
    const d=await read(tx,s,"debit","due");
    requireEffect(run.finishedAt && (run.status==="success" || run.status==="blocked") && d &&
      d.command===latest.commandId && d.digest===hash([version,d.command,run.status,d.cents]) &&
      d.cents!==null && d.cents===run.costCents && await gate(tx,s,"debit")===true);
    const key=p1EffectId(s,"debit");
    const rows=await tx.runUsageBreakdown.findMany({where:{runId:s.runId}});
    const m=measure(rows,s,d.command,await readSeal(tx,s,d.command),d.cents,run.finishedAt);
    const binding=hash(["settlement.v1",key,d.fingerprint,m.digest,m.count,m.currency,m.cents,
      m.cycleStart.toISOString(),m.cycleEnd.toISOString()]);
    const ref=m.cents===0?"zero-"+binding:key;
    const receipt=await read(tx,s,"debit","confirmed");
    const evidenceId=key+"-settlement";
    const evidence=await tx.guardrailAuditLedger.findUnique({where:{id:evidenceId}});
    const entries=()=>tx.billingLedger.findMany({where:{runId:s.runId,entryType:"debit"}});
    const prior=await entries();
    if (receipt) {
      const meta=evidence?.metadata as Record<string,unknown>|null;
      requireEffect(receipt.fingerprint===d.fingerprint && receipt.ref===ref &&
        evidence && evidence.tenantId===s.tenantId && evidence.workspaceId===s.workspaceId &&
        evidence.runId===s.runId && evidence.eventType==="run.p1.settlement.v1" &&
        meta?.binding===binding && meta.ref===ref && meta.command===d.command &&
        meta.digest===m.digest && meta.count===m.count && meta.currency===m.currency &&
        meta.cents===m.cents && meta.cycleStart===m.cycleStart.toISOString() &&
        meta.cycleEnd===m.cycleEnd.toISOString());
    } else {
      requireEffect(!evidence && !prior.length && !await read(tx,s,"post-review","confirmed"));
      if (m.cents>0) {
        const now=await tx.$queryRaw<{at:Date}[]>`SELECT clock_timestamp() AS at`;
        requireEffect(now.length===1 && m.cycleStart<=now[0].at && now[0].at<m.cycleEnd);
        await tx.billingLedger.create({data:{id:key,tenantId:s.tenantId,workspaceId:s.workspaceId,
          runId:s.runId,entryType:"debit",amountCents:m.cents,currency:m.currency,requestId:key}});
        await applyQuotas(tx,s,m);
      }
      await tx.guardrailAuditLedger.create({data:{id:evidenceId,tenantId:s.tenantId,workspaceId:s.workspaceId,
        runId:s.runId,eventType:"run.p1.settlement.v1",severity:"info",message:"P1 settlement",
        metadata:{binding,ref,command:d.command,digest:m.digest,count:m.count,cents:m.cents,currency:m.currency,
          cycleStart:m.cycleStart.toISOString(),cycleEnd:m.cycleEnd.toISOString()}}});
    }
    const ledger=receipt?prior:await entries();
    const e=ledger[0];
    requireEffect(m.cents===0 ? ledger.length===0 : ledger.length===1 && e && e.id===key &&
      e.tenantId===s.tenantId && e.workspaceId===s.workspaceId && e.requestId===key &&
      e.amountCents===m.cents && e.currency===m.currency);
    requireEffect(await gate(tx,s,"debit")===true);
    requireEffect(await verifyQuotas(tx,s,ref,m)===true);
    if (!receipt) await append(tx,s,"debit","confirmed",d,ref);
    return receipt?"already_confirmed":m.cents===0?"zero_confirmed":"confirmed";
  },{isolationLevel:"Serializable"});
}

// Explicit read/record boundary. Never reacquire an expired lease, dispatch,
// infer failure from a timeout, or promote a legacy run.
export async function reviewP1Interruption(db:Db,s:Scope,gate:P1EffectGate,
  expectedCommand:string,expectedSequence:bigint) {
  return db.$transaction(async tx=>{
    const {run,latest}=await locked(tx,s);
    requireEffect(run.status==="running" && run.finishedAt===null &&
      latest.commandId===expectedCommand && latest.sequence===expectedSequence &&
      await gate(tx,s,"post-review")===true);
    const effects=await inspectP1Effects(tx,s);
    for(const effect of effects) {
      const attempt=await read(tx,s,effect.kind,"attempt");
      requireEffect(attempt && attempt.command===latest.commandId &&
        !["ativo","imob","post-review","debit"].includes(effect.kind));
    }
    const uncertain=effects.filter(x=>x.state!=="confirmed").map(x=>x.key);
    const disposition=effects.length===0?"missing_evidence":
      uncertain.length?"observation_required":"manual_finish_review";
    const fingerprint=hash(["interruption.v1",s.tenantId,s.workspaceId,s.runId,
      latest.commandId,String(latest.sequence),effects.map(x=>[x.key,x.fingerprint,x.state,x.ref])]);
    const id="p1fx-review-"+fingerprint;
    const old=await tx.guardrailAuditLedger.findUnique({where:{id}});
    const eventType="run.p1.interruption.v1";
    if(old) requireEffect(old.tenantId===s.tenantId && old.workspaceId===s.workspaceId &&
      old.runId===s.runId && old.eventType===eventType &&
      (old.metadata as {fingerprint?:string}|null)?.fingerprint===fingerprint);
    requireEffect(await gate(tx,s,"post-review")===true);
    if(!old) await tx.guardrailAuditLedger.create({data:{id,tenantId:s.tenantId,workspaceId:s.workspaceId,
      runId:s.runId,eventType,severity:"warning",message:"P1 interrupted run requires review",
      metadata:{fingerprint,command:latest.commandId,sequence:String(latest.sequence),disposition,uncertain}}});
    return {id,disposition,uncertain,replayed:!!old,operationalEligibility:"blocked" as const};
  },{isolationLevel:"Serializable"});
}
