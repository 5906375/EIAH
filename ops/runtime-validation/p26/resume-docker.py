#!/usr/bin/env python3
"""Manual sudo supervisor for EXISTING isolated resources. Never a fresh initializer."""
import fcntl
from contextlib import ExitStack
from secure_paths import SecureDirectory
from common import *
from isolation import collect_isolation
from isolation_diagnostic import collect_kernel_diagnostic
os.umask(0o077)
def historic():
 files=sorted(Path('/var/lib/docker/containers').glob('*/config.v2.json'))
 require(len(files)==18,'HISTORICAL_METADATA_COUNT_CHANGED')
 hashes={}
 for p in files:
  for q in [p,p.with_name('hostconfig.json')]:
   require(q.is_file() and not q.is_symlink(),'HISTORICAL_METADATA_PATH_CHANGED')
   hashes[str(q.relative_to('/var/lib/docker'))]=hashlib.sha256(q.read_bytes()).hexdigest()
 volumes={}
 for name in ['eiah_builder_eiah_builder_eiah_postgres_data','eiah_builder_eiah_builder_eiah_redis_data','pf77-pg-data','pf77-redis-data']:
  s=(Path('/var/lib/docker/volumes')/name/'_data').stat()
  volumes[name]={'inode':s.st_ino,'mtime_ns':s.st_mtime_ns,'mode':s.st_mode}
 return {'metadata_sha256':hashes,'protected_volume_directory_metadata':volumes}
def disk_identity():
 require(Path(ROOT).is_dir() and not Path(ROOT).is_symlink(),'EXISTING_ROOT_REQUIRED')
 require({p.name for p in (Path(ROOT)/'containers').iterdir() if p.is_dir()}=={x['id'] for x in ITEMS.values()},'ON_DISK_CONTAINER_SET_CHANGED')
 data={}
 for name,x in ITEMS.items():
  d=Path(ROOT)/'containers'/x['id']
  c=read(d/'config.v2.json');h=read(d/'hostconfig.json')
  require(c['ID']==x['id'] and c['Name']=='/'+name,'ON_DISK_CONTAINER_IDENTITY_CHANGED')
  require(h['RestartPolicy']['Name'] in ['no',''],'AUTOMATIC_RESTART_POLICY_FORBIDDEN')
  require(h.get('NetworkMode')=='eiah-runtime-validation-p1','ON_DISK_NETWORK_CHANGED')
  mounts=c['MountPoints'];require(len(mounts)==1,'ON_DISK_MOUNTS_CHANGED')
  m=next(iter(mounts.values()))
  require(m['Name']==x['volume'] and m['Source']==ROOT+'/volumes/'+x['volume']+'/_data','ON_DISK_VOLUME_CHANGED')
  p=Path(m['Source']);require(p.is_dir() and not p.is_symlink(),'PERSISTENT_VOLUME_MISSING')
  s=p.stat()
  data[name]={'container_id':x['id'],'image_id':c['Image'],'volume':x['volume'],'volume_inode':s.st_ino,'restart_policy':h['RestartPolicy']['Name']}
 return data
