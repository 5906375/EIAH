#!/usr/bin/env python3
"""Prepare without privilege; install/rollback only from a reviewed root-owned bootstrap copy.
No service activation, systemctl daemon-reload, Docker mutations, sudo, or resource removal.
"""
import os,sys,json,hashlib,stat,subprocess
from pathlib import Path
BASE=Path('/home/jusall/projects/EIAH_RUNTIME_VALIDATION')
SOURCE=BASE/'ops/runtime-validation/p26'
PREFIX=Path('/usr/local/lib/eiah-runtime-validation')
CONTROL=Path('/var/lib/eiah-runtime-validation-supervisor')
REGISTRY=Path('/etc/eiah-runtime-validation/installation.json')
CODE=('common.py','isolation.py','isolation_diagnostic.py','secure_paths.py','renewal.py','managed.py','recovery.py','service.py','resume-docker.py')

def require(ok,code):
 if not ok:raise RuntimeError(code)

def digest(raw):return hashlib.sha256(raw).hexdigest()

def units(release):
 infra=f"""[Unit]
Description=EIAH isolated infrastructure supervisor (existing resources only)
After=network.target

[Service]
Type=notify
NotifyAccess=main
User=root
Group=root
WorkingDirectory={release}
Environment=PATH=/usr/sbin:/usr/bin:/sbin:/bin
Environment=LANG=C.UTF-8
ExecStart=/usr/bin/python3 -I -S -B {release}/service.py supervise
Restart=no
RestartSec=5s
TimeoutStartSec=360s
TimeoutStopSec=600s
KillMode=mixed
SendSIGKILL=no
UMask=0077
StandardInput=null
StandardOutput=journal
StandardError=journal
LimitCORE=0

[Install]
WantedBy=multi-user.target
"""
 app=f"""[Unit]
Description=EIAH unprivileged application supervisor
Requires=eiah-runtime-validation-infra.service
BindsTo=eiah-runtime-validation-infra.service
After=eiah-runtime-validation-infra.service

[Service]
Type=notify
NotifyAccess=main
User=jusall
Group=jusall
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
RestrictSUIDSGID=yes
ProtectSystem=full
InaccessiblePaths=-/run/docker.sock -/run/docker-eiah-runtime-validation.sock -/run/containerd/containerd.sock
WorkingDirectory={BASE}
Environment=HOME=/home/jusall
UnsetEnvironment=DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR
Environment=PATH=/usr/local/bin:/usr/bin:/bin
Environment=LANG=C.UTF-8
Environment=PYTHONDONTWRITEBYTECODE=1
ExecStart=/usr/bin/python3 -B {SOURCE}/runtime.py supervise
Restart=no
RestartSec=5s
TimeoutStartSec=360s
TimeoutStopSec=150s
KillMode=mixed
SendSIGKILL=no
UMask=0077
StandardInput=null
StandardOutput=journal
StandardError=journal
LimitCORE=0

[Install]
WantedBy=multi-user.target
"""
 return {'eiah-runtime-validation-infra.service':infra,'eiah-runtime-validation-app.service':app}


def prepare(source=SOURCE,output=None):
 require(os.geteuid()!=0,'PREPARE_UNPRIVILEGED_ONLY');source=Path(source)
 data={name:(source/name).read_bytes() for name in CODE}
 legacy=json.loads((SOURCE.parent/'daemon.json').read_text());require(legacy['group']=='jusall','LEGACY_CONFIG_CHANGED');config=dict(legacy,group='root')
 data['daemon.json']=(json.dumps(config,sort_keys=True,indent=2)+'\n').encode()
 value={'version':2,'files':{n:digest(v) for n,v in sorted(data.items())},'unit_templates':units(Path('@RELEASE@')),'daemon_config':config}
 raw=(json.dumps(value,sort_keys=True,indent=2)+'\n').encode();ident=digest(raw)
 dest=Path(output) if output else SOURCE/'deployment'/ident;dest.mkdir(mode=0o700,parents=True,exist_ok=True)
 contents={'bundle.json':raw,'daemon.json':data['daemon.json'],**{n:v.encode() for n,v in units(PREFIX/'releases'/ident).items()}}
 for name,value in contents.items():
  target=dest/name
  if target.exists():require(not target.is_symlink() and target.read_bytes()==value,'PREPARATION_ALREADY_EXISTS_WITH_OTHER_CONTENT')
  else:
   fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
   with os.fdopen(fd,'wb') as f:f.write(value)
 return {'status':'PREPARED_OFFLINE','version':2,'bundle_sha256':ident,'bootstrap_sha256':digest(Path(__file__).read_bytes()),'preparation':str(dest),'services_installed':False,'socket_group':'root'}

