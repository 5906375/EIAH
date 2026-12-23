"""INTERNAL P2.6. Fixed identities, private evidence and PID reuse protection."""
import os,sys,json,hashlib,subprocess,time,datetime,re,signal,socket
from pathlib import Path
sys.dont_write_bytecode=True
BASE=Path('/home/jusall/projects/EIAH_RUNTIME_VALIDATION')
P=BASE/'ops/runtime-validation/p26'
LOCAL=P/'local'
E=BASE/'ops/evidence/latest/runtime-validation-p26-2026-12-14'
D=['/usr/bin/docker','--host','unix:///run/docker-eiah-runtime-validation.sock']
ROOT='/var/lib/docker-eiah-runtime-validation'
NET='6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134'
BRIDGE='br-'+NET[:12]
ITEMS={
'eiah-validation-postgres':{'id':'92c07bc7c902052bdc242305f6040494e1f47084a8ae74adb8faaef6da8de156','volume':'eiah_runtime_validation_p1_postgres_data','image':'pgvector/pgvector:pg16','digest':'sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30','port':5432,'destination':'/var/lib/postgresql/data'},
'eiah-validation-redis':{'id':'ff793b8a6d3130216876ae839d2b34c3f3bdfebb86fb04f090d2a8c06279bae7','volume':'eiah_runtime_validation_p1_redis_data','image':'redis:7','digest':'sha256:6b645a37f49b0546582468706b32e71a8b7fbb5ba4583d0f9e27a8004716b738','port':6379,'destination':'/data'}}
DAEMON_CONFIG=BASE/'ops/runtime-validation/daemon.json'
RUN_OBSERVER=None
RUN_DEADLINE=None
RUN_BOOTTIME_DEADLINE=None
MIN_QUERY_BUDGET=.001
EXPECTED_CONFIG={'data-root':ROOT,'exec-root':'/run/docker-eiah-runtime-validation','pidfile':'/run/docker-eiah-runtime-validation.pid','hosts':['unix:///run/docker-eiah-runtime-validation.sock'],'group':'jusall','bridge':'none','ip':'127.0.0.1','containerd-namespace':'eiah-runtime-validation','containerd-plugins-namespace':'eiah-runtime-validation-plugins'}
def require(ok,code):
 if not ok:raise RuntimeError(code)
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat()
def new_run(prefix):
 ident=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+os.urandom(6).hex()
 path=E/prefix/ident;path.mkdir(parents=True,exist_ok=False,mode=0o700)
 return ident,path
def read(path):return json.loads(Path(path).read_text())
def safe_metadata(value):
 text=json.dumps(value,indent=2)+'\n'
 require(not re.search(r'(?:postgres(?:ql)?|rediss?)://[^\s"]+@|\btok_[A-Za-z0-9_-]{16,}|\bscrypt\$|\beyJ[A-Za-z0-9_-]+\.',text),'SENSITIVE_METADATA_REFUSED')
 return text
def save(path,value,atomic=False,owner=False):
 path=Path(path);text=safe_metadata(value)
 target=path.with_name(path.name+'.tmp-'+os.urandom(16).hex()) if atomic else path
 fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'w') as f:f.write(text);f.flush();os.fsync(f.fileno())
 if owner:os.chown(target,1000,1000)
 if atomic:os.replace(target,path)
def error_code(err):
 return str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else type(err).__name__.upper()

def query_budget(timeout):
 remaining=timeout
 if RUN_DEADLINE is not None:remaining=min(remaining,RUN_DEADLINE-time.monotonic())
 if RUN_BOOTTIME_DEADLINE is not None:
  from renewal import clock
  remaining=min(remaining,RUN_BOOTTIME_DEADLINE-clock())
 require(remaining>=MIN_QUERY_BUDGET,'PROOF_CYCLE_BUDGET_EXCEEDED')
 return remaining

class CommandFailure(RuntimeError):
 def __init__(self,code,diagnostic):self.diagnostic=diagnostic;super().__init__(code)

