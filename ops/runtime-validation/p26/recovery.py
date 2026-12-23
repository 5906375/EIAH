"""Explicit orphan reconciliation only. No adoption; diagnostic performs no writes or signals."""
import os,json,hashlib,stat,subprocess
from pathlib import Path
import common
from common import require,ITEMS,ROOT,NET,EXPECTED_CONFIG
from managed import trusted_bytes,socket_pid,installation,CONTROL
from secure_paths import SecureDirectory

def load_launcher():
 import importlib.util
 spec=importlib.util.spec_from_file_location('p26_launcher',Path(__file__).parent/'resume-docker.py')
 module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module

def sha(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def process_context(pid):
 record=common.process(pid);require(record and set(record)=={'pid','boot_id','start_ticks','uid','argv_sha256'} and record['uid']==0 and record['pid']==pid and str(record['start_ticks']).isdigit() and len(record['argv_sha256'])==64 and record['boot_id']==common.boot(),'DAEMON_IDENTITY_INCOMPLETE')
 proc=Path('/proc')/str(pid)
 exe=os.readlink(proc/'exe');require(exe=='/usr/bin/dockerd','DAEMON_EXECUTABLE_CHANGED')
 approved=trusted_bytes('/usr/bin/dockerd',max_bytes=200000000)
 require(hashlib.sha256((proc/'exe').read_bytes()).digest()==hashlib.sha256(approved).digest(),'DAEMON_EXECUTABLE_DIGEST_CHANGED')
 args=(proc/'cmdline').read_bytes().split(b'\0');require(args[-1:]==[b''],'DAEMON_ARGUMENTS_INVALID');args=[x.decode() for x in args[:-1]]
 v=installation();allowed=[str(common.BASE/'ops/runtime-validation/daemon.json')]
 if v:allowed.append(str(Path(v['release'])/'daemon.json'))
 require(len(args)==3 and args[:2]==['/usr/bin/dockerd','--config-file'] and args[2] in allowed,'DAEMON_CONTEXT_CHANGED')
 config=Path(args[2])
 if config==common.BASE/'ops/runtime-validation/daemon.json':
  # Data only, not executable: pinned traversal with existing user-owned-path protection.
  with SecureDirectory.open_absolute(config.parent) as tree:raw=tree.read_text(config.name)
 else:raw=trusted_bytes(config,private=True).decode()
 expected=dict(EXPECTED_CONFIG,group='jusall') if config==common.BASE/'ops/runtime-validation/daemon.json' else EXPECTED_CONFIG
 require(json.loads(raw)==expected,'DAEMON_CONFIG_CHANGED')
 namespaces={}
 for name in ['mnt','net','pid','user']:
  namespaces[name]=os.readlink(proc/'ns'/name)
  require(namespaces[name]==os.readlink(Path('/proc/1/ns')/name),'DAEMON_NAMESPACE_CHANGED')
 run=Path('/run')
 with SecureDirectory.open_absolute(run,owner_uid=0) as tree:
  # PID file is public root metadata; read without write/chown, pinned fd.
  fd=os.open('docker-eiah-runtime-validation.pid',os.O_RDONLY|os.O_NOFOLLOW,dir_fd=tree.fd)
  try:
   s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PIDFILE_UNTRUSTED')
   require(os.read(fd,64).decode().strip()==str(pid),'PIDFILE_MISMATCH')
  finally:os.close(fd)
  s=os.stat('docker-eiah-runtime-validation.sock',dir_fd=tree.fd,follow_symlinks=False)
  require(stat.S_ISSOCK(s.st_mode) and s.st_uid==0 and not s.st_mode&0o002,'SOCKET_UNTRUSTED')
 s=os.lstat(EXPECTED_CONFIG['exec-root']);require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077,'EXEC_ROOT_UNTRUSTED')
 require(socket_pid()==pid,'SOCKET_PID_MISMATCH')
 return {'process':record,'executable_sha256':hashlib.sha256(approved).hexdigest(),'argv':args,'config_sha256':hashlib.sha256(raw.encode()).hexdigest(),'namespaces':namespaces,'exec_root_inode':s.st_ino}

