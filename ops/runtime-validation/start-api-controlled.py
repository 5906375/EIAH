#!/usr/bin/env python3
"""Controlled local HTTP bootstrap, gated by fresh driver/consumer/network checks."""
import os,sys,json,subprocess,datetime,uuid,time,socket,signal,threading,urllib.request,hashlib
from pathlib import Path
from validation_env import BASE,validation_environment,sanitize,infrastructure_snapshot
os.umask(0o077)
EVIDENCE=BASE/'ops/evidence/latest/runtime-validation-p1-2026-12-12'
prior_id=sys.argv[1] if len(sys.argv)==2 else ''
if not __import__('re').fullmatch(r'[0-9TZ-]+-[0-9a-f]{12}',prior_id):raise SystemExit('Expected approved proxy run ID')
authority=json.loads((EVIDENCE/'proxy-runs'/prior_id/'technical-approval.json').read_text())
if authority.get('status')!='PASS' or authority.get('run_id')!=prior_id:raise SystemExit('No technical approval')
proxy_pid=authority['proxy_pid']
def proxy_alive():
 try:
  args=Path('/proc/'+str(proxy_pid)+'/cmdline').read_bytes().split(b'\0')
  return str(BASE/'ops/runtime-validation/start-loopback-proxy.py').encode() in args
 except (FileNotFoundError,PermissionError):return False
if not proxy_alive():raise SystemExit('Approved proxy process unavailable')
env,secrets=validation_environment()
run_id=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:12]
run_dir=EVIDENCE/'proxy-runs'/run_id
run_dir.mkdir(parents=True,mode=0o700,exist_ok=False)
env.update(EIAH_VALIDATION_RUN_ID=run_id,EIAH_VALIDATION_RUN_DIR=str(run_dir))
guard="""import net from 'node:net';globalThis.__eiahValidationTcpGuard={active:true,allowed:0,blocked:0};const original=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...args){const a=Array.isArray(args[0])?args[0]:args;const o=typeof a[0]==='object'?a[0]:{port:a[0],host:typeof a[1]==='string'?a[1]:'localhost'};if(o.path||o.host!=='127.0.0.1'||![15433,16379].includes(Number(o.port))){globalThis.__eiahValidationTcpGuard.blocked++;throw Object.assign(new Error('VALIDATION_OUTBOUND_TCP_DENIED'),{code:'VALIDATION_OUTBOUND_TCP_DENIED'});}globalThis.__eiahValidationTcpGuard.allowed++;return original.apply(this,args);};"""
import urllib.parse
guard_url='data:text/javascript,'+urllib.parse.quote(guard,safe='')
env['EIAH_VALIDATION_REQUIRE_TCP_GUARD']='true'
child=None;stage='fresh-preflight-direct';stopping=threading.Event();log_failure=threading.Event()
def save(name,value):
 text=json.dumps(value,indent=2)+'\n'
 if sanitize(text,secrets)!=text:raise RuntimeError('Sensitive metadata refused')
 with (run_dir/name).open('x') as f:f.write(text)
def check_artifacts():
 for name,expected in authority['artifacts'].items():
  if hashlib.sha256((BASE/name).read_bytes()).hexdigest()!=expected:raise RuntimeError('Compiled artifact changed')
def preflight(mode,name=None):
 args=['node']+(['--import',guard_url] if mode=='loopback' else [])+[str(BASE/'ops/runtime-validation/preflight.mjs'),mode]
 probe_env=dict(env)
 if mode=='direct':probe_env.pop('EIAH_VALIDATION_REQUIRE_TCP_GUARD',None)
 r=subprocess.run(args,cwd=BASE,env=probe_env,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=45)
 out=r.stdout+r.stderr
 if sanitize(out,secrets)!=out:raise RuntimeError('Sensitive preflight metadata refused')
 with (run_dir/((name or mode)+'.log')).open('x') as f:f.write(out)
 if r.returncode:raise RuntimeError('Fresh preflight failed: '+mode)
 proof=next((json.loads(line) for line in r.stdout.splitlines() if line.startswith('{') and json.loads(line).get('status')=='PASS'),None)
 if not proof or proof.get('run_id')!=run_id:raise RuntimeError('Missing current preflight result')
 save((name or mode)+'.json',proof)
 return proof
def stop_child(signum=None,frame=None):
 stopping.set()
 if child and child.poll() is None:child.send_signal(signal.SIGTERM)
