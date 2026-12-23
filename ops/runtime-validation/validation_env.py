"""INTERNAL: fixed validation environment; never inherit application connection settings."""
import os,json,urllib.parse,re
from pathlib import Path
BASE=Path(__file__).resolve().parents[2]
LOCAL=BASE/'ops/runtime-validation/local'
REDIS_KEYS=['REDIS_URL','RUN_EVENTS_REDIS_URL','RUN_QUEUE_REDIS_URL','RUN_ATIVO_UNIVERSAL_REDIS_URL','ACTION_QUEUE_REDIS_URL','BULLMQ_REDIS_URL','QUEUE_REDIS_URL','MAINTENANCE_QUEUE_REDIS_URL','MEMORY_REDIS_URL','DRAFT_STORE_REDIS_URL','KILL_SWITCH_REDIS_URL']
def validation_environment():
 values=json.loads((LOCAL/'api-env.json').read_text())
 db=urllib.parse.urlsplit(values['DATABASE_URL']);rd=urllib.parse.urlsplit(values['REDIS_URL'])
 if db.scheme not in ['postgresql','postgres'] or db.hostname!='127.0.0.1' or db.port!=15433 or db.path!='/eiah_validation' or db.username!='eiah_validation' or not db.password or db.query or db.fragment:raise RuntimeError('Invalid isolated PostgreSQL endpoint')
 if rd.scheme!='redis' or rd.hostname!='127.0.0.1' or rd.port!=16379 or rd.path!='/0' or not rd.password or rd.query or rd.fragment:raise RuntimeError('Invalid isolated Redis endpoint')
 url=values['DATABASE_URL']+'?'+urllib.parse.urlencode({'options':'-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=2000'})
 env={'PATH':os.environ['PATH'],'LANG':'C.UTF-8','NODE_ENV':'development','DOTENV_CONFIG_PATH':'/dev/null',
 'EIAH_ENVIRONMENT_ID':'eiah-runtime-validation','SERVICE_ROLE':'api','PORT':'8080','API_BIND_HOST':'127.0.0.1',
 'RUN_QUEUE_CONSUMER_MODE':'disabled','RUN_ATIVO_CONSUMER_MODE':'disabled',
 'IMOB_POST_RUN_MUTATION_WORKER_ENABLED':'false','RUN_EVENTS_OUTBOX_PROCESSOR_ENABLED':'false',
 'RUN_ARCHIVE_WORKER':'false','UPLOAD_CLEANUP_ENABLED':'false','TENANT_BILLING_V2_RECONCILE_ENABLED':'false',
 'MCP_ENFORCE_CONTRACTS':'true','MCP_PROXY_ALL_ACTIONS':'true','RUN_EVENTS_USE_OUTBOX':'true',
 'EIAH_ALLOW_UNVERIFIED_WALLET':'false','EIAH_ALLOW_PASSWORD_BOOTSTRAP':'false','EIAH_ALLOW_EMAIL_PASSWORD_RESET':'false','EIAH_ALLOW_GUARDRAIL_WARN_ONLY':'false',
 'DATABASE_URL':url,'INTENT_SIGNATURE_SECRET':values['INTENT_SIGNATURE_SECRET'],
 'STORAGE_PROVIDER':'local','UPLOADS_DIR':str(LOCAL/'uploads'),'CORS_ORIGIN':'http://localhost:5173,http://127.0.0.1:5173',
 'FRONTEND_URL':'http://localhost:5173','COREPACK_ENABLE_NETWORK':'0','COREPACK_ENABLE_AUTO_PIN':'0'}
 for key in REDIS_KEYS:env[key]=values['REDIS_URL']
 secrets=[urllib.parse.unquote(db.password),urllib.parse.unquote(rd.password),values['INTENT_SIGNATURE_SECRET']]
 return env,secrets