def lock_identity(require_held=False):
 path=Path('/run/eiah-runtime-validation-p26.lock');s=path.lstat()
 require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'ROOT_LOCK_UNTRUSTED')
 key=(os.major(s.st_dev),os.minor(s.st_dev),s.st_ino);held=False
 for line in Path('/proc/locks').read_text().splitlines():
  t=line.split()
  if len(t)<6 or t[1]=='->':continue
  parts=t[5].split(':')
  if len(parts)==3 and (int(parts[0],16),int(parts[1],16),int(parts[2]))==key:
   require(int(t[4])==os.getpid(),'ROOT_LOCK_BUSY');held=True
 require(not require_held or held,'ROOT_LOCK_NOT_HELD')
 return {'device':s.st_dev,'inode':s.st_ino}

def snapshot():
 """Privileged protected caller required by entry. Read-only even before installation."""
 require(os.geteuid()==0,'ROOT_REQUIRED')
 lock=lock_identity()
 pids=[];supervisors=[]
 for f in Path('/proc').glob('[0-9]*/comm'):
  try:
   pid=int(f.parent.name);comm=f.read_text().strip()
   if comm=='dockerd':pids.append(pid)
   if pid!=os.getpid() and (comm.startswith('python') or comm=='python3'):
    args=(f.parent/'cmdline').read_bytes().split(b'\0')
    if any(x.endswith(b'/resume-docker.py') or x.endswith(b'/service.py') for x in args) and f.parent.stat().st_uid==0:supervisors.append(pid)
  except (FileNotFoundError,ProcessLookupError):continue
 require(not supervisors,'VALID_OR_UNKNOWN_SUPERVISOR_PRESENT')
 require(len(pids)==1,'UNKNOWN_OR_MULTIPLE_DAEMONS')
 context=process_context(pids[0]);resources=common.validate_resources();launcher=load_launcher()
 disk=launcher.disk_identity();historic=launcher.historic();services=common.check_services()
 require(set(common.docker('network','ls','--format','{{.Name}}').splitlines())=={'host','none','eiah-runtime-validation-p1'},'UNEXPECTED_NETWORK_SET')
 require(set(common.docker('volume','ls','--format','{{.Name}}').splitlines())=={v['volume'] for v in ITEMS.values()},'UNEXPECTED_VOLUME_SET')
 require(set(common.docker('image','ls','--no-trunc','--format','{{.ID}}').splitlines())=={v['image_id'] for v in resources['containers'].values()},'UNEXPECTED_IMAGE_SET')
 # containerd/shims must be from this daemon's exec-root and fixed namespaces/IDs.
 runtimes=[];containerd_count=0;shim_ids=[]
 for item in common.runtime_processes():
  pid=item['pid'];proc=Path('/proc')/str(pid);args=(proc/'cmdline').read_bytes().decode().split('\0')
  if item['comm']=='dockerd':require(pid==pids[0],'CONCURRENT_DAEMON')
  elif item['comm']=='containerd':
   containerd_count+=1
   raw=' '.join(args);require(EXPECTED_CONFIG['exec-root']+'/' in raw,'CONTAINERD_CONTEXT_CHANGED')
  elif item['comm'].startswith('containerd-shim'):
   shim_ids.extend(v['id'] for v in ITEMS.values() if v['id'] in args)
   require('eiah-runtime-validation' in args and any(v['id'] in args for v in ITEMS.values()),'UNEXPECTED_SHIM')
  else:raise RuntimeError('UNEXPECTED_CONTAINER_RUNTIME')
  runtimes.append(item)
 require(containerd_count==1 and sorted(shim_ids)==sorted(v['id'] for v in resources['containers'].values() if v['running']),'RUNTIME_PROCESS_SET_CHANGED')
 immutable={name:{k:v[k] for k in ['id','volume','image_id','restart_policy','actual_published_ports']} for name,v in resources['containers'].items()}
 binding={'lock':lock,'context':context,'disk':disk,'historical':historic,'resources':{'network_id':resources['network_id'],'internal':resources['internal'],'subnet':resources['subnet'],'containers':immutable},'services':services}
 return {'information_class':'INTERNAL','status':'ORPHANED_DAEMON','binding':binding,'expected_sha256':sha(binding),'running':{n:v['running'] for n,v in resources['containers'].items()},'runtime_processes':runtimes,'isolation':'NOT_EVALUATED','recovery_required':True}

