"""Protected validation profile. V2 never delegates administration to the application."""
import os,stat,json,hashlib,socket,struct,fcntl,re,errno,time
from pathlib import Path
REGISTRY=Path('/etc/eiah-runtime-validation/installation.json')
CONTROL=Path('/var/lib/eiah-runtime-validation-supervisor')
PUBLIC=CONTROL/'public'
APP_UNIT='eiah-runtime-validation-app.service'
INFRA_UNIT='eiah-runtime-validation-infra.service'
CODE=('common.py','isolation.py','isolation_diagnostic.py','secure_paths.py','renewal.py','managed.py','recovery.py','service.py','resume-docker.py')

def require(ok,code):
 if not ok:raise RuntimeError(code)

def digest(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()

def no_access_acl(path):
 try:acl=os.getxattr(path,'system.posix_acl_access',follow_symlinks=False) if not isinstance(path,int) else os.getxattr(path,'system.posix_acl_access')
 except OSError as e:
  if e.errno in [errno.ENODATA,errno.ENOTSUP]:return
  raise
 require(not acl,'UNEXPECTED_ACCESS_ACL')

def trusted_bytes(path,owner=0,private=False,max_bytes=1000000,exact_mode=None,gid=None,stable=False,directory_rules=None,strict_acl=False):
 """Pinned no-follow descriptors; strict publication reads also reject ACLs and in-place races."""
 path=Path(path);require(path.is_absolute(),'TRUSTED_ABSOLUTE_PATH_REQUIRED')
 fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:
  # Path-only parents need search permission; ACL/read operations remain on the final read fd.
  current=Path('/')
  for part in path.parts[1:-1]:
   n=os.open(part,os.O_PATH|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=fd);s=os.fstat(n)
   if not stat.S_ISDIR(s.st_mode) or s.st_uid!=owner or s.st_mode&0o022:os.close(n);raise RuntimeError('UNTRUSTED_PARENT')
   current=current/part
   if directory_rules and current in directory_rules:
    try:check_runtime_directory(n,*directory_rules[current])
    except BaseException:os.close(n);raise
   os.close(fd);fd=n
  n=os.open(path.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=fd)
  try:
   s=os.fstat(n);require(stat.S_ISREG(s.st_mode) and s.st_uid==owner and s.st_nlink==1 and not s.st_mode&0o022,'UNTRUSTED_FILE')
   if private:require(not s.st_mode&0o077,'PRIVATE_FILE_REQUIRED')
   if exact_mode is not None:require(stat.S_IMODE(s.st_mode)==exact_mode,'PUBLICATION_MODE_CHANGED')
   if gid is not None:require(s.st_gid==gid,'PUBLICATION_GROUP_CHANGED')
   if strict_acl:no_runtime_acl(n)
   elif stable:no_access_acl(n)
   data=bytearray()
   while len(data)<=max_bytes:
    chunk=os.read(n,min(8192,max_bytes+1-len(data)))
    if not chunk:break
    data.extend(chunk)
   require(len(data)<=max_bytes,'TRUSTED_FILE_TOO_LARGE')
   if stable:
    after=os.fstat(n);keys=['st_dev','st_ino','st_mode','st_uid','st_gid','st_nlink','st_size','st_mtime_ns','st_ctime_ns']
    require(all(getattr(s,k)==getattr(after,k) for k in keys),'PUBLICATION_CHANGED_DURING_READ')
   if strict_acl:
    no_runtime_acl(n)
    require(metadata_identity(s)==metadata_identity(os.stat(path.name,dir_fd=fd,follow_symlinks=False)),'PUBLICATION_CHANGED_DURING_READ')
    if directory_rules and path.parent in directory_rules:check_runtime_directory(fd,*directory_rules[path.parent])
   return bytes(data)
  finally:os.close(n)
 finally:os.close(fd)

# Runtime-private metadata is root-owned and not group-readable. GID is resource-specific.
RUNTIME_METADATA_GID=1000

def metadata_identity(s):
 return tuple(getattr(s,k) for k in ['st_dev','st_ino','st_mode','st_uid','st_gid','st_nlink','st_size','st_mtime_ns','st_ctime_ns'])

def no_runtime_acl(fd,directory=False):
 for name in ['system.posix_acl_access']+(['system.posix_acl_default'] if directory else []):
  try:value=os.getxattr('/proc/self/fd/'+str(fd),name) if directory else os.getxattr(fd,name)
  except OSError as err:
   if err.errno==errno.ENODATA:continue
   raise RuntimeError('RUNTIME_ACL_QUERY_UNAVAILABLE') from err
  require(not value,'RUNTIME_EXTENDED_ACL_REFUSED')

def runtime_directory_rules(path):
 path=Path(path);require(path.is_absolute() and '..' not in path.parts,'RUNTIME_METADATA_PATH_REFUSED')
 rules={CONTROL:(0o751,0)}
 if path==CONTROL/'private':rules[path]=(0o700,0);return rules
 base=CONTROL/'evidence';runs=base/'daemon-runs'
 require(path in [base,runs] or path.parent==runs and re.fullmatch(r'\d{8}T\d{6}Z-[0-9a-f]{12}',path.name),'RUNTIME_METADATA_PATH_REFUSED')
 rules[base]=(0o700,0)
 if path!=base:rules[runs]=(0o700,RUNTIME_METADATA_GID)
 if path not in [base,runs]:rules[path]=(0o700,RUNTIME_METADATA_GID)
 return rules

def check_runtime_directory(fd,mode,gid):
 s=os.fstat(fd)
 require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and s.st_gid==gid and stat.S_IMODE(s.st_mode)==mode,'RUNTIME_DIRECTORY_METADATA_CHANGED')
 no_runtime_acl(fd,directory=True)
 require(metadata_identity(s)==metadata_identity(os.fstat(fd)),'RUNTIME_DIRECTORY_CHANGED_DURING_READ')