signal.signal(signal.SIGTERM,stop_child);signal.signal(signal.SIGINT,stop_child)
try:
 check_artifacts()
 direct=preflight('direct')
 stage='fresh-preflight-loopback'
 loopback=preflight('loopback')
 stage='immediate-prebootstrap-reconfirmation'
 snapshot=infrastructure_snapshot()
 if snapshot['endpoints']!=loopback['endpoints'] or not proxy_alive():raise RuntimeError('Infrastructure changed before bootstrap')
 check_artifacts()
 with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
  if s.connect_ex(('127.0.0.1',8080))==0:raise RuntimeError('API port occupied; refusing replacement')
 if stopping.is_set():raise RuntimeError('Interrupted before bootstrap')
 # Add a process-local TCP destination guard. No global firewall/configuration changes.
 save('bootstrap-gates.json',{'status':'PASS','run_id':run_id,'prior_proxy_approval':prior_id,'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'proxy_pid':proxy_pid,'infrastructure':snapshot,'artifacts':loopback['artifacts'],'postgres_driver_read_only':loopback['prisma_driver'],'compiled_consumers':loopback['compiled_controls'],'outbound_tcp_guard':{'sha256':hashlib.sha256(guard.encode()).hexdigest(),'allowed_destinations':['127.0.0.1:15433','127.0.0.1:16379'],'scope':'API Node process and prebootstrap loopback preflight','authenticated_pg_redis_prisma_passed_with_guard':True},'auth_relaxation_flags':{k:v for k,v in env.items() if k.startswith('EIAH_ALLOW_')},'application_credentials_inherited':False})
 stage='http-bootstrap'
 child=subprocess.Popen(['node','--import',guard_url,str(BASE/'apps/api/dist/index.js')],cwd=BASE,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
 save('api-process.json',{'run_id':run_id,'api_pid':child.pid,'supervisor_pid':os.getpid(),'proxy_pid':proxy_pid,'bind_host':'127.0.0.1','port':8080,'started_at':datetime.datetime.now(datetime.timezone.utc).isoformat()})
 def drain():
  try:
   with (run_dir/'api-sanitized.log').open('x') as f:
    for line in child.stdout:
     safe=sanitize(line,secrets);f.write(safe);f.flush()
     if 'VALIDATION_OUTBOUND_TCP_DENIED' in safe:log_failure.set();stop_child()
  except Exception:
   log_failure.set();stop_child()
 thread=threading.Thread(target=drain,daemon=True);thread.start()
 deadline=time.monotonic()+35
 health=None
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 while time.monotonic()<deadline and child.poll() is None and not log_failure.is_set():
  try:
   with opener.open('http://127.0.0.1:8080/api/health',timeout=4) as r:
    payload=json.loads(r.read(200000))
    if r.status==200 and payload.get('status')=='healthy':health=payload;break
  except Exception:pass
  time.sleep(.4)
 if not health:raise RuntimeError('API failed controlled health bootstrap')
 stage='frontend-health-communication'
 with opener.open('http://127.0.0.1:5173/api/health',timeout=5) as r:
  frontend_health=json.loads(r.read(200000))
  if r.status!=200 or frontend_health.get('status')!='healthy':raise RuntimeError('Frontend health proxy failed')
 with opener.open('http://127.0.0.1:5173/access',timeout=5) as r:
  access_html=r.read(500000).decode()
  if r.status!=200 or '/src/main.tsx' not in access_html:raise RuntimeError('Access HTML unavailable')
 stage='post-bootstrap-readonly-check'
 # New direct evidence, followed by a new loopback process. Preserve earlier bootstrap evidence files.
 direct2=preflight('direct','post-bootstrap-direct')
 # loopback preflight uses initial fresh direct identity from the SAME run, still within 120s.
 after=preflight('loopback','post-bootstrap-loopback')
 sockets=subprocess.check_output(['ss','-ltnp'],text=True,timeout=5)
 lines=[s for s in sockets.splitlines() if ':8080 ' in s]
 if len(lines)!=1 or '127.0.0.1:8080' not in lines[0] or 'pid='+str(child.pid)+',' not in lines[0]:raise RuntimeError('API effective bind mismatch')
 snapshot_after=infrastructure_snapshot()
 if snapshot_after['endpoints']!=snapshot['endpoints'] or child.poll() is not None or log_failure.is_set():raise RuntimeError('Final infrastructure/bootstrap check failed')
 save('http-validation.json',{'status':'PASS','run_id':run_id,'finished_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'api_pid':child.pid,'proxy_pid':proxy_pid,'api_health':health,'frontend_proxied_health':frontend_health,'access_html_status':200,'effective_api_listener':lines,'public_tables_after':after['postgres']['public_tables'],'workers_after':after['operational_workers'],'internal_network_preserved':True,'historical_containers_started':False,'migrations_seeds_schema_creation':False,'login_signup_performed':False,'external_application_apis_called':False})
 print(json.dumps({'status':'HTTP_READY','api_pid':child.pid,'run_id':run_id,'access_url':'http://localhost:5173/access','api_url':'http://127.0.0.1:8080/api/health','evidence':str(run_dir)}),flush=True)
 stage='supervising'
 while child.poll() is None and not stopping.wait(1):
  if not proxy_alive():stop_child()
 child.wait(timeout=20)
 thread.join(timeout=3)
 if child.returncode and not stopping.is_set():raise RuntimeError('API process exited unexpectedly')
except Exception as e:
 stop_child()
 if child:
  try:child.wait(timeout=20)
  except subprocess.TimeoutExpired:child.kill();child.wait(timeout=5)
 # On a failed loopback gate, close only the approved proxy created for this P1 execution.
 stopped_proxy=False
 if stage in ['fresh-preflight-loopback','post-bootstrap-readonly-check'] and proxy_alive():
  os.kill(proxy_pid,signal.SIGTERM);stopped_proxy=True
 save('failure.json',{'status':'FAIL','run_id':run_id,'stage':stage,'exception_type':type(e).__name__,'diagnosis':sanitize(str(e),secrets),'own_api_stopped':True,'own_proxy_stopped':stopped_proxy,'historical_resources_untouched':True})
 print(json.dumps({'status':'FAIL','stage':stage,'run_id':run_id,'api_stopped':True}),flush=True)
 raise SystemExit(1)
finally:
 stop_child()
