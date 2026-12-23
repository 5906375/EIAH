#!/usr/bin/env python3
"""P2 only: apply exactly reviewed migrations to the verified empty validation database."""
import os,sys,json,subprocess,datetime,hashlib,urllib.parse,signal,time,socket
from pathlib import Path
sys.dont_write_bytecode=True
BASE=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(BASE/'ops/runtime-validation'))
from validation_env import validation_environment,sanitize,infrastructure_snapshot
os.umask(0o077)
E=BASE/'ops/evidence/latest/runtime-validation-p2-2026-12-12'
review=json.loads((E/'migration-review-v2.json').read_text())
assert review['status']=='REVIEWED_FOR_EMPTY_VALIDATION_DATABASE' and not review['blocking_findings']
assert json.loads((E/'isolation-interpretation.json').read_text())['ipv4_forwarded_external_traffic_blocked_by_active_rules']
for name in ['access-persistence-unit','api-p2-typecheck','api-p2-build']:
 assert json.loads((E/(name+'-result.json')).read_text())['exit_code']==0
for item in review['migrations']:assert hashlib.sha256((BASE/item['path']).read_bytes()).hexdigest()==item['sha256']
assert hashlib.sha256((BASE/'packages/db/prisma/schema.prisma').read_bytes()).hexdigest()==review['canonical_schema_sha256']
env,secrets=validation_environment()
u=urllib.parse.urlsplit(env['DATABASE_URL'])
env['DATABASE_URL']=urllib.parse.urlunsplit(u._replace(query=urllib.parse.urlencode({'options':'-c default_transaction_read_only=off -c statement_timeout=30000 -c lock_timeout=2000'})))
engine=BASE/'node_modules/.pnpm/@prisma+engines@7.2.0/node_modules/@prisma/engines/schema-engine-debian-openssl-1.1.x'
assert engine.is_file() and os.access(engine,os.X_OK)
env.update(PRISMA_SCHEMA_ENGINE_BINARY=str(engine),PRISMA_ENGINES_MIRROR='http://127.0.0.1:1',CHECKPOINT_DISABLE='1',PRISMA_HIDE_UPDATE_MESSAGE='1',PYTHONDONTWRITEBYTECODE='1')
env.pop('SHADOW_DATABASE_URL',None)
META=r"""const {createRequire}=require('node:module');const requireDb=createRequire(process.cwd()+'/packages/db/package.json');const {Pool}=requireDb('pg');const p=new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:3000});(async()=>{try{const {rows}=await p.query("SELECT current_database() AS database, host(inet_server_addr()) AS server_address, (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier, (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='public') AS public_tables, (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector_installed_version");const tables=(await p.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(v=>v.tablename);let migrations=[];if(tables.includes('_prisma_migrations'))migrations=(await p.query('SELECT migration_name,checksum,finished_at,rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name')).rows;const counts={};for(const name of ['tenants','workspaces','users','api_tokens','legacy_auth_credentials','eiah_workspace_memberships','eiah_workspace_roles','eiah_workspace_invitations','eiah_user_profiles','oraculo_fences'])if(tables.includes(name))counts[name]=(await p.query('SELECT count(*)::int AS n FROM public."'+name+'"')).rows[0].n;console.log(JSON.stringify({...rows[0],tables,migrations,row_counts:counts}));}finally{await p.end()}})().catch(e=>{console.log(JSON.stringify({status:'FAIL',code:typeof e.code==='string'?e.code:'METADATA_QUERY_FAILED'}));process.exitCode=1});"""
def meta():
 r=subprocess.run(['node','-e',META],cwd=BASE,env=env,text=True,capture_output=True,timeout=20)
 output=r.stdout+r.stderr
 if sanitize(output,secrets)!=output:raise RuntimeError('Sensitive metadata refused')
 if r.returncode:raise RuntimeError('Metadata query failed')
 v=json.loads(r.stdout)
 assert v['database']=='eiah_validation' and v['server_address']=='172.17.0.2' and v['system_identifier']=='7718412611520225319'
 return v
def save(name,value):
 text=json.dumps(value,indent=2)+'\n'
 if sanitize(text,secrets)!=text:raise RuntimeError('Sensitive evidence refused')
 with (E/name).open('x') as f:f.write(text)