def inactive():
 from common import run
 for unit in ['eiah-runtime-validation-infra.service','eiah-runtime-validation-app.service']:
  value=run(['/usr/bin/systemctl','show',unit,'--property=ActiveState','--value'],timeout=10,allowed_codes=(0,1))
  require(value in ['','inactive','failed'],'MANAGED_UNITS_MUST_BE_INACTIVE')

def verified_existing_release(ident):
 from managed import trusted_bytes
 release=PREFIX/'releases'/ident;raw=trusted_bytes(release/'bundle.json',private=True,stable=True)
 require(digest(raw)==ident,'ROLLBACK_MANIFEST_CHANGED');m=json.loads(raw)
 require(set(m)=={'version','files','unit_templates','daemon_config'} and m['version']==2,'ROLLBACK_MODEL_NOT_SUPPORTED')
 require(set(m['files'])==set(CODE)|{'daemon.json'} and set(m['unit_templates'])==set(units(Path('@RELEASE@'))),'ROLLBACK_CLOSURE_CHANGED')
 require({p.name for p in release.iterdir()}==set(m['files'])|{'bundle.json'},'ROLLBACK_EXTRA_FILES')
 for name,h in m['files'].items():require(digest(trusted_bytes(release/name,private=True,stable=True))==h,'ROLLBACK_CONTENT_CHANGED')
 return release,m

def release_units(release):
 from managed import trusted_bytes
 m=json.loads(trusted_bytes(Path(release)/'bundle.json',private=True,stable=True))
 require(m.get('version')==2 and set(m.get('unit_templates',{}))==set(units(Path('@RELEASE@'))),'RELEASE_UNIT_TEMPLATES_REQUIRED')
 return {name:text.replace('@RELEASE@',str(release)) for name,text in m['unit_templates'].items()}

def publish_installation(release,ident,previous):
 sys.path.insert(0,str(release))
 from managed import trusted_bytes,manifest_path
 from secure_paths import SecureDirectory
 inactive()
 try:old=json.loads(trusted_bytes(REGISTRY))
 except FileNotFoundError:old=None
 current='disabled' if old and old.get('disabled') else old['bundle_sha256'] if old else 'none'
 require(current==previous,'PREVIOUS_INSTALLATION_DIVERGED')
 require(not old or old.get('version')==2,'LEGACY_TRANSITION_REQUIRES_EXPLICIT_REVIEW')
 previous_release=old.get('bundle_sha256',old.get('previous_release')) if old else None
 planned=release_units(release)
 target=Path('/etc/systemd/system')
 # Preflight all controlled targets before any registry/unit publication.
 for name,text in planned.items():
  try:existing=trusted_bytes(target/name)
  except FileNotFoundError:require(old is None,'EXPECTED_INSTALLED_UNIT_MISSING')
  else:require(old is not None and existing==release_units(PREFIX/'releases'/previous_release)[name].encode(),'EXISTING_UNIT_DIVERGED')
 for path,mode,group in [(CONTROL,0o751,0),(CONTROL/'private',0o700,0),(CONTROL/'evidence',0o700,0),(CONTROL/'public',0o750,1000),(REGISTRY.parent,0o755,0),(REGISTRY.parent/'bundles',0o755,0),(target,0o755,0)]:
  fd=root_dir(path,mode,group);os.close(fd)
 history=CONTROL/'installation-history'/os.urandom(12).hex();fd=root_dir(history)
 try:
  write_new(fd,'previous.json',(json.dumps(old,sort_keys=True)+'\n').encode())
  write_new(fd,'transition.json',(json.dumps({'from':previous,'to':ident,'activation_performed':False})+'\n').encode())
 finally:os.close(fd)
 raw=trusted_bytes(release/'bundle.json',private=True,stable=True)
 pub=manifest_path(ident)
 try:existing=trusted_bytes(pub)
 except FileNotFoundError:
  with SecureDirectory.open_absolute(pub.parent,owner_uid=0) as directory:directory.write_public_metadata(pub.name,raw.decode())
 else:require(existing==raw,'PUBLIC_MANIFEST_COLLISION')
 for name,text in planned.items():
  with SecureDirectory.open_absolute(target,owner_uid=0) as directory:directory.write_public_metadata(name,text)
 with SecureDirectory.open_absolute(REGISTRY.parent,owner_uid=0) as directory:
  directory.write_public_metadata(REGISTRY.name,json.dumps({'version':2,'release':str(release),'bundle_sha256':ident,'base':str(BASE),'uid':1000,'gid':1000},sort_keys=True)+'\n')
 # Explicit initial state: installed and stopped, no runtime or isolation approval.
 from managed import publish
 publish({'information_class':'INTERNAL','status':'STOPPED','installation_state':'INSTALLED_NOT_STARTED','run_id':None,'isolation':{'status':'NOT_APPROVED'}})
 print(json.dumps({'status':'INSTALLED_INERT','version':2,'release':str(release),'previous':previous,'services_started_or_enabled':False,'daemon_reload_performed':False}))

