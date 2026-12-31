#!/usr/bin/env python3
# SWARM-07. Only synthetic fixtures. Run in an isolated Linux checkout.
import os, sys, subprocess as sp, tempfile, hashlib, json, re, signal, shutil, collections
import ctypes as C
import errno
from pathlib import Path
def guard(ok,label):
    if not ok:raise SystemExit('CI_BLOCKED='+str(label))
require=guard
def sha(b):return hashlib.sha256(b).hexdigest()
def offline():
    # Applied only inside this disposable Python process and its descendants.
    # Unix socket pairs used by Node's subprocess pipes remain available.
    lib = C.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = [C.c_uint32]
    lib.seccomp_init.restype = C.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [C.c_char_p]
    lib.seccomp_rule_add.argtypes = [C.c_void_p, C.c_uint32, C.c_int, C.c_uint]
    lib.seccomp_load.argtypes = [C.c_void_p]
    lib.seccomp_release.argtypes = [C.c_void_p]
    ctx = lib.seccomp_init(0x7fff0000)
    require(ctx, "SECCOMP_INIT")
    try:
        for call in (b"socket", b"connect", b"io_uring_setup"):
            nr = lib.seccomp_syscall_resolve_name(call)
            require(nr >= 0 and lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0) == 0,
                    "SECCOMP_" + call.decode())
        require(lib.seccomp_load(ctx) == 0, "SECCOMP_LOAD")
    finally:
        lib.seccomp_release(ctx)
    print("PASS | BLOQUEIO_SOCKET_CONNECT_IO_URING")


api392 = 'apps/api'
core392 = 'packages/core'
engine = 'node_modules/.pnpm/@esbuild+linux-x64@0.27.2/node_modules/@esbuild/linux-x64/bin/esbuild'
target = 'apps/api/src/tests/run-worker.execution-eligibility.test.ts'
extra07 = 'scripts/tests/imobAssignmentBinding.test.mjs'
unit41 = 'scripts/lib/collectiveCoordinator.ts'
unit42 = 'scripts/lib/collectiveAssessment.ts'
unit43 = 'scripts/lib/collectiveReview.ts'
guardian05 = 'packages/core/src/actions/guardian.ts'
front = 'scripts/lib/collectiveFrontDoor.ts'
test41 = 'scripts/tests/collectiveCoordinator.test.mjs'
test42 = 'scripts/tests/collectiveAssessment.test.mjs'
test43 = 'scripts/tests/collectiveReview.test.mjs'
gateClose = 'scripts/p1RequiredChecks.py'
allfiles = ['packages/core/src/security/adminScopes.ts', 'apps/api/src/index.ts', 'apps/api/src/routes/runs.ts', 'apps/api/src/middlewares/requireRunDecision.ts', 'apps/api/src/services/runDecisionAuthority.ts', 'apps/api/src/services/runEvents.ts', 'apps/api/src/services/runApprovalWorkflow.ts', 'apps/api/src/services/runApprovalStore.ts', 'packages/core/src/security/adminScopes.test.ts', 'apps/api/src/tests/support/runAuthzFixture.ts', 'apps/api/src/tests/runs.approval-store.test.ts', 'apps/api/src/tests/runs.authz.test.ts', 'apps/api/src/tests/runs.human-decision.test.ts', 'apps/api/src/workers/runWorker.ts', 'apps/api/src/tests/run-worker.execution-eligibility.test.ts', 'apps/api/src/tests/require-scope.fail-closed.test.ts', 'apps/api/src/services/runExecutionLease.ts', 'apps/api/src/tests/run-execution-lease.test.ts', 'apps/api/src/tests/run-worker.lease.test.ts', 'packages/core/src/queue/runQueue.ts', 'apps/api/src/runProcessor.ts', 'packages/core/src/queue/runQueue.ownership-contract.test.ts', 'apps/api/src/tests/run-worker.canonical-contract.test.ts', 'apps/api/src/services/p1RunTransitionPersistence.ts', 'scripts/tests/support/p1FoundationFixture.mts', 'scripts/tests/p1RunFoundation.test.mts', 'scripts/lib/p1AtomicRunTransition.ts', 'scripts/lib/p1RunTransitionHistory.ts', 'scripts/lib/p1SourceMaterial.ts', 'packages/core/src/utils/canonicalDigest.ts', 'apps/api/src/services/p1RunOutboxPublisher.ts', 'scripts/tests/support/p1OutboxFixture.mts', 'scripts/tests/p1RunOutboxPublisher.test.mts', 'apps/api/src/types/express.d.ts', 'apps/api/src/services/p1RunDelivery.ts', 'apps/api/src/services/runs.ts', 'apps/api/src/services/p1RunEffects.ts', 'apps/api/src/services/billing.ts', 'apps/api/src/services/tenantBilling.ts', 'scripts/tests/support/p1WorkerFixture.mts', 'scripts/tests/p1WorkerDelivery.test.mts', 'scripts/tests/p1WorkerTransport.test.mts', 'scripts/tests/support/p1EffectsFixture.mts', 'scripts/tests/p1RunEffects.test.mts', 'scripts/tests/p1RunSettlement.test.mts', 'scripts/lib/p1RunComposition.ts', 'scripts/tests/support/p1CompositionFixture.mts', 'scripts/tests/p1RunComposition.test.mts', 'scripts/lib/p1RunTrustedPorts.ts', 'scripts/lib/p1RunPilotRuntime.ts', 'scripts/tests/support/p1TrustedPortsFixture.mts', 'scripts/tests/p1RunTrustedPorts.test.mts', 'scripts/lib/p1RunPilotHost.ts', 'apps/api/src/p1PilotProcessor.ts', 'scripts/lib/collectiveCoordinator.ts', 'scripts/lib/collectiveAssessment.ts', 'scripts/lib/collectiveReview.ts', 'scripts/lib/collectiveFrontDoor.ts', 'packages/core/src/actions/guardian.ts']
def info392(path):
    return json.loads(path.read_text(encoding='utf8'))