def runtime_directory(tree,path):
 rules=runtime_directory_rules(path);mode,gid=rules[Path(path)]
 check_runtime_directory(tree.fd,mode,gid);return tree

def runtime_private_bytes(path,reader=None):
 path=Path(path)
 private=path.parent==CONTROL/'private' and path.name in ['daemon.json','renewal.json']
 before=path.name=='before.json' and path.parent.parent==CONTROL/'evidence/daemon-runs'
 require(private or before,'RUNTIME_METADATA_FILE_REFUSED')
 rules=runtime_directory_rules(path.parent)
 return (reader or trusted_bytes)(path,private=True,exact_mode=0o600,gid=RUNTIME_METADATA_GID,stable=True,directory_rules=rules,strict_acl=True)

def runtime_write(tree,path,name,text,atomic=False):
 """Reuse the protected writer; no owner/group migration of an existing target."""
 runtime_directory(tree,path)
 target=Path(path)/name
 if target.parent==CONTROL/'private' or name=='before.json':
  try:runtime_private_bytes(target)
  except FileNotFoundError:pass
 tree.write_text(name,text,atomic=atomic)
 if target.parent==CONTROL/'private' or name=='before.json':
  require(runtime_private_bytes(target)==text.encode(),'RUNTIME_WRITE_READBACK_DIVERGED')

def manifest_path(ident):return REGISTRY.parent/'bundles'/(ident+'.json')

def manifest(v):
 try:raw=trusted_bytes(manifest_path(v['bundle_sha256']),exact_mode=0o644,gid=0,stable=True)
 except FileNotFoundError:raise RuntimeError('INSTALLATION_MANIFEST_MISSING')
 require(hashlib.sha256(raw).hexdigest()==v['bundle_sha256'],'INSTALLATION_MANIFEST_DIVERGED')
 m=json.loads(raw)
 require(set(m)=={'version','files','unit_templates','daemon_config'} and m['version']==2,'INSTALLATION_MANIFEST_INVALID')
 require(set(m['files'])==set(CODE)|{'daemon.json'} and all(isinstance(h,str) and re.fullmatch('[0-9a-f]{64}',h) for h in m['files'].values()),'INSTALLATION_CLOSURE_CHANGED')
 require(set(m['unit_templates'])=={APP_UNIT,INFRA_UNIT} and all(isinstance(s,str) for s in m['unit_templates'].values()),'INSTALLATION_UNITS_CHANGED')
 from common import EXPECTED_CONFIG
 require(m['daemon_config']==dict(EXPECTED_CONFIG,group='root'),'PROTECTED_DAEMON_CONFIG_CHANGED')
 config=(json.dumps(m['daemon_config'],sort_keys=True,indent=2)+'\n').encode()
 require(hashlib.sha256(config).hexdigest()==m['files']['daemon.json'],'PROTECTED_CONFIG_DIGEST_CHANGED')
 return m

