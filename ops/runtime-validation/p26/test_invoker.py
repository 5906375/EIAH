"""Offline invoker identity regression. No sudo, services, network or operational writes.
Synthetic /proc trees model root; one test reads only this UID1000 process.
Entrypoint tests execute the real stopped_snapshot/no_runtime_activity predicates.
"""
import os,sys,stat,json,copy,hashlib,types,contextlib,tempfile,unittest
from pathlib import Path
from unittest.mock import patch,Mock
import common,managed,recovery,service
from test_p261 import Offline
from test_p261b import fixture,seal
from test_r2 import stopped_app

READ_TEXT=Path.read_text;READ_BYTES=Path.read_bytes;STAT=Path.stat;RESOLVE=Path.resolve;READLINK=os.readlink

def executable_meta(name):
 return types.SimpleNamespace(st_dev=1,st_ino=10 if 'python' in name else 11,st_mode=stat.S_IFREG|0o755,st_uid=0,st_gid=0,st_nlink=1,st_size=512,st_mtime_ns=1,st_ctime_ns=1)

class World:
 def __init__(self):
  self.profile,self.manifest,self.raw,self.config,self.state=fixture()
  self.script=self.profile['release']+'/service.py';self.me=101;self.hook=None;self.counts={}
  self.nodes={};self.add(101,200,'/usr/bin/python3.8',[b'/usr/bin/python3',b'-I',b'-S',b'-B',self.script.encode(),b'diagnose-reconciliation'],'python3')
  self.add(200,300,'/usr/bin/sudo',[b'sudo']+self.nodes[101]['argv'],'sudo')
 def add(self,pid,parent,exe,argv,comm):
  self.nodes[pid]=dict(parent=parent,exe=exe,argv=list(argv),comm=comm,start=str(pid*10),uid=0,boot='fixture-boot',groups='0::/user.slice/session.scope\n',ns={'pid':'pid:[1]','user':'user:[1]'},state='S')
 def touch(self,op,pid):
  self.counts[(op,pid)]=self.counts.get((op,pid),0)+1
  if self.hook:self.hook(op,pid,self.counts[(op,pid)])
  if pid not in self.nodes:raise FileNotFoundError(pid)
  return self.nodes[pid]
 def identity(self,pid):
  n=self.touch('identity',pid)
  if n.get('missing') or n['state']=='Z':return None
  return dict(pid=pid,boot_id=n['boot'],start_ticks=n['start'],uid=n['uid'],argv_sha256=hashlib.sha256(b'\0'.join(n['argv'])+b'\0').hexdigest())
 def proc(self,path):
  parts=Path(path).parts
  return (int(parts[2]),'/'.join(parts[3:])) if len(parts)>3 and parts[1]=='proc' and parts[2].isdigit() else (None,None)
 def text(self,path,*a,**kw):
  pid,name=self.proc(path)
  if pid is None:return READ_TEXT(path,*a,**kw)
  n=self.touch('text:'+name,pid)
  if name=='comm':return n['comm']+'\n'
  if name=='cgroup':return n['groups']
  if name=='stat':
   tail=[n['state'],str(n['parent'])]+['0']*17+[n['start']]
   return str(pid)+' ('+n['comm']+') '+' '.join(tail)
  raise AssertionError(str(path))
 def binary(self,path,*a,**kw):
  pid,name=self.proc(path)
  if pid is None:return READ_BYTES(path,*a,**kw)
  n=self.touch('bytes:'+name,pid)
  if name=='cmdline':return b'\0'.join(n['argv'])+b'\0'
  raise AssertionError(str(path))
 def link(self,path,*a,**kw):
  pid,name=self.proc(path)
  if pid is None:return READLINK(path,*a,**kw)
  n=self.touch('link:'+name,pid)
  if name=='exe':return n['exe']
  if name.startswith('ns/'):return n['ns'][name[3:]]
  raise AssertionError(str(path))
 def stat(self,path,*a,**kw):
  pid,name=self.proc(path)
  if pid is not None and name=='exe':
   n=self.touch('stat:exe',pid);return executable_meta(n.get('meta_exe',n['exe']))
  if str(path) in ['/usr/bin/python3.8','/usr/bin/sudo']:return executable_meta(str(path))
  return STAT(path,*a,**kw)
 def resolve(self,path,*a,**kw):
  if str(path)=='/usr/bin/python3':return Path('/usr/bin/python3.8')
  if str(path)=='/usr/bin/sudo':return Path(path)
  return RESOLVE(path,*a,**kw)
 def directory(self,path):
  if str(path)=='/proc':return iter([Path('/proc')/str(pid) for pid in list(self.nodes)])
  raise AssertionError(str(path))
 def reader(self,path,*a,**kw):
  if str(path) in ['/usr/bin/python3.8','/usr/bin/sudo']:return b'approved-executable'
  return self.data_reader(path,*a,**kw)
 def context(self):
  w=self;st=contextlib.ExitStack()
  for item in [patch('common.process',side_effect=self.identity),patch('common.boot',return_value='fixture-boot'),patch('recovery.os.getpid',return_value=self.me),patch('recovery.os.geteuid',return_value=0),patch('recovery.installation',return_value=self.profile),patch('recovery.__file__',self.profile['release']+'/recovery.py'),patch('recovery.Path.read_text',lambda p,*a,**kw:w.text(p,*a,**kw)),patch('recovery.Path.read_bytes',lambda p,*a,**kw:w.binary(p,*a,**kw)),patch('recovery.Path.stat',lambda p,*a,**kw:w.stat(p,*a,**kw)),patch('recovery.Path.resolve',lambda p,*a,**kw:w.resolve(p,*a,**kw)),patch('recovery.Path.iterdir',lambda p:w.directory(p)),patch('recovery.os.readlink',side_effect=self.link),patch('recovery.trusted_bytes',side_effect=self.reader),patch('common.runtime_processes',return_value=[]),patch('recovery.os.path.lexists',return_value=False),patch('common.port_lines',return_value=[]),patch('managed.application_processes',return_value=[]),patch('common.check_services',return_value=self.state['system_services'])]:st.enter_context(item)
  return st
 def data_reader(self,path,*a,**kw):raise AssertionError(str(path))
 def check(self,pid=200):
  n=self.nodes[pid]
  with self.context():return recovery.proven_invoker(pid,n['comm'],n['argv']+[b''])

