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
const runDir=path.join(root,'ops/evidence/latest/runtime-validation-p2-2026-12-12/bootstrap-runs',runId);
assert.equal(process.env.EIAH_VALIDATION_RUN_DIR,runDir);
const startedAt=new Date().toISOString();
function sha(file){return createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');}
const artifactPaths=['apps/api/dist-p2/index.js','ops/runtime-validation/p2/p2-preload.mjs','ops/runtime-validation/p2/p2_env.py','ops/runtime-validation/p2/preflight-p2.mjs','apps/api/src/services/accessPersistence.ts','packages/core/dist/queue/workerTopology.js','packages/db/dist/client.js','packages/db/dist/generated/client/index.js','packages/db/dist/generated/client/schema.prisma'];
const artifacts=Object.fromEntries(artifactPaths.map(file=>[file,sha(file)]));
function docker(...args){return execFileSync('docker',['--host','unix:///run/docker-eiah-runtime-validation.sock',...args],{encoding:'utf8',timeout:5000}).trim();}
const db=new URL(process.env.DATABASE_URL),redisUrl=new URL(process.env.REDIS_URL);
function checkUrl(url,protocol,port,dbPath){
 assert(protocol.includes(url.protocol));assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,String(port));assert.equal(url.pathname,dbPath);assert(url.password);assert(!url.hash);
}
checkUrl(db,['postgres:','postgresql:'],15433,'/eiah_validation');assert.equal(decodeURIComponent(db.username),'eiah_validation_app');assert.equal(process.env.EIAH_ACCESS_PERSISTENCE_MODE,'migrated');
checkUrl(redisUrl,['redis:'],16379,'/0');
const redisKeys=Object.keys(process.env).filter(k=>k.includes('REDIS')&&k.endsWith('_URL'));
assert.equal(redisKeys.length,11);
for(const key of redisKeys){checkUrl(new URL(process.env[key]),['redis:'],16379,'/0');assert.equal(process.env[key],process.env.REDIS_URL);}
assert.equal(docker('info','--format','{{.DockerRootDir}}'),'/var/lib/docker-eiah-runtime-validation');
const network=JSON.parse(docker('network','inspect','--format','{{json .}}','eiah-runtime-validation-p1'));
assert.equal(network.Internal,true);
assert.equal(network.Id,'6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134');
const expectedIds=['92c07bc7c902052bdc242305f6040494e1f47084a8ae74adb8faaef6da8de156','ff793b8a6d3130216876ae839d2b34c3f3bdfebb86fb04f090d2a8c06279bae7'];
assert.deepEqual(Object.keys(network.Containers).sort(),[...expectedIds].sort());
const expectedNames=['eiah-validation-postgres','eiah-validation-redis'];
assert.deepEqual(docker('ps','--all','--format','{{.Names}}').split('\n').sort(),[...expectedNames].sort());
const endpoints={};
for(const [name,port,volume] of [[expectedNames[0],5432,'eiah_runtime_validation_p1_postgres_data'],[expectedNames[1],6379,'eiah_runtime_validation_p1_redis_data']]){
 const state=JSON.parse(docker('inspect','--format','{"id":{{json .Id}},"networks":{{json .NetworkSettings.Networks}},"mounts":{{json .Mounts}},"status":{{json .State.Status}}}',name));
 assert.equal(state.id,expectedIds[expectedNames.indexOf(name)]);assert.equal(state.status,'running');assert.deepEqual(Object.keys(state.networks),['eiah-runtime-validation-p1']);
 const address=state.networks['eiah-runtime-validation-p1'].IPAddress;
 assert(/^172\.17\.\d+\.\d+$/.test(address));
 assert(state.mounts.length===1&&state.mounts[0].Type==='volume'&&state.mounts[0].Name===volume);
 assert.equal(state.mounts[0].Source,'/var/lib/docker-eiah-runtime-validation/volumes/'+volume+'/_data');
 endpoints[name]={container_id:state.id,address,port,volume,volume_source:state.mounts[0].Source};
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
   assert.equal(row.database_oid,proof.identity.database_oid);assert.equal(row.postmaster_start,proof.identity.postmaster_start);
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
 let tcpGuard=null;
 if(mode==='loopback'){
  stage='p2-tcp-guard';
  assert.equal(globalThis.__eiahValidationTcpGuard?.active,true);
  const net=await import('node:net');const socket=new net.Socket();let denied=false;
  try{socket.connect({host:'127.0.0.1',port:1});}catch(e){denied=e.code==='VALIDATION_OUTBOUND_TCP_DENIED';}finally{socket.destroy();}
  assert(denied);tcpGuard=globalThis.__eiahValidationTcpGuard;
 }
 const postgres=await pgProbe(),redis=await redisProbe();
 let compiled=null,prisma=null,accessStores=null;
 if(mode==='loopback'){
  stage='p2-fresh-direct-correspondence';
  const before=JSON.parse(fs.readFileSync(path.join(runDir,'direct.json'),'utf8'));
  assert.equal(before.run_id,runId);assert.equal(before.status,'PASS');assert.equal(before.phase,'P2');assert.equal(before.mode,'direct');assert(Date.now()-Date.parse(before.finished_at)<120000);
  assert.deepEqual(before.endpoints,endpoints);assert.equal(before.postgres.database_oid,postgres.database_oid);assert.equal(before.postgres.postmaster_start,postgres.postmaster_start);assert.equal(before.redis.run_id,redis.run_id);assert.deepEqual(before.artifacts,artifacts);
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
 const networkAfter=JSON.parse(docker('network','inspect','--format','{{json .}}','eiah-runtime-validation-p1'));
 assert(networkAfter.Internal&&networkAfter.Id===network.Id);assert.deepEqual(Object.keys(networkAfter.Containers).sort(),[...expectedIds].sort());

 if(tcpGuard){assert(tcpGuard.allowed>=3);assert(tcpGuard.blocked>=1);}
 console.log(JSON.stringify({status:'PASS',phase:'P2',mode,run_id:runId,started_at:startedAt,finished_at:new Date().toISOString(),network_id:network.Id,endpoints,postgres,redis,prisma_driver:prisma,compiled_controls:compiled,migrated_access_stores:accessStores,tcp_guard:tcpGuard,artifacts,operational_workers:{matching_node_processes:workerPids,redis_blocked_clients:redis.blocked_clients,validation_containers:2,historical_runtime_processes:0},redis_endpoint_keys:redisKeys.sort(),internal_network_preserved:true,additional_network_created:false,application_users_created_by_preflight:0}));
}
main().catch(e=>{console.error(JSON.stringify({status:'FAIL',stage,code:typeof e.code==='string'?e.code:'PREFLIGHT_CHECK_FAILED',location:e.stack?.split('\n').find(s=>s.includes('preflight-p2.mjs:'))?.trim()}));process.exitCode=1;});
