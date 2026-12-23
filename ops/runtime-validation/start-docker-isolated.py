#!/usr/bin/env python3
"""INTERNAL. Manual sudo launcher for one isolated native Docker daemon."""
import os,sys,json,hashlib,subprocess,time,signal,socket,http.client,datetime
from pathlib import Path
BASE=Path('/home/jusall/projects/EIAH_RUNTIME_VALIDATION')
CONFIG=BASE/'ops/runtime-validation/daemon.json'
EVIDENCE=BASE/'ops/evidence/latest/runtime-validation-p1-2026-12-12'
ROOT=Path('/var/lib/docker-eiah-runtime-validation')
SOCKET='/run/docker-eiah-runtime-validation.sock'
def stop(message):raise SystemExit(message)
if os.geteuid()!=0:stop('Run manually with sudo python3 '+str(Path(__file__).resolve()))
if os.environ.get('SUDO_UID')!='1000':stop('Expected manual sudo from jusall; refusing another owner')
expected={'data-root':str(ROOT),'exec-root':'/run/docker-eiah-runtime-validation','pidfile':'/run/docker-eiah-runtime-validation.pid','hosts':['unix://'+SOCKET],'group':'jusall','bridge':'none','ip':'127.0.0.1','containerd-namespace':'eiah-runtime-validation','containerd-plugins-namespace':'eiah-runtime-validation-plugins'}
if json.loads(CONFIG.read_text())!=expected:stop('Daemon configuration differs from reviewed isolated settings')
for unit in ['docker.service','docker.socket','containerd.service']:
 p=subprocess.run(['systemctl','is-active',unit],text=True,capture_output=True)
 if p.stdout.strip()!='inactive':stop('Expected inactive service: '+unit)
def runtime_processes():
 found=[]
 for p in Path('/proc').glob('[0-9]*/comm'):
  try:
   name=p.read_text().strip()
   if name in ['dockerd','containerd','runc'] or name.startswith('containerd-shim'):found.append({'pid':int(p.parent.name),'comm':name})
  except (OSError,ValueError):pass
 return found
if runtime_processes():stop('Another Docker/container runtime process exists; refusing concurrent daemon')
for p in [ROOT,Path('/run/docker-eiah-runtime-validation'),Path(SOCKET),Path('/run/docker-eiah-runtime-validation.pid')]:
 if p.exists():stop('Existing isolated state requires inspection before reuse: '+str(p))
# Hash metadata only; never copy Env, credentials, DB contents or Docker data.
def historic():
 files=sorted(Path('/var/lib/docker/containers').glob('*/config.v2.json'))
 if len(files)!=18:stop('Historical container count diverges from confirmed baseline 18')
 hashes={}
 for p in files:
  for q in [p,p.with_name('hostconfig.json')]:
   if q.is_symlink() or not q.is_file():stop('Unexpected historical metadata path')
   hashes[str(q.relative_to('/var/lib/docker'))]=hashlib.sha256(q.read_bytes()).hexdigest()
 volumes={}
 for n in ['eiah_builder_eiah_builder_eiah_postgres_data','eiah_builder_eiah_builder_eiah_redis_data','pf77-pg-data','pf77-redis-data']:
  p=Path('/var/lib/docker/volumes')/n/'_data'
  s=p.stat();volumes[n]={'inode':s.st_ino,'mtime_ns':s.st_mtime_ns,'mode':s.st_mode}
 return {'container_count':len(files),'metadata_sha256':hashes,'protected_volume_directory_metadata':volumes}
before=historic()
class UnixHTTP(http.client.HTTPConnection):
 def connect(self):
  self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
  self.sock.settimeout(3);self.sock.connect(SOCKET)
def get(path):
 c=UnixHTTP('localhost',timeout=3)
 try:
  c.request('GET',path);r=c.getresponse()
  if r.status!=200:raise RuntimeError('Docker read-only API status '+str(r.status))
  return json.loads(r.read())
 finally:c.close()
def evidence(name,data):
 p=EVIDENCE/name
 fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
 with os.fdopen(fd,'w') as f:json.dump(data,f,indent=2);f.write('\n')
 os.chown(p,int(os.environ['SUDO_UID']),int(os.environ['SUDO_GID']))
def interrupt(signum,frame):
 if daemon.poll() is None:daemon.send_signal(signal.SIGTERM)
daemon=subprocess.Popen(['/usr/bin/dockerd','--config-file',str(CONFIG)])
signal.signal(signal.SIGINT,interrupt);signal.signal(signal.SIGTERM,interrupt)
try:
 info=None
 for _ in range(60):
  if daemon.poll() is not None:stop('Isolated daemon exited before readiness; historical daemon was not started')
  try:info=get('/info');break
  except (OSError,RuntimeError):time.sleep(1)
 if not info:raise RuntimeError('Isolated daemon readiness timeout')
 if info.get('DockerRootDir')!=str(ROOT):raise RuntimeError('DockerRootDir mismatch')
 if get('/containers/json?all=1'):raise RuntimeError('Fresh isolated daemon must have no containers')
 after=historic()
 if after!=before:raise RuntimeError('Historical metadata changed; stop affected operation')
 if any(x['comm'].startswith('containerd-shim') or x['comm']=='runc' for x in runtime_processes()):raise RuntimeError('Unexpected container runtime before validation containers')
 stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
 evidence('docker-isolated-start-'+stamp+'.json',{'information_class':'INTERNAL','time_utc':stamp,'daemon_pid':daemon.pid,'docker_root_dir':info['DockerRootDir'],'socket':SOCKET,'historical_containers_not_loaded':True,'historical_runtime_processes_absent_before':True,'historical_metadata_unchanged':True,'protected_volume_directory_metadata_unchanged':True,'historical_baseline':before,'validation_containers_at_start':0,'system_service_modified':False,'historical_policies_modified':False})
 print('\nREADY: isolated Docker; historical 18 containers not loaded; historical metadata unchanged. Keep this terminal open.\n',flush=True)
 raise SystemExit(daemon.wait())
except BaseException:
 if daemon.poll() is None:
  daemon.send_signal(signal.SIGTERM)
  try:daemon.wait(timeout=30)
  except subprocess.TimeoutExpired:print('Daemon termination pending; inspect manually; no forced kill',file=sys.stderr)
 raise