def resolve392(base,d,name):
    p=base/d
    while p==base or base in p.parents:
        f=p/'node_modules'/name/'package.json'
        if f.is_file():
            guard(base in f.resolve().parents,'PACOTE_EXTERNO')
            return f.resolve()
        p=p.parent

plan={'apps/api/src/tests/run-worker.execution-eligibility.test.ts': '4001718536f859cd2be2ead98a2bf824899e82ebea354e1c559383e1dcba28b6', 'scripts/tests/imobAssignmentBinding.test.mjs': '99125f0a704f5b37839de92b06c54ba8a7fd5d3f22fda347e5e923299f89dd42', 'scripts/tests/collectiveCoordinator.test.mjs': '81e7007fedfc084b5108f485b4cf07ed215fb8681a5d3bd0649e36da90f340eb', 'scripts/tests/collectiveAssessment.test.mjs': '8ddfe7763770c2d9d45ab8f056fb67b7b86fa8c4c7eeef097c2a4620c11e1410', 'scripts/tests/collectiveReview.test.mjs': '95ae27a177d04da27a55b8e10a07bfcedf09ccb97e8a4fb61848acf06a5d668f', 'scripts/p1RequiredChecks.py': '0a6ba5c4e50dc54a2b0d85d6d57a16bf8c86ead0095d742bfc2b7158d636cfdc'}
created=[]
def save15(p,b):
    with p.open('xb') as f:
        created.append(p)
        f.write(b)
def verify392(out,plan):
    for k,h in plan.items():
        p=out/k
        guard(p.resolve()==p and sha(p.read_bytes())==h,'HASH_'+k)