def capture(args,timeout=12,env=None,cwd=None):
 started=time.monotonic();available=0;stage='command-'+Path(args[0]).name
 child=None;identity=None;cleanup_error=None;cleanup_seconds=0;phase='observer';query_end=None
 try:
  available=query_budget(timeout)
  if RUN_OBSERVER:RUN_OBSERVER(stage,'STARTED')
  limit=query_budget(timeout) # observer IO consumes the same collection budget
  phase='spawn';child=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env,cwd=cwd)
  phase='identity';identity=process(child.pid)
  phase='query';limit=query_budget(timeout) # spawning and identity lookup also consume it
  stdout,stderr=child.communicate(timeout=limit);query_end=time.monotonic()
  query_budget(timeout) # completion after a deadline cannot be approved
  result=subprocess.CompletedProcess(args,child.returncode,stdout,stderr)
  if RUN_OBSERVER:RUN_OBSERVER(stage,'COMPLETE',query_end-started)
  query_budget(timeout) # completion telemetry is not outside the proof budget
  return result
 except Exception as err:
  query_end=query_end if query_end is not None else time.monotonic()
  code='COMMAND_TIMEOUT' if isinstance(err,subprocess.TimeoutExpired) else error_code(err)
  # Reap only this process with a proven identity. This time is NOT proof collection time.
  if child is not None and (isinstance(err,subprocess.TimeoutExpired) or child.poll() is None):
   cleanup_start=time.monotonic()
   try:
    require(identity is not None,'COMMAND_IDENTITY_UNPROVEN')
    terminate(identity,timeout=1)
    require(child.poll() is not None,'COMMAND_STOP_INCOMPLETE')
   except Exception as cleanup:cleanup_error=error_code(cleanup)
   cleanup_seconds=time.monotonic()-cleanup_start
  detail={'query':stage,'stage':phase,'started_monotonic':started,'ended_monotonic':query_end,'duration_seconds':query_end-started,'budget_available_seconds':available,'budget_consumed_seconds':query_end-started,'cleanup_seconds':cleanup_seconds,'cleanup_failure':cleanup_error,'cause':code,'exception_type':type(err).__name__.upper(),'returncode':getattr(child,'returncode',None) if child is not None else None}
  # Never replace the query cause with an observer/cleanup error.
  try:
   if RUN_OBSERVER:RUN_OBSERVER(stage,'FAILED',query_end-started,code,detail)
  except Exception as observer:detail['observer_failure']=error_code(observer)
  raise CommandFailure(cleanup_error or code,detail) from err
def run(args,timeout=12,allowed_codes=(0,)):
 result=capture(args,timeout)
 if result.returncode not in allowed_codes:
  raise CommandFailure('COMMAND_FAILED_'+Path(args[0]).name.upper().replace('-','_'),{'query':'command-'+Path(args[0]).name,'stage':'exit-status','cause':'NONZERO_EXIT','returncode':result.returncode})
 return result.stdout.strip()
def docker(*args):
 if os.geteuid()!=0:
  from managed import installation
  v=installation();require(not v or v['version']!=2,'APPLICATION_DOCKER_API_FORBIDDEN')
 return run(D+list(args),60 if args and args[0] in ['start','stop'] else 12)
def boot():return Path('/proc/sys/kernel/random/boot_id').read_text().strip()
def process(pid):
 try:
  p=Path('/proc')/str(pid);raw=(p/'stat').read_text();tail=raw[raw.rfind(')')+2:].split()
  if tail[0]=='Z':return None
  return {'pid':int(pid),'boot_id':boot(),'start_ticks':tail[19],'uid':p.stat().st_uid,'argv_sha256':hashlib.sha256((p/'cmdline').read_bytes()).hexdigest()}
 except (OSError,ValueError):return None