def ordered_recovery(expected,inspect=snapshot,stop=None,terminate=None,record=None):
 """Callbacks permit offline testing; real entry holds the shared root lock throughout."""
 stop=stop or common.stop_container_safely;terminate=terminate or common.terminate
 record=record or (lambda v:None)
 initial=inspect();require(initial['expected_sha256']==expected,'RECOVERY_AUTHORITY_DIVERGED')
 running=dict(initial['running']);binding=initial['binding'];events=[]
 record({'stage':'recovery-authority','status':'VERIFIED','expected_sha256':expected,'binding':binding})
 def revalidate():
  current=inspect();require(current['binding']==binding,'RECOVERY_IDENTITY_DIVERGED')
  require(current['running']==running,'RECOVERY_CONTAINER_STATE_DIVERGED');return current
 try:
  for name in ['eiah-validation-postgres','eiah-validation-redis']:
   revalidate()
   if running[name]:stop(name);running[name]=False
   revalidate();events.append(name+'-stopped');record({'stage':events[-1],'status':'COMPLETE'})
  revalidate();terminate(binding['context']['process'],timeout=45)
  require(not common.alive(binding['context']['process']),'DAEMON_STOP_INCOMPLETE')
  require(not Path('/run/docker-eiah-runtime-validation.sock').exists() and not Path('/run/docker-eiah-runtime-validation.pid').exists(),'DAEMON_FILES_REMAIN_REQUIRE_REVIEW')
  launcher=load_launcher();require(launcher.historic()==binding['historical'],'HISTORICAL_STATE_CHANGED')
  require(launcher.disk_identity()==binding['disk'],'PERSISTENT_RESOURCE_IDENTITY_CHANGED')
  require(not common.runtime_processes(),'RUNTIME_PROCESSES_REMAIN')
  record({'stage':'recovery','status':'STOPPED','resources_preserved':True,'forced_kill':False})
  return {'status':'STOPPED','resources_preserved':True,'forced_kill':False}
 except Exception as err:
  import re
  record({'stage':'recovery','status':'STOP_INCOMPLETE','code':str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else type(err).__name__.upper(),'completed':events,'forced_kill':False});raise


def invoker_process(pid):
 """Read one stable process identity, including parent and execution context. No signals."""
 import managed
 first=common.process(pid);require(first is not None,'INVOKER_PROCESS_UNAVAILABLE')
 proc=Path('/proc')/str(pid)
 def parent():
  raw=(proc/'stat').read_text();tail=raw[raw.rfind(')')+2:].split()
  require(tail[0] not in ['Z','X','x'] and tail[19]==first['start_ticks'],'INVOKER_PROCESS_CHANGED')
  return int(tail[1])
 ppid=parent();raw=(proc/'cmdline').read_bytes()
 require(raw.endswith(b'\0') and hashlib.sha256(raw).hexdigest()==first['argv_sha256'],'INVOKER_ARGUMENTS_CHANGED')
 argv=raw.split(b'\0')[:-1];require(argv and all(argv),'INVOKER_ARGUMENTS_INVALID')
 comm=(proc/'comm').read_text().strip();exe=os.readlink(proc/'exe')
 executable=managed.metadata_identity((proc/'exe').stat())
 groups=tuple((proc/'cgroup').read_text().splitlines());require(bool(groups),'INVOKER_CGROUP_UNAVAILABLE')
 for line in groups:
  fields=line.split(':',2)
  require(len(fields)==3 and fields[0].isdigit() and fields[2].startswith('/') and not any(x in ['.','..'] for x in Path(fields[2]).parts),'INVOKER_CGROUP_INVALID')
 namespaces={name:os.readlink(proc/'ns'/name) for name in ['pid','user']}
 require(common.process(pid)==first and parent()==ppid and (proc/'comm').read_text().strip()==comm,'INVOKER_PROCESS_CHANGED')
 require((proc/'cgroup').read_text().splitlines()==list(groups) and os.readlink(proc/'exe')==exe and managed.metadata_identity((proc/'exe').stat())==executable,'INVOKER_CONTEXT_CHANGED')
 require(all(os.readlink(proc/'ns'/name)==value for name,value in namespaces.items()),'INVOKER_NAMESPACE_CHANGED')
 return {'identity':first,'ppid':ppid,'argv':argv,'comm':comm,'exe':exe,'exe_identity':executable,'cgroups':groups,'namespaces':namespaces}