workerProbe='test("exact assignment reaches the intercepted transition once",async()=>{\n  const s=scenario(),pair={agentVersion:"v1",assignmentId:"a1"};\n  Object.assign(s.job,pair);Object.assign(s.row,pair);\n  await assert.rejects(s.invoke(),e=>e===s.stop);\n  assert.equal(s.trace.filter(x=>x==="running").length,1);\n});\nfor(const key of ["agentVersion","assignmentId"]){\n for(const bad of [null,"other"]){\n  test("reject persisted "+key+" "+bad,async()=>{\n    const s=scenario(),pair={agentVersion:"v1",assignmentId:"a1"};\n    Object.assign(s.job,pair);Object.assign(s.row,pair,{[key]:bad});\n    await assert.rejects(s.invoke(),/RUN_ASSIGNMENT_BINDING_MISMATCH/);\n    assert.deepEqual(s.trace,["read","registry"]);\n  });\n }\n test("reject drift on reread "+key,async()=>{\n    const s=scenario(),pair={agentVersion:"v1",assignmentId:"a1"};\n    Object.assign(s.job,pair);Object.assign(s.row,pair);\n    s.reads[1]=Object.assign(structuredClone(s.row),{[key]:"changed"});\n    await assert.rejects(s.invoke(),/RUN_ASSIGNMENT_BINDING_MISMATCH|RUN_EXECUTION_REVISION_CHANGED/);\n    assert.ok(!s.trace.includes("running") && s.trace.filter(v=>v==="read").length===2);\n });\n}\n'
js=r'''const fs = require("node:fs");
const path = require("node:path");
const api = process.cwd();
const root = path.resolve(api, "../..");
const internal = p => fs.realpathSync(p).startsWith(root + path.sep);
const entry = require.resolve("typescript");
if (!internal(entry)) throw Error("TYPESCRIPT_EXTERNO");
const ts = require(entry);
if (ts.version !== "5.9.3") throw Error("TYPESCRIPT_VERSAO");
const [mode, input] = process.argv.slice(1);
const requested = JSON.parse(input).map(f => path.resolve(root, f));
const configErrors = [];
const cfg = ts.getParsedCommandLineOfConfigFile(path.join(api,"tsconfig.build.json"), {}, {
  ...ts.sys, onUnRecoverableConfigFileDiagnostic:d=>configErrors.push(d)
});
if (!cfg || cfg.errors.length || configErrors.length || !cfg.options.strict) {
  console.log("CONFIG_INVALIDA", configErrors.concat(cfg?.errors || []).map(d=>d.code));
  process.exit(2);
}
const integrated = mode === "INTEGRADO";
const options = {...cfg.options, noEmit:true};
if (integrated) options.rootDir = root;
const roots = [...new Set([...cfg.fileNames, ...(integrated ? requested : [])])];
const program = ts.createProgram({rootNames:roots,options,projectReferences:cfg.projectReferences});
console.log("ADAPTADOR_P1_INCLUIDO",!!program.getSourceFile(path.join(api,"src/services/p1RunTransitionPersistence.ts")));
const composition = path.join(root,"scripts/lib/p1RunComposition.ts");
console.log("COMPOSICAO_P1_INCLUIDA",!!program.getSourceFile(composition));
if(integrated){
 const lib=path.join(root,"scripts/lib");
 const ports=path.join(lib,"p1RunTrustedPorts.ts");
 const runtime=path.join(lib,"p1RunPilotRuntime.ts");
 const test=path.join(root,"scripts/tests/p1RunTrustedPorts.test.mts");
 const fixture=path.join(root,"scripts/tests/support/p1TrustedPortsFixture.mts");
 const units=[ports,runtime,test,fixture];
 const complete=units.every(f=>requested.includes(f)&&!!program.getSourceFile(f));
 console.log("P1T_ALVOS_4",complete);
 if(!complete)process.exitCode=2;
 const pairs=[
   [ports,"./p1RunComposition.js","scripts/lib/p1RunComposition.ts"],
   [ports,"../../apps/api/src/services/p1RunEffects.js","apps/api/src/services/p1RunEffects.ts"],
   [runtime,"./p1RunComposition.js","scripts/lib/p1RunComposition.ts"],
   [runtime,"./p1RunTrustedPorts.js","scripts/lib/p1RunTrustedPorts.ts"],
   [test,"../lib/p1RunTrustedPorts.js","scripts/lib/p1RunTrustedPorts.ts"],
   [test,"./support/p1TrustedPortsFixture.mjs","scripts/tests/support/p1TrustedPortsFixture.mts"],
   [test,"./support/p1CompositionFixture.mjs","scripts/tests/support/p1CompositionFixture.mts"],
   [fixture,"../../lib/p1RunPilotRuntime.js","scripts/lib/p1RunPilotRuntime.ts"],
   [fixture,"../../lib/p1RunTrustedPorts.js","scripts/lib/p1RunTrustedPorts.ts"],
   [fixture,"../../../apps/api/src/services/p1RunEffects.js","apps/api/src/services/p1RunEffects.ts"],
   [fixture,"./p1CompositionFixture.mjs","scripts/tests/support/p1CompositionFixture.mts"],
   [fixture,"./p1FoundationFixture.mjs","scripts/tests/support/p1FoundationFixture.mts"],
   [composition,"../../apps/api/src/services/p1RunTransitionPersistence.js","apps/api/src/services/p1RunTransitionPersistence.ts"],
   [composition,"../../apps/api/src/services/tenantBilling.js","apps/api/src/services/tenantBilling.ts"],
   [composition,"../../apps/api/src/runProcessor.js","apps/api/src/runProcessor.ts"],
   [path.join(root,"scripts/tests/p1RunComposition.test.mts"),"../lib/p1RunComposition.js","scripts/lib/p1RunComposition.ts"],
   [path.join(root,"scripts/tests/p1RunComposition.test.mts"),"./support/p1CompositionFixture.mjs","scripts/tests/support/p1CompositionFixture.mts"]
 ];
 for(const [from,ref,expected] of pairs){
   const hit=ts.resolveModuleName(ref,from,options,ts.sys).resolvedModule;
   const ok=!!hit && fs.realpathSync(hit.resolvedFileName)===path.resolve(root,expected)
     && !!program.getSourceFile(path.resolve(root,expected));
   console.log("TS_CONTRATO",expected,ok);
   if(!ok)process.exitCode=2;
 }
}
const missing = requested.filter(f=>!program.getSourceFile(f));
const external = program.getSourceFiles().filter(f=>!internal(f.fileName));
console.log("MODO =",mode,"| TS =",ts.version,"| STRICT =",options.strict,"| NO_EMIT =",options.noEmit);
console.log("RAIZES_API =",cfg.fileNames.length,"| RAIZES_TOTAL =",roots.length,
  "| ALVOS =",requested.length,"| AUSENTES =",missing.length,"| EXTERNAS =",external.length);
for (const f of requested) console.log(missing.includes(f)?"AUSENTE":"INCLUIDO",path.relative(root,f));
const errors=ts.getPreEmitDiagnostics(program).filter(d=>d.category===ts.DiagnosticCategory.Error);
const hits = new Map();
for (const d of errors) {
  const key = d.file && requested.includes(d.file.fileName) ? path.relative(root,d.file.fileName) : "OUTROS";
  hits.set(key,1+(hits.get(key)||0));
}
for(const [k,n] of hits) console.log("ERROS",k,n);
console.log("DIAGNOSTICOS_TS =", errors.length);
for (const d of errors.slice(0,32)) {
  const loc=d.file && internal(d.file.fileName) ? path.relative(root,d.file.fileName)+":"+(d.file.getLineAndCharacterOfPosition(d.start??0).line+1) : "CONFIG";
  const msg=ts.flattenDiagnosticMessageText(d.messageText," ");
  console.log(loc,"TS"+d.code,/secret|password|credential|:\/\/|database_url|\.env/i.test(msg)?"[omitido]":msg.slice(0,340));
}
if(errors.length||missing.length||external.length) process.exitCode=2;
'''
import tempfile
import signal
js=js.replace('const missing =',r'''
const transport = ts.resolveModuleName("@eiah/core/queue/runQueue",
  path.join(api,"src/services/p1RunOutboxPublisher.ts"),options,ts.sys).resolvedModule;
const resolved=transport && fs.realpathSync(transport.resolvedFileName);
console.log("RESOLUCAO_TS_QUEUE",resolved && path.relative(root,resolved));
if (!resolved || !["packages/core/dist/queue/runQueue.d.ts","packages/core/src/queue/runQueue.ts"].includes(path.relative(root,resolved)))
  process.exitCode=2;
const missing =''')
def invoke318(label,args,cwd,e):
    print('=== '+label+' ===',flush=True)
    proc=sp.Popen([NODE,'--max-old-space-size=4096']+args,cwd=str(cwd),env=e,stdin=sp.DEVNULL,
                  stdout=sp.PIPE,stderr=sp.STDOUT,start_new_session=True)
    try:
        raw=proc.communicate(timeout=600)[0]
    except BaseException:
        try:os.killpg(proc.pid,signal.SIGKILL)
        except ProcessLookupError:pass
        proc.communicate()
        raise
    lines=re.sub(r'\x1b\[[0-9;]*m','',raw.decode(errors='replace')).splitlines()
    show=lines if len(lines)<=190 else lines[:8]+[l for l in lines[8:-8] if re.search(r'error|TS\d{4}|failed',l,re.I)][:60]+lines[-8:]
    for l in show:
        if not re.search(r'password|secret|credential|://|DATABASE_URL|\.env\b',l,re.I):
            print(l.replace(str(cwd.parents[1]),'<COPIA>')[:540])
    print(label+'_EXIT =',proc.returncode,flush=True)
    return proc.returncode==0,lines