class InvokerRegression(Offline):
 def setUp(self):super().setUp();self.w=World()
 def test_legitimate_sudo_ancestor(self):self.assertTrue(self.w.check())
 def test_sudo_monitor_chain(self):
  self.w.nodes[200]['parent']=201;self.w.add(201,300,'/usr/bin/sudo',self.w.nodes[200]['argv'],'sudo');self.assertTrue(self.w.check(201))
 def test_own_process_is_skipped_by_real_gate(self):
  del self.w.nodes[200]
  with self.w.context():self.assertTrue(recovery.no_runtime_activity())
 def test_legitimate_sudo_passes_real_gate(self):
  with self.w.context():self.assertTrue(recovery.no_runtime_activity())
 def test_external_sudo_not_ancestor(self):
  self.w.add(400,300,'/usr/bin/sudo',self.w.nodes[200]['argv'],'sudo');self.assertFalse(self.w.check(400))
 def test_wrong_executable(self):self.w.nodes[200]['exe']='/usr/bin/node';self.assertFalse(self.w.check())
 def test_wrong_executable_object(self):self.w.nodes[200]['meta_exe']='python';self.assertFalse(self.w.check())
 def test_wrong_python_image(self):self.w.nodes[101]['exe']='/tmp/python';self.assertFalse(self.w.check())
 def test_wrong_arguments(self):self.w.nodes[200]['argv'][-1]=b'supervise';self.assertFalse(self.w.check())
 def test_wrong_release_path(self):self.w.nodes[101]['argv'][4]=b'/other/service.py';self.assertFalse(self.w.check())
 def test_worktree_privileged_context_is_not_accepted(self):
  with self.w.context(),patch('recovery.__file__','/worktree/recovery.py'):self.assertFalse(recovery.proven_invoker(200,'sudo',self.w.nodes[200]['argv']+[b'']))
 def test_wrong_uid(self):self.w.nodes[200]['uid']=1000;self.assertFalse(self.w.check())
 def test_boot_mismatch(self):self.w.nodes[200]['boot']='another-boot';self.assertFalse(self.w.check())
 def test_namespace_mismatch(self):self.w.nodes[200]['ns']['user']='user:[other]';self.assertFalse(self.w.check())
 def test_managed_cgroup_cannot_be_exempted(self):self.w.nodes[200]['groups']='0::/system.slice/'+managed.INFRA_UNIT+'\n';self.assertFalse(self.w.check())
 def test_malformed_cgroup(self):self.w.nodes[200]['groups']='not-a-cgroup';self.assertFalse(self.w.check())
 def test_different_external_cgroup_still_requires_real_ancestry(self):self.w.nodes[200]['groups']='0::/user.slice/another-session.scope\n';self.assertTrue(self.w.check())
 def test_pid_reuse_or_start_ticks_change(self):
  def hook(op,pid,count):
   if op=='identity' and pid==200 and count==2:self.w.nodes[200]['start']='9999'
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_self_identity_change(self):
  def hook(op,pid,count):
   if op=='identity' and pid==101 and count==2:self.w.nodes[101]['start']='9999'
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_ancestry_changes_during_read(self):
  def hook(op,pid,count):
   if op=='text:stat' and pid==200 and count==2:self.w.nodes[200]['parent']=999
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_ancestry_changes_during_final_recheck(self):
  def hook(op,pid,count):
   if op=='identity' and pid==101 and count==3:self.w.nodes[101]['parent']=999
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_disappeared_observed_process_fails_closed(self):self.w.nodes[200]['missing']=True;self.assertFalse(self.w.check())
 def test_inaccessible_identity_fails_closed(self):
  def hook(op,pid,count):
   if op=='bytes:cmdline' and pid==200:raise PermissionError('fixture')
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_arguments_change_during_read(self):
  def hook(op,pid,count):
   if op=='identity' and pid==200 and count==2:self.w.nodes[200]['argv'].append(b'changed')
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_cgroup_changes_during_read(self):
  def hook(op,pid,count):
   if op=='text:cgroup' and pid==200 and count==2:self.w.nodes[200]['groups']='0::/different\n'
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_process_disappears_during_read(self):
  def hook(op,pid,count):
   if op=='identity' and pid==200 and count==2:raise FileNotFoundError(pid)
  self.w.hook=hook;self.assertFalse(self.w.check())
 def test_unknown_wrapper_does_not_get_exemption(self):self.w.nodes[200]['exe']='/usr/bin/bash';self.assertFalse(self.w.check())
 def test_cyclic_parent_chain_blocks(self):self.w.nodes[101]['parent']=101;self.assertFalse(self.w.check())
 def test_unknown_action_blocks(self):self.w.nodes[101]['argv'][-1]=b'unknown';self.assertFalse(self.w.check())
 def test_reconciliation_command_invoker(self):
  self.w.nodes[101]['argv']=self.w.nodes[101]['argv'][:5]+[b'reconcile-stopped',b'--expected-sha256',b'a'*64];self.w.nodes[200]['argv']=[b'sudo']+self.w.nodes[101]['argv'];self.assertTrue(self.w.check())
 def blocked_process(self,comm,exe,args,state='S'):
  self.w.add(400,300,exe,args,comm);self.w.nodes[400]['state']=state
  with self.w.context(),self.assertRaisesRegex(RuntimeError,'BANK_OR_SUPERVISOR_REMAINS'):recovery.no_runtime_activity()
 def test_active_supervisor_blocks(self):self.blocked_process('python3','/usr/bin/python3.8',[b'python3',self.w.script.encode(),b'supervise'])
 def test_residual_supervisor_blocks(self):self.blocked_process('python3','/usr/bin/python3.8',[b'python3',b'/old/release/service.py',b'supervise'])
 def test_lookalike_argument_is_not_generically_ignored(self):self.blocked_process('node','/usr/bin/node',[b'node',self.w.script.encode()])
 def test_resume_docker_process_blocks(self):self.blocked_process('python3','/usr/bin/python3.8',[b'python3',b'/worktree/resume-docker.py'])
 def test_postgresql_blocks(self):self.blocked_process('postgres','/usr/bin/postgres',[b'postgres'])
 def test_redis_blocks(self):self.blocked_process('redis-server','/usr/bin/redis-server',[b'redis-server'])
 def test_zombie_bank_rule_is_preserved(self):self.blocked_process('postgres','/usr/bin/postgres',[b'postgres'],'Z')
 def test_read_current_unprivileged_process_without_sudo(self):
  # Exercise the actual /proc reader, not a mocked process tree or root identity.
  value=recovery.invoker_process(os.getpid());self.assertEqual(value['identity']['uid'],1000);self.assertEqual(value['ppid'],os.getppid());self.assertTrue(value['argv'])

