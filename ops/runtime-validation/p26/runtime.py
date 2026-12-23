#!/usr/bin/env python3
"""Explicit P2.6 lifecycle. No schema/data initializer, package install or global service."""
import fcntl,threading,urllib.request,urllib.error
from common import *
os.umask(0o077)
STATE=LOCAL/'runtime.json'
def clean_environment():
 from application import p2_environment
 env,secrets=p2_environment()
 require(run(['node','--version']).startswith('v22.'),'NODE_22_REQUIRED')
 require(env['DATABASE_URL'].startswith('postgresql://'),'APPLICATION_ENVIRONMENT_INVALID')
 return env,secrets
def artifacts():
 manifest=read(BASE/'ops/evidence/latest/runtime-validation-p2-2026-12-12/CHECKSUMS_P2.json')
 checked=0
 for item in manifest['entries']:
  if item['path']=='docs/EVIDENCE_INDEX.md':continue # runtime index may gain P2.6 evidence; historical P2 file stays immutable.
  require(hashlib.sha256((BASE/item['path']).read_bytes()).hexdigest()==item['sha256'],'P2_ARTIFACT_DIVERGENCE')
  checked+=1
 for p in [BASE/'ops/runtime-validation/local/api-env.json',BASE/'ops/runtime-validation/p2/local/database-app.json']:
  require(p.is_file() and not p.is_symlink() and (p.stat().st_mode&0o777)==0o600 and p.stat().st_uid==1000,'PRIVATE_CONFIG_PERMISSIONS')
 return checked
def http(path,port=8080,method='GET',data=None):
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 req=urllib.request.Request('http://127.0.0.1:'+str(port)+path,method=method,data=data,headers={'Content-Type':'application/json'} if data is not None else {})
 try:
  with opener.open(req,timeout=5) as r:return r.status,r.read(500000)
 except urllib.error.HTTPError as e:return e.code,e.read(200000)
def http_checks():
 checks={}
 for label,path,port in [('api','/api/health',8080),('frontend_api','/api/health',5173)]:
  code,body=http(path,port);require(code==200 and json.loads(body).get('status')=='healthy','HTTP_HEALTH_FAILED_'+label.upper());checks[label]=200
 code,body=http('/access',5173);require(code==200 and b'/src/main.tsx' in body,'ACCESS_UNAVAILABLE');checks['access']=code
 code,_=http('/api/session/context');require(code==401,'AUTHENTICATION_GATE_FAILED');checks['unauthenticated_context']=code
 code,_=http('/api/profile/me',method='PUT',data=b'{}');require(code==401,'PROFILE_AUTHENTICATION_GATE_FAILED');checks['unauthenticated_profile_update']=code
 code,body=http('/api/runs',method='POST',data=b'{}');require(code==403 and json.loads(body).get('error',{}).get('code')=='P2_OPERATION_DISABLED','OPERATIONAL_HTTP_GATE_FAILED');checks['operational_mutation_blocked']=code
 return checks
def probe(mode,run_id,out,env,secrets,name=None):
 from application import sanitize
 p=capture(['node']+(['--import',str(BASE/'ops/runtime-validation/p2/p2-preload.mjs')] if mode=='loopback' else [])+[str(P/'preflight.mjs'),mode],cwd=BASE,env=env,timeout=55)
 output=sanitize(p.stdout+p.stderr,secrets)
 with (out/((name or mode)+'.log')).open('x') as log:log.write(output)
 if p.returncode!=0:
  failures=[]
  for line in p.stdout.splitlines()+p.stderr.splitlines():
   try:failure=json.loads(line)
   except (ValueError,TypeError):continue
   if isinstance(failure,dict) and failure.get('status')=='FAIL':
    failures.append({k:v for k,v in failure.items() if k in ['stage','code','location'] and isinstance(v,str) and re.fullmatch('[A-Za-z0-9_:.-]{1,160}',v)})
  raise CommandFailure('P26_PREFLIGHT_FAILED_'+mode.upper(),{'preflight_failures':failures,'mode':mode,'returncode':p.returncode})
 value=next((json.loads(line) for line in p.stdout.splitlines() if line.startswith('{') and json.loads(line).get('status')=='PASS'),None)
 require(value and value['phase']=='P2.6' and value['run_id']==run_id,'FRESH_P26_PROOF_MISSING')
 save(out/((name or mode)+'.json'),value)
 return value