def invoker_executable(value,path):
 """Bind the process image to a trusted root-owned system executable, not comm/argv[0]."""
 import managed
 expected=Path(path).resolve(strict=True)
 trusted_bytes(expected,gid=0,stable=True,max_bytes=200000000)
 s=expected.stat()
 return (value['exe']==str(expected) and stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and s.st_nlink==1 and not s.st_mode&0o022 and value['exe_identity']==managed.metadata_identity(s))

def proven_invoker(pid,comm,args):
 """Only a stable sudo ancestor invoking this exact protected command may be excluded."""
 import managed,re
 try:
  require(pid!=os.getpid(),'INVOKER_IS_SELF')
  profile=installation();require(profile and profile['version']==2 and Path(__file__).parent==Path(profile['release']),'INVOKER_PROTECTED_CONTEXT_REQUIRED')
  own=invoker_process(os.getpid());identity=own['identity']
  require(identity['uid']==0 and identity['boot_id']==common.boot() and invoker_executable(own,'/usr/bin/python3'),'INVOKER_PYTHON_UNPROVEN')
  command=[b'/usr/bin/python3',b'-I',b'-S',b'-B',str(Path(profile['release'])/'service.py').encode()]
  require(own['argv'][:5]==command,'INVOKER_COMMAND_DIVERGED')
  action=own['argv'][5:]
  require(action in [[b'supervise'],[b'diagnose-recovery'],[b'diagnose-reconciliation']] or len(action)==3 and action[0] in [b'recover',b'reconcile-stopped'] and action[1]==b'--expected-sha256' and re.fullmatch(b'[0-9a-f]{64}',action[2]),'INVOKER_ACTION_UNPROVEN')
  def outside_units(value):
   return all(not any(part in [managed.INFRA_UNIT,managed.APP_UNIT] for part in Path(line.split(':',2)[2]).parts) for line in value['cgroups'])
  require(outside_units(own),'INVOKER_MANAGED_CGROUP')
  chain=[own];seen={os.getpid()};parent=own['ppid']
  for _ in range(32):
   require(parent>1 and parent not in seen,'INVOKER_ANCESTRY_UNPROVEN');seen.add(parent)
   value=invoker_process(parent);record=value['identity']
   require(record['uid']==0 and record['boot_id']==identity['boot_id'] and value['namespaces']==own['namespaces'] and outside_units(value),'INVOKER_CONTEXT_DIVERGED')
   require(invoker_executable(value,'/usr/bin/sudo') and value['argv'][0] in [b'sudo',b'/usr/bin/sudo'] and value['argv'][1:]==own['argv'],'INVOKER_SUDO_UNPROVEN')
   chain.append(value)
   if parent==pid:
    require(value['comm']==comm and value['argv']==args[:-1] and args[-1:]==[b''],'INVOKER_OBSERVATION_CHANGED')
    require(all(invoker_process(item['identity']['pid'])==item for item in chain) and common.boot()==identity['boot_id'],'INVOKER_CHAIN_CHANGED')
    return True
   parent=value['ppid']
  return False
 except (OSError,RuntimeError,ValueError,KeyError,IndexError,TypeError,UnicodeError):
  return False


def no_runtime_activity():
 """Read-only physical gate, also usable before an initial inert publication."""
 import managed
 require(os.geteuid()==0,'ROOT_REQUIRED')
 require(not common.runtime_processes(),'RUNTIME_PROCESSES_REMAIN')
 for endpoint in ['/run/docker-eiah-runtime-validation.sock','/run/docker-eiah-runtime-validation.pid','/run/docker.sock','/run/docker.pid','/run/containerd/containerd.sock']:
  require(not os.path.lexists(endpoint),'DAEMON_ENDPOINT_REMAINS')
 require(not common.port_lines([15433,16379,8080,5173]),'RUNTIME_LISTENERS_REMAIN')
 require(not managed.application_processes(),'APPLICATION_PROCESS_REMAINS')
 for p in Path('/proc').iterdir():
  if not p.name.isdecimal() or int(p.name)==os.getpid():continue
  try:
   comm=(p/'comm').read_text().strip();args=(p/'cmdline').read_bytes().split(b'\0')
   require(comm not in ['postgres','redis-server'] and (not any(x.endswith((b'/resume-docker.py',b'/service.py')) for x in args) or proven_invoker(int(p.name),comm,args)),'BANK_OR_SUPERVISOR_REMAINS')
  except (FileNotFoundError,ProcessLookupError):continue
 common.check_services()
 return True