def install(ident,previous):
 root_bootstrap();prepared=SOURCE/'deployment'/ident;raw=source_read(prepared/'bundle.json');require(digest(raw)==ident,'APPROVED_MANIFEST_DIVERGED');m=json.loads(raw)
 require(set(m)=={'version','files','unit_templates','daemon_config'} and m['version']==2,'BUNDLE_SCHEMA_CHANGED')
 require(set(m['files'])==set(CODE)|{'daemon.json'} and m['unit_templates']==units(Path('@RELEASE@')),'BUNDLE_CLOSURE_OR_UNITS_CHANGED')
 data={}
 for name,h in m['files'].items():
  raw_file=source_read(prepared/'daemon.json' if name=='daemon.json' else SOURCE/name)
  require(digest(raw_file)==h,'APPROVED_CONTENT_DIVERGED');data[name]=raw_file
 legacy=json.loads(source_read(SOURCE.parent/'daemon.json'))
 require(json.loads(data['daemon.json'])==dict(legacy,group='root')==m['daemon_config'],'APPROVED_CONFIG_DIVERGED')
 release=PREFIX/'releases'/ident;parent=root_dir(release.parent)
 try:
  try:os.stat(ident,dir_fd=parent,follow_symlinks=False)
  except FileNotFoundError:pass
  else:raise RuntimeError('RELEASE_ALREADY_EXISTS_REVIEW_REQUIRED')
  stage='.stage-'+os.urandom(12).hex();os.mkdir(stage,0o700,dir_fd=parent);fd=os.open(stage,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent)
  try:
   for name,value in data.items():write_new(fd,name,value)
   write_new(fd,'bundle.json',raw)
  finally:os.close(fd)
  os.rename(stage,ident,src_dir_fd=parent,dst_dir_fd=parent);os.fsync(parent)
 finally:os.close(parent)
 # Reverify root copies before any project import.
 sys.path.insert(0,str(release))
 verified_existing_release(ident)
 publish_installation(release,ident,previous)

def rollback(ident,previous):
 root_bootstrap()
 # First verify closure using the bootstrap's own reader before importing release code.
 verify_release_without_import(ident)
 release=PREFIX/'releases'/ident;sys.path.insert(0,str(release));verified_existing_release(ident);publish_installation(release,ident,previous)

def verify_release_without_import(ident):
 release=PREFIX/'releases'/ident
 for f in [*release.parents,release]:
  s=f.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'ROLLBACK_PATH_UNTRUSTED')
 def read(name):
  fd=os.open(release/name,os.O_RDONLY|os.O_NOFOLLOW)
  try:
   s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'ROLLBACK_FILE_UNTRUSTED')
   with os.fdopen(os.dup(fd),'rb') as f:return f.read(300001)
  finally:os.close(fd)
 raw=read('bundle.json');require(digest(raw)==ident,'ROLLBACK_MANIFEST_CHANGED');m=json.loads(raw)
 require(m.get('version')==2 and set(m['files'])==set(CODE)|{'daemon.json'},'ROLLBACK_MODEL_NOT_SUPPORTED')
 require({p.name for p in release.iterdir()}==set(m['files'])|{'bundle.json'},'ROLLBACK_EXTRA_FILES')
 for name,h in m['files'].items():require(digest(read(name))==h,'ROLLBACK_CONTENT_CHANGED')
 return release