def inspect_own_listeners(children):
 mapping={15433:'proxy',16379:'proxy',8080:'api',5173:'frontend'}
 lines=port_lines(mapping)
 require(len(lines)==4,'LISTENER_COUNT_CHANGED')
 for port,key in mapping.items():
  match=[v for v in lines if re.search(r':'+str(port)+r'\s',v.split()[3]+' ')]
  require(len(match)==1 and match[0].split()[3]=='127.0.0.1:'+str(port) and 'pid='+str(children[key]['pid'])+',' in match[0],'LISTENER_OWNERSHIP_CHANGED')
 return {str(p):{'address':'127.0.0.1','pid':children[k]['pid']} for p,k in mapping.items()}
def supervise():
 from managed import installation,assert_application_context
 profile=installation()
 if profile and profile['version']==2:assert_application_context()
 from application import infrastructure_snapshot,safe_api_log
 lock=open(LOCAL/'supervisor.lock','a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 ident,out=new_run('runs')
 stage='environment-preflight'
 try:
  env,secrets=clean_environment();env.update(EIAH_VALIDATION_RUN_ID=ident,EIAH_VALIDATION_RUN_DIR=str(out))
  stage='infrastructure-and-artifacts';root=daemon_state();artifacts();check_services()
  require(not port_lines([15433,16379,8080,5173]),'VALIDATION_PORT_OCCUPIED')
 except Exception as err:
  err.runtime_stage=stage
  try:save(out/'failure.json',{'information_class':'INTERNAL','stage':stage,'code':error_code(err),'observed_at':now()})
  except Exception as evidence:err.evidence_failure=error_code(evidence)
  raise
 stopping=threading.Event();failure=threading.Event();children={};handles={};threads=[];stage='direct-preflight';original_error=None;evidence_errors=[]
 state={'information_class':'INTERNAL','status':'STARTING','run_id':ident,'observed_at':now(),'supervisor':process(os.getpid()),'daemon_run_id':root['run_id'],'children':children,'evidence':str(out)}
 def update(status):state.update(status=status,observed_at=now(),children=children);save(STATE,state,atomic=True)
 def stop(sig=None,frame=None):stopping.set()
 signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
 update('STARTING')
 def launch(name,args,cwd=BASE,child_env=None):
  require(not stopping.is_set(),'START_INTERRUPTED')
  p=subprocess.Popen(args,cwd=cwd,env=child_env or env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
  handles[name]=p;children[name]=process(p.pid);update('STARTING')
  def drain():
   try:
    with (out/(name+'-safe.log')).open('x') as log:
     for line in p.stdout:
      if 'VALIDATION_OUTBOUND_TCP_DENIED' in line or 'VALIDATION_FRONTEND_TCP_DENIED' in line:failure.set();stopping.set()
      log.write(safe_api_log(line,secrets) if name=='api' else json.dumps({'msg':'process_output_suppressed','bytes':len(line.encode())})+'\n');log.flush()
   except Exception:failure.set();stopping.set()
  t=threading.Thread(target=drain,daemon=True);t.start();threads.append(t)
 try:
  direct=probe('direct',ident,out,env,secrets)
  stage='proxy-bootstrap'
  launch('proxy',['/usr/bin/python3','-B',str(P/'proxy.py'),str(out)])
  deadline=time.monotonic()+12
  while not (out/'proxy-ready.json').exists():
   require(handles['proxy'].poll() is None,'PROXY_BOOTSTRAP_FAILED')
   require(time.monotonic()<deadline,'PROXY_BOOTSTRAP_TIMEOUT');time.sleep(.15)
  stage='loopback-before-api'
  loopback=probe('loopback',ident,out,env,secrets)
  require(daemon_state()['run_id']==root['run_id'],'DAEMON_REPLACED')
  current=infrastructure_snapshot();require(current['endpoints']==loopback['endpoints'],'IMMEDIATE_IDENTITY_CHANGED')
  for path,digest in loopback['artifacts'].items():require(hashlib.sha256((BASE/path).read_bytes()).hexdigest()==digest,'ARTIFACT_CHANGED')
  save(out/'technical-approval.json',{'information_class':'INTERNAL','status':'PASS','observed_at':now(),'run_id':ident,'fresh_direct_and_loopback':True,'postgres_system_identifier':direct['continuity']['system_identifier'],'api_not_started':True,'daemon_run_id':root['run_id'],'compiled_controls':loopback['compiled_controls'],'prisma_driver':loopback['prisma_driver'],'kernel_isolation':daemon_state()['isolation']})
  stage='api-and-frontend'
  launch('api',['node','--import',str(BASE/'ops/runtime-validation/p2/p2-preload.mjs'),str(BASE/'apps/api/dist-p2/index.js')])
  webenv={k:env[k] for k in ['PATH','LANG','COREPACK_ENABLE_NETWORK','COREPACK_ENABLE_AUTO_PIN']}
  webenv.update(VITE_API_URL='/api',VITE_API_PROXY_TARGET='http://127.0.0.1:8080',VITE_API_TOKEN='',VITE_TENANT_ID='',VITE_WORKSPACE_ID='',NODE_ENV='development')
  launch('frontend',['node','--import',str(P/'frontend-preload.mjs'),str(BASE/'apps/web/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port','5173','--strictPort'],BASE/'apps/web',webenv)
  deadline=time.monotonic()+45
  while time.monotonic()<deadline:
   require(not failure.is_set() and all(p.poll() is None for p in handles.values()),'SERVICE_BOOTSTRAP_EXITED')
   try:
    if http('/api/health')[0]==200 and http('/access',5173)[0]==200:break
   except Exception:pass
   time.sleep(.4)
  else:raise RuntimeError('HTTP_BOOTSTRAP_TIMEOUT')
  stage='postbootstrap'
  after=probe('loopback',ident,out,env,secrets,'loopback-after-api')
  checks=http_checks();listeners=inspect_own_listeners(children)
  save(out/'http-ready.json',{'information_class':'INTERNAL','status':'PASS','phase':'P2.6','run_id':ident,'observed_at':now(),'http':checks,'listeners':listeners,'continuity':after['continuity'],'fresh_kernel_isolation':daemon_state()['isolation'],'operational_consumers':after['compiled_controls']['compiled_topology'],'prisma':after['prisma_driver'],'manual_authentication':'PENDING','executor_created_users_or_sessions':False,'migrations_seeds_resets_or_schema_changes':False,'access_url':'http://localhost:5173/access'})
  update('READY');stage='supervising'
  from managed import installation,notify_ready
  if installation():notify_ready()
  while not stopping.wait(1):
   require(all(p.poll() is None and alive(children[k]) for k,p in handles.items()),'OWNED_SERVICE_EXITED')
   require(daemon_state()['run_id']==root['run_id'],'DAEMON_REPLACED')
  require(not failure.is_set(),'SERVICE_GUARD_OR_LOG_FAILURE')
 except Exception as e:
  original_error=e;e.runtime_stage=stage;stopping.set()
  state['status']='FAILED'
  try:
   save(out/'failure.json',{'information_class':'INTERNAL','stage':stage,'observed_at':now(),'type':type(e).__name__,'code':error_code(e),'diagnostic':getattr(e,'diagnostic',None),'only_owned_processes_stopped':True,'containers_volumes_schema_not_changed':True})
   update('FAILED')
  except Exception as evidence:evidence_errors.append({'stage':'failure-evidence','code':error_code(evidence)})
 finally:
  problems=list(evidence_errors)
  for name in ['api','frontend','proxy']:
   p=handles.get(name)
   if p and p.poll() is None:
    try:terminate(children[name]);p.wait(timeout=3)
    except Exception as cleanup:problems.append({'process':name,'code':error_code(cleanup)})
  for t in threads:t.join(timeout=2)
  try:save(out/'processes-stopped.json',{'observed_at':now(),'graceful':not problems,'unresolved':problems,'forced_kill':False,'containers_not_stopped_by_supervisor':True})
  except Exception as cleanup:problems.append({'stage':'cleanup-evidence','code':error_code(cleanup)})
  if original_error is not None:original_error.cleanup_failures=list(problems)
  try:update('STOP_INCOMPLETE' if problems else ('FAILED' if state['status']=='FAILED' else 'STOPPED'))
  except Exception as cleanup:
   if original_error is not None:raise original_error from cleanup
   raise
  if original_error is not None:raise original_error
  require(not problems,'APPLICATION_CLEANUP_INCOMPLETE')
def start():
 try:state=read(STATE)
 except FileNotFoundError:state=None
 if state and alive(state.get('supervisor')):
  require(state['status']=='READY' and all(alive(v) for v in state['children'].values()),'OWNED_RUNTIME_NOT_READY')
  daemon_state();inspect_own_listeners(state['children']);checks=http_checks()
  print(json.dumps({'status':'ALREADY_READY','run_id':state['run_id'],'http':checks,'access_url':'http://localhost:5173/access'}));return
 require(not port_lines([15433,16379,8080,5173]),'UNOWNED_VALIDATION_LISTENER')
 if not Path('/run/docker-eiah-runtime-validation.sock').exists():
  from managed import installation,INFRA_UNIT
  v=installation()
  if v:
   from managed import APP_UNIT
   print(json.dumps({'status':'MANUAL_ADMIN_REQUIRED' if v['version']==2 else 'MANUAL_SUDO_REQUIRED','component':'environment','command':'sudo systemctl start '+(APP_UNIT if v['version']==2 else INFRA_UNIT),'automatic_privilege_escalation':False}));raise SystemExit(2)
  print(json.dumps({'status':'MANUAL_SUDO_REQUIRED','command':'sudo python3 '+str(P/'resume-docker.py'),'next':'Keep privileged terminal open; after READY run pnpm runtime:start in the runtime worktree.'}));raise SystemExit(2)
 daemon_state();artifacts()
 from managed import installation,APP_UNIT
 v=installation()
 if v and v['version']==2:
  print(json.dumps({'status':'MANUAL_ADMIN_REQUIRED','component':'application','command':'sudo systemctl start '+APP_UNIT,'automatic_privilege_escalation':False}));raise SystemExit(2)
 if v:
  run(['/usr/bin/systemctl','--user','start',APP_UNIT],timeout=370)
  state=read(STATE);require(state['status']=='READY' and alive(state['supervisor']),'MANAGED_APPLICATION_NOT_READY')
  print(json.dumps({'status':'READY','run_id':state['run_id'],'access_url':'http://localhost:5173/access'}));return
 p=subprocess.Popen(['/usr/bin/python3','-B',str(P/'runtime.py'),'supervise'],cwd=BASE,env={'PATH':os.environ['PATH'],'LANG':'C.UTF-8','PYTHONDONTWRITEBYTECODE':'1'},start_new_session=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 owned=process(p.pid);deadline=time.monotonic()+150
 while time.monotonic()<deadline:
  require(p.poll() is None and alive(owned),'SUPERVISOR_START_FAILED')
  try:current=read(STATE)
  except FileNotFoundError:current={}
  if current.get('supervisor')==owned:
   if current['status']=='READY':
    print(json.dumps({'status':'READY','access_url':'http://localhost:5173/access','evidence':current['evidence'],'run_id':current['run_id']}));return
   require(current['status'] not in ['FAILED','STOPPED','STOP_INCOMPLETE'],'RUNTIME_BOOTSTRAP_FAILED')
  time.sleep(.3)
 raise RuntimeError('RUNTIME_START_TIMEOUT_NO_FORCED_ACTION')
def verify():
 report={'information_class':'INTERNAL','observed_at':now(),'system_services':check_services(),'docker_socket_present':Path('/run/docker-eiah-runtime-validation.sock').exists(),'listeners':port_lines([15433,16379,8080,5173])}
 try:state=read(STATE)
 except FileNotFoundError:state=None
 report['owned_runtime_status']=state['status'] if state and alive(state.get('supervisor')) else 'STOPPED'
 if report['docker_socket_present']:
  root=daemon_state();report.update(daemon_run_id=root['run_id'],isolation=root['isolation'],resources=validate_resources())
 if report['owned_runtime_status']=='READY':
  require(all(alive(v) for v in state['children'].values()),'PROCESS_IDENTITY_CHANGED')
  report['listeners']=inspect_own_listeners(state['children']);report['http']=http_checks()
  env,secrets=clean_environment();ident,out=new_run('runs');env.update(EIAH_VALIDATION_RUN_ID=ident,EIAH_VALIDATION_RUN_DIR=str(out))
  probe('direct',ident,out,env,secrets)
  current=probe('loopback',ident,out,env,secrets)
  report.update(postgres=current['postgres'],redis=current['redis'],continuity=current['continuity'],consumers=current['compiled_controls']['compiled_topology'],access_url='http://localhost:5173/access',homologation='manual; not performed by executor')
 ident,out=new_run('status-runs');save(out/'status.json',report);print(json.dumps(report,indent=2))
def stop():
 try:state=read(STATE)
 except FileNotFoundError:state=None
 if state and alive(state.get('supervisor')):
  terminate(state['supervisor'],150)
 require(not port_lines([15433,16379,8080,5173]),'REMAINING_LISTENERS_REQUIRE_INSPECTION')
 if not Path('/run/docker-eiah-runtime-validation.sock').exists():
  print(json.dumps({'status':'ALREADY_STOPPED','persistent_resources_preserved':True}));return
 root=read_daemon_state()
 require(root['status']=='READY' and alive(root['supervisor']) and alive(root['daemon']),'DAEMON_OWNERSHIP_UNPROVEN')
 current=validate_resources()
 ident,out=new_run('stop-runs')
 save(out/'before.json',{'observed_at':now(),'resources':current,'daemon_run_id':root['run_id']})
 # Request root-owned ordered shutdown before changing container state: avoids a renewal race.
 request=LOCAL/('stop-daemon-'+root['run_id']+'.json')
 value={'action':'stop','run_id':root['run_id']}
 if request.exists():require(read(request)==value,'STOP_REQUEST_DIVERGED')
 else:save(request,value)
 deadline=time.monotonic()+600
 while time.monotonic()<deadline:
  if not alive(root['daemon']) and not Path('/run/docker-eiah-runtime-validation.sock').exists():
   save(out/'stopped.json',{'status':'PASS','observed_at':now(),'owned_processes_and_containers_stopped':True,'daemon_stopped':True,'persistent_resources_preserved':True})
   print(json.dumps({'status':'STOPPED','persistent_resources_preserved':True,'evidence':str(out)}));return
  time.sleep(.3)
 raise RuntimeError('DAEMON_STOP_PENDING_MANUAL_INSPECTION')
def status():
 from diagnostic import inspect
 print(safe_metadata(inspect()),end='')
def recover():
 from diagnostic import inspect
 from managed import installation
 result=inspect();v=installation()
 result.update(executed=False,next='PROTECTED_INSTALLATION_REQUIRED' if not v else 'MANUAL_PROTECTED_DIAGNOSIS_REQUIRED',action='Explicit root diagnostic followed by reviewed digest; never run privileged code from worktree')
 if result.get('status')=='STOPPED' and not result.get('recovery_required'):result.update(next='NORMAL_RESUME_AFTER_OPERATIONAL_AUTHORIZATION',action='No orphan recovery applies; preserve existing persistent resources')
 if v:result['protected_entry']=v['release']+'/service.py'
 print(safe_metadata(result),end='')
def main():
 require(os.getuid()==1000,'RUN_UNPRIVILEGED_AS_JUSALL')
 action=sys.argv[1] if len(sys.argv)==2 else 'status' if len(sys.argv)==1 else 'unknown'
 # Truly read-only paths precede mkdir, locks, env loading and preflight generation.
 if action in ['status','diagnose']:return status()
 if action=='infrastructure-snapshot':
  from managed import installation
  v=installation()
  result={'mode':'UNINSTALLED' if not v else 'LEGACY_V1'}
  if v and v['version']==2:result={'mode':'PROTECTED_V2','snapshot':published_snapshot()}
  print(safe_metadata(result),end='');return
 if action=='recover':return recover()
 require(action in ['start','stop','supervise','verify'],'UNKNOWN_ACTION')
 LOCAL.mkdir(mode=0o700,exist_ok=True)
 if action=='supervise':return supervise()
 lock=open(LOCAL/'command.lock','a');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 return {'start':start,'stop':stop,'verify':verify}[action]()
if __name__=='__main__':
 try:main()
 except Exception as e:
  print(json.dumps({'status':'BLOCKED','type':type(e).__name__,'stage':getattr(e,'runtime_stage','dispatch'),'code':str(e) if re.fullmatch('[A-Z0-9_]+',str(e)) else 'DETAILS_WITHHELD','no_reset_recreate_or_forced_kill':True}));sys.exit(1)
