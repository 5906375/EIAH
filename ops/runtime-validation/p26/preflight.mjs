import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const requireDb=createRequire(path.join(root,'packages/db/package.json'));
const requireApi=createRequire(path.join(root,'apps/api/package.json'));
const requireRoot=createRequire(path.join(root,'package.json'));
const {Pool}=requireDb('pg');
const Redis=requireApi('ioredis');
let stage='endpoint-validation';
const mode=process.argv[2];
assert(['direct','loopback'].includes(mode));
const runId=process.env.EIAH_VALIDATION_RUN_ID;assert(/^[0-9TZ-]+-[0-9a-f]{12}$/.test(runId));
const runDir=path.join(root,'ops/evidence/latest/runtime-validation-p26-2026-12-14/runs',runId);
assert.equal(process.env.EIAH_VALIDATION_RUN_DIR,runDir);
const startedAt=new Date().toISOString();
let continuity=null;
function sha(file){return createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');}
const artifactPaths=['ops/runtime-validation/p26/preflight.mjs','ops/runtime-validation/p26/common.py','ops/runtime-validation/p26/proxy.py','ops/runtime-validation/p26/runtime.py','apps/api/dist-p2/index.js','ops/runtime-validation/p2/p2-preload.mjs','ops/runtime-validation/p2/p2_env.py','ops/runtime-validation/p2/preflight-p2.mjs','apps/api/src/services/accessPersistence.ts','packages/core/dist/queue/workerTopology.js','packages/db/dist/client.js','packages/db/dist/generated/client/index.js','packages/db/dist/generated/client/schema.prisma'];
const artifacts=Object.fromEntries(artifactPaths.map(file=>[file,sha(file)]));
let protectedModel=false;
function docker(...args){assert(!protectedModel,'APPLICATION_DOCKER_API_FORBIDDEN');return execFileSync('docker',['--host','unix:///run/docker-eiah-runtime-validation.sock',...args],{encoding:'utf8',timeout:5000}).trim();}
const db=new URL(process.env.DATABASE_URL),redisUrl=new URL(process.env.REDIS_URL);
function checkUrl(url,protocol,port,dbPath){
 assert(protocol.includes(url.protocol));assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,String(port));assert.equal(url.pathname,dbPath);assert(url.password);assert(!url.hash);
}
checkUrl(db,['postgres:','postgresql:'],15433,'/eiah_validation');assert.equal(decodeURIComponent(db.username),'eiah_validation_app');assert.equal(process.env.EIAH_ACCESS_PERSISTENCE_MODE,'migrated');
checkUrl(redisUrl,['redis:'],16379,'/0');
const redisKeys=Object.keys(process.env).filter(k=>k.includes('REDIS')&&k.endsWith('_URL'));
assert.equal(redisKeys.length,11);
for(const key of redisKeys){checkUrl(new URL(process.env[key]),['redis:'],16379,'/0');assert.equal(process.env[key],process.env.REDIS_URL);}
// BEGIN infrastructure transport
const expectedIds=['92c07bc7c902052bdc242305f6040494e1f47084a8ae74adb8faaef6da8de156','ff793b8a6d3130216876ae839d2b34c3f3bdfebb86fb04f090d2a8c06279bae7'];
const expectedNames=['eiah-validation-postgres','eiah-validation-redis'];
const endpoints={};
let network;
function readInfrastructure(){return JSON.parse(execFileSync('/usr/bin/python3',['-B',path.join(root,'ops/runtime-validation/p26/runtime.py'),'infrastructure-snapshot'],{encoding:'utf8',timeout:5000}));}
function canonical(v){return v&&typeof v==='object'?Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;}
function verifySnapshot(payload){
 assert.equal(payload.mode,'PROTECTED_V2','PROTECTED_MODEL_CHANGED');
 const s=payload.snapshot;assert(s,'PROTECTED_SNAPSHOT_MISSING');
 const {snapshot_sha256,snapshot_payload,...unsigned}=s;
 assert.equal(typeof snapshot_payload,'string');
 assert.equal(snapshot_sha256,createHash('sha256').update(snapshot_payload).digest('hex'),'SNAPSHOT_INTEGRITY_FAILED');
 assert.deepEqual(JSON.parse(snapshot_payload),unsigned,'SNAPSHOT_PAYLOAD_DIVERGED');
 assert.equal(s.snapshot_version,2);assert.equal(s.authority,'ROOT_FULL_PROOF');assert.equal(s.internal,true);
 assert(/^[a-f0-9]{64}$/.test(s.installation_bundle_sha256));
 assert.equal(s.release,'/usr/local/lib/eiah-runtime-validation/releases/'+s.installation_bundle_sha256);
 assert(/^[a-f0-9]{64}$/.test(s.publication_sha256));assert(/^[a-f0-9]{32}$/.test(s.proof_cycle_id));
 assert(/^\d{8}T\d{6}Z-[a-f0-9]{12}$/.test(s.daemon_run_id));
 assert.equal(s.boot_id,fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim());
 assert([s.proof_started_boottime,s.proof_completed_boottime,s.observed_boottime].every(Number.isFinite));
 assert(s.proof_started_boottime<=s.proof_completed_boottime&&s.proof_completed_boottime-s.proof_started_boottime<=12);
 assert(s.proof_completed_boottime<=s.observed_boottime&&s.observed_boottime-s.proof_started_boottime<35&&s.proof_limit_seconds===35,'SNAPSHOT_EXPIRED');
 const hostBootTime=Number(fs.readFileSync('/proc/uptime','utf8').split(' ')[0]);
 assert(Number.isFinite(hostBootTime)&&hostBootTime>=s.observed_boottime-.02&&hostBootTime-s.proof_started_boottime<35,'SNAPSHOT_EXPIRED');
 assert(Date.now()-Date.parse(s.observed_at)>=0&&Date.now()-Date.parse(s.observed_at)<5000,'SNAPSHOT_TRANSPORT_STALE');
 assert.equal(s.network_id,'6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134');
 assert.deepEqual(s.isolation,{status:'PASS',failures:[],pending:[]});
 assert.equal(s.dockerd_pids.length,1);assert.equal(s.validation_shim_pids.length,2);assert.equal(s.historical_container_runtime_processes,0);
 assert.deepEqual(Object.keys(s.endpoints).sort(),[...expectedNames].sort());
 for(const [i,name] of expectedNames.entries()){
  const t=s.endpoints[name];assert.equal(t.container_id,expectedIds[i]);assert.equal(t.port,i===0?5432:6379);
  assert(/^172\.17\.\d{1,3}\.\d{1,3}$/.test(t.address));
  assert.equal(t.volume,i===0?'eiah_runtime_validation_p1_postgres_data':'eiah_runtime_validation_p1_redis_data');
  assert.equal(t.volume_source,'/var/lib/docker-eiah-runtime-validation/volumes/'+t.volume+'/_data');
 }
 return s;
}
let infrastructure;
function loadInitialInfrastructure(){
 infrastructure=readInfrastructure();
assert(['UNINSTALLED','LEGACY_V1','PROTECTED_V2'].includes(infrastructure.mode));
protectedModel=infrastructure.mode==='PROTECTED_V2';
if(protectedModel){
 const snapshot=verifySnapshot(infrastructure);network={Id:snapshot.network_id,Internal:snapshot.internal};
 assert.equal(snapshot.network_id,'6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134');
 assert.deepEqual(Object.keys(snapshot.endpoints).sort(),[...expectedNames].sort());
 for(const [i,name] of expectedNames.entries()){
  const target=snapshot.endpoints[name];assert.equal(target.container_id,expectedIds[i]);assert.equal(target.port,i===0?5432:6379);
  assert.equal(target.volume,i===0?'eiah_runtime_validation_p1_postgres_data':'eiah_runtime_validation_p1_redis_data');
  assert.equal(target.volume_source,'/var/lib/docker-eiah-runtime-validation/volumes/'+target.volume+'/_data');
  endpoints[name]=target;
 }
}else{
assert.equal(docker('info','--format','{{.DockerRootDir}}'),'/var/lib/docker-eiah-runtime-validation');
network=JSON.parse(docker('network','inspect','--format','{{json .}}','eiah-runtime-validation-p1'));
assert.equal(network.Internal,true);
assert.equal(network.Id,'6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134');

assert.deepEqual(Object.keys(network.Containers).sort(),[...expectedIds].sort());

assert.deepEqual(docker('ps','--all','--format','{{.Names}}').split('\n').sort(),[...expectedNames].sort());

for(const [name,port,volume] of [[expectedNames[0],5432,'eiah_runtime_validation_p1_postgres_data'],[expectedNames[1],6379,'eiah_runtime_validation_p1_redis_data']]){
 const state=JSON.parse(docker('inspect','--format','{"id":{{json .Id}},"networks":{{json .NetworkSettings.Networks}},"mounts":{{json .Mounts}},"status":{{json .State.Status}}}',name));
 assert.equal(state.id,expectedIds[expectedNames.indexOf(name)]);assert.equal(state.status,'running');assert.deepEqual(Object.keys(state.networks),['eiah-runtime-validation-p1']);
 const address=state.networks['eiah-runtime-validation-p1'].IPAddress;
 assert(/^172\.17\.\d+\.\d+$/.test(address));
 assert(state.mounts.length===1&&state.mounts[0].Type==='volume'&&state.mounts[0].Name===volume);
 assert.equal(state.mounts[0].Source,'/var/lib/docker-eiah-runtime-validation/volumes/'+volume+'/_data');
 endpoints[name]={container_id:state.id,address,port,volume,volume_source:state.mounts[0].Source};
}

}
}
// END infrastructure transport