def stopped_snapshot(allow_current_supervisor=False):
 """Root read-only evidence for reconciliation. Never starts Docker to inspect stopped disks."""
 import managed
 require(os.geteuid()==0,'ROOT_REQUIRED');v=installation();require(v and v['version']==2,'PROTECTED_SYSTEM_MODEL_REQUIRED')
 lock=lock_identity();publication=managed.read_state()
 incident=publication.get('pending_incident',publication.get('stopped_incident',publication))
 require(incident.get('status') in ['STOPPING','READY','STARTING'],'STOPPED_INCIDENT_REQUIRED')
 require(incident.get('publication_sha256')==managed.digest({k:x for k,x in incident.items() if k!='publication_sha256'}),'INCIDENT_PUBLICATION_INTEGRITY_FAILED')
 old=v if incident['installation_bundle_sha256']==v['bundle_sha256'] else dict(v,bundle_sha256=incident['installation_bundle_sha256'],release='/usr/local/lib/eiah-runtime-validation/releases/'+incident['installation_bundle_sha256'])
 m=managed.manifest(old);require(m['files']['daemon.json']==incident.get('daemon_config_sha256'),'INCIDENT_CONFIG_DIVERGED')
 if incident.get('startup_approved') is False:
  required={'information_class','status','run_id','observed_at','supervisor','daemon','startup_boot_id','startup_approved','isolation','on_disk_before','system_services','evidence','publication_version','installation_bundle_sha256','daemon_config_sha256','publication_sha256'}
  require(set(incident)==required and incident.get('status') in ['STARTING','STOPPING'] and incident.get('isolation')=={'status':'NOT_APPROVED'},'STARTUP_INCIDENT_SCHEMA_DIVERGED')
  import re
  require(re.fullmatch(r'\d{8}T\d{6}Z-[0-9a-f]{12}',incident.get('run_id','')) is not None,'STARTUP_GENERATION_INVALID')
  common.validate_protected_processes(incident,old,incident['startup_boot_id'],fresh=False,allow_missing_daemon=True)
 else:common.validate_protected_proof(incident,old,fresh=False) # historical identity only; never current approval
 private_raw=managed.runtime_private_bytes(CONTROL/'private/daemon.json',reader=trusted_bytes);private=json.loads(private_raw)
 fields={'publication_version','installation_bundle_sha256','daemon_config_sha256','publication_sha256'}
 if private.get('status')=='STOPPED':
  require(private.get('stopped_incident')==incident and private.get('physical_stop',{}).get('verified') is True,'PRIVATE_STOP_RECORD_DIVERGED')
 else:require(private=={k:x for k,x in incident.items() if k not in fields},'PRIVATE_PUBLIC_INCIDENT_DIVERGED')
 ident=incident['run_id'];evidence=CONTROL/'evidence/daemon-runs'/ident
 require(incident.get('evidence')==str(evidence),'INCIDENT_EVIDENCE_PATH_DIVERGED')
 before_raw=managed.runtime_private_bytes(evidence/'before.json',reader=trusted_bytes);before=json.loads(before_raw)
 require(before.get('on_disk')==incident.get('on_disk_before'),'INCIDENT_RESOURCE_BASELINE_DIVERGED')
 no_runtime_activity()
 app=managed.application_quiescence()
 infra=managed.unit_observation(managed.INFRA_UNIT);f=infra['fields'];members=infra['cgroup_members']
 own=common.process(os.getpid())
 current=allow_current_supervisor and own==incident.get('supervisor') and own is not None
 if current:
  require(f['MainPID']==str(os.getpid()) and f['ControlPID']=='0' and f['ActiveState'] in ['active','deactivating'] and set(members)<={os.getpid()},'INFRA_SUPERVISOR_IDENTITY_DIVERGED')
  require(not any(row[2]!='stop' for row in infra['jobs']),'INFRA_CONCURRENT_TRANSITION')
 else:require(f['MainPID']==f['ControlPID']=='0' and f['ActiveState'] in ['inactive','failed'] and not members and not infra['jobs'],'INFRA_NOT_QUIESCENT')
 launcher=load_launcher();disk=launcher.disk_identity();historical=launcher.historic()
 require(disk==before['on_disk'] and historical==before['historical'],'STOPPED_RESOURCE_BASELINE_DIVERGED')
 for name,x in ITEMS.items():
  raw=trusted_bytes(Path(ROOT)/'containers'/x['id']/'config.v2.json',private=True,stable=True)
  c=json.loads(raw);state=c.get('State',{})
  require(c.get('ID')==x['id'] and c.get('Name')=='/'+name and c.get('Image')==before['on_disk'][name].get('image_id'),'STOPPED_CONTAINER_IDENTITY_DIVERGED')
  require(state.get('Running') is False and state.get('Paused') is False and state.get('Restarting') is False and state.get('Pid')==0 and state.get('ExitCode')==0 and state.get('OOMKilled') is False,'STOPPED_CONTAINER_STATE_UNPROVEN')
 services=common.check_services()
 require(installation()==v,'INSTALLATION_CHANGED_DURING_RECONCILIATION')
 require(managed.read_state()==publication,'PUBLICATION_CHANGED_DURING_RECONCILIATION')
 require(managed.runtime_private_bytes(CONTROL/'private/daemon.json',reader=trusted_bytes)==private_raw,'PRIVATE_STATE_CHANGED_DURING_RECONCILIATION')
 require(lock_identity()==lock,'ROOT_LOCK_IDENTITY_CHANGED')
 binding={'installation':v,'boot_id':common.boot(),'lock':lock,'incident_publication_sha256':incident['publication_sha256'],'incident_before_sha256':hashlib.sha256(before_raw).hexdigest(),'disk':disk,'historical':historical,'services':services}
 return {'information_class':'INTERNAL','status':'PHYSICALLY_STOPPED','binding':binding,'expected_sha256':sha(binding),'incident':incident,'published_status':publication['status'],'application':app['state'],'isolation':'NOT_APPROVED','publication':publication}