def alive(record):return bool(record) and process(record['pid'])==record
def open_pidfd(pid):
 if hasattr(os,'pidfd_open'):return os.pidfd_open(pid)
 import ctypes
 require(os.uname().sysname=='Linux' and os.uname().machine=='x86_64','PIDFD_PLATFORM_UNSUPPORTED')
 libc=ctypes.CDLL(None,use_errno=True)
 fd=libc.syscall(434,int(pid),0)
 if fd<0:raise OSError(ctypes.get_errno(),'pidfd_open failed')
 return fd
def signal_pidfd(fd):
 if hasattr(signal,'pidfd_send_signal'):return signal.pidfd_send_signal(fd,signal.SIGTERM)
 import ctypes
 require(os.uname().sysname=='Linux' and os.uname().machine=='x86_64','PIDFD_PLATFORM_UNSUPPORTED')
 libc=ctypes.CDLL(None,use_errno=True)
 rc=libc.syscall(424,int(fd),int(signal.SIGTERM),0,0)
 if rc<0:raise OSError(ctypes.get_errno(),'pidfd_send_signal failed')
def terminate(record,timeout=35):
 require(alive(record),'PROCESS_IDENTITY_CHANGED')
 fd=open_pidfd(record['pid'])
 try:
  require(alive(record),'PROCESS_IDENTITY_CHANGED')
  signal_pidfd(fd)
  end=time.monotonic()+timeout
  while alive(record) and time.monotonic()<end:time.sleep(.1)
  require(not alive(record),'GRACEFUL_STOP_TIMEOUT')
 finally:os.close(fd)
def runtime_processes():
 out=[]
 for f in Path('/proc').glob('[0-9]*/comm'):
  try:
   name=f.read_text().strip()
   if name in ['dockerd','containerd','runc'] or name.startswith('containerd-shim'):out.append({'pid':int(f.parent.name),'comm':name})
  except OSError:pass
 return out
def check_services():
 states={u:run(['/usr/bin/systemctl','is-active',u],timeout=5,allowed_codes=(0,3)) for u in ['docker.service','docker.socket','containerd.service']}
 require(all(s=='inactive' for s in states.values()),'HISTORICAL_SYSTEM_SERVICE_NOT_INACTIVE')
 return states
def listener_lines():
 return run(['/usr/bin/ss','-ltnp']).splitlines()[1:]
def port_lines(ports):
 return [line for line in listener_lines() if any(re.search(r':'+str(p)+r'\s',line.split()[3]+' ') for p in ports)]