class EntrypointPredicateRegression(Offline):
 def setUp(self):super().setUp();self.w=World()
 def context(self):
  w=self.w;v,m,raw,config,state=w.profile,w.manifest,w.raw,w.config,copy.deepcopy(w.state)
  state.update(status='STOPPING',evidence=str(managed.CONTROL/'evidence/daemon-runs'/state['run_id']),on_disk_before={n:{'container_id':x['id'],'volume':x['volume'],'volume_inode':i,'image_id':state['resources']['containers'][n]['image_id']} for i,(n,x) in enumerate(common.ITEMS.items())})
  incident=seal(state);self.data={'publication':incident,'private':{k:x for k,x in incident.items() if k not in ['publication_version','installation_bundle_sha256','daemon_config_sha256','publication_sha256']}};before={'on_disk':state['on_disk_before'],'historical':{'metadata':'unchanged'}}
  def reader(path,*a,**kw):
   path=Path(path)
   if path==managed.CONTROL/'private/daemon.json':return json.dumps(self.data['private']).encode()
   if path==Path(state['evidence'])/'before.json':return json.dumps(before).encode()
   for name,x in common.ITEMS.items():
    if path==Path(common.ROOT)/'containers'/x['id']/'config.v2.json':return json.dumps({'ID':x['id'],'Name':'/'+name,'Image':before['on_disk'][name]['image_id'],'State':dict(Running=False,Paused=False,Restarting=False,Pid=0,ExitCode=0,OOMKilled=False)}).encode()
   raise AssertionError(str(path))
  w.data_reader=reader;launcher=Mock();launcher.disk_identity.return_value=before['on_disk'];launcher.historic.return_value=before['historical'];st=contextlib.ExitStack()
  for item in [patch('managed.installation',return_value=v),patch('managed.manifest',return_value=m),patch('managed.read_state',side_effect=lambda:copy.deepcopy(self.data['publication'])),patch('recovery.lock_identity',return_value={'device':1,'inode':2}),patch('managed.application_quiescence',return_value={'state':'STOPPED_AFTER_FAILURE'}),patch('managed.unit_observation',return_value={'fields':dict(stopped_app()['fields'],Id=managed.INFRA_UNIT,User='root',Group='root'),'cgroup_members':[],'jobs':[]}),patch('recovery.load_launcher',return_value=launcher),patch('service.bootstrap',return_value=Path(v['release'])),patch('managed.configure')]:st.enter_context(item)
  st.enter_context(w.context());return st
 def test_full_diagnostic_entrypoint_exercises_real_predicate(self):
  with self.context(),patch('service.sys.argv',[self.w.script,'diagnose-reconciliation']),patch('builtins.print') as output,patch('recovery.reconcile_stopped') as mutation,patch('common.save') as save,patch('fcntl.flock') as lock:
   service.main();value=json.loads(output.call_args.args[0]);self.assertEqual(value['status'],'PHYSICALLY_STOPPED');self.assertEqual(value['published_status'],'STOPPING');self.assertEqual(value['isolation'],'NOT_APPROVED');self.assertEqual(value['expected_sha256'],recovery.sha(value['binding']));mutation.assert_not_called();save.assert_not_called();lock.assert_not_called();self.assertGreater(self.w.counts.get(('identity',200),0),0)
 def test_full_diagnostic_entrypoint_rejects_real_supervisor(self):
  self.w.add(400,300,'/usr/bin/python3.8',[b'python3',self.w.script.encode(),b'supervise'],'python3')
  with self.context(),patch('service.sys.argv',[self.w.script,'diagnose-reconciliation']),patch('builtins.print') as output,self.assertRaisesRegex(RuntimeError,'BANK_OR_SUPERVISOR_REMAINS'):service.main()
  output.assert_not_called()
 def test_official_reconciliation_uses_real_inspection_and_preserves_incident(self):
  with self.context():
   initial=recovery.stopped_snapshot();incident=copy.deepcopy(self.data['publication'])
   def writer(value):
    self.data['private']=copy.deepcopy(value);self.data['publication']=seal(dict(value,publication_version=2,installation_bundle_sha256=self.w.profile['bundle_sha256'],daemon_config_sha256=self.w.manifest['files']['daemon.json']))
   with patch('managed.write_stopped',side_effect=writer):
    result=recovery.reconcile_stopped(initial['expected_sha256']);self.assertEqual(result['status'],'STOPPED');self.assertTrue(result['publication_coherent']);self.assertEqual(self.data['publication']['stopped_incident'],incident);self.assertEqual(self.data['publication']['isolation'],{'status':'NOT_APPROVED'});self.assertEqual(recovery.reconcile_stopped(initial['expected_sha256'])['status'],'ALREADY_STOPPED')
 def test_full_reconciliation_entrypoint_with_real_predicate(self):
  events=[]
  class Directory:
   def __enter__(self):return self
   def __exit__(self,*a):pass
   def open_lock(self,name):
    self_test.assertEqual(name,'eiah-runtime-validation-p26.lock');return os.dup(fd)
  self_test=self
  with tempfile.TemporaryDirectory() as d:
   fd=os.open(Path(d)/'fixture-lock',os.O_RDWR|os.O_CREAT|os.O_EXCL,0o600)
   try:
    with self.context():
     initial=recovery.stopped_snapshot();incident=copy.deepcopy(self.data['publication']);digest=initial['expected_sha256']
     self.w.nodes[101]['argv']=self.w.nodes[101]['argv'][:5]+[b'reconcile-stopped',b'--expected-sha256',digest.encode()];self.w.nodes[200]['argv']=[b'sudo']+self.w.nodes[101]['argv']
     def writer(value):
      self.assertIn('lock',events);self.data['private']=copy.deepcopy(value);self.data['publication']=seal(dict(value,publication_version=2,installation_bundle_sha256=self.w.profile['bundle_sha256'],daemon_config_sha256=self.w.manifest['files']['daemon.json']))
     with patch('service.sys.argv',[self.w.script,'reconcile-stopped','--expected-sha256',digest]),patch('secure_paths.SecureDirectory.open_absolute',return_value=Directory()),patch('fcntl.flock',side_effect=lambda *a:events.append('lock')),patch('common.new_run',return_value=('fixture',Path(d))),patch('common.save',side_effect=lambda path,value:events.append(value)),patch('managed.write_stopped',side_effect=writer),patch('builtins.print') as output:
      service.main();result=json.loads(output.call_args.args[0]);self.assertEqual(result['status'],'STOPPED');self.assertTrue(result['publication_coherent']);self.assertEqual(self.data['publication']['stopped_incident'],incident);self.assertFalse(result['forced_kill']);self.assertEqual(events[0],'lock')
   finally:os.close(fd)
 def test_inert_installation_keeps_pending_incident(self):
  from test_r2 import InstallerCompatibilityRegression
  InstallerCompatibilityRegression().test_existing_bootstrap_installation_protocol_preserves_pending_incident()