checks=r'''import {prepareCollectiveFrontDoor} from '../lib/collectiveFrontDoor.ts';
let network=0;
globalThis.fetch=async()=>{network++;throw Error("NETWORK")};
function scenario(){
 const f=setup(),rows=[],raw=f.tx.$queryRaw;
 const flags={acl:true,gate:true,human:true,veto:false,health:true,fail:false};
 f.tx.$queryRaw=async(strings,...v)=>{
  if(!strings[0].includes('pg_class'))return raw(strings,...v);
  for(const piece of ['rolsuper','rolbypassrls','has_any_column_privilege','DELETE,TRUNCATE,TRIGGER','guardrail_audit_ledger'])assert.ok(strings[0].includes(piece));
  return [{ok:flags.acl}];
 };
 f.tx.guardrailAuditLedger={
  findMany:async({where})=>structuredClone(rows.filter(r=>Object.keys(where).every(k=>r[k]===where[k]))),
  create:async({data})=>{
   if(flags.fail&&rows.length)throw Error('STOP_AFTER_CLAIM');
   if(rows.some(r=>r.id===data.id))throw Error('DUPLICATE_SLOT');
   rows.push(structuredClone(data));
  }};
 const ctx={authContext:{...f.state.actor},prisma:{$transaction:async(fn,o)=>{
  assert.equal(o.isolationLevel,'Serializable');return fn(f.tx);
 }}};
 const p={...f.ports,limits:{durationMs:5000,participants:4,attempts:1,budgetCents:0},
  authoritySubject:"u",gate:async()=>flags.gate,
  access:async(tx,q)=>({...q,subject:"u",human:flags.human,authenticated:true,allowed:true,
    atMs:Date.now()-100,expiresMs:Date.now()+10000,evidenceRef:"session"}),
  guardianDecision:async r=>({consultation:{digest:"d".repeat(64),status:"verified"},
    criticalVeto:flags.veto,resultDigest:r.digest,policyVersion:r.policyVersion}),
  localHealth:async()=>({ok:flags.health,json:async()=>({status:"healthy",dependencies:{database:"connected",agentRuntime:"ready"}})}),
  evidenceRoot:process.env.SYNTHETIC_ROOT};
 const api=()=>prepareCollectiveFrontDoor(ctx,p);
 return {...f,api,ctx,p,flags,rows,go:()=>api().consult(f.q)};
}
const yes={outcome:"ratify",reason:"specific review",previous:null};
test('I01 correlation scope replay',async()=>{
 const s=scenario(),a=await s.go();assert.equal(a.parentRunId,"r");
 assert.equal((await s.go()).digest,a.digest);assert.equal(s.received.length,2);
 await assert.rejects(s.api().inspect({...a,workspaceId:"other"},a.digest),/SCOPE/);
 assert.equal(s.rows.length,2);
});
test('I02 gate principal assignment expiration revocation',async()=>{
 const s=scenario();s.flags.gate=false;await assert.rejects(s.go(),/GATE/);
 s.flags.gate=true;s.ctx.authContext.userId="bad";await assert.rejects(s.go(),/PRINCIPAL/);
 s.ctx.authContext.userId="u";s.state.off="j360";await assert.rejects(s.go(),/ASSIGNMENT/);
 s.state.off=null;s.state.at=1100;await assert.rejects(s.go(),/EXPIRED/);
 s.state.at=1000;s.state.patch.revokedAtMs=100;await assert.rejects(s.go(),/DENIED/);
 assert.equal(s.rows.length+s.received.length,0);
});
test('I03 independent opinions source divergence',async()=>{
 const s=scenario();await s.go();assert.equal(new Set(s.received.map(b=>b.role)).size,2);
 for(const b of s.received){assert.ok(Object.isFrozen(b));assert.deepEqual(b.domain.sources,s.domains[b.role].sources)}
 s.domains.j360.sources[0].digest="c".repeat(64);await assert.rejects(s.go(),/SOURCE/);
 assert.equal(s.received.length,2);
});
test('I04 six controls veto and missing health',async()=>{
 for(const key of ["veto","health"]){
  const s=scenario();s.flags[key]=key==="veto";const a=await s.go();
  assert.equal(Object.keys(a.guardian.controls).length,6);
  assert.equal(a.guardian.state,key==="veto"?"veto":"incomplete");
  await assert.rejects(s.api().decide(a,a.digest,yes),/BLOCKED/);
 }
});
test('I05 ACL journal reload sequence tamper',async()=>{
 const s=scenario();s.flags.acl=false;await assert.rejects(s.go(),/LEDGER_ACL/);
 assert.equal(s.rows.length,0);s.flags.acl=true;const a=await s.go();
 assert.equal((await s.api().inspect(a,a.digest)).item.digest,a.digest);
 const first=s.rows.shift();await assert.rejects(s.api().recover(a),/SEQUENCE/);
 s.rows.unshift(first);first.metadata=first.metadata.replace("attempt","changed");
 await assert.rejects(s.api().recover(a),/CHAIN/);
});
test('I06 human required immutable history no execution',async()=>{
 const s=scenario(),a=await s.go();assert.equal(a.guardian.state,"eligible");
 s.flags.human=false;await assert.rejects(s.api().decide(a,a.digest,yes),/HUMAN/);
 s.flags.human=true;const d=await s.api().decide(a,a.digest,yes);assert.equal(d.grantsExecution,false);
 assert.equal((await s.api().decide(a,a.digest,yes)).digest,d.digest);
 const r=await s.api().decide(a,a.digest,{...yes,outcome:"reject",previous:d.digest});
 assert.deepEqual((await s.api().inspect(a,a.digest)).history.map(x=>x.digest),[r.digest,d.digest]);
 assert.equal(s.rows.length,4);
});
test('I07 limits and no effects',async()=>{
 for(const change of [{budgetCents:1},{attempts:2},{participants:5},{durationMs:60001}]){
  const s=scenario();Object.assign(s.p.limits,change);assert.throws(s.api,/LIMIT/);
 }
 const s=scenario(),a=await s.go();
 for(const k of ["businessWrites","externalTools","promoteKnowledge","grantsExecution"])assert.equal(a.aggregation[k],false);
 assert.equal(network,0);
});
test('I08 simulated race one claim',async()=>{
 const s=scenario(),both=await Promise.allSettled([s.go(),s.go()]);
 assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
 assert.match(String(both.find(x=>x.status==="rejected").reason),/DUPLICATE_SLOT|REVIEW_REQUIRED/);
 assert.equal(s.rows.length,2);assert.equal(s.received.length,2);
});
test('I08 interrupted append requires review',async()=>{
 const s=scenario();s.flags.fail=true;await assert.rejects(s.go(),/STOP_AFTER_CLAIM/);
 s.flags.fail=false;await assert.rejects(s.go(),/REVIEW_REQUIRED/);
 const r=await s.api().recover(JSON.parse(s.rows[0].metadata).event.scope);
 assert.equal(r.status,"review_required");assert.equal(r.retry,false);
 assert.equal(s.rows.length,1);assert.equal(s.received.length,2);
});
test('I09 redacted audit and access',async()=>{
 const s=scenario(),a=await s.go(),d=await s.api().decide(a,a.digest,yes);
 const r=await s.api().recover(a);assert.equal(r.trace[0].receipt,a.digest);
 assert.equal(r.trace[1].decision,d.digest);assert.equal(r.trace[1].receipt,a.digest);
 assert.equal(r.trace[0].assessments.length,2);
 assert.doesNotMatch(JSON.stringify(r),/specific review|synthetic|invoice|session|doc-A/);
 s.flags.gate=false;await assert.rejects(s.api().recover(a),/GATE/);assert.equal(network,0);
});
'''

