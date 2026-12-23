import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import net from 'node:net';
import cp from 'node:child_process';
const actualRoot='/home/jusall/projects/EIAH_RUNTIME_VALIDATION';
const here=path.dirname(fileURLToPath(import.meta.url));
const target=process.env.R2_PREFLIGHT_SOURCE||path.join(here,'preflight.mjs');
const original=fs.readFileSync(target,'utf8');
const requireActual=createRequire(path.join(actualRoot,'package.json'));
const ts=requireActual('typescript');
const compiled=fs.readFileSync(path.join(actualRoot,'apps/api/dist-p2/index.js'),'utf8');
const {resolveWorkerTopology}=await import(pathToFileURL(path.join(actualRoot,'packages/core/dist/queue/workerTopology.js')));
let unexpected=0;
net.Socket.prototype.connect=function(){unexpected++;throw Error('OFFLINE_NETWORK_FORBIDDEN');};
for(const k of ['spawn','spawnSync','exec','execSync','execFile','execFileSync'])cp[k]=()=>{unexpected++;throw Error('OFFLINE_COMMAND_FORBIDDEN');};
const hash=b=>createHash('sha256').update(b).digest('hex');
const names=['eiah-validation-postgres','eiah-validation-redis'];
const ids=['92c07bc7c902052bdc242305f6040494e1f47084a8ae74adb8faaef6da8de156','ff793b8a6d3130216876ae839d2b34c3f3bdfebb86fb04f090d2a8c06279bae7'];
const netId='6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134';
const access=['legacy_auth_credentials','eiah_user_profiles','eiah_workspace_roles','eiah_workspace_memberships','eiah_workspace_invitations','eiah_workspace_role_assignments'];
const tables=['users','runs','run_events','run_publish_outbox',...access,...Array.from({length:87},(_,i)=>'table_'+i)].sort();
assert.equal(tables.length,97);
const migrations=Array.from({length:39},(_,i)=>({migration_name:'migration_'+i,checksum:hash('sql:migration_'+i),finished:true,rolled_back:false}));
const database={system_identifier:'synthetic-system',vector_installed_version:'0.8.0',tables,migrations};
const role={identity:{database_oid:'100'},insert_update_tables:['users'],insert_only_tables:[],select_tables:tables};
const models=['FinancialAuthorityDesignation','HumanConfirmation','RadarAnalysisAttempt','RadarAnalysisRequest','RadarEntityAccessGrant','RadarKnownEntity','RadarMaterial','RadarProviderCallSlot','RadarRecommendation','RadarRecommendationEvaluation','SignalForwardRequest','WhatsappMetaIngressReceipt',...Array.from({length:78},(_,i)=>'Model'+i)];
const parserCache=new Map();
const typescript={...ts,createSourceFile:(name,source,...args)=>{const key=name+'\0'+source;if(!parserCache.has(key))parserCache.set(key,ts.createSourceFile(name,source,...args));return parserCache.get(key);}};
function snapshot(){return {mode:'PROTECTED_V2',snapshot:{snapshot_version:2,authority:'ROOT_FULL_PROOF',internal:true,network_id:netId,endpoints:Object.fromEntries(names.map((name,i)=>[name,{container_id:ids[i],address:'172.17.0.'+(i+2),port:i?6379:5432,volume:i?'eiah_runtime_validation_p1_redis_data':'eiah_runtime_validation_p1_postgres_data',volume_source:'/var/lib/docker-eiah-runtime-validation/volumes/'+(i?'eiah_runtime_validation_p1_redis_data':'eiah_runtime_validation_p1_postgres_data')+'/_data'}])),dockerd_pids:[200],validation_shim_pids:[300,301],historical_container_runtime_processes:0,daemon_run_id:'20261219T120000Z-abcdef123456',proof_cycle_id:'b'.repeat(32),installation_bundle_sha256:'a'.repeat(64),release:'/usr/local/lib/eiah-runtime-validation/releases/'+'a'.repeat(64),publication_sha256:'c'.repeat(64),boot_id:'synthetic-boot',proof_started_boottime:100.0,proof_completed_boottime:105.0,observed_boottime:105.5,observed_at:new Date().toISOString(),proof_limit_seconds:35,isolation:{status:'PASS',failures:[],pending:[]}}};}
function sign(p){if(p.mode!=='PROTECTED_V2'||!p.snapshot)return p;const s=p.snapshot;delete s.snapshot_payload;delete s.snapshot_sha256;s.snapshot_payload=JSON.stringify(s);s.snapshot_sha256=hash(s.snapshot_payload);return p;}
async function execute(mode='direct',options={},before){
 const env={EIAH_VALIDATION_RUN_ID:'20261219T120000Z-123456abcdef',DATABASE_URL:'postgresql://eiah_validation_app:synthetic@127.0.0.1:15433/eiah_validation',REDIS_URL:'redis://:synthetic@127.0.0.1:16379/0',EIAH_ACCESS_PERSISTENCE_MODE:'migrated',NODE_ENV:'test',RUN_ARCHIVE_WORKER:'false',UPLOAD_CLEANUP_ENABLED:'false',TENANT_BILLING_V2_RECONCILE_ENABLED:'false',IMOB_POST_RUN_MUTATION_WORKER_ENABLED:'false',RUN_EVENTS_OUTBOX_PROCESSOR_ENABLED:'false'};
 for(let i=0;i<10;i++)env['FIXTURE_'+i+'_REDIS_URL']=env.REDIS_URL;
 env.EIAH_VALIDATION_RUN_DIR='/fixture/ops/evidence/latest/runtime-validation-p26-2026-12-14/runs/'+env.EIAH_VALIDATION_RUN_ID;
 if(options.consumer)env.RUN_EVENTS_OUTBOX_PROCESSOR_ENABLED='true';
 let calls=0,dockerCalls=0,queries=0,dbConnections=0;const output=[];const errors=[];
 const endpoints=snapshot().snapshot.endpoints;
 class Pool{
  async connect(){dbConnections++;return {query:async (sql,args)=>{
   queries++;
   if(sql==='BEGIN READ ONLY'||sql==='ROLLBACK')return {rows:[]};
   if(sql.includes('system_identifier::text'))return {rows:[{system_identifier:database.system_identifier}]};
   if(sql.startsWith('SELECT (SELECT oid::text'))return {rows:[{database_oid:'100',postmaster_start:'synthetic-start',read_only:'on',vector_version:'0.8.0'}]};
   if(sql.startsWith('SELECT tablename FROM pg_tables'))return {rows:tables.map(tablename=>({tablename}))};
   if(sql.startsWith('SELECT migration_name,checksum'))return {rows:migrations};
   if(sql.startsWith('SELECT count(*)::text'))return {rows:[{n:'0'}]};
   if(sql.startsWith('SELECT current_database()'))return {rows:[{database:'eiah_validation',role:'eiah_validation_app',server_address:endpoints[names[0]].address,server_port:5432,database_oid:'100',postmaster_start:'synthetic-start',default_read_only:'off',transaction_read_only:'off',public_tables:97,users:0}]};
   if(sql.includes('has_schema_privilege'))return {rows:[{schema_create:false,database_create:false,database_temp:false,member_of_owner:false}]};
   if(sql.startsWith('SELECT rolsuper'))return {rows:[{rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false}]};
   if(sql.startsWith('SELECT has_table_privilege'))return {rows:[{r:true,i:args[0]==='users',u:args[0]==='users'}]};
   if(sql.startsWith('SELECT tablename,has_table_privilege'))return {rows:tables.map(tablename=>({tablename,r:true,i:tablename==='users',u:tablename==='users',d:false,t:false,ref:false,trg:false}))};
   if(sql.includes('p.proname'))return {rows:[{proname:'oraculo_fixture',allowed:false}]};
   if(sql.startsWith('SELECT rolcanlogin'))return {rows:[{rolcanlogin:true,rolconnlimit:16}]};
   throw Error('UNEXPECTED_SYNTHETIC_SQL');
  },release(){}};}
  async end(){}
 }
 class Redis{constructor(o){this.o=o;}on(){}async connect(){}async ping(){if(!this.o.password)throw Error('NOAUTH synthetic');return 'PONG';}async info(part){return part==='server'?'run_id:synthetic-redis\r\n':'blocked_clients:0\r\n';}disconnect(){}}
 const fakeFs={readFileSync(file,encoding){
  file=String(file);let data;
  if(file==='/proc/sys/kernel/random/boot_id')data='synthetic-boot\n';
  else if(file==='/proc/uptime')data=(options.suspend?'140.0':'105.5')+' 0\n';
  else if(file==='/proc/200/comm')data='dockerd\n';
  else if(file==='/proc/200/cmdline')data='/usr/bin/dockerd\0';
  else if(/^\/proc\/30[01]\/comm$/.test(file))data='containerd-shim-runc-v2\n';
  else if(/^\/proc\/30[01]\/cmdline$/.test(file))data='containerd-shim\0eiah-runtime-validation\0'+ids[file.includes('/300/')?0:1]+'\0';
  else if(file==='/proc/400/comm')data='node\n';
  else if(file==='/proc/400/cmdline')data='/home/jusall/projects/EIAH_RUNTIME_VALIDATION/apps/workers/dist/runWorker.js\0';
  else if(file.endsWith('/migration-applied-verification.json'))data=JSON.stringify({database});
  else if(file.endsWith('/database-application-role.json'))data=JSON.stringify({result:role});
  else if(file.endsWith('/local/api-env.json'))data=JSON.stringify({DATABASE_URL:'postgresql://eiah_validation:synthetic@127.0.0.1:15433/eiah_validation'});
  else if(file.endsWith('/direct.json')){assert(before,'DIRECT_FIXTURE_REQUIRED');data=JSON.stringify(before);}
  else if(file.endsWith('/migration.sql'))data='sql:'+file.split('/').at(-2);
  else if(file.endsWith('/apps/api/dist-p2/index.js'))data=compiled;
  else if(file.startsWith('/fixture/')&&!file.includes('/local/')&&!file.includes('/.env'))data='synthetic-artifact:'+file;
  else throw Error('UNEXPECTED_FILESYSTEM_READ');
  return encoding?data:Buffer.from(data);
 },readdirSync(file){assert.equal(file,'/proc');return ['200','300','301',...(options.worker?['400']:[])];}};
 const createRequireFake=file=>name=>{
  if(name==='pg')return {Pool};if(name==='ioredis')return Redis;if(name==='typescript')return typescript;
  if(name==='./dist/generated/client/index.js')return {Prisma:{dmmf:{datamodel:{models:models.map(name=>({name}))}},prismaVersion:{client:'synthetic'}}};
  if(name==='pg/package.json')return {version:'synthetic'};throw Error('UNEXPECTED_MODULE_REQUIRE');
 };
 const exec=(exe,args)=>{
  if(exe==='docker'){
   dockerCalls++;if(!options.legacy)throw Error('APPLICATION_DOCKER_API_FORBIDDEN');
   const op=args.slice(2);
   if(op[0]==='info')return '/var/lib/docker-eiah-runtime-validation';
   if(op[0]==='network')return JSON.stringify({Id:netId,Internal:true,Containers:Object.fromEntries(ids.map(id=>[id,{}]))});
   if(op[0]==='ps')return names.join('\n');
   if(op[0]==='inspect'){const i=names.indexOf(op.at(-1));return JSON.stringify({id:ids[i],status:'running',networks:{'eiah-runtime-validation-p1':{IPAddress:'172.17.0.'+(i+2)}},mounts:[{Type:'volume',Name:endpoints[names[i]].volume,Source:endpoints[names[i]].volume_source}]});}
   throw Error('UNEXPECTED_DOCKER_FIXTURE_QUERY');
  }
  assert.equal(exe,'/usr/bin/python3');assert.equal(args.at(-1),'infrastructure-snapshot');calls++;
  if(options.readerError)throw Error('PROTECTED_PUBLICATION_MISSING');
  let p=options.legacy?{mode:options.legacy}:snapshot();
  if(options.mutate)options.mutate(p,calls);sign(p);
  if(options.tamper&&p.snapshot)p.snapshot.snapshot_sha256='0'.repeat(64);
  return JSON.stringify(p);
 };
 const fakeProcess={argv:['node','preflight.mjs',mode],env,exitCode:0};
 const fakeNet={Socket:class{connect(){throw Object.assign(Error('denied'),{code:'VALIDATION_OUTBOUND_TCP_DENIED'});}destroy(){}}};
 const __import=async url=>{
  url=String(url);if(url==='node:net')return fakeNet;
  if(url.endsWith('/workerTopology.js'))return {resolveWorkerTopology};
  if(url.endsWith('/packages/db/dist/client.js'))return {prismaGlobal:{$queryRawUnsafe:async()=>[{database:'eiah_validation',role:'eiah_validation_app',server_address:endpoints[names[0]].address,database_oid:'100',default_read_only:'off',transaction_read_only:'off'}],$queryRaw:async()=>access.map(name=>({name,present:true}))},closePrismaResources:async()=>{}};
  throw Error('UNEXPECTED_DYNAMIC_IMPORT');
 };
 const code=original.replace(/^import .*;\n/gm,'').replaceAll('import.meta.url',JSON.stringify('file:///fixture/ops/runtime-validation/p26/preflight.mjs')).replaceAll('import(', '__import(').replace('main().catch(', 'return main().catch(');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const args=['fs','createHash','path','assert','vm','createRequire','fileURLToPath','pathToFileURL','execFileSync','process','console','__import'];
 try{await new AsyncFunction(...args,code)(fakeFs,createHash,path,assert,vm,createRequireFake,fileURLToPath,pathToFileURL,exec,fakeProcess,{log:v=>output.push(JSON.parse(v)),error:v=>errors.push(JSON.parse(v))},__import);}catch(e){errors.push({status:'FAIL',code:e.message});fakeProcess.exitCode=1;}
 return {output,errors,exitCode:fakeProcess.exitCode,calls,dockerCalls,queries,dbConnections};
}
async function full(mode,options={}){
 const before=mode==='loopback'?(await execute('direct')).output[0]:undefined;
 if(mode==='loopback')globalThis.__eiahValidationTcpGuard={active:true,allowed:3,blocked:1};
 try{return await execute(mode,options,before);}finally{delete globalThis.__eiahValidationTcpGuard;}
}
for(const mode of ['direct','loopback'])test('complete V2 '+mode+' through final correspondence',async()=>{const r=await full(mode);assert.equal(r.exitCode,0,JSON.stringify(r.errors));assert.equal(r.output[0].network_id,netId);assert.equal(r.calls,2);assert.equal(r.dockerCalls,0);assert(r.queries>=97);if(mode==='loopback'){assert(r.output[0].prisma_driver.required_12_present);assert(r.output[0].migrated_access_stores.all_six_existing);}});
for(const [label,options] of [
 ['reader failure',{readerError:true}],['missing snapshot',{mutate:p=>delete p.snapshot}],['unknown mode',{mutate:p=>p.mode='UNKNOWN'}],['tampered snapshot',{tamper:true}],['expired snapshot',{mutate:p=>p.snapshot.proof_started_boottime=50}],['expired after simulated suspend',{suspend:true}],['wrong boot',{mutate:p=>p.snapshot.boot_id='other'}],['release mismatch',{mutate:p=>p.snapshot.release='/other'}],['incomplete isolation',{mutate:p=>p.snapshot.isolation.pending=['query']}],['network divergence',{mutate:p=>p.snapshot.network_id='other'}],['container divergence',{mutate:p=>p.snapshot.endpoints[names[0]].container_id='other'}],['volume divergence',{mutate:p=>p.snapshot.endpoints[names[0]].volume='historical'}],['extra container',{mutate:p=>p.snapshot.endpoints.extra={}}],['operational worker',{worker:true}],['compiled consumer enabled',{consumer:true}],['final generation drift',{mutate:(p,n)=>{if(n===2)p.snapshot.daemon_run_id='20261219T120001Z-abcdef123456';}}],['final endpoint drift',{mutate:(p,n)=>{if(n===2)p.snapshot.endpoints[names[0]].address='172.17.0.20';}}],['final installation drift',{mutate:(p,n)=>{if(n===2){p.snapshot.installation_bundle_sha256='d'.repeat(64);p.snapshot.release='/usr/local/lib/eiah-runtime-validation/releases/'+'d'.repeat(64);}}}],['final runtime drift',{mutate:(p,n)=>{if(n===2)p.snapshot.validation_shim_pids=[302,303];}}]
])test('V2 rejects '+label+' without Docker access',async()=>{const r=await full('loopback',options);assert.equal(r.exitCode,1,JSON.stringify(r));assert.equal(r.dockerCalls,0);assert.equal(r.output.length,0);assert(r.errors.length);});
for(const legacy of ['UNINSTALLED','LEGACY_V1'])test('explicit '+legacy+' retains complete legacy network checks',async()=>{const r=await full('direct',{legacy});assert.equal(r.exitCode,0,JSON.stringify(r.errors));assert.equal(r.output[0].network_id,netId);assert.equal(r.dockerCalls,6);});
test('deny fences observed zero unexpected network or process calls',()=>assert.equal(unexpected,0));