def installation():
 try:raw=trusted_bytes(REGISTRY)
 except FileNotFoundError:
  require(not os.path.lexists(REGISTRY.parent) and not os.path.lexists(CONTROL),'INSTALLATION_INCOMPLETE')
  return None
 v=json.loads(raw)
 require(isinstance(v,dict) and type(v.get('version')) is int,'INSTALLATION_VERSION_INVALID')
 if set(v)=={'version','disabled','previous_release'}:
  require(v['version'] in [1,2] and v['disabled'] is True and isinstance(v['previous_release'],str) and re.fullmatch('[0-9a-f]{64}',v['previous_release']),'DISABLED_PROFILE_INVALID')
  if v['version']==2:raise RuntimeError('INSTALLATION_DISABLED')
  require(not os.path.lexists(manifest_path(v['previous_release'])),'LEGACY_DISABLE_DOWNGRADE_FORBIDDEN')
  if os.path.lexists(PUBLIC/'daemon.json'):require(json.loads(trusted_bytes(PUBLIC/'daemon.json')).get('publication_version')!=2,'LEGACY_DISABLE_DOWNGRADE_FORBIDDEN')
  return None
 require(set(v)=={'version','release','bundle_sha256','base','uid','gid'},'INSTALLATION_SCHEMA_CHANGED')
 require(v['version'] in [1,2] and v['base']=='/home/jusall/projects/EIAH_RUNTIME_VALIDATION' and v['uid']==1000 and v['gid']==1000,'INSTALLATION_POLICY_CHANGED')
 require(isinstance(v['bundle_sha256'],str) and re.fullmatch('[0-9a-f]{64}',v['bundle_sha256']),'INSTALLATION_DIGEST_INVALID')
 require(Path(v['release'])==Path('/usr/local/lib/eiah-runtime-validation/releases')/v['bundle_sha256'],'RELEASE_PATH_CHANGED')
 if v['version']==1:
  require(not os.path.lexists(manifest_path(v['bundle_sha256'])),'LEGACY_PROFILE_POINTS_TO_PROTECTED_V2')
  if os.path.lexists(PUBLIC/'daemon.json'):
   legacy=json.loads(trusted_bytes(PUBLIC/'daemon.json'))
   require(legacy.get('publication_version')!=2,'LEGACY_MODEL_DOWNGRADE_FORBIDDEN')
 if v['version']==2:
  require(trusted_bytes(REGISTRY,exact_mode=0o644,gid=0,stable=True)==raw,'INSTALLATION_CHANGED_DURING_READ')
  manifest(v)
 return v

def state_path():return PUBLIC/'daemon.json' if installation() else None

def read_state():
 v=installation();require(v is not None,'PROTECTED_INSTALLATION_REQUIRED')
 try:raw=trusted_bytes(PUBLIC/'daemon.json',exact_mode=0o640,gid=1000,stable=True) if v['version']==2 else trusted_bytes(PUBLIC/'daemon.json')
 except FileNotFoundError:
  if v['version']==2:raise RuntimeError('PROTECTED_PUBLICATION_MISSING')
  raise
 value=json.loads(raw)
 if v['version']==1:require(value.get('publication_version')!=2,'LEGACY_MODEL_DOWNGRADE_FORBIDDEN')
 if v['version']==2:
  require(value.get('publication_version')==2 and value.get('installation_bundle_sha256')==v['bundle_sha256'],'PUBLICATION_INSTALLATION_DIVERGED')
  unsigned={k:x for k,x in value.items() if k!='publication_sha256'}
  require(value.get('publication_sha256')==digest(unsigned),'PUBLICATION_INTEGRITY_FAILED')
  require(value.get('daemon_config_sha256')==manifest(v)['files']['daemon.json'],'PUBLICATION_CONFIG_DIVERGED')
  if value.get('status')=='READY':
   from common import validate_protected_proof
   validate_protected_proof(value,v,fresh=False)
 return value