async function continuityProbe(){
 stage='p26-readonly-cluster-continuity';
 const prior=JSON.parse(fs.readFileSync(path.join(root,'ops/evidence/latest/runtime-validation-p2-2026-12-12/migration-applied-verification.json'),'utf8')).database;
 const raw=JSON.parse(fs.readFileSync(path.join(root,'ops/runtime-validation/local/api-env.json'),'utf8')).DATABASE_URL;
 const owner=new URL(raw);
 assert.equal(owner.hostname,'127.0.0.1');assert.equal(owner.port,'15433');assert.equal(owner.pathname,'/eiah_validation');assert.equal(owner.username,'eiah_validation');
 const expected=endpoints[expectedNames[0]];
 const pool=new Pool({host:mode==='direct'?expected.address:'127.0.0.1',port:mode==='direct'?5432:15433,user:decodeURIComponent(owner.username),password:decodeURIComponent(owner.password),database:'eiah_validation',options:'-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=2000',connectionTimeoutMillis:3000});
 try{
  const c=await pool.connect();
  try{
   await c.query('BEGIN READ ONLY');
   const identity=(await c.query("SELECT system_identifier::text FROM pg_control_system()")).rows[0];
   assert.equal(identity.system_identifier,prior.system_identifier);
   const meta=(await c.query("SELECT (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,pg_postmaster_start_time()::text AS postmaster_start,current_setting('transaction_read_only') AS read_only,(SELECT extversion FROM pg_extension WHERE extname='vector') AS vector_version")).rows[0];
   const old=JSON.parse(fs.readFileSync(path.join(root,'ops/evidence/latest/runtime-validation-p2-2026-12-12/database-application-role.json'),'utf8')).result.identity;
   assert.equal(meta.database_oid,old.database_oid);assert.equal(meta.read_only,'on');assert.equal(meta.vector_version,prior.vector_installed_version);
   const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r=>r.tablename);
   assert.equal(tables.length,97);assert.deepEqual(tables,[...prior.tables].sort());
   const migrations=(await c.query("SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled_back FROM public._prisma_migrations ORDER BY migration_name")).rows;
   assert.equal(migrations.length,39);
   for(const m of migrations){
    const old=prior.migrations.find(p=>p.migration_name===m.migration_name);assert(old&&m.finished&&!m.rolled_back);
    assert.equal(m.checksum,old.checksum);
    assert.equal(sha('packages/db/prisma/migrations/'+m.migration_name+'/migration.sql'),m.checksum);
   }
   const counts={};
   for(const table of tables){
    assert(/^[A-Za-z_][A-Za-z0-9_]*$/.test(table));
    counts[table]=(await c.query('SELECT count(*)::text AS n FROM public."'+table+'"')).rows[0].n;
   }
   await c.query('ROLLBACK');
   return {...identity,...meta,public_tables:tables.length,migrations_verified:migrations.length,table_counts:counts,rows_or_credentials_exported:false};
  }finally{c.release();}
 }finally{await pool.end();}
}