def validate_resources(running=None):
 if os.geteuid()!=0:
  from managed import installation
  v=installation()
  if v and v['version']==2:
   value=published_resources()
   if running is not None:require(all(c['running']==running for c in value['containers'].values()),'CONTAINER_STATE_MISMATCH')
   return value
 elif EXPECTED_CONFIG['group']=='root':
  from managed import check_private_socket
  check_private_socket()
 require(docker('info','--format','{{.DockerRootDir}}')==ROOT,'DOCKER_ROOT_MISMATCH')
 require(set(docker('ps','-a','--format','{{.ID}}').splitlines())=={x['id'][:12] for x in ITEMS.values()},'CONTAINER_SET_MISMATCH')
 net=json.loads(docker('network','inspect','eiah-runtime-validation-p1'))[0]
 require(net['Id']==NET and net['Internal'] and not net['EnableIPv6'],'NETWORK_IDENTITY_CHANGED')
 require(net['IPAM']['Config']==[{'Subnet':'172.17.0.0/16','Gateway':'172.17.0.1'}],'SUBNET_CHANGED')
 require(not set(net.get('Containers',{}))-{x['id'] for x in ITEMS.values()},'UNAUTHORIZED_NETWORK_ATTACHMENT')
 result={}
 for name,x in ITEMS.items():
  c=json.loads(docker('inspect',name))[0]
  require(c['Id']==x['id'] and c['Name']=='/'+name,'CONTAINER_IDENTITY_CHANGED')
  if running is not None:require(c['State']['Running']==running,'CONTAINER_STATE_MISMATCH')
  require(c['HostConfig']['RestartPolicy']['Name'] in ['no',''],'RESTART_POLICY_CHANGED')
  require(set(c['NetworkSettings']['Networks'])=={'eiah-runtime-validation-p1'},'ADDITIONAL_NETWORK')
  require(len(c['Mounts'])==1,'MOUNT_SET_CHANGED');m=c['Mounts'][0]
  require(m['Type']=='volume' and m['Name']==x['volume'] and m['Source']==ROOT+'/volumes/'+x['volume']+'/_data' and m['Destination']==x['destination'],'VOLUME_IDENTITY_CHANGED')
  volume=json.loads(docker('volume','inspect',x['volume']))[0]
  require(volume['Driver']=='local' and volume['Mountpoint']==m['Source'] and not volume.get('Options'),'VOLUME_DRIVER_CHANGED')
  image=json.loads(docker('image','inspect',x['image']))[0]
  require(c['Image']==image['Id'] and any(v.endswith('@'+x['digest']) for v in image['RepoDigests']),'IMAGE_IDENTITY_CHANGED')
  for k,values in (c['HostConfig'].get('PortBindings') or {}).items():
   for v in values:require(v['HostIp']=='127.0.0.1','DECLARED_PORT_NOT_LOOPBACK')
  for k,values in (c['NetworkSettings'].get('Ports') or {}).items():
   require(not values,'UNEXPECTED_ACTUAL_DOCKER_PORT_PUBLICATION')
  result[name]={'id':c['Id'],'running':c['State']['Running'],'pid':c['State']['Pid'],'volume':x['volume'],'image_id':image['Id'],'image_digest':x['digest'],'volume_source':m['Source'],'destination':m['Destination'],'port':x['port'],'ip':c['NetworkSettings']['Networks']['eiah-runtime-validation-p1'].get('IPAddress'),'restart_policy':c['HostConfig']['RestartPolicy']['Name'],'actual_published_ports':c['NetworkSettings'].get('Ports') or {}}
 return {'network_id':NET,'internal':True,'subnet':'172.17.0.0/16','containers':result}
def stop_container_safely(name):
 x=ITEMS[name]
 validate_resources()
 c=json.loads(docker('inspect',x['id']))[0]
 if not c['State']['Running']:return
 expected='SIGINT' if name=='eiah-validation-postgres' else 'SIGTERM'
 require(c['Config'].get('StopSignal',expected) in ['',expected],'CONTAINER_STOP_SIGNAL_CHANGED')
 # Send the image's graceful shutdown signal only; never escalate to SIGKILL.
 docker('kill','--signal',expected,x['id'])
 deadline=time.monotonic()+65
 while time.monotonic()<deadline:
  c=json.loads(docker('inspect',x['id']))[0]
  if not c['State']['Running']:
   require(c['State']['ExitCode']==0 and not c['State']['OOMKilled'],'CONTAINER_DID_NOT_EXIT_CLEANLY')
   return
  time.sleep(.4)
 raise RuntimeError('CONTAINER_GRACEFUL_STOP_PENDING_NO_FORCE_KILL')
def read_daemon_state():
 from managed import state_path,read_state
 return read_state() if state_path() else read(LOCAL/'daemon.json')
def daemon_state(max_age=35):
 state=read_daemon_state()
 from managed import installation
 profile=installation()
 if profile and profile['version']==2 and state.get('status')=='READY':validate_protected_proof(state,profile)
 require(state['status']=='READY' and alive(state['supervisor']) and alive(state['daemon']),'CONTROLLED_DAEMON_NOT_READY')
 from renewal import age_valid
 age_valid(state,boot(),max_age)
 require(state['isolation']['status']=='PASS' and not state['isolation'].get('failures') and not state['isolation'].get('pending'),'KERNEL_ISOLATION_NOT_APPROVED')
 return state