def publish(value):
 from common import safe_metadata,validate_protected_proof
 from secure_paths import SecureDirectory
 v=installation();require(v is not None,'PROTECTED_INSTALLATION_REQUIRED');value=dict(value)
 value.pop('publication_sha256',None)
 if v['version']==2 and value.get('installation_state')=='INSTALLED_NOT_STARTED':
  try:previous=json.loads(trusted_bytes(PUBLIC/'daemon.json',exact_mode=0o640,gid=1000,stable=True))
  except FileNotFoundError:previous=None
  if previous is not None:
   require(previous.get('publication_sha256')==digest({k:x for k,x in previous.items() if k!='publication_sha256'}),'PREVIOUS_PUBLICATION_INTEGRITY_FAILED')
   if previous.get('status')!='STOPPED':
    incident=previous.get('pending_incident',previous)
    value.update(status='STOPPING',installation_state='INSTALLED_AWAITING_RECONCILIATION',run_id=incident.get('run_id'),pending_incident=incident)
  if value.get('status')=='STOPPED':
   from recovery import no_runtime_activity,lock_identity
   lock_identity(require_held=True);no_runtime_activity()
 if v['version']==2 and value.get('status')=='STOPPED' and value.get('installation_state')!='INSTALLED_NOT_STARTED':
  require(value.get('physical_stop',{}).get('verified') is True,'PHYSICAL_STOP_PROOF_REQUIRED')
  from recovery import stopped_snapshot
  proof=stopped_snapshot(allow_current_supervisor=True)
  require(proof['expected_sha256']==value['physical_stop'].get('binding_sha256'),'PHYSICAL_STOP_PROOF_DIVERGED')
 if v['version']==2:
  m=manifest(v);config=trusted_bytes(Path(v['release'])/'daemon.json',private=True,stable=True)
  require(hashlib.sha256(config).hexdigest()==m['files']['daemon.json'],'INSTALLED_CONFIG_DIVERGED')
  value.update(publication_version=2,installation_bundle_sha256=v['bundle_sha256'],daemon_config_sha256=m['files']['daemon.json'])
  if value.get('status')=='READY':validate_protected_proof(value,v)
  value['publication_sha256']=digest(value)
 with SecureDirectory.open_absolute(PUBLIC,owner_uid=0,owner_gid=1000) as tree:tree.write_public_metadata('daemon.json',safe_metadata(value),group=1000,mode=0o640)

def notify_ready():
 target=os.environ.get('NOTIFY_SOCKET');require(target is not None,'SYSTEMD_NOTIFY_SOCKET_REQUIRED')
 address='\0'+target[1:] if target.startswith('@') else target
 with socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM) as sock:sock.sendto(b'READY=1',address)

def configure(release):
 import common
 require(os.geteuid()==0,'ROOT_REQUIRED');v=installation();require(v and Path(v['release'])==Path(release),'PROTECTED_INSTALLATION_REQUIRED')
 common.LOCAL=CONTROL/'private';common.E=CONTROL/'evidence';common.DAEMON_CONFIG=Path(release)/'daemon.json'
 if v['version']==2:
  m=manifest(v)
  for name,h in m['files'].items():require(hashlib.sha256(trusted_bytes(Path(release)/name,private=True,stable=True)).hexdigest()==h,'INSTALLED_RELEASE_DIVERGED')
  common.EXPECTED_CONFIG=dict(common.EXPECTED_CONFIG,group='root')
 return v

