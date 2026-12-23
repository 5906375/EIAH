#!/usr/bin/env python3
"""P2 HTTP supervisor: migrated schema + least-privilege app role; no signup/login performed."""
import os,sys,json,subprocess,datetime,uuid,time,socket,signal,threading,urllib.request,urllib.error,hashlib
from pathlib import Path
sys.dont_write_bytecode=True
from p2_env import BASE,p2_environment,sanitize,safe_api_log,infrastructure_snapshot
os.umask(0o077)
P=Path(__file__).resolve().parent
E=BASE/'ops/evidence/latest/runtime-validation-p2-2026-12-12'
run_id=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:12]
run_dir=E/'bootstrap-runs'/run_id
run_dir.mkdir(parents=True,exist_ok=False,mode=0o700)
env,secrets=p2_environment()
env.update(EIAH_VALIDATION_RUN_ID=run_id,EIAH_VALIDATION_RUN_DIR=str(run_dir))
child=None;stopping=threading.Event();log_failure=threading.Event();stage='p2-infrastructure'
def save(name,value):
 text=json.dumps(value,indent=2)+'\n'
 if sanitize(text,secrets)!=text:raise RuntimeError('Sensitive evidence refused')
 with (run_dir/name).open('x') as f:f.write(text)
def preflight(mode,name=None):
 args=['node']+(['--import',str(P/'p2-preload.mjs')] if mode=='loopback' else [])+[str(P/'preflight-p2.mjs'),mode]
 r=subprocess.run(args,cwd=BASE,env=env,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=45)
 out=sanitize(r.stdout+r.stderr,secrets)
 # Metadata probes do not access credential rows or perform authentication.
 with (run_dir/((name or mode)+'.log')).open('x') as f:f.write(out)
 if r.returncode:raise RuntimeError('P2 preflight failed: '+mode)
 proof=next((json.loads(line) for line in r.stdout.splitlines() if line.startswith('{') and json.loads(line).get('status')=='PASS'),None)
 if not proof or proof.get('phase')!='P2' or proof.get('run_id')!=run_id:raise RuntimeError('Fresh P2 proof missing')
 save((name or mode)+'.json',proof)
 return proof
def stop_child(signum=None,frame=None):
 stopping.set()
 if child and child.poll() is None:child.send_signal(signal.SIGTERM)