def validate_protected_processes(state,profile,boot_id,fresh=True,allow_missing_daemon=False):
 approved={'supervisor':['/usr/bin/python3','-I','-S','-B',profile['release']+'/service.py','supervise'],'daemon':['/usr/bin/dockerd','--config-file',profile['release']+'/daemon.json']}
 for key,args in approved.items():
  if allow_missing_daemon and key=='daemon' and state.get(key) is None:continue
  record=state.get(key,{})
  require(set(record)=={'pid','boot_id','start_ticks','uid','argv_sha256'} and isinstance(record['pid'],int) and not isinstance(record['pid'],bool) and record['pid']>0 and record['uid']==0 and str(record['start_ticks']).isdigit(),'PROOF_PROCESS_IDENTITY_INVALID')
  require(record['boot_id']==boot_id and record['argv_sha256']==hashlib.sha256(b'\0'.join(x.encode() for x in args)+b'\0').hexdigest(),'PROOF_PROCESS_CONTEXT_DIVERGED')
  if fresh:require(alive(record),'CONTROLLED_DAEMON_NOT_READY')
 if state.get('daemon') is not None:require(state['supervisor']['pid']!=state['daemon']['pid'],'PROOF_PROCESS_IDENTITY_INVALID')

def validate_protected_proof(state,profile,fresh=True):
 """Validate one coherent publication; it is not a Docker administration interface."""
 import ipaddress,math
 from renewal import BUDGET,age_valid
 require(state.get('publication_version')==2 and state.get('installation_bundle_sha256')==profile['bundle_sha256'],'PUBLICATION_INSTALLATION_DIVERGED')
 require(re.fullmatch(r'\d{8}T\d{6}Z-[0-9a-f]{12}',state.get('run_id','')) is not None,'PROOF_GENERATION_INVALID')
 require(state.get('proof_generation')==state['run_id'] and re.fullmatch('[0-9a-f]{32}',state.get('proof_cycle_id','')),'PROOF_GENERATION_OR_CYCLE_DIVERGED')
 require(state.get('proof_clock')=='CLOCK_BOOTTIME','PROOF_CLOCK_INVALID')
 start=state.get('proof_started_boottime');end=state.get('proof_completed_boottime')
 require(all(isinstance(x,(int,float)) and not isinstance(x,bool) and math.isfinite(x) for x in [start,end]) and 0<=start<=end and end-start<=BUDGET,'PROOF_INTERVAL_INVALID')
 validate_protected_processes(state,profile,state.get('proof_boot_id'),fresh)
 binding={'generation':state['run_id'],'cycle_id':state['proof_cycle_id'],'boot_id':state['proof_boot_id'],'started_boottime':start}
 current=state.get('resources',{});proof=state.get('isolation',{})
 require(current.get('proof_binding')==binding and proof.get('proof_binding')==binding,'PROOF_BINDING_DIVERGED')
 require(proof.get('status')=='PASS' and proof.get('failures')==[] and proof.get('pending')==[],'KERNEL_ISOLATION_NOT_APPROVED')
 require(set(current)=={'network_id','internal','subnet','containers','proof_binding'} and current['network_id']==NET and current['internal'] is True and current['subnet']=='172.17.0.0/16','NETWORK_IDENTITY_CHANGED')
 require(set(current['containers'])==set(ITEMS),'CONTAINER_SET_MISMATCH')
 images={'eiah-validation-postgres':'sha256:a4e776abbb1b6d9372c661610c6ed8faac9a8f15aa5858e77271b2dcd900950f','eiah-validation-redis':'sha256:7631cf0694bd7ce08b1c4052bef663c5142de1614f0ca75d4966a1ed0b2ba4e4'}
 addresses=[];subnet=ipaddress.IPv4Network('172.17.0.0/16')
 for name,x in ITEMS.items():
  c=current['containers'][name]
  require(set(c)=={'id','running','pid','volume','image_id','ip','restart_policy','actual_published_ports','image_digest','volume_source','destination','port'},'PUBLISHED_CONTAINER_SCHEMA_CHANGED')
  require(c['id']==x['id'] and c['volume']==x['volume'] and c['image_id']==images[name] and c['image_digest']==x['digest'],'PUBLISHED_RESOURCE_IDENTITY_DIVERGED')
  require(c['running'] is True and isinstance(c['pid'],int) and not isinstance(c['pid'],bool) and c['pid']>0 and c['restart_policy'] in ['no',''],'PUBLISHED_CONTAINER_STATE_INVALID')
  require(c['volume_source']==ROOT+'/volumes/'+x['volume']+'/_data' and c['destination']==x['destination'] and c['port']==x['port'],'PUBLISHED_MOUNT_OR_PORT_DIVERGED')
  require(isinstance(c['actual_published_ports'],dict) and not any(c['actual_published_ports'].values()),'UNEXPECTED_ACTUAL_DOCKER_PORT_PUBLICATION')
  try:address=ipaddress.IPv4Address(c['ip'])
  except (ValueError,TypeError):raise RuntimeError('PUBLISHED_IP_INVALID')
  require(address in subnet and address not in [subnet.network_address,subnet.broadcast_address,ipaddress.IPv4Address('172.17.0.1')],'PUBLISHED_IP_OUTSIDE_ALLOWED_HOSTS');addresses.append(address)
 require(len(set(addresses))==len(ITEMS),'PUBLISHED_ENDPOINT_COLLISION')
 require(state.get('system_services')=={'docker.service':'inactive','docker.socket':'inactive','containerd.service':'inactive'},'HISTORICAL_SYSTEM_SERVICE_NOT_INACTIVE')
 if fresh:
  age_valid(state,boot());require(end<=__import__('renewal').clock(),'PROOF_COMPLETION_IN_FUTURE')
 return current