async function pgProbe(){
 stage='p2-postgres-identity-and-permissions';
 const expected=endpoints[expectedNames[0]],proof=JSON.parse(fs.readFileSync(path.join(root,'ops/evidence/latest/runtime-validation-p2-2026-12-12/database-application-role.json'),'utf8')).result;
 const options=mode==='direct'?{host:expected.address,port:5432,user:decodeURIComponent(db.username),password:decodeURIComponent(db.password),database:'eiah_validation',options:db.searchParams.get('options')}:{connectionString:process.env.DATABASE_URL};
 const pool=new Pool({...options,connectionTimeoutMillis:3000});
 try{
  const c=await pool.connect();
  try{
   const row=(await c.query("SELECT current_database() AS database,current_user AS role,host(inet_server_addr()) AS server_address,inet_server_port() AS server_port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,pg_postmaster_start_time()::text AS postmaster_start,current_setting('default_transaction_read_only') AS default_read_only,current_setting('transaction_read_only') AS transaction_read_only,(SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS public_tables,(SELECT count(*)::int FROM public.users) AS users")).rows[0];
   assert.equal(row.database,'eiah_validation');assert.equal(row.role,'eiah_validation_app');assert.equal(row.server_address,expected.address);assert.equal(row.server_port,5432);
   assert.equal(row.database_oid,proof.identity.database_oid);assert.equal(row.postmaster_start,continuity.postmaster_start);
   assert.equal(row.default_read_only,'off');assert.equal(row.transaction_read_only,'off');assert.equal(row.public_tables,97);
   const privileges=(await c.query("SELECT has_schema_privilege(current_user,'public','CREATE') AS schema_create,has_database_privilege(current_user,'eiah_validation','CREATE') AS database_create,has_database_privilege(current_user,'eiah_validation','TEMP') AS database_temp,pg_has_role(current_user,'eiah_validation','MEMBER') AS member_of_owner")).rows[0];
   assert(Object.values(privileges).every(v=>v===false));
   const attrs=(await c.query("SELECT rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
   assert(Object.values(attrs).every(v=>v===false));
   for(const table of proof.insert_update_tables){
    const p=(await c.query("SELECT has_table_privilege(current_user,$1,'SELECT') AS r,has_table_privilege(current_user,$1,'INSERT') AS i,has_table_privilege(current_user,$1,'UPDATE') AS u",[table])).rows[0];assert(p.r&&p.i&&p.u);
   }
   for(const table of ['runs','run_events','run_publish_outbox']){
    const p=(await c.query("SELECT has_table_privilege(current_user,$1,'INSERT') AS i,has_table_privilege(current_user,$1,'UPDATE') AS u",[table])).rows[0];assert(!p.i&&!p.u);
   }
   const permissionRows=(await c.query("SELECT tablename,has_table_privilege(current_user,format('%I.%I','public',tablename),'SELECT') AS r,has_table_privilege(current_user,format('%I.%I','public',tablename),'INSERT') AS i,has_table_privilege(current_user,format('%I.%I','public',tablename),'UPDATE') AS u,has_table_privilege(current_user,format('%I.%I','public',tablename),'DELETE') AS d,has_table_privilege(current_user,format('%I.%I','public',tablename),'TRUNCATE') AS t,has_table_privilege(current_user,format('%I.%I','public',tablename),'REFERENCES') AS ref,has_table_privilege(current_user,format('%I.%I','public',tablename),'TRIGGER') AS trg FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
   assert.equal(permissionRows.length,97);
   assert.deepEqual(permissionRows.filter(p=>p.r).map(p=>p.tablename).sort(),[...proof.select_tables].sort());
   assert.deepEqual(permissionRows.filter(p=>p.i).map(p=>p.tablename).sort(),[...proof.insert_update_tables,...proof.insert_only_tables].sort());
   assert.deepEqual(permissionRows.filter(p=>p.u).map(p=>p.tablename).sort(),[...proof.insert_update_tables].sort());
   assert(permissionRows.every(p=>!p.d&&!p.t&&!p.ref&&!p.trg));
   const functions=(await c.query("SELECT p.proname,has_function_privilege(current_user,p.oid,'EXECUTE') AS allowed FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'oraculo_%' ORDER BY p.proname")).rows;
   assert(functions.every(p=>p.allowed===false));
   const login=(await c.query("SELECT rolcanlogin,rolconnlimit FROM pg_roles WHERE rolname=current_user")).rows[0];assert.equal(login.rolcanlogin,true);assert.equal(login.rolconnlimit,16);
   row.exact_97_table_privileges_match_P2=true;row.oraculo_execute_denied=true;
   return {...row,administrative_privileges:privileges,role_attributes:attrs,auth_dml_permissions_verified:true,operational_run_write_privileges:false};
  }finally{c.release();}
 }finally{await pool.end();}
}
async function redisProbe(){
 stage='redis-authenticated-identity';
 const target=endpoints[expectedNames[1]];
 const opts={host:mode==='direct'?target.address:'127.0.0.1',port:mode==='direct'?6379:16379,password:decodeURIComponent(redisUrl.password),lazyConnect:true,enableReadyCheck:false,enableOfflineQueue:false,maxRetriesPerRequest:1,connectTimeout:3000,retryStrategy:()=>null};
 const c=new Redis(opts);c.on('error',()=>{});
 try{
  await c.connect();assert.equal(await c.ping(),'PONG');
  const info=await c.info('server');const runId=info.split('\r\n').find(s=>s.startsWith('run_id:')).split(':')[1];
  const plain=new Redis({...opts,password:undefined});plain.on('error',()=>{});
  let noAuth=false;
  try{await plain.connect();try{await plain.ping();}catch(e){noAuth=String(e.message).startsWith('NOAUTH');}}finally{plain.disconnect();}
  assert(noAuth,'Redis must reject unauthenticated PING');
  const clients=await c.info('clients');const blocked=Number(clients.split('\r\n').find(s=>s.startsWith('blocked_clients:')).split(':')[1]);assert.equal(blocked,0);
  return {authenticated_ping:'PONG',unauthenticated_ping_rejected:true,run_id:runId,blocked_clients:blocked};
 }finally{c.disconnect();}
}
async function compiledChecks(){
 stage='compiled-consumer-controls';
 const {resolveWorkerTopology}=await import(pathToFileURL(path.join(root,'packages/core/dist/queue/workerTopology.js')));
 const topology=resolveWorkerTopology(process.env);
 assert.deepEqual(topology.consumes,{runs:false,runAtivoUniversal:false});
 assert.deepEqual(topology.apiConsumers,{imobPostRunMutations:false,runEventsOutbox:false});
 const ts=requireRoot('typescript'),source=fs.readFileSync(path.join(root,'apps/api/dist-p2/index.js'),'utf8');
 const ast=ts.createSourceFile('built-api.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 let helper=null;const sites=[];let directAuxCalls=0,runsGuard=false;
 function visit(node){
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='startApiConsumer')helper=node.getText(ast);
  if(ts.isCallExpression(node)){
   const name=node.expression.getText(ast);
   if(name==='startApiConsumer')sites.push(node.arguments.map(a=>a.getText(ast)));
   if(['startImobPostRunMutationWorker','startRunEventOutboxProcessor'].includes(name))directAuxCalls++;
  }
  if(ts.isIfStatement(node)&&node.expression.getText(ast)==='workerTopology.consumes.runs')runsGuard=node.thenStatement.getText(ast).includes('startRunQueueBullMqWorker()');
  ts.forEachChild(node,visit);
 }
 visit(ast);assert(helper);assert.equal(directAuxCalls,0);assert(runsGuard);assert.equal(sites.length,2);
 assert(sites.some(a=>a.join('|')==='workerTopology|"runEventsOutbox"|startRunEventOutboxProcessor'));
 assert(sites.some(a=>a.join('|')==='workerTopology|"imobPostRunMutations"|startImobPostRunMutationWorker'));
 const start=vm.runInNewContext('('+helper+')');let called=0;
 for(const key of ['runEventsOutbox','imobPostRunMutations'])start(topology,key,()=>{called++;});
 assert.equal(called,0);
 const declarations=new Map();
 function collect(n){if(ts.isFunctionDeclaration(n)&&n.name)declarations.set(n.name.text,n.getText(ast));ts.forEachChild(n,collect);}collect(ast);
 const checked={};
 for(const [starter,flag] of [['startRunArchiveWorker','RUN_ARCHIVE_WORKER'],['startUploadRetentionWorker','UPLOAD_CLEANUP_ENABLED'],['startTenantBillingReconciler','TENANT_BILLING_V2_RECONCILE_ENABLED']]){
  assert.equal(process.env[flag],'false');
  const code=declarations.get(starter);assert(code);
  const parsed=ts.createSourceFile('helper.js',code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const first=parsed.statements[0].body.statements[0];
  assert(ts.isIfStatement(first));
  const expression=first.expression.getText(parsed);
  // Resolve the pure flag helper referenced by the first guard.
  const helperName=expression.match(/!?([A-Za-z][A-Za-z0-9_]*)\(\)/)?.[1];assert(helperName);
  const flagHelper=declarations.get(helperName);assert(flagHelper?.includes(flag));
  const context={process:{env:process.env},logger:{info:()=>{}},timer:null,archiveWorkerTimer:null,uploadRetentionTimer:null,setInterval:()=>{throw Error('Timer forbidden')},setTimeout:()=>{throw Error('Timer forbidden')}};
  for(let i=1;i<20;i++)context['logger'+i]={info:()=>{}};
  const dependency=helperName==='uploadCleanupEnabled'?declarations.get('resolveBooleanEnv')+'\n':'';
  const result=vm.runInNewContext(dependency+flagHelper+'\n('+code+')()',context);
  assert(result===undefined||result===null);checked[starter]='disabled-before-side-effects';
 }
 return {other_compiled_schedulers:checked,compiled_topology:topology,api_compiled_helper_suppressed_callbacks:true,guarded_bootstrap_call_sites:sites,runs_bootstrap_guard_present:true,direct_auxiliary_start_calls:directAuxCalls};
}
async function main(){
 stage='infrastructure-snapshot';loadInitialInfrastructure();
 let tcpGuard=null;
 if(mode==='loopback'){
  stage='p2-tcp-guard';
  assert.equal(globalThis.__eiahValidationTcpGuard?.active,true);
  const net=await import('node:net');const socket=new net.Socket();let denied=false;
  try{socket.connect({host:'127.0.0.1',port:1});}catch(e){denied=e.code==='VALIDATION_OUTBOUND_TCP_DENIED';}finally{socket.destroy();}
  assert(denied);tcpGuard=globalThis.__eiahValidationTcpGuard;
 }
 continuity=await continuityProbe();
 const postgres=await pgProbe(),redis=await redisProbe();
 let compiled=null,prisma=null,accessStores=null;
 if(mode==='loopback'){
  stage='p2-fresh-direct-correspondence';
  const before=JSON.parse(fs.readFileSync(path.join(runDir,'direct.json'),'utf8'));
  assert.equal(before.run_id,runId);assert.equal(before.status,'PASS');assert.equal(before.phase,'P2.6');assert.equal(before.mode,'direct');assert(Date.now()-Date.parse(before.finished_at)<120000);
  assert.deepEqual(before.endpoints,endpoints);assert.deepEqual(before.continuity,continuity);assert.equal(before.postgres.database_oid,postgres.database_oid);assert.equal(before.postgres.postmaster_start,postgres.postmaster_start);assert.equal(before.redis.run_id,redis.run_id);assert.deepEqual(before.artifacts,artifacts);
  compiled=await compiledChecks();
  stage='p2-effective-prisma-driver';
  const mod=await import(pathToFileURL(path.join(root,'packages/db/dist/client.js')));
  try{
   prisma=(await mod.prismaGlobal.$queryRawUnsafe("SELECT current_database() AS database,current_user AS role,host(inet_server_addr()) AS server_address,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,current_setting('default_transaction_read_only') AS default_read_only,current_setting('transaction_read_only') AS transaction_read_only"))[0];
   assert.equal(prisma.database,'eiah_validation');assert.equal(prisma.role,'eiah_validation_app');assert.equal(prisma.server_address,postgres.server_address);assert.equal(prisma.database_oid,postgres.database_oid);assert.equal(prisma.default_read_only,'off');assert.equal(prisma.transaction_read_only,'off');
   const generated=requireDb('./dist/generated/client/index.js');const names=generated.Prisma.dmmf.datamodel.models.map(m=>m.name);
   assert.equal(names.length,90);assert(['FinancialAuthorityDesignation','HumanConfirmation','RadarAnalysisAttempt','RadarAnalysisRequest','RadarEntityAccessGrant','RadarKnownEntity','RadarMaterial','RadarProviderCallSlot','RadarRecommendation','RadarRecommendationEvaluation','SignalForwardRequest','WhatsappMetaIngressReceipt'].every(n=>names.includes(n)));
   prisma.model_count=names.length;prisma.required_12_present=true;prisma.client_version=generated.Prisma.prismaVersion.client;prisma.pg_version=requireDb('pg/package.json').version;prisma.effective_client_path='packages/db/dist/client.js';
   stage='p2-compiled-migrated-access-contract';
   const ts=requireRoot('typescript');const source=fs.readFileSync(path.join(root,'apps/api/dist-p2/index.js'),'utf8');const ast=ts.createSourceFile('api-p2.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
   let helper=null,resolver=null;const calls=[];const expected=['legacy_auth_credentials','eiah_user_profiles','eiah_workspace_roles','eiah_workspace_memberships','eiah_workspace_invitations','eiah_workspace_role_assignments'];
   function visit(n){
    if(ts.isFunctionDeclaration(n)&&n.name?.text==='useMigratedAccessStore')helper=n.getText(ast);
    if(ts.isFunctionDeclaration(n)&&n.name?.text==='resolveAccessPersistenceMode')resolver=n.getText(ast);
    if(ts.isCallExpression(n)&&n.expression.getText(ast)==='useMigratedAccessStore'){
     assert(ts.isArrayLiteralExpression(n.arguments[1]));calls.push(n.arguments[1].elements.map(e=>{assert(ts.isStringLiteral(e));return e.text;}));
     assert(ts.isAwaitExpression(n.parent)&&ts.isIfStatement(n.parent.parent)&&n.parent.parent.thenStatement.kind===ts.SyntaxKind.ReturnStatement);
    }
    ts.forEachChild(n,visit);
   }
   visit(ast);assert(helper&&resolver);assert.equal(calls.length,3);assert.deepEqual(calls.flat().sort(),[...expected].sort());
   const resolved=vm.runInNewContext('('+resolver+')()',{process:{env:process.env}});assert.equal(resolved,'migrated');
   const check=vm.runInNewContext('('+helper+')',{ACCESS_STORES:new Set(expected)});
   assert.equal(await check({$queryRaw:(...args)=>mod.prismaGlobal.$queryRaw(...args)},expected,'migrated'),true);
   accessStores={mode:resolved,compiled_guarded_store_initializers:calls.length,all_six_existing:true,runtime_DDL_executed:false};
  }finally{await mod.closePrismaResources();}
 }
 stage='operational-worker-processes';
 const workerPids=[],dockerd=[],shims=[];
 for(const pid of fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n))){
  try{
   const comm=fs.readFileSync('/proc/'+pid+'/comm','utf8').trim();
   const args=fs.readFileSync('/proc/'+pid+'/cmdline','utf8').split('\0');
   if(comm==='dockerd')dockerd.push(Number(pid));
   if(comm.startsWith('containerd-shim')){
    const text=args.join(' ');assert(text.includes('eiah-runtime-validation')&&expectedIds.some(id=>text.includes(id)));shims.push(Number(pid));
   }
   if(['node','nodejs'].includes(comm)&&args.some(a=>/EIAH/i.test(a)&&/(?:workers\/dist\/|(?:runWorker|actionRunner|maintenanceWorker|runAtivoUniversalWorker)\.(?:js|ts)$)/.test(a)))workerPids.push(Number(pid));
  }catch(e){if(!['ENOENT','ESRCH','EACCES'].includes(e.code))throw e;}
 }
 assert.equal(dockerd.length,1);assert.equal(shims.length,2);assert.equal(workerPids.length,0);
 stage='final-infrastructure-correspondence';
 if(protectedModel){
  const after=verifySnapshot(readInfrastructure()),before=infrastructure.snapshot;
  for(const key of ['installation_bundle_sha256','release','boot_id','daemon_run_id','network_id','internal'])assert.equal(after[key],before[key],'SNAPSHOT_IDENTITY_CHANGED');
  assert.deepEqual(after.endpoints,endpoints,'SNAPSHOT_ENDPOINTS_CHANGED');
  assert.deepEqual([...after.dockerd_pids].sort(),dockerd.sort(),'DAEMON_PROCESS_SET_CHANGED');
  assert.deepEqual([...after.validation_shim_pids].sort(),shims.sort(),'SHIM_PROCESS_SET_CHANGED');
 }else{
  const networkAfter=JSON.parse(docker('network','inspect','--format','{{json .}}','eiah-runtime-validation-p1'));
  assert(networkAfter.Internal&&networkAfter.Id===network.Id);assert.deepEqual(Object.keys(networkAfter.Containers).sort(),[...expectedIds].sort());
 }


 if(tcpGuard){assert(tcpGuard.allowed>=3);assert(tcpGuard.blocked>=1);}
 console.log(JSON.stringify({status:'PASS',phase:'P2.6',mode,run_id:runId,started_at:startedAt,finished_at:new Date().toISOString(),network_id:network.Id,endpoints,continuity,postgres,redis,prisma_driver:prisma,compiled_controls:compiled,migrated_access_stores:accessStores,tcp_guard:tcpGuard,artifacts,operational_workers:{matching_node_processes:workerPids,redis_blocked_clients:redis.blocked_clients,validation_containers:2,historical_runtime_processes:0},redis_endpoint_keys:redisKeys.sort(),internal_network_preserved:true,additional_network_created:false,application_users_created_by_preflight:0}));
}
main().catch(e=>{const cause=/^[A-Z][A-Z0-9_]+$/.test(e.message)?e.message:typeof e.code==='string'?e.code:'PREFLIGHT_CHECK_FAILED';console.error(JSON.stringify({status:'FAIL',stage,code:cause,location:e.stack?.match(/preflight\.mjs:(\d+):(\d+)/)?.[0]}));process.exitCode=1;});