def deactivate(ident):
 root_bootstrap();release=verify_release_without_import(ident);sys.path.insert(0,str(release))
 from managed import trusted_bytes
 from secure_paths import SecureDirectory
 inactive();old=json.loads(trusted_bytes(REGISTRY));require(old.get('version')==2 and old.get('bundle_sha256')==ident,'CURRENT_INSTALLATION_DIVERGED')
 for name,text in release_units(release).items():require(trusted_bytes(Path('/etc/systemd/system')/name)==text.encode(),'EXISTING_UNIT_DIVERGED')
 with SecureDirectory.open_absolute(REGISTRY.parent,owner_uid=0) as directory:directory.write_public_metadata(REGISTRY.name,json.dumps({'version':2,'disabled':True,'previous_release':ident})+'\n')
 print(json.dumps({'status':'PROFILE_DISABLED_INERT','files_and_resources_removed':False,'services_activated':False}))

def root_bootstrap():
 require(os.geteuid()==0 and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,'PROTECTED_ROOT_BOOTSTRAP_REQUIRED')
 script=Path(__file__).absolute();folder=script.parent
 require(folder.parent==PREFIX/'bootstrap','BOOTSTRAP_MUST_BE_INSTALLED_BEFORE_EXECUTION')
 for p in [script,*folder.parents,folder]:
  s=p.lstat();require(not stat.S_ISLNK(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'UNTRUSTED_BOOTSTRAP_PATH')
 require(script.stat().st_nlink==1 and digest(script.read_bytes())==folder.name,'BOOTSTRAP_DIGEST_CHANGED')

def source_read(path):
 """Bootstrap copy only: no imported source executes until copied bytes match approval."""
 path=Path(path);fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  for part in path.parts[1:-1]:
   n=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=fd);s=os.fstat(n)
   if s.st_uid not in [0,1000] or s.st_mode&0o022:os.close(n);raise RuntimeError('UNSAFE_SOURCE_DIRECTORY')
   os.close(fd);fd=n
  n=os.open(path.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
  try:
   s=os.fstat(n);require(stat.S_ISREG(s.st_mode) and s.st_uid==1000 and s.st_nlink==1 and not s.st_mode&0o077,'UNSAFE_SOURCE_FILE')
   with os.fdopen(os.dup(n),'rb') as f:data=f.read(300001)
   require(len(data)<=300000,'SOURCE_FILE_TOO_LARGE');return data
  finally:os.close(n)
 finally:os.close(fd)

def root_dir(path,mode=0o700,group=0):
 path=Path(path);fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  for part in path.parts[1:]:
   created=False
   try:n=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=fd)
   except FileNotFoundError:
    os.mkdir(part,mode,dir_fd=fd);created=True
    n=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=fd)
   s=os.fstat(n)
   if s.st_uid!=0 or s.st_mode&0o022:os.close(n);raise RuntimeError('UNSAFE_DESTINATION_DIRECTORY')
   if created:os.fchmod(n,mode);os.fchown(n,0,group)
   os.close(fd);fd=n
  return fd
 except BaseException:os.close(fd);raise

def write_new(folder,name,data):
 fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=folder)
 with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
 os.fsync(folder)

from contextlib import contextmanager
@contextmanager
def deployment_lock():
 # Bootstrap cannot import executable project files before promotion; pin the same root lock directly.
 import fcntl
 root_bootstrap();directory=root_dir('/run')
 try:fd=os.open('eiah-runtime-validation-p26.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,0o600,dir_fd=directory)
 finally:os.close(directory)
 try:
  s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'ROOT_LOCK_UNTRUSTED')
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);yield
 finally:os.close(fd)

def main():
 args=sys.argv[1:]
 if args==['prepare']:print(json.dumps(prepare()));return
 import re
 if len(args)==3 and args[:2]==['deactivate','--expected-bundle']:
  require(re.fullmatch('[0-9a-f]{64}',args[2]),'INVALID_APPROVAL_DIGEST')
  with deployment_lock():return deactivate(args[2])
 require(len(args)==5 and args[0] in ['install','rollback'] and args[1]=='--expected-bundle' and args[3]=='--previous','UNSUPPORTED_DEPLOYMENT_ACTION')
 import re
 require(re.fullmatch('[0-9a-f]{64}',args[2]) and (args[4] in ['none','disabled'] or re.fullmatch('[0-9a-f]{64}',args[4])),'INVALID_APPROVAL_DIGEST')
 with deployment_lock():return {'install':install,'rollback':rollback}[args[0]](args[2],args[4])

if __name__=='__main__':
 try:main()
 except Exception as err:
  import re
  print(json.dumps({'status':'BLOCKED','code':str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else type(err).__name__.upper(),'no_service_activation':True}));sys.exit(1)
