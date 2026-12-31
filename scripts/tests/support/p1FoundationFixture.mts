// In-memory boundary only. No Prisma runtime, queue or transport.
import assert from "node:assert/strict";
type Tx = Parameters<typeof createP1RunInTx>[0];
import type { createP1RunInTx } from "../../../apps/api/src/services/p1RunTransitionPersistence.js";

export type Input = Parameters<typeof createP1RunInTx>[1];
export const input = (): Input => ({
  tenantId:"tenant-a", workspaceId:"ws-a", agent:"agent-a", userId:"u-a",
  operationRef:"op-01", status:"pending", request:{prompt:"fixture",metadata:{a:1,b:2}}
});
export const scope = {tenantId:"tenant-a",workspaceId:"ws-a",runId:"local-run"};
type Row = Record<string, any>;
type State = {run:Row|null, history:Row[], markers:Row[], intents:Row[]};
const empty = ():State => ({run:null,history:[],markers:[],intents:[]});
function matches(row:Row|null, where:Row) {
  return !!row && Object.entries(where).every(([k,v])=>row[k]===v);
}
export function fixture() {
  const state=empty(), writes:string[]=[];
  const control={fail:"",transactions:0};
  function write(label:string) {
    writes.push(label);
    if(control.fail===label) throw Error("fixture_"+label);
  }
  const tx={
    async fixtureCreate(data:Row) {
      assert.equal(data.prisma,tx);
      assert.equal(data.approvedBy,undefined);
      assert.equal(data.approvedAt,undefined);
      assert.equal(data.id,undefined);
      write("run");
      const {prisma,...rest}=data;
      state.run={...rest,id:scope.runId,createdAt:new Date("2026-01-01T00:00:00.000Z"),
        approvedAt:null,approvedBy:null};
      return {id:scope.runId};
    },
    run:{
      async findFirstOrThrow({where}:Row) {
        assert.ok(matches(state.run,where)); return structuredClone(state.run);
      },
      async findUnique({where}:Row) {
        return matches(state.run,where)?structuredClone(state.run):null;
      },
      async updateMany({where,data}:Row) {
        if(control.fail==="cas"||!matches(state.run,where))return {count:0};
        write("update"); Object.assign(state.run!,data); return {count:1};
      }
    },
    guardrailAuditLedger:{
      async findUnique({where}:Row){return state.markers.find(r=>matches(r,where))??null},
      async findMany({where}:Row){return state.markers.filter(r=>matches(r,where))},
      async create({data}:Row){write("marker");state.markers.push(structuredClone(data));}
    },
    async $queryRaw(parts:TemplateStringsArray,...v:unknown[]){
      const sql=parts.join("?").replace(/\s+/g," ");
      if(sql.includes("FOR UPDATE OF r FOR SHARE OF w")){
        return matches(state.run,{id:v[0],tenantId:v[1],workspaceId:v[2]})?[{id:v[0]}]:[];
      }
      if(sql.includes("FROM run_state_transitions")){
        if(sql.includes("ORDER BY sequence"))return state.history.filter(h=>h.run_id===v[0]);
        if(sql.includes("command_id"))return state.history.filter(h=>h.command_id===v[0]);
      }
      if(sql.includes("FROM run_publish_outbox"))return state.intents.filter(h=>h.command_id===v[0]);
      throw Error("unexpected_read");
    },
    async $executeRaw(parts:TemplateStringsArray,...v:unknown[]){
      const sql=parts.join("?").replace(/\s+/g," ");
      if(sql.includes("SET LOCAL TIME ZONE"))return 0;
      if(sql.includes("INSERT INTO run_state_transitions")){
        const [id,run_id,tenant_id,workspace_id,command_id]=v;
        const initial=sql.includes("'p1-run-transition.v1'");
        if(initial)assert.match(sql,/0,\s*NULL,\s*NULL,/);
        const [schema_version,sequence,previous_status,previous_finished_at,status,finished_at,
          declared_at,producer_id,operation_ref,command_digest]=initial?
          ["p1-run-transition.v1",0n,null,null,v[5],null,...v.slice(6)]:v.slice(5);
        write(initial?"zero":"transition");
        state.history.push({id,run_id,tenant_id,workspace_id,command_id,schema_version,sequence,
          previous_status,previous_finished_at,status,finished_at,declared_at,producer_id,operation_ref,command_digest});
        return 1;
      }
      if(sql.includes("INSERT INTO run_publish_outbox")){
        write("intent");
        state.intents.push({id:v[0],command_id:v[1],run_id:v[2],tenant_id:v[3],workspace_id:v[4],
          state:"pending",published_at:null,attempts:0,destination:v[5],payload_ref:v[6],payload:JSON.parse(String(v[7]))});
        return 1;
      }
      throw Error("unexpected_write");
    }
  };
  const client=tx as unknown as Tx;
  async function transaction<T>(fn:(t:Tx)=>Promise<T>){
    const before=structuredClone(state);
    control.transactions++;
    try{return await fn(client)}catch(e){Object.assign(state,before);throw e}
  }
  const db={$transaction:transaction} as unknown as Parameters<typeof import("../../../apps/api/src/services/p1RunTransitionPersistence.js").createP1Run>[0];
  return {state,writes,control,tx:client,transaction,db};
}