def integration(out,home,loader,e,plan):
    folder=home/'fixture'
    for f in ['docs/adr/ADR-001-domain-runtime-stack.md','ops/evidence/2026-W09/base/waf-rate-limit-evidence.md']+[
        'ops/evidence/latest/domain-go-live/'+k for k in ('api-health-response.json','production-dns-tls-smoke.md',
        'rollback-plan.md','tenant-policy-fail-closed-403.md','dns-cloudflare-snapshot.md','staging-dns-tls-smoke.md')]:
        p=folder/f
        p.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        save15(p,b'{"status":"healthy"}' if f.endswith('.json') else b'Cloudflare Vercel Render synthetic waf rate limit 403 rollback')
    # Keep workspace package boundaries. Prisma constructs its pool on import.
    # No real credentials or connection. The kernel filter remains in force.
    db_manifest=resolve392(out,core392,'@repo/db')
    guard(db_manifest and info392(db_manifest)['version']=='1.0.0','DB_LOCAL')
    for name in ('@prisma/adapter-pg','pg'):
        pkg=resolve392(out,db_manifest.parent.relative_to(out),name)
        guard(pkg and info392(pkg)['name']==name,'DEPENDENCIA_DB_'+name)
        print('DEPENDENCIA_DB',name,info392(pkg)['version'],'LOCAL=PASS')
    env=dict(e,SYNTHETIC_ROOT=str(folder),DATABASE_URL='postgresql://127.0.0.1:1/eiah_offline_05')
    print('R2=PACOTE_DB_EXTERNO_AO_BUNDLE | URL_SINTETICA_SEM_CREDENCIAIS | CONEXOES_BLOQUEADAS')
    suite=''.join((out/test43).read_text().splitlines(True)[:64])+checks
    guard(suite.count('function setup()')==1 and suite.count("test('I")==10,'FIXTURE')
    bundle=out/core392/'swarm05-private.mjs'
    meta=home/'meta.json'
    guard(not os.path.lexists(bundle) and bundle.parent.resolve()==bundle.parent,'BUNDLE')
    print('=== BUILD ESM PRIVADO | ESBUILD LOCAL ===',flush=True)
    r=sp.run([str(out/engine),front,'--bundle','--packages=external','--external:@repo/db','--platform=node','--target=node22',
        '--format=esm','--outfile='+str(bundle),'--metafile='+str(meta)],cwd=str(out),env=env,timeout=120,
        stdout=sp.PIPE,stderr=sp.STDOUT,stdin=sp.DEVNULL)
    if r.returncode:
        print(r.stdout.decode(errors='replace')[:650])
    guard(r.returncode==0 and bundle.is_file() and bundle.stat().st_size>0,'BUILD_ESM')
    created.append(bundle)
    graph=json.loads(meta.read_text())
    inputs=graph['inputs']
    guard(not any(k.startswith('packages/db/') for k in inputs),'DB_EMBUTIDO')
    deps={imp['path'] for output in graph['outputs'].values() for imp in output.get('imports',[]) if imp.get('external')}
    guard(not deps.intersection({'@prisma/adapter-pg','pg','@prisma/client'}),'DRIVER_FORA_DO_PACOTE_DB')
    print('ESM_DB_PACOTE=', '@repo/db' in deps, 'DRIVER_DIRETO=NAO')
    guard(all(f in inputs for f in (unit41,unit42,unit43,guardian05,front)),'BUILD_INPUTS')
    print('BUILD_COLETIVO_ESM=PASS SHA256',sha(bundle.read_bytes()))
    ok,_=invoke318('IMPORT_ESM_SEM_TSX',['--input-type=module','-e',
        """import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {sep} from 'node:path';
const pkg=realpathSync(fileURLToPath(import.meta.resolve('@repo/db')));
if(!pkg.startsWith(process.argv[2]+sep))throw Error('DB_OUTSIDE_COPY');
console.log('DB_RESOLVIDO_LOCAL=PASS');
const m=await import(process.argv[1]);
if(typeof m.prepareCollectiveFrontDoor!=="function")process.exit(1);
""",bundle.as_uri(),str(db_manifest.parent)],out/core392,env)
    guard(ok,'IMPORT_ESM')
    for label,target in [('FONTE','../lib/collectiveFrontDoor.ts'),('ESM','../../packages/core/swarm05-private.mjs')]:
        p=out/'scripts/tests'/('swarm05-'+label+'.test.mjs')
        guard(p.parent.resolve()==p.parent,'PASTA')
        save15(p,suite.replace('../lib/collectiveFrontDoor.ts',target).encode())
        ok,lines=invoke318('I10_'+label,['--import',loader.as_uri(),'--test','--test-reporter=tap',str(p)],out/api392,env)
        for k in ['tests','pass','fail','skipped','cancelled','todo']:
            guard(lines.count('# '+k+' '+('10' if k in ('tests','pass') else '0'))==1,'TAP_'+label+'_'+k)
        cases=[re.match(r'^ok (\d+) - I(\d+) ',l) for l in lines]
        guard(ok and lines.count('1..10')==1 and [(int(m[1]),int(m[2])) for m in cases if m]==
            list(enumerate([1,2,3,4,5,6,7,8,8,9],1)),'I10_'+label)
        verify392(out,plan)
    print('I01_I09=10/10_FONTE_10/10_ESM | MESMOS_10_CASOS | ACL_PRISMA_PROVEDORES_SIMULADOS')