def reconcile_stopped(expected,inspect=None,write=None,record=None):
 """Caller holds root lock. Recheck authority immediately before either protected write."""
 import managed
 inspect=inspect or stopped_snapshot;write=write or managed.write_stopped;record=record or (lambda v:None)
 initial=inspect();require(initial['expected_sha256']==expected,'RECONCILIATION_AUTHORITY_DIVERGED')
 publication=initial['publication']
 previous=publication.get('physical_stop',{})
 if publication.get('status')=='STOPPED' and previous.get('verified') is True and previous.get('binding_sha256')==expected:
  require(inspect()['binding']==initial['binding'],'RECONCILIATION_IDENTITY_DIVERGED')
  return {'status':'ALREADY_STOPPED','resources_preserved':True,'publication_coherent':True,'forced_kill':False}
 record({'stage':'reconciliation-authority','status':'VERIFIED','expected_sha256':expected,'binding':initial['binding'],'previous_publication':publication})
 require(inspect()['binding']==initial['binding'],'RECONCILIATION_IDENTITY_DIVERGED')
 value={'information_class':'INTERNAL','status':'STOPPED','run_id':initial['incident']['run_id'],'observed_at':common.now(),'isolation':{'status':'NOT_APPROVED'},'stopped_incident':initial['incident'],'physical_stop':{'verified':True,'binding_sha256':expected,'boot_id':initial['binding']['boot_id']}}
 try:
  write(value)
  final=inspect();require(final['binding']==initial['binding'] and final['publication']['status']=='STOPPED','STOPPED_PUBLICATION_UNCONFIRMED')
  record({'stage':'reconciliation','status':'STOPPED','resources_preserved':True,'publication_coherent':True})
 except Exception as err:
  record({'stage':'reconciliation','status':'PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE','code':common.error_code(err),'expected_sha256':expected,'physical_stop_previously_verified':True})
  raise RuntimeError('PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE') from err
 return {'status':'STOPPED','resources_preserved':True,'publication_coherent':True,'forced_kill':False}