def sanitize(text,secrets):
 for value in sorted(secrets,key=len,reverse=True):
  if value:text=text.replace(value,'[REDACTED]')
 return re.sub(r'(?:postgres(?:ql)?|rediss?)://[^\s"\)]+','[REDACTED_CONNECTION_URL]',text)

D=['docker','--host','unix:///run/docker-eiah-runtime-validation.sock']
EXPECTED={
'eiah-validation-postgres':('92c07bc7c902052bdc242305f6040494e1f47084a8ae74adb8faaef6da8de156','eiah_runtime_validation_p1_postgres_data',5432),
'eiah-validation-redis':('ff793b8a6d3130216876ae839d2b34c3f3bdfebb86fb04f090d2a8c06279bae7','eiah_runtime_validation_p1_redis_data',6379)}
NETWORK_ID='6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134'
def infrastructure_snapshot():
 import subprocess,datetime
 def docker(*args):return subprocess.check_output(D+list(args),text=True,stderr=subprocess.PIPE,timeout=8).strip()
 if docker('info','--format','{{.DockerRootDir}}')!='/var/lib/docker-eiah-runtime-validation':raise RuntimeError('Wrong Docker root')
 if sorted(docker('ps','--all','--format','{{.Names}}').splitlines())!=sorted(EXPECTED):raise RuntimeError('Unexpected containers')
 net=json.loads(docker('network','inspect','--format','{{json .}}','eiah-runtime-validation-p1'))
 if net['Id']!=NETWORK_ID or not net['Internal'] or set(net['Containers'])!=set(x[0] for x in EXPECTED.values()):raise RuntimeError('Internal network changed')
 endpoints={}
 for name,(ident,volume,port) in EXPECTED.items():
  c=json.loads(docker('inspect','--format','{{json .}}',name))
  if c['Id']!=ident or not c['State']['Running'] or set(c['NetworkSettings']['Networks'])!={'eiah-runtime-validation-p1'}:raise RuntimeError('Container identity/network changed')
  mount=c['Mounts']
  if len(mount)!=1 or mount[0]['Type']!='volume' or mount[0]['Name']!=volume or mount[0]['Source']!='/var/lib/docker-eiah-runtime-validation/volumes/'+volume+'/_data':raise RuntimeError('Unexpected volume')
  ip=c['NetworkSettings']['Networks']['eiah-runtime-validation-p1']['IPAddress']
  if not re.fullmatch(r'172\.17\.\d+\.\d+',ip):raise RuntimeError('Unexpected address')
  if c['HostConfig']['RestartPolicy']['Name'] not in ['no','']:raise RuntimeError('Unexpected restart policy')
  for key,values in (c['NetworkSettings'].get('Ports') or {}).items():
   for value in values or []:
    if value.get('HostIp')!='127.0.0.1':raise RuntimeError('Non-loopback publication')
  endpoints[name]={'container_id':ident,'address':ip,'port':port,'volume':volume,'volume_source':mount[0]['Source']}
 daemon=[];shims=[]
 for entry in Path('/proc').iterdir():
  if not entry.name.isdigit():continue
  try:
   comm=(entry/'comm').read_text().strip();args=(entry/'cmdline').read_bytes().split(b'\0')
   if comm=='dockerd':daemon.append(int(entry.name))
   if comm.startswith('containerd-shim'):
    text=b' '.join(args).decode(errors='replace')
    if not all(v in text for v in ['eiah-runtime-validation']) or not any(x[0] in text for x in EXPECTED.values()):raise RuntimeError('Unexpected container shim')
    shims.append(int(entry.name))
  except (FileNotFoundError,ProcessLookupError,PermissionError):continue
 if len(daemon)!=1 or len(shims)!=2:raise RuntimeError('Unexpected Docker runtime processes')
 return {'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'network_id':net['Id'],'internal':True,'endpoints':endpoints,'dockerd_pids':daemon,'validation_shim_pids':shims,'historical_container_runtime_processes':0}