def socket_pid():
 with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
  s.settimeout(3);s.connect('/run/docker-eiah-runtime-validation.sock');pid,uid,gid=struct.unpack('3i',s.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
  require(uid==0,'DOCKER_SOCKET_PEER_NOT_ROOT');return pid

def check_private_socket():
 path='/run/docker-eiah-runtime-validation.sock';s=os.lstat(path)
 require(stat.S_ISSOCK(s.st_mode) and s.st_uid==0 and s.st_gid==0 and stat.S_IMODE(s.st_mode) in [0o600,0o660],'DOCKER_SOCKET_NOT_ROOT_EXCLUSIVE')
 no_access_acl(path)


def cgroup_members(group):
 """Resolve the kernel's systemd controller; an unavailable tree is never empty."""
 from common import require
 require(group.startswith('/system.slice/') and '..' not in Path(group).parts,'CGROUP_IDENTITY_INVALID')
 mounts=[]
 for line in Path('/proc/self/mountinfo').read_text().splitlines():
  left,right=line.split(' - ',1);a=left.split();b=right.split()
  if b[0]=='cgroup2' or b[0]=='cgroup' and 'name=systemd' in b[2].split(','):
   require(a[3]=='/' and '\\' not in a[4],'CGROUP_MOUNT_UNSUPPORTED');mounts.append(Path(a[4]))
 require(len(mounts)==1,'CGROUP_CONTROLLER_UNAVAILABLE')
 root=mounts[0];require(root.is_dir() and not root.is_symlink(),'CGROUP_CONTROLLER_UNAVAILABLE')
 target=root/group.lstrip('/')
 try:target.lstat()
 except FileNotFoundError:return []
 require(target.is_dir() and not target.is_symlink(),'CGROUP_UNTRUSTED')
 members=set()
 def failure(err):raise err
 for folder,dirs,files in os.walk(target,followlinks=False,onerror=failure):
  require('cgroup.procs' in files and not any((Path(folder)/d).is_symlink() for d in dirs),'CGROUP_UNVERIFIABLE')
  p=Path(folder)/'cgroup.procs';require(not p.is_symlink(),'CGROUP_UNTRUSTED')
  raw=p.read_text().split();require(all(x.isdecimal() for x in raw),'CGROUP_UNVERIFIABLE');members.update(int(x) for x in raw)
 return sorted(members)

def application_processes():
 """Query failures block. Match actual executable arguments, not arbitrary argv substrings."""
 from common import BASE,process,require
 targets={str(BASE/'ops/runtime-validation/p26'/n) for n in ['runtime.py','proxy.py']}
 targets.update([str(BASE/'apps/api/dist-p2/index.js'),str(BASE/'apps/web/node_modules/vite/bin/vite.js')])
 found=[]
 for p in Path('/proc').iterdir():
  if not p.name.isdecimal():continue
  try:
   args=(p/'cmdline').read_bytes().decode(errors='replace').split('\0')
   if not any(x in targets for x in args):continue
   record=process(int(p.name))
   # Zombies are not running, but a failed identity read must not look like a zombie.
   if record is None:
    raw=(p/'stat').read_text();require(raw[raw.rfind(')')+2:].split()[0]=='Z','APPLICATION_PROCESS_UNVERIFIABLE');continue
   require(record['uid']==1000,'APPLICATION_PROCESS_OWNER_CHANGED');found.append(record)
  except (FileNotFoundError,ProcessLookupError):continue
 return sorted(found,key=lambda r:r['pid'])

def unit_observation(unit):
 from common import capture,require,BASE
 props='Id,User,Group,MainPID,ControlPID,ActiveState,SubState,ControlGroup,FragmentPath,NeedDaemonReload,ExecStart,DropInPaths'
 result=capture(['/usr/bin/systemctl','show',unit,'--property='+props],timeout=5)
 require(result.returncode==0,'UNIT_QUERY_UNAVAILABLE')
 fields=dict(x.split('=',1) for x in result.stdout.splitlines() if '=' in x)
 require(set(fields)==set(props.split(',')),'UNIT_QUERY_INCOMPLETE')
 v=installation();require(v and v['version']==2,'PROTECTED_SYSTEM_MODEL_REQUIRED')
 require(fields['Id']==unit and fields['FragmentPath']=='/etc/systemd/system/'+unit and fields['NeedDaemonReload']=='no' and fields['DropInPaths']=='','UNIT_IDENTITY_CHANGED')
 expected_unit=manifest(v)['unit_templates'][unit].replace('@RELEASE@',v['release']).encode()
 require(trusted_bytes('/etc/systemd/system/'+unit,exact_mode=0o644,gid=0,stable=True)==expected_unit,'UNIT_FILE_IDENTITY_CHANGED')
 expected='jusall' if unit==APP_UNIT else 'root'
 require(fields['User']==fields['Group']==expected,'UNIT_OWNER_CHANGED')
 entry=str(BASE/'ops/runtime-validation/p26/runtime.py') if unit==APP_UNIT else v['release']+'/service.py'
 require('path=/usr/bin/python3' in fields['ExecStart'] and entry+' supervise' in fields['ExecStart'],'UNIT_EXECUTION_IDENTITY_CHANGED')
 require(all(fields[k].isdigit() for k in ['MainPID','ControlPID']),'UNIT_PID_INVALID')
 group=fields['ControlGroup'] or '/system.slice/'+unit
 require(group=='/system.slice/'+unit,'UNIT_CGROUP_IDENTITY_CHANGED')
 members=cgroup_members(group)
 jobs=capture(['/usr/bin/systemctl','list-jobs','--no-legend','--no-pager'],timeout=5)
 require(jobs.returncode==0,'UNIT_JOBS_UNAVAILABLE')
 pending=[line.split() for line in jobs.stdout.splitlines() if unit in line.split()]
 require(all(len(x)>=4 and x[1]==unit for x in pending),'UNIT_JOBS_UNVERIFIABLE')
 return {'fields':{k:x for k,x in fields.items() if k!='ExecStart'},'cgroup_members':members,'jobs':pending}

def application_observation():
 from common import port_lines
 value=unit_observation(APP_UNIT)
 value.update(processes=application_processes(),listeners=port_lines([15433,16379,8080,5173]))
 return value

def application_is_stopped(value):
 fields=value['fields']
 return fields['ActiveState'] in ['inactive','failed'] and fields['MainPID']==fields['ControlPID']=='0' and not any(value[k] for k in ['cgroup_members','jobs','processes','listeners'])

def application_quiescence():
 first=application_observation();require(application_is_stopped(first),'APPLICATION_NOT_QUIESCENT')
 second=application_observation();require(first==second and application_is_stopped(second),'APPLICATION_IDENTITY_CHANGED_DURING_STOP')
 return {'state':'STOPPED_AFTER_FAILURE' if second['fields']['ActiveState']=='failed' else 'STOPPED_NORMALLY','observation':second}

def stop_application_if_exposed():
 from common import port_lines,run,require
 v=installation()
 if v and v['version']==2:
  before=application_observation()
  require(not any(row[2] in ['start','restart','reload-or-start','try-restart'] for row in before['jobs']),'APPLICATION_CONCURRENT_START')
  # No synchronous systemctl job waiting on this supervisor's own lifecycle transaction.
  run(['/usr/bin/systemctl','--no-block','stop',APP_UNIT],timeout=5)
  deadline=time.monotonic()+155
  while True:
   state=run(['/usr/bin/systemctl','show',APP_UNIT,'--property=ActiveState,MainPID,ControlGroup'],timeout=5)
   fields=dict(x.split('=',1) for x in state.splitlines() if '=' in x)
   if fields.get('MainPID')=='0' and fields.get('ActiveState') in ['inactive','failed']:
    try:return application_quiescence()
    except RuntimeError as err:
     if str(err)!='APPLICATION_NOT_QUIESCENT':raise
   require(time.monotonic()<deadline,'APPLICATION_STOP_INCOMPLETE');time.sleep(.25)
 if not port_lines([15433,16379,8080,5173]):return
 run(['/usr/sbin/runuser','-u','jusall','--','/usr/bin/env','XDG_RUNTIME_DIR=/run/user/1000','/usr/bin/systemctl','--user','stop',APP_UNIT],timeout=155)
 require(not port_lines([15433,16379,8080,5173]),'APPLICATION_STOP_INCOMPLETE')

def assert_application_context():
 """Only the actual app supervisor requires these kernel properties, not read-only CLI clients."""
 require(os.getuid()==1000 and os.geteuid()==1000 and os.getgid()==1000 and 0 not in os.getgroups(),'APPLICATION_IDENTITY_OR_GROUP_INVALID')
 fields=dict(line.split(':',1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
 require(fields.get('NoNewPrivs','').strip()=='1','APPLICATION_NO_NEW_PRIVILEGES_REQUIRED')
 require(all(fields.get(key,'').strip() and int(fields[key].strip(),16)==0 for key in ['CapEff','CapPrm','CapInh','CapAmb']),'APPLICATION_CAPABILITIES_NOT_EMPTY')
 return {'uid':1000,'gid':1000,'root_group':False,'no_new_privileges':True,'capabilities':'none'}

def write_stopped(value):
 from common import safe_metadata
 from secure_paths import SecureDirectory
 require(os.geteuid()==0,'ROOT_REQUIRED')
 from recovery import lock_identity
 lock_identity(require_held=True)
 with SecureDirectory.open_absolute(CONTROL/'private',owner_uid=0,owner_gid=RUNTIME_METADATA_GID) as tree:
  runtime_write(tree,CONTROL/'private','daemon.json',safe_metadata(value),atomic=True)
 publish(value)