stage='pre-migration'
try:
 snapshot=infrastructure_snapshot();before=meta()
 assert before['public_tables']==0 and not before['tables'] and not before['migrations']
 save('migration-immediate-preflight.json',{'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'infrastructure':snapshot,'database':before,'migration_count':len(review['migrations']),'engine_sha256':hashlib.sha256(engine.read_bytes()).hexdigest(),'config':'packages/db/prisma.runtime-validation-p2.config.ts','shadow_database_used':False})
 # Stop only the specifically identified P1 API supervisor; leave the existing fixed proxy/infra running.
 stage='stop-p1-api'
 old=json.loads((BASE/'ops/evidence/latest/runtime-validation-p1-2026-12-12/proxy-runs/20261212T151142Z-1e6957120b82/api-process.json').read_text())
 supervisor=old['supervisor_pid'];api=old['api_pid']
 assert str(BASE/'ops/runtime-validation/start-api-controlled.py').encode() in Path('/proc/'+str(supervisor)+'/cmdline').read_bytes().split(b'\0')
 assert str(BASE/'apps/api/dist/index.js').encode() in Path('/proc/'+str(api)+'/cmdline').read_bytes().split(b'\0')
 os.kill(supervisor,signal.SIGTERM)
 for _ in range(100):
  with socket.socket() as s:open_port=s.connect_ex(('127.0.0.1',8080))==0
  if not open_port:break
  time.sleep(.1)
 else:raise RuntimeError('Original validation API did not release its HTTP port')
 save('p1-api-controlled-stop.json',{'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'supervisor_pid':supervisor,'api_pid':api,'signal':'SIGTERM','port_8080_released':True,'proxy_stopped':False,'docker_resources_changed':False,'P1_live_log_may_append_shutdown':True})
 stage='reconfirm-before-ddl'
 again=infrastructure_snapshot();assert again['endpoints']==snapshot['endpoints'];assert meta()['public_tables']==0
 stage='canonical-migrate-deploy'
 command=['pnpm','--dir','packages/db','exec','prisma','migrate','deploy','--config','prisma.runtime-validation-p2.config.ts']
 r=subprocess.run(command,cwd=BASE,env=env,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=180)
 text=sanitize(r.stdout,secrets)
 with (E/'migrate-deploy.log').open('x') as f:f.write(text)
 save('migrate-deploy-result.json',{'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'command':command,'exit_code':r.returncode,'migrations_reviewed':len(review['migrations']),'historical_migrations_edited':False,'reset_db_push_force_resolve_used':False,'separate_seed_run':False})
 if r.returncode:raise RuntimeError('Canonical migrate deploy failed; no alternative or automatic repair executed')
 stage='post-migration-verification'
 after=meta()
 assert len(after['migrations'])==len(review['migrations'])
 expected={i['migration']:i['sha256'] for i in review['migrations']}
 for m in after['migrations']:
  assert m['migration_name'] in expected and m['checksum']==expected[m['migration_name']] and m['finished_at'] and not m['rolled_back_at']
 assert after['vector_installed_version']=='1.0.0'
 assert all(v==0 for k,v in after['row_counts'].items() if k!='oraculo_fences')
 assert after['row_counts'].get('oraculo_fences')==1
 save('migration-applied-verification.json',{'information_class':'INTERNAL','observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'database':after,'all_reviewed_migrations_applied_with_matching_checksums':True,'application_users_created':0,'application_credentials_created':0,'seeds_executed':False,'canonical_structural_rows':{'oraculo_global_fence':1},'api_restarted':False})
 print(json.dumps({'status':'MIGRATED','migrations':len(after['migrations']),'tables':after['public_tables'],'vector':after['vector_installed_version'],'users':after['row_counts']['users'],'api_running':False}),flush=True)
except Exception as e:
 save('migration-stage-failure.json',{'information_class':'INTERNAL','observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'stage':stage,'type':type(e).__name__,'diagnosis':sanitize(str(e),secrets),'automatic_alternative_or_reset_executed':False})
 print(json.dumps({'status':'FAIL','stage':stage}),flush=True)
 raise SystemExit(1)
