#!/usr/bin/env python3
"""Fail-closed supervisor: fresh direct check -> fixed proxy -> separate loopback check."""
import os,json,socket,select,threading,signal,subprocess,datetime,uuid,time,hashlib
from pathlib import Path
from validation_env import BASE,validation_environment,sanitize,infrastructure_snapshot
os.umask(0o077)
EVIDENCE=BASE/'ops/evidence/latest/runtime-validation-p1-2026-12-12'
run_id=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:12]
run_dir=EVIDENCE/'proxy-runs'/run_id
run_dir.mkdir(parents=True,exist_ok=False,mode=0o700)
env,secrets=validation_environment()
env.update(EIAH_VALIDATION_RUN_ID=run_id,EIAH_VALIDATION_RUN_DIR=str(run_dir))
stopped=threading.Event();listeners=[];clients=set();lock=threading.Lock();slots=threading.BoundedSemaphore(64)
stage='direct'
def save(name,value):
 text=json.dumps(value,indent=2)+'\n'
 if sanitize(text,secrets)!=text:raise RuntimeError('Sensitive metadata refused')
 with (run_dir/name).open('x') as f:f.write(text)
def preflight(mode):
 result=subprocess.run(['node',str(BASE/'ops/runtime-validation/preflight.mjs'),mode],cwd=BASE,env=env,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=45)
 out=sanitize(result.stdout,secrets);err=sanitize(result.stderr,secrets)
 if out!=result.stdout or err!=result.stderr:raise RuntimeError('Sensitive preflight output refused')
 with (run_dir/(mode+'.log')).open('x') as f:f.write(out+err)
 if result.returncode:raise RuntimeError('Preflight failed: '+mode)
 records=[json.loads(line) for line in out.splitlines() if line.startswith('{')]
 proof=next((v for v in records if v.get('status')=='PASS' and v.get('run_id')==run_id and v.get('mode')==mode),None)
 if not proof:raise RuntimeError('Missing fresh preflight proof')
 save(mode+'.json',proof)
 return proof
def relay(client,address,port):
 upstream=None
 try:
  upstream=socket.create_connection((address,port),timeout=3)
  client.settimeout(5);upstream.settimeout(5)
  with lock:clients.update([client,upstream])
  reading=[client,upstream]
  while reading and not stopped.is_set():
   ready,_,_=select.select(reading,[],[],1)
   for source in ready:
    target=upstream if source is client else client
    data=source.recv(65536)
    if data:target.sendall(data)
    else:
     reading.remove(source)
     try:target.shutdown(socket.SHUT_WR)
     except OSError:pass
 except (OSError,ValueError):pass
 finally:
  for s in [client,upstream]:
   if s:
    with lock:clients.discard(s)
    try:s.close()
    except OSError:pass
  slots.release()
def accept(listener,address,port):
 while not stopped.is_set():
  try:client,peer=listener.accept()
  except OSError:break
  if peer[0]!='127.0.0.1' or not slots.acquire(blocking=False):client.close();continue
  threading.Thread(target=relay,args=(client,address,port),daemon=True).start()
def finish(signum=None,frame=None):
 stopped.set()
 for s in listeners:
  try:s.close()
  except OSError:pass
 with lock:
  for s in list(clients):
   try:s.shutdown(socket.SHUT_RDWR)
   except OSError:pass