signal.signal(signal.SIGINT,stop_child);signal.signal(signal.SIGTERM,stop_child)
try:
 initial=infrastructure_snapshot()
 assert json.loads((E/'database-application-role.json').read_text())['result']['status']=='PASS'
 assert json.loads((E/'isolation-interpretation.json').read_text())['ipv4_forwarded_external_traffic_blocked_by_active_rules']
 with socket.socket() as s:
  if s.connect_ex(('127.0.0.1',8080))==0:raise RuntimeError('Port 8080 occupied; refusing replacement')
 stage='p2-fresh-direct'
 direct=preflight('direct')
 stage='p2-fresh-loopback-under-guard'
 loopback=preflight('loopback')
 stage='p2-immediate-prebootstrap'
 current=infrastructure_snapshot()
 if current['endpoints']!=loopback['endpoints']:raise RuntimeError('Container identity changed')
 for path,digest in loopback['artifacts'].items():
  if hashlib.sha256((BASE/path).read_bytes()).hexdigest()!=digest:raise RuntimeError('Build output changed')
 if stopping.is_set():raise RuntimeError('Interrupted before bootstrap')
 save('technical-approval.json',{'information_class':'INTERNAL','status':'PASS','phase':'P2','run_id':run_id,'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'infrastructure':current,'effective_app_role':loopback['postgres']['role'],'migrated_table_count':loopback['postgres']['public_tables'],'default_read_only':loopback['prisma_driver']['default_read_only'],'app_DDL_privileges':loopback['postgres']['administrative_privileges'],'compiled_consumers':loopback['compiled_controls'],'migrated_access_store_contract':loopback['migrated_access_stores'],'artifacts':loopback['artifacts'],'api_started':False,'P1_verification_not_repurposed':True})
 stage='p2-http-bootstrap'
 child=subprocess.Popen(['node','--import',str(P/'p2-preload.mjs'),str(BASE/'apps/api/dist-p2/index.js')],cwd=BASE,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
 save('api-process.json',{'phase':'P2','run_id':run_id,'api_pid':child.pid,'supervisor_pid':os.getpid(),'started_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'entry':'apps/api/dist-p2/index.js','bind_host':'127.0.0.1','port':8080,'log_policy':'JSON allowlist; querystrings, errors/payloads and unstructured output withheld; tokens, hashes and generated secrets redacted'})
 def drain():
  try:
   with (run_dir/'api-safe.log').open('x') as f:
    for line in child.stdout:
     if 'VALIDATION_OUTBOUND_TCP_DENIED' in line:log_failure.set();stop_child()
     f.write(safe_api_log(line,secrets));f.flush()
  except Exception:log_failure.set();stop_child()
 thread=threading.Thread(target=drain,daemon=True);thread.start()
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 health=None;deadline=time.monotonic()+35
 while time.monotonic()<deadline and child.poll() is None and not log_failure.is_set():
  try:
   with opener.open('http://127.0.0.1:8080/api/health',timeout=4) as r:
    value=json.loads(r.read(200000))
    if r.status==200 and value.get('status')=='healthy':health=value;break
  except Exception:pass
  time.sleep(.3)
 if not health:raise RuntimeError('P2 HTTP health bootstrap failed')
 stage='p2-frontend-and-unauthenticated-gates'
 with opener.open('http://127.0.0.1:5173/api/health',timeout=5) as r:
  frontend_health=json.loads(r.read(200000));assert r.status==200 and frontend_health.get('status')=='healthy'
 with opener.open('http://127.0.0.1:5173/access',timeout=5) as r:
  assert r.status==200 and '/src/main.tsx' in r.read(500000).decode()
 unauth=None
 try:opener.open('http://127.0.0.1:8080/api/session/context',timeout=5)
 except urllib.error.HTTPError as e:
  unauth={'status':e.code,'body':json.loads(e.read(200000))}
 assert unauth and unauth['status']==401
 profile_unauth=None
 try:
  request=urllib.request.Request('http://127.0.0.1:8080/api/profile/me',data=b'{}',headers={'Content-Type':'application/json'},method='PUT')
  opener.open(request,timeout=5)
 except urllib.error.HTTPError as e:profile_unauth={'status':e.code,'body':json.loads(e.read(200000))}
 assert profile_unauth and profile_unauth['status'] in [400,401] and profile_unauth['body'].get('error',{}).get('code')!='P2_OPERATION_DISABLED'
 # Rejected by the process-local request boundary before Express/router/engine execution.
 blocked=None
 try:
  request=urllib.request.Request('http://127.0.0.1:8080/api/runs',data=b'{}',headers={'Content-Type':'application/json'},method='POST')
  opener.open(request,timeout=5)
 except urllib.error.HTTPError as e:blocked={'status':e.code,'body':json.loads(e.read(200000))}
 assert blocked and blocked['status']==403 and blocked['body'].get('error',{}).get('code')=='P2_OPERATION_DISABLED'
 stage='p2-postbootstrap-check'
 after=preflight('loopback','loopback-after-api')
 sockets=subprocess.check_output(['ss','-ltnp'],text=True,timeout=5)
 api_lines=[line for line in sockets.splitlines() if ':8080 ' in line]
 assert len(api_lines)==1 and '127.0.0.1:8080' in api_lines[0] and 'pid='+str(child.pid)+',' in api_lines[0]
 final=infrastructure_snapshot();assert final['endpoints']==initial['endpoints']
 if child.poll() is not None or log_failure.is_set():raise RuntimeError('P2 process/guard failed')
 save('http-ready.json',{'information_class':'INTERNAL','status':'PASS','phase':'P2','run_id':run_id,'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'api_pid':child.pid,'direct_health':health,'frontend_proxied_health':frontend_health,'access_html_status':200,'unauthenticated_context':unauth,'unauthenticated_profile_update':profile_unauth,'operational_mutation_boundary':blocked,'effective_api_listener':api_lines,'effective_prisma_role':after['prisma_driver']['role'],'schema_tables':after['postgres']['public_tables'],'users_observed':after['postgres']['users'],'application_signup_or_login_performed_by_executor':False,'tokens_injected':False,'seeds_executed':False,'operational_consumers':after['compiled_controls']['compiled_topology'],'network_id':final['network_id'],'historic_runtime_processes':final['historical_container_runtime_processes'],'manual_authentication_homologation':'PENDING','core_functional_validation':'NOT_PERFORMED'})
 print(json.dumps({'status':'P2_HTTP_READY','api_pid':child.pid,'supervisor_pid':os.getpid(),'run_id':run_id,'access_url':'http://localhost:5173/access','manual_signup_login_pending':True,'evidence':str(run_dir)}),flush=True)
 stage='supervising'
 while child.poll() is None and not stopping.wait(1):
  try:os.kill(134088,0)
  except ProcessLookupError:stop_child()
 child.wait(timeout=20);thread.join(timeout=3)
 if child.returncode and not stopping.is_set():raise RuntimeError('API exited unexpectedly')
except Exception as e:
 stop_child()
 if child:
  try:child.wait(timeout=20)
  except subprocess.TimeoutExpired:child.kill();child.wait(timeout=5)
 save('failure.json',{'information_class':'INTERNAL','phase':'P2','run_id':run_id,'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'stage':stage,'type':type(e).__name__,'diagnosis':sanitize(str(e),secrets),'own_api_stopped':True,'proxy_containers_volumes_untouched':True,'migration_reset_or_automatic_alternative':False})
 print(json.dumps({'status':'FAIL','stage':stage,'run_id':run_id,'api_stopped':True}),flush=True)
 raise SystemExit(1)
finally:stop_child()