def run_ci(out,home):
    offline()
    verify392(out,plan)
    e=dict(HOME=str(home),TMPDIR=str(home),PATH=os.environ['PATH'],LC_ALL='C.UTF-8',TZ='UTC',CI='true',
           NODE_DISABLE_COMPILE_CACHE='1',NO_COLOR='1',COREPACK_ENABLE_NETWORK='0',npm_config_offline='true',
           XDG_CACHE_HOME=str(home),AWS_EC2_METADATA_DISABLED='true',TSX_DISABLE_CACHE='1')
    loader=out/api392/'node_modules/tsx/dist/loader.mjs'
    guard(loader.is_file() and out in loader.resolve().parents,'LOADER')
    guard((out/engine).is_file() and out in (out/engine).resolve().parents,'ESBUILD')
    sp.run([sys.executable,'-I','-B','-u',str(out/gateClose)],cwd=out,env=e,timeout=3600,check=True)
    verify392(out,plan)
    ok,log=invoke318('TS_INTEGRADO',['-e',js,'INTEGRADO',json.dumps(allfiles)],out/api392,e)
    guard(ok and 'DIAGNOSTICOS_TS = 0' in log,'TS')
    def tap(f,n,env):
        ok,log=invoke318(f.name,['--import',loader.as_uri(),'--test','--test-reporter=tap',str(f)],out/api392,env)
        ids=[int(m[1]) for line in log for m in [re.match(r'^ok ([0-9]+) - ',line)] if m]
        guard(ok and ids==list(range(1,n+1)) and log.count('1..'+str(n))==1 and all(
             log.count('# '+k+' '+str(n if k in ('tests','pass') else 0))==1
             for k in ('tests','pass','fail','cancelled','todo','skipped')),f.name)
    for path,n in [(test41,57),(test42,66),(test43,77)]:tap(out/path,n,e)
    integration(out,home,loader,e,plan)
    w=(out/target).read_text()
    marker='type Scenario = ReturnType<typeof scenario>'
    guard(w.count(marker)==1 and 'throw stop; // Do not enter' in w,'INTERCEPTOR')
    p=(out/target).with_name('swarm07-effective-binding.test.ts')
    save15(p,(w.split(marker)[0]+workerProbe).encode())
    tap(p,7,dict(e,NODE_ENV='test'))
    tap(out/extra07,18,dict(e,NODE_ENV='test'))
    verify392(out,plan)
if __name__=='__main__':
    NODE=shutil.which('node')
    out=Path(__file__).resolve().parents[1]
    guard(NODE and Path.cwd()==out,'ROOT_NODE')
    with tempfile.TemporaryDirectory(prefix='ci-imob-') as tmp:
        try:
            run_ci(out,Path(tmp))
        finally:
            for f in reversed(created):
                f.unlink()
    print('CI_LIMPEZA=PASS')
    print('SWARM07_CI=PASS_817 | 582+200+10+7+18 | I10_SOURCE_ESM_COUNTED_ONCE')