signal.signal(signal.SIGTERM,finish);signal.signal(signal.SIGINT,finish)
try:
 direct=preflight('direct')
 stage='immediate-container-reconfirmation'
 snapshot=infrastructure_snapshot()
 if snapshot['endpoints']!=direct['endpoints'] or snapshot['network_id']!=direct['network_id']:raise RuntimeError('Container snapshot diverged')
 if time.time()-datetime.datetime.fromisoformat(direct['finished_at'].replace('Z','+00:00')).timestamp()>30:raise RuntimeError('Direct evidence expired')
 # Last Docker inspection before binding: immutable IDs, current IPs, network and volume sources.
 save('immediate-before-proxy.json',snapshot)
 if stopped.is_set():raise RuntimeError('Interrupted before proxy start')
 stage='bind-proxy'
 targets=[]
 for name,port in [('eiah-validation-postgres',15433),('eiah-validation-redis',16379)]:
  endpoint=snapshot['endpoints'][name];targets.append((port,endpoint))
  s=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
  listeners.append(s)
  s.bind(('127.0.0.1',port));s.listen(32)
 # Do not accept until both loopback-only binds have succeeded.
 for s,(port,e) in zip(listeners,targets):threading.Thread(target=accept,args=(s,e['address'],e['port']),daemon=True).start()
 save('proxy-started.json',{'run_id':run_id,'pid':os.getpid(),'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'bindings':[{'host':s.getsockname()[0],'port':s.getsockname()[1],'family':'AF_INET'} for s in listeners],'targets':snapshot['endpoints'],'payloads_logged':False,'extra_networks_created':0,'firewall_changes':False,'reversal':'SIGTERM only recorded supervisor PID; no Docker resource changes'})
 stage='loopback'
 proof=preflight('loopback')
 stage='post-loopback-container-reconfirmation'
 after=infrastructure_snapshot()
 if after['endpoints']!=snapshot['endpoints'] or after['network_id']!=snapshot['network_id']:raise RuntimeError('Container identity changed')
 save('after-loopback.json',after)
 stage='listener-route-verification'
 routes=json.loads(subprocess.check_output(['ip','-j','route','show'],text=True,timeout=5))
 interfaces=json.loads(subprocess.check_output(['ip','-j','address','show'],text=True,timeout=5))
 published={}
 for name in snapshot['endpoints']:
  raw=subprocess.check_output(['docker','--host','unix:///run/docker-eiah-runtime-validation.sock','inspect','--format','{{json .NetworkSettings.Ports}}',name],text=True,timeout=5)
  published[name]=json.loads(raw)
 sockets=subprocess.check_output(['ss','-ltnp'],text=True,stderr=subprocess.PIPE,timeout=5)
 matching=[line for line in sockets.splitlines() if any(':'+str(p)+' ' in line for p in [15433,16379])]
 if len(matching)!=2 or any('127.0.0.1:' not in line or 'pid='+str(os.getpid())+',' not in line for line in matching):raise RuntimeError('Unexpected effective listeners')
 save('network-effective.json',{'run_id':run_id,'routes':routes,'interfaces':interfaces,'docker_actual_published_ports':published,'proxy_listeners':matching,'docker_network_preserved':True})
 save('technical-approval.json',{'status':'PASS','run_id':run_id,'observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'proxy_pid':os.getpid(),'preflight_loopback_pid_separate':True,'artifacts':proof['artifacts'],'checks':['fresh-authenticated-direct','immediate-identity-ip-network-volume','authenticated-loopback-identities','effective-Prisma-client','effective-PostgreSQL-read-only','compiled-consumer-controls','no-operational-workers','internal-network-preserved','effective-loopback-bindings'],'api_started':False})
 print(json.dumps({'status':'TECHNICALLY_APPROVED','run_id':run_id,'proxy_pid':os.getpid(),'ports':[15433,16379],'api_started':False,'evidence':str(run_dir)}),flush=True)
 stage='supervising'
 stopped.wait()
except Exception as e:
 finish()
 save('failure.json',{'status':'FAIL','run_id':run_id,'stage':stage,'exception_type':type(e).__name__,'diagnosis':sanitize(str(e),secrets),'own_proxy_listeners_closed':True,'api_started':False,'containers_network_untouched':True})
 print(json.dumps({'status':'FAIL','stage':stage,'run_id':run_id,'own_proxy_stopped':True}),flush=True)
 raise SystemExit(1)
finally:
 finish()