def published_snapshot():
 from managed import installation
 profile=installation();require(profile and profile['version']==2,'PROTECTED_SYSTEM_MODEL_REQUIRED')
 state=daemon_state();current=validate_protected_proof(state,profile)
 endpoints={n:{'container_id':x['id'],'address':current['containers'][n]['ip'],'port':x['port'],'volume':x['volume'],'volume_source':current['containers'][n]['volume_source']} for n,x in ITEMS.items()}
 runtimes=runtime_processes();daemons=[x['pid'] for x in runtimes if x['comm']=='dockerd'];shims=[x['pid'] for x in runtimes if x['comm'].startswith('containerd-shim')]
 require(daemons==[state['daemon']['pid']] and len(shims)==2,'PUBLISHED_RUNTIME_SET_CHANGED')
 from renewal import age_valid
 age_valid(state,boot())
 snapshot={'observed_at':now(),'network_id':NET,'internal':True,'endpoints':endpoints,'dockerd_pids':daemons,'validation_shim_pids':shims,'historical_container_runtime_processes':0,'authority':'ROOT_FULL_PROOF','daemon_run_id':state['run_id'],'proof_cycle_id':state['proof_cycle_id']}
 snapshot.update(snapshot_version=2,installation_bundle_sha256=profile['bundle_sha256'],release=profile['release'],publication_sha256=state['publication_sha256'],boot_id=boot(),proof_started_boottime=state['proof_started_boottime'],proof_completed_boottime=state['proof_completed_boottime'],observed_boottime=__import__('renewal').clock(),proof_limit_seconds=35,isolation={'status':'PASS','failures':[],'pending':[]})
 from managed import digest
 snapshot['snapshot_payload']=json.dumps(snapshot,sort_keys=True,separators=(',',':'),allow_nan=False)
 snapshot['snapshot_sha256']=hashlib.sha256(snapshot['snapshot_payload'].encode()).hexdigest()
 return snapshot

def published_resources():
 from managed import installation
 profile=installation();require(profile and profile['version']==2,'PROTECTED_SYSTEM_MODEL_REQUIRED')
 return validate_protected_proof(daemon_state(),profile)
