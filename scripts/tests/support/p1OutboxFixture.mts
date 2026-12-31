// Dedicated Node test process. No DB client or queue connection.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";
import { fixture, input, scope } from "./p1FoundationFixture.mjs";
import { createP1Run, persistP1RunTransition, prepareP1RunPublisher }
  from "../../../apps/api/src/services/p1RunTransitionPersistence.js";

type Row = Record<string, any>;
type Tx = ReturnType<typeof fixture>["tx"];
type Job = { id:string; data:Row; state:string };
const context = new AsyncLocalStorage<object>();
const symbol = Symbol.for("eiah.test.0318.transport");
const globals = globalThis as unknown as Record<symbol,unknown>;
const moduleUrl = (body:string) => "data:text/javascript," + encodeURIComponent(body);
export function isolate() {
  assert.equal(Object.hasOwn(globals,symbol),false);
  globals[symbol] = context;
  const shim = moduleUrl("export const createRunRecord = p => p.prisma.fixtureCreate(p);");
  const port = moduleUrl('export async function openP1RunTransport(){const t=globalThis[Symbol.for("eiah.test.0318.transport")].getStore();if(!t)throw Error("missing_transport");return t}');
  const hook = registerHooks({
    resolve(specifier,ctx,next) {
      const parent = ctx.parentURL?.split("?")[0] ?? "";
      if (specifier === "@eiah/core/queue/runQueue") return {shortCircuit:true,url:port};
      if (specifier === "./runs.js" && parent.endsWith("/services/p1RunTransitionPersistence.ts"))
        return {shortCircuit:true,url:shim};
      return next(specifier,ctx);
    }
  });
  return () => { hook.deregister(); delete globals[symbol]; };
}
const matches = (r:Row,w:Row) => Object.entries(w).every(([k,v])=>r[k]===v);
const mapped = (r:Row):Row => Object.fromEntries(Object.entries(r).map(([k,v])=>
  [k.replace(/_([a-z])/g,(_,c:string)=>c.toUpperCase()),v]));
export async function setup(extra:Row={},meta:Row={},commandId="dispatch-1") {
  const f=fixture();
  const seed={...input(),request:{prompt:"private-fixture",metadata:meta}};
  await createP1Run(f.db,seed);
  const run=()=>f.state.run!;
  run().updatedAt=new Date("2026-01-01T00:00:01.000Z");
  const target={...scope,intentId:"intent-1"};
  const payload={...scope,userId:seed.userId!,agent:seed.agent,prompt:"private-fixture",metadata:meta,...extra};
  const command={schemaVersion:"p1-run-transition-command.v1" as const,commandId,...scope,expectedSequence:0,
    expected:{status:"pending",finishedAt:null},next:{status:"pending",finishedAt:null},
    committedAt:"2026-01-01T00:00:01.000Z",producerId:"test",operationRef:"dispatch",
    publish:{destination:"runQueue" as const,intentId:target.intentId,payloadRef:"payload-1"}};
  const replay=()=>persistP1RunTransition(f.db,command,payload);
  await replay();
  const row=()=>f.state.intents[0]!;
  const receipts=()=>f.state.markers.filter(m=>m.eventType.startsWith("run.p1.publish."));
  const control={fault:"", grants:0, denyAt:0, expires:60000, criticality:"low", sends:0,
    reads:0, job:null as Job|null, inside:false, violation:false, beforeRead:()=>{}, afterSend:async()=>{}};
  const lookup=(rows:Row[],where:Row)=>{
    const r=rows.map(mapped).find(v=>matches(v,where));
    if(!r)throw Error("scoped_row_missing");
    return structuredClone(r);
  };
  Object.assign(f.tx,{
    runStateTransition:{async findFirstOrThrow({where}:Row){return lookup(f.state.history,where)}},
    runPublishOutbox:{
      async findFirstOrThrow({where}:Row){return lookup(f.state.intents,where)},
      async updateMany({where,data}:Row){
        const claim=!!data.attempts;
        if(control.fault===(claim?"claimCAS":"confirmCAS")||!matches(mapped(row()),where))return {count:0};
        if(claim){assert.equal(data.attempts.increment,1);row().attempts++}
        else {row().state=data.state;row().published_at=data.publishedAt}
        return {count:1};
      }
    }
  });
  const create=f.tx.guardrailAuditLedger.create.bind(f.tx.guardrailAuditLedger);
  Object.assign(f.tx.guardrailAuditLedger,{async create({data}:Row){
    if(f.state.markers.some(m=>m.id===data.id))throw Error("duplicate_receipt");
    if(control.fault===(data.id.endsWith("-attempt")?"attemptWrite":"confirmWrite"))throw Error("write_failed");
    return create({data});
  }});
  // Serialize only the database sections. The transport remains outside the simulated lock.
  let tail=Promise.resolve();
  async function transaction<T>(body:(tx:Tx)=>Promise<T>) {
    let release!:()=>void;
    const previous=tail;
    tail=new Promise<void>(r=>{release=r});
    await previous;
    try {return await f.transaction(async tx=>{
      control.inside=true;
      try{return await body(tx)}finally{control.inside=false}
    })}finally{release()}
  }
  const db={$transaction:transaction} as unknown as typeof f.db;
  const port={
    queueName:"runs",jobName:"run",
    async observe(id:string){
      control.reads++;
      if(control.reads===1)control.beforeRead();
      if(control.fault==="read")throw Error("read_failed");
      return structuredClone(control.job);
    },
    async send(id:string,data:Row,attemptRef:string){
      control.sends++;
      if(row().attempts!==1||receipts().length!==1)control.violation=true;
      if(control.fault==="before")throw Error("before_accept");
      control.job={id,data:{...structuredClone(data),p1IntentJobId:id,p1AttemptRef:attemptRef},state:"waiting"};
      await control.afterSend();
      if(control.fault==="ack")throw Error("lost_ack");
    }
  };
  const publish=await prepareP1RunPublisher(db,async(tx,binding)=>{
    assert.equal(tx,f.tx);
    assert.equal(binding.commandId,commandId);
    assert.equal(binding.revision,run().updatedAt.toISOString());
    control.grants++;
    return {allowed:control.grants!==control.denyAt,criticality:control.criticality,
      validUntil:new Date(Date.now()+control.expires)};
  });
  const invoke=(overrides:Partial<typeof target>={})=>context.run(port,()=>publish({...target,...overrides}));
  return {f,control,port,run,row,receipts,invoke,replay,command,target};
}
