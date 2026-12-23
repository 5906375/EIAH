"""Resource-specific GID contract regression. Unprivileged temporary files only.
Root UID/GID0 metadata and fchown are simulated, never applied to real resources.
Actual files/modes/hardlinks/symlinks/reads/atomic writes run under native UID1000.
"""
import os,stat,errno,json,copy,tempfile,types,contextlib,unittest
from pathlib import Path
from unittest.mock import patch,Mock
import managed,recovery,common,deploy
from secure_paths import SecureDirectory
from test_p261b import fixture,seal
REAL_OPEN=os.open;REAL_FSTAT=os.fstat;REAL_STAT=os.stat;REAL_READ=os.read;REAL_GETXATTR=os.getxattr;REAL_TRUSTED=managed.trusted_bytes
RUN='20261219T102305Z-1d3a482952b9'
class RuntimeMetadataContracts(unittest.TestCase):
 def setUp(self):
  self.assertEqual(os.getuid(),1000,'NATIVE_JUSALL_FIXTURES_REQUIRED')
  self.temp=tempfile.TemporaryDirectory(prefix='eiah-r41-');self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
  self.control=self.root/'control';self.private=self.control/'private';self.evidence=self.control/'evidence';self.runs=self.evidence/'daemon-runs';self.run=self.runs/RUN
  for p in [self.control,self.private,self.evidence,self.runs,self.run]:p.mkdir(mode=0o700)
  self.control.chmod(0o751);self.file=self.private/'daemon.json';self.before=self.run/'before.json';self.file.write_bytes(b'{"status":"STOPPING"}');self.file.chmod(0o600);self.before.write_bytes(b'{"fixture":"before"}');self.before.chmod(0o600)
  self.overrides={};self.chowns=[];self.read_hook=None
 def virtual(self,s,path):
  path=Path(path);values={n:getattr(s,n) for n in dir(s) if n.startswith('st_')};values['st_uid']=0
  values['st_gid']=0 if path in [self.root,self.control,self.private,self.evidence] else 1000
  values.update(self.overrides.get(str(path),{}));return types.SimpleNamespace(**values)
 def open(self,path,flags,*a,**kw):return REAL_OPEN(self.root if os.fspath(path)=='/' and 'dir_fd' not in kw else path,flags,*a,**kw)
 def fstat(self,fd):return self.virtual(REAL_FSTAT(fd),os.readlink('/proc/self/fd/'+str(fd)))
 def pstat(self,path,*a,**kw):
  s=REAL_STAT(path,*a,**kw);full=Path(os.readlink('/proc/self/fd/'+str(kw['dir_fd'])))/path if 'dir_fd' in kw else Path(path)
  return self.virtual(s,full)
 def read(self,fd,size):
  data=REAL_READ(fd,size)
  if self.read_hook and data:
   hook=self.read_hook;self.read_hook=None;hook()
  return data
 def context(self):
  st=contextlib.ExitStack()
  for p in [patch('managed.CONTROL',Path('/control')),patch('recovery.CONTROL',Path('/control')),patch('managed.os.open',side_effect=self.open),patch('managed.os.fstat',side_effect=self.fstat),patch('managed.os.stat',side_effect=self.pstat),patch('managed.os.read',side_effect=self.read),patch('managed.os.fchown',side_effect=lambda fd,uid,gid:self.chowns.append((uid,gid)))]:st.enter_context(p)
  return st
 def data(self,path='/control/private/daemon.json'):
  with self.context():return managed.runtime_private_bytes(path)
 def tree(self,path):
  real=self.root/Path(path).relative_to('/');fd=REAL_OPEN(real,os.O_RDONLY|os.O_DIRECTORY)
  return SecureDirectory(fd,owner_uid=0,owner_gid=managed.RUNTIME_METADATA_GID)
 def test_real_case_private_file_gid1000_0600(self):self.assertEqual(self.data(),b'{"status":"STOPPING"}')
 def test_real_case_before_file_gid1000_0600(self):self.assertEqual(self.data('/control/evidence/daemon-runs/'+RUN+'/before.json'),b'{"fixture":"before"}')
 def test_real_case_daemon_runs_directory_gid1000_0700(self):
  with self.context(),self.tree('/control/evidence/daemon-runs') as t:self.assertIs(managed.runtime_directory(t,'/control/evidence/daemon-runs'),t)
 def test_real_case_generation_directory_gid1000_0700(self):
  with self.context(),self.tree('/control/evidence/daemon-runs/'+RUN) as t:self.assertIs(managed.runtime_directory(t,'/control/evidence/daemon-runs/'+RUN),t)
 def test_unexpected_file_groups_including_root_group_are_refused(self):
  for gid in [0,1234]:
   with self.subTest(gid=gid):
    self.overrides[str(self.file)]={'st_gid':gid}
    with self.assertRaisesRegex(RuntimeError,'GROUP_CHANGED'):self.data()
 def test_unexpected_generation_directory_group_refused(self):
  self.overrides[str(self.run)]={'st_gid':0}
  with self.assertRaisesRegex(RuntimeError,'DIRECTORY_METADATA'):self.data('/control/evidence/daemon-runs/'+RUN+'/before.json')
 def test_private_control_directory_still_requires_group0(self):
  self.overrides[str(self.private)]={'st_gid':1000}
  with self.assertRaisesRegex(RuntimeError,'DIRECTORY_METADATA'):self.data()
 def test_wrong_file_uid_refused(self):
  self.overrides[str(self.file)]={'st_uid':1000}
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):self.data()
 def test_wrong_directory_uid_refused(self):
  self.overrides[str(self.run)]={'st_uid':1000}
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PARENT'):self.data('/control/evidence/daemon-runs/'+RUN+'/before.json')
 def test_excess_file_permissions_refused(self):
  self.file.chmod(0o640)
  with self.assertRaisesRegex(RuntimeError,'PRIVATE_FILE_REQUIRED|MODE_CHANGED'):self.data()
 def test_excess_directory_permissions_refused(self):
  self.run.chmod(0o750)
  with self.assertRaisesRegex(RuntimeError,'DIRECTORY_METADATA'):self.data('/control/evidence/daemon-runs/'+RUN+'/before.json')
 def test_hardlink_refused(self):
  os.link(self.file,self.private/'retained')
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):self.data()
 def test_final_symlink_refused(self):
  (self.private/'renewal.json').symlink_to(self.file)
  with self.assertRaises(OSError):self.data('/control/private/renewal.json')
 def test_intermediate_symlink_refused(self):
  self.private.rename(self.control/'saved-private');self.private.symlink_to(self.control/'saved-private',target_is_directory=True)
  with self.assertRaises(OSError):self.data()
 def test_access_acl_refused(self):
  with patch('managed.os.getxattr',return_value=b'extended'):
   with self.assertRaisesRegex(RuntimeError,'EXTENDED_ACL'):self.data()
 def test_default_directory_acl_refused(self):
  def acl(fd,name):
   if name=='system.posix_acl_default':return b'extended'
   raise OSError(errno.ENODATA,'fixture')
  with patch('managed.os.getxattr',side_effect=acl):
   with self.assertRaisesRegex(RuntimeError,'EXTENDED_ACL'):self.data()
 def test_unavailable_acl_never_means_absent(self):
  for code in [errno.ENOTSUP,errno.EACCES,errno.EIO]:
   with self.subTest(code=code),patch('managed.os.getxattr',side_effect=OSError(code,'fixture')):
    with self.assertRaisesRegex(RuntimeError,'ACL_QUERY_UNAVAILABLE'):self.data()
 def test_opath_acl_uses_pinned_proc_descriptor(self):
  seen=[]
  def acl(fd,name):seen.append((fd,name));return REAL_GETXATTR(fd,name)
  with patch('managed.os.getxattr',side_effect=acl):self.data()
  self.assertTrue(any(isinstance(fd,str) and fd.startswith('/proc/self/fd/') and name=='system.posix_acl_default' for fd,name in seen))
 def test_content_mutation_during_read_refused(self):
  self.read_hook=lambda:self.file.write_bytes(b'changed-data')
  with self.assertRaisesRegex(RuntimeError,'CHANGED_DURING_READ'):self.data()
 def test_atomic_path_replacement_during_read_refused(self):
  other=self.private/'new';other.write_bytes(b'replacement');other.chmod(0o600);self.read_hook=lambda:os.replace(other,self.file)
  with self.assertRaisesRegex(RuntimeError,'CHANGED_DURING_READ'):self.data()
 def test_invalid_resource_path_refused(self):
  for path in ['/etc/installation.json','/control/evidence/recovery-runs/'+RUN+'/before.json','/control/private/other.json','/control/evidence/daemon-runs/bad/before.json']:
   with self.subTest(path=path),self.context(),self.assertRaisesRegex(RuntimeError,'RUNTIME_METADATA'):managed.runtime_private_bytes(path)
 def test_installation_class_still_requires_group0(self):
  with self.context(),self.assertRaisesRegex(RuntimeError,'GROUP_CHANGED'):managed.trusted_bytes('/control/private/daemon.json',private=True,exact_mode=0o600,gid=0,stable=True)
 def test_writer_reuses_secure_directory_and_explicit_group(self):
  with self.context(),patch('managed.os.geteuid',return_value=0),self.tree('/control/private') as t:
   managed.runtime_write(t,'/control/private','daemon.json','{"status":"STOPPED"}',atomic=True)
   self.assertEqual(managed.runtime_private_bytes('/control/private/daemon.json'),b'{"status":"STOPPED"}')
  self.assertEqual(self.chowns,[(0,1000)]);self.assertEqual(REAL_STAT(self.file).st_uid,1000);self.assertEqual(stat.S_IMODE(REAL_STAT(self.file).st_mode),0o600)
 def test_writer_refuses_bad_existing_group_without_replacement(self):
  self.overrides[str(self.file)]={'st_gid':0};original=self.file.read_bytes()
  with self.context(),patch('managed.os.geteuid',return_value=0),self.tree('/control/private') as t:
   with self.assertRaisesRegex(RuntimeError,'GROUP_CHANGED'):managed.runtime_write(t,'/control/private','daemon.json','replacement',atomic=True)
  self.assertEqual(self.file.read_bytes(),original);self.assertEqual(self.chowns,[])
 def test_writer_refuses_bad_directory_without_chown(self):
  self.overrides[str(self.private)]={'st_gid':1000}
  with self.context(),patch('managed.os.geteuid',return_value=0),self.tree('/control/private') as t:
   with self.assertRaisesRegex(RuntimeError,'DIRECTORY_METADATA'):managed.runtime_write(t,'/control/private','daemon.json','replacement',atomic=True)
  self.assertEqual(self.chowns,[])
 def test_new_before_evidence_retains_gid1000(self):
  self.before.unlink()
  with self.context(),patch('managed.os.geteuid',return_value=0),self.tree('/control/evidence/daemon-runs/'+RUN) as t:
   managed.runtime_write(t,'/control/evidence/daemon-runs/'+RUN,'before.json','{"fixture":"written"}')
   self.assertEqual(managed.runtime_private_bytes('/control/evidence/daemon-runs/'+RUN+'/before.json'),b'{"fixture":"written"}')
  self.assertEqual(self.chowns,[(0,1000)])
 def test_full_writer_admin_stop_upgrade_reconcile_and_read_cycle(self):
  # Real writer/FD reader and reconciliation; all system/DB/process/public-installation effects synthetic.
  with self.context(),contextlib.ExitStack() as st:
   st.enter_context(patch('managed.os.geteuid',return_value=0))
   v,m,raw,config,state=fixture();state.update(status='STOPPING',run_id=RUN,proof_generation=RUN,evidence='/control/evidence/daemon-runs/'+RUN,on_disk_before={n:{'container_id':x['id'],'volume':x['volume'],'volume_inode':i,'image_id':state['resources']['containers'][n]['image_id']} for i,(n,x) in enumerate(common.ITEMS.items())})
   state['resources']['proof_binding']['generation']=RUN;state['isolation']['proof_binding']['generation']=RUN
   old=copy.deepcopy(v);incident=seal(state);world={'profile':v,'publication':incident,'running':{n:True for n in common.ITEMS},'daemon_alive':True};before={'on_disk':state['on_disk_before'],'historical':{'metadata':'unchanged'}}
   private_text=json.dumps({k:x for k,x in incident.items() if k not in ['publication_version','installation_bundle_sha256','daemon_config_sha256','publication_sha256']})
   with self.tree('/control/private') as t:managed.runtime_write(t,'/control/private','daemon.json',private_text,atomic=True)
   self.before.unlink()
   with self.tree('/control/evidence/daemon-runs/'+RUN) as t:managed.runtime_write(t,'/control/evidence/daemon-runs/'+RUN,'before.json',json.dumps(before))
   self.assertEqual(json.loads(managed.runtime_private_bytes('/control/private/daemon.json'))['status'],'STOPPING')
   def reader(path,*a,**kw):
    path=Path(path)
    if str(path).startswith('/control/private/') or path.name=='before.json':return REAL_TRUSTED(path,*a,**kw)
    if path==managed.PUBLIC/'daemon.json':return json.dumps(world['publication']).encode()
    if path.name=='daemon.json':return config
    for n,x in common.ITEMS.items():
     if path==Path(common.ROOT)/'containers'/x['id']/'config.v2.json':return json.dumps({'ID':x['id'],'Name':'/'+n,'Image':before['on_disk'][n]['image_id'],'State':dict(Running=False,Paused=False,Restarting=False,Pid=0,ExitCode=0,OOMKilled=False)}).encode()
    raise AssertionError(str(path))
   class Public:
    def __enter__(self):return self
    def __exit__(self,*a):pass
    def write_public_metadata(self,name,text,**kw):world['publication']=json.loads(text)
   def directory(path,**kw):return self.tree(path) if Path(path)==Path('/control/private') else Public()
   from test_r2 import stopped_app,RECORD
   launcher=Mock();launcher.disk_identity.return_value=before['on_disk'];launcher.historic.return_value=before['historical']
   patches=[patch('managed.os.geteuid',return_value=0),patch('managed.installation',side_effect=lambda:world['profile']),patch('recovery.installation',side_effect=lambda:world['profile']),patch('managed.manifest',return_value=m),patch('managed.trusted_bytes',side_effect=reader),patch('recovery.trusted_bytes',side_effect=reader),patch('managed.read_state',side_effect=lambda:copy.deepcopy(world['publication'])),patch('secure_paths.SecureDirectory.open_absolute',side_effect=directory),patch('recovery.lock_identity',return_value={'device':1,'inode':2}),patch('recovery.no_runtime_activity',return_value=True),patch('managed.application_quiescence',return_value={'state':'STOPPED_AFTER_FAILURE'}),patch('managed.unit_observation',return_value={'fields':dict(stopped_app()['fields'],Id=managed.INFRA_UNIT,User='root',Group='root'),'cgroup_members':[],'jobs':[]}),patch('common.process',return_value=RECORD),patch('recovery.load_launcher',return_value=launcher),patch('common.check_services',return_value=state['system_services']),patch('common.boot',return_value='fixture-boot')]
   for p in patches:st.enter_context(p)
   # Existing ordered recovery with synthetic services/processes, followed by the inert transition.
   events=[];binding={'context':{'process':state['daemon']},'disk':before['on_disk'],'historical':before['historical']}
   def physical_inspect():return {'expected_sha256':recovery.sha(binding),'binding':copy.deepcopy(binding),'running':copy.deepcopy(world['running'])}
   def stop(name):world['running'][name]=False;events.append(name)
   def terminate(record,timeout):self.assertFalse(any(world['running'].values()));world['daemon_alive']=False;events.append('daemon')
   with patch('common.alive',side_effect=lambda record:world['daemon_alive']),patch('common.runtime_processes',return_value=[]),patch('recovery.Path.exists',return_value=False):
    stopped=recovery.ordered_recovery(recovery.sha(binding),inspect=physical_inspect,stop=stop,terminate=terminate)
   self.assertEqual(stopped['status'],'STOPPED');self.assertEqual(events,['eiah-validation-postgres','eiah-validation-redis','daemon'])
   self.assertFalse(any(world['running'].values()));self.assertFalse(world['daemon_alive'])
   # Inert upgrade and reverse pointer use existing publish protocol and retain same incident.
   for ident in ['2'*64,old['bundle_sha256'],'2'*64]:
    world['profile']=dict(old,bundle_sha256=ident,release=str(deploy.PREFIX/'releases'/ident));managed.publish({'status':'STOPPED','installation_state':'INSTALLED_NOT_STARTED','run_id':None,'isolation':{'status':'NOT_APPROVED'}})
    self.assertEqual(world['publication']['status'],'STOPPING');self.assertEqual(world['publication']['pending_incident'],incident)
   initial=recovery.stopped_snapshot();self.assertEqual(initial['status'],'PHYSICALLY_STOPPED')
   result=recovery.reconcile_stopped(initial['expected_sha256']);self.assertEqual(result['status'],'STOPPED');self.assertTrue(result['publication_coherent']);self.assertEqual(world['publication']['isolation'],{'status':'NOT_APPROVED'})
   private=json.loads(managed.runtime_private_bytes('/control/private/daemon.json'));self.assertEqual(private['status'],'STOPPED');self.assertEqual(private['stopped_incident'],incident)
   self.assertEqual(recovery.reconcile_stopped(initial['expected_sha256'])['status'],'ALREADY_STOPPED');self.assertTrue(all(pair==(0,1000) for pair in self.chowns))