def main(managed=False):
 with ExitStack() as paths:
  require(os.geteuid()==0 and (managed or os.environ.get('SUDO_UID')=='1000'),'MANUAL_SUDO_FROM_JUSALL_REQUIRED')
  if managed:
   from managed import installation,RUNTIME_METADATA_GID,runtime_directory,runtime_write
   require(installation() is not None,'PROTECTED_INSTALLATION_REQUIRED')
   from managed import read_state
   require(read_state().get('status')=='STOPPED','PREVIOUS_PUBLICATION_REQUIRES_RECONCILIATION')
  require(managed or sys.argv[1:] in [[],['--diagnose-isolation']],'UNSUPPORTED_LAUNCHER_ARGUMENT')
  diagnostic_only=not managed and sys.argv[1:]==['--diagnose-isolation']
  owner=0 if managed else 1000
  metadata_gid=RUNTIME_METADATA_GID if managed else 1000
  workspace=paths.enter_context(SecureDirectory.open_absolute(BASE)) if not managed else None
  config_dir=paths.enter_context(SecureDirectory.open_absolute(DAEMON_CONFIG.parent,owner_uid=owner))
  require(json.loads(config_dir.read_text(DAEMON_CONFIG.name,require_private=False))==EXPECTED_CONFIG,'DAEMON_CONFIG_CHANGED')
  run_dir=paths.enter_context(SecureDirectory.open_absolute('/run'))
  lock_fd=run_dir.open_lock('eiah-runtime-validation-p26.lock')
  paths.callback(os.close,lock_fd)
  fcntl.flock(lock_fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  require(not runtime_processes(),'CONCURRENT_CONTAINER_RUNTIME')
  require(not Path('/run/docker-eiah-runtime-validation.sock').exists(),'SOCKET_ALREADY_EXISTS')
  require(not Path('/run/docker-eiah-runtime-validation.pid').exists(),'STALE_PIDFILE_REQUIRES_REVIEW')
  services=check_services();before=historic();on_disk=disk_identity()
  evidence_dir=paths.enter_context(SecureDirectory.open_absolute(E,owner_uid=owner,owner_gid=metadata_gid)).private()
  runs_dir=paths.enter_context(evidence_dir.child('daemon-runs',create=True)).private()
  ident=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+os.urandom(6).hex()
  output_dir=paths.enter_context(runs_dir.child(ident,create=True,exclusive=True)).private()
  out=E/'daemon-runs'/ident
  local_dir=paths.enter_context(SecureDirectory.open_absolute(LOCAL,owner_uid=owner,owner_gid=metadata_gid)).private()
  if managed:
   for tree,path in [(evidence_dir,E),(runs_dir,E/'daemon-runs'),(output_dir,out),(local_dir,LOCAL)]:runtime_directory(tree,path)
  requests_dir=paths.enter_context(SecureDirectory.open_absolute(BASE/'ops/runtime-validation/p26/local')).private()
  def save(path,value,atomic=False,owner=False):
   path=Path(path)
   require(owner,'PRIVILEGED_OWNER_FLAG_REQUIRED')
   if path.parent==out:
    require(not atomic,'IMMUTABLE_EVIDENCE_REQUIRED')
    if managed:runtime_write(output_dir,path.parent,path.name,safe_metadata(value))
    else:output_dir.write_text(path.name,safe_metadata(value))
   elif path.parent==LOCAL and path.name=='daemon.json':
    require(atomic,'ATOMIC_STATE_REQUIRED')
    if managed:runtime_write(local_dir,path.parent,path.name,safe_metadata(value),atomic=True)
    else:local_dir.write_text(path.name,safe_metadata(value),atomic=True)
    if managed:
     from managed import publish
     publish(value)
   elif path.parent==LOCAL and path.name=='renewal.json':
    if managed:runtime_write(local_dir,path.parent,path.name,safe_metadata(value),atomic=True)
    else:local_dir.write_text(path.name,safe_metadata(value),atomic=True)
   else:raise RuntimeError('PRIVILEGED_WRITE_DESTINATION_REFUSED')
  save(out/'before.json',{'information_class':'INTERNAL','observed_at':now(),'boot_id':boot(),'on_disk':on_disk,'historical':before,'system_services':services},owner=True)
  diagnostic_sequence=0
  def capture(phase,resources=None):
   nonlocal diagnostic_sequence
   diagnostic_sequence+=1
   snapshot=collect_kernel_diagnostic(phase,BRIDGE,NET,resources)
   save(out/('kernel-diagnostic-'+str(diagnostic_sequence).zfill(2)+'-'+phase+'.json'),snapshot,owner=True)
  def record_isolation(report):
   save(out/'isolation-checks.json',report,owner=True)
   print('ISOLATION_CHECKS '+json.dumps({'status':report['status'],'failures':report['failures'],'pending':report['pending']}),flush=True)
  capture('host-before-daemon')
  daemon=None;owned_daemon=None;initial=None;stopping=False;stop_reason=None;stage='daemon-bootstrap'
  starting={'information_class':'INTERNAL','status':'STARTING','run_id':ident,'observed_at':now(),'supervisor':process(os.getpid()),'daemon':None,'startup_boot_id':boot(),'startup_approved':False,'isolation':{'status':'NOT_APPROVED'},'on_disk_before':on_disk,'system_services':services,'evidence':str(out)}
  def stop(sig=None,frame=None):
   nonlocal stopping,stop_reason
   stopping=True;stop_reason=signal.Signals(sig).name if sig else 'STOP_REQUEST'
  signal.signal(signal.SIGINT,stop);signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGHUP,stop)
  try:
   if managed:save(LOCAL/'daemon.json',starting,atomic=True,owner=True)
   daemon=subprocess.Popen(['/usr/bin/dockerd','--config-file',str(DAEMON_CONFIG)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
   owned_daemon=process(daemon.pid)
   require(owned_daemon is not None,'DAEMON_IDENTITY_MISSING')
   starting['daemon']=owned_daemon
   if managed:save(LOCAL/'daemon.json',starting,atomic=True,owner=True)
   deadline=time.monotonic()+65
   while time.monotonic()<deadline:
    require(daemon.poll() is None,'ISOLATED_DAEMON_EXITED')
    try:
     if docker('info','--format','{{.DockerRootDir}}')==ROOT:break
    except Exception:time.sleep(.5)
   else:raise RuntimeError('ISOLATED_DAEMON_TIMEOUT')
   stage='existing-resources-before-start'
   before_containers=validate_resources(running=False)
   capture('daemon-before-containers',before_containers)
   require(historic()==before,'HISTORICAL_STATE_CHANGED')
   stage='start-existing-two-containers'
   require(not stopping,'START_INTERRUPTED')
   for x in ITEMS.values():docker('start',x['id'])
   deadline=time.monotonic()+30
   while time.monotonic()<deadline:
    resources=validate_resources(running=True)
    if all(v['ip'] for v in resources['containers'].values()):break
    time.sleep(.2)
   stage='fresh-kernel-isolation'
   capture('containers-before-validation',resources)
   from renewal import Cycle,INTERVAL
   last_integral={'proof':None}
   def emit(value):
    value=dict(value,last_integral_valid=last_integral['proof'])
    save(LOCAL/'renewal.json',value,atomic=True,owner=True)
    safe_metadata(value)
    print(json.dumps(value,separators=(',',':')),flush=True)
   cycle=Cycle(ident,emit)
   resources,isolation,services,proof_clock=cycle.perform(lambda:validate_resources(running=True),lambda current:collect_isolation(current,record_isolation),check_services)
   if diagnostic_only:
    save(out/'diagnostic-result.json',{'information_class':'INTERNAL','strict_validator':'PASS','runtime_readiness_published':False,'diagnostic_only':True,'shutdown_requested':True},owner=True)
    return
   initial={'information_class':'INTERNAL','status':'READY','run_id':ident,'observed_at':now(),'checked_epoch':time.time(),'supervisor':process(os.getpid()),'daemon':process(daemon.pid),'resources':resources,'isolation':isolation,'on_disk_before':on_disk,'historical_metadata_unchanged':historic()==before,'system_services':services,'evidence':str(out)}
   initial.update(proof_clock)
   last_integral['proof']=dict(proof_clock,observed_at=initial['observed_at'])
   require(initial['historical_metadata_unchanged'],'HISTORICAL_STATE_CHANGED')
   from renewal import age_valid
   age_valid(initial,boot())
   save(out/'ready.json',initial,owner=True);save(LOCAL/'daemon.json',initial,atomic=True,owner=True)
   age_valid(initial,boot())
   if managed:
    from managed import notify_ready
    notify_ready()
   print('READY P2.6: existing isolated Docker/resources recovered.'+(' Managed by Linux systemd.' if managed else ' Keep this terminal open.'),flush=True)
   stage='supervising'
   while daemon.poll() is None and not stopping:
    request=requests_dir.read_text('stop-daemon-'+ident+'.json',missing_ok=True)
    if request is not None:
     require(json.loads(request)=={'action':'stop','run_id':ident},'STOP_REQUEST_INVALID')
     stopping=True;stop_reason='STOP_REQUEST';break
    for _ in range(int(INTERVAL*2)):
     if stopping or daemon.poll() is not None:break
     time.sleep(.5)
    if stopping:break
    require(daemon.poll() is None,'ISOLATED_DAEMON_EXITED')
    # Ordered stop requests are processed before any container mutation.
    cycle=Cycle(ident,emit)
    current,proof,services,proof_clock=cycle.perform(lambda:validate_resources(running=True),collect_isolation,check_services)
    initial.update(observed_at=now(),checked_epoch=time.time(),resources=current,isolation=proof,system_services=services,**proof_clock)
    save(LOCAL/'daemon.json',initial,atomic=True,owner=True)
    last_integral['proof']=dict(proof_clock,observed_at=initial['observed_at'])
   if not stopping:raise RuntimeError('DAEMON_EXITED_UNEXPECTEDLY')
  except Exception as e:
   if hasattr(e,'report'):save(out/'isolation-checks-failure.json',e.report,owner=True)
   if stage=='fresh-kernel-isolation':
    try:
     capture('validation-failure-before-stop',resources)
     time.sleep(.5)
     capture('validation-failure-delayed-before-stop',resources)
    except Exception as diagnostic_error:
     save(out/'diagnostic-collection-failure.json',{'information_class':'INTERNAL','type':type(diagnostic_error).__name__,'code':str(diagnostic_error) if re.fullmatch('[A-Z0-9_]+',str(diagnostic_error)) else 'DETAILS_WITHHELD','approval':'NOT_EVALUATED'},owner=True)
   print('DIAGNOSTIC_EVIDENCE '+str(out),flush=True)
   save(out/'failure.json',{'information_class':'INTERNAL','stage':stage,'type':type(e).__name__,'code':str(e) if re.fullmatch('[A-Z0-9_]+',str(e)) else 'DETAILS_WITHHELD','observed_at':now()},owner=True)
   print('FAIL P2.6 '+stage+'; inspect INTERNAL failure.json; no resources removed.',flush=True)
   raise
  finally:
   if daemon is not None and daemon.poll() is None:
    try:
     if initial or managed:
      save(LOCAL/'daemon.json',dict(initial or starting,status='STOPPING',observed_at=now()),atomic=True,owner=True)
     if managed:
      from managed import stop_application_if_exposed
      stop_application_if_exposed()
     current=validate_resources()
     for name in ['eiah-validation-postgres','eiah-validation-redis']:
      if current['containers'][name]['running']:stop_container_safely(name)
     stopped_resources=validate_resources(running=False)
     require(not any(v['running'] for v in stopped_resources['containers'].values()),'CONTAINERS_STILL_RUNNING')
     cleanup_diagnostic_errors=[]
     try:capture('after-containers-stopped',stopped_resources)
     except Exception as capture_error:cleanup_diagnostic_errors.append({'phase':'after-containers-stopped','type':type(capture_error).__name__})
     terminate(owned_daemon,timeout=45);daemon.wait(timeout=3)
     after=historic();require(after==before,'HISTORICAL_STATE_CHANGED')
     after_disk=disk_identity();require(after_disk==on_disk,'PERSISTENT_RESOURCE_IDENTITY_CHANGED')
     try:capture('after-daemon-stopped',stopped_resources)
     except Exception as capture_error:cleanup_diagnostic_errors.append({'phase':'after-daemon-stopped','type':type(capture_error).__name__})
     save(out/'stopped.json',{'information_class':'INTERNAL','observed_at':now(),'existing_resources_preserved':True,'historical_metadata_unchanged':True,'forced_kill':False,'stop_reason':stop_reason,'resources_after_stop':stopped_resources,'on_disk_after_stop':after_disk,'cleanup_diagnostic_errors':cleanup_diagnostic_errors},owner=True)
     if managed:
      from recovery import stopped_snapshot,reconcile_stopped
      inspect=lambda:stopped_snapshot(allow_current_supervisor=True)
      snapshot=inspect()
      def record(value):
       nonlocal diagnostic_sequence
       diagnostic_sequence+=1
       save(out/('stop-publication-'+str(diagnostic_sequence).zfill(3)+'.json'),value,owner=True)
      reconcile_stopped(snapshot['expected_sha256'],inspect=inspect,record=record)
     elif not managed:save(LOCAL/'daemon.json',{'status':'STOPPED','run_id':ident,'observed_at':now(),'evidence':str(out)},atomic=True,owner=True)
     if diagnostic_only:print('DIAGNOSTIC_STOPPED '+str(out),flush=True)
    except Exception as e:
     print('STOP INCOMPLETE: inspect manually; daemon was not force-killed.',flush=True)
     save(out/'stop-failure.json',{'status':'FAIL','type':type(e).__name__,'manual_inspection_required':True},owner=True)
     raise
if __name__=='__main__':
 try:main()
 except Exception as e:
  print('BLOCKED '+(str(e) if re.fullmatch('[A-Z0-9_]+',str(e)) else type(e).__name__),flush=True)
  sys.exit(1)
