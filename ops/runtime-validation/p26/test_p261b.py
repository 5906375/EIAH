"""V2 contract and security tests. Synthetic only; no operational processes."""
import os,json,copy,hashlib,types,stat,tempfile,unittest,sys
from pathlib import Path
from unittest.mock import patch,Mock
import common,managed,renewal,deploy,runtime
from test_p261 import Offline
DOCKER_IMPL=common.docker

def fixture():
 config=dict(common.EXPECTED_CONFIG,group='root');raw_config=(json.dumps(config,sort_keys=True,indent=2)+'\n').encode()
 m={'version':2,'files':{n:'a'*64 for n in managed.CODE},'unit_templates':deploy.units(Path('@RELEASE@')),'daemon_config':config};m['files']['daemon.json']=hashlib.sha256(raw_config).hexdigest()
 raw=(json.dumps(m,sort_keys=True,indent=2)+'\n').encode();ident=hashlib.sha256(raw).hexdigest();profile={'version':2,'release':str(deploy.PREFIX/'releases'/ident),'bundle_sha256':ident,'base':str(common.BASE),'uid':1000,'gid':1000}
 state={'publication_version':2,'installation_bundle_sha256':ident,'daemon_config_sha256':m['files']['daemon.json'],'status':'READY','run_id':'20261215T120000Z-abcdef123456','proof_generation':'20261215T120000Z-abcdef123456','proof_cycle_id':'b'*32,'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':'fixture-boot','proof_started_boottime':100,'proof_completed_boottime':105,'system_services':{'docker.service':'inactive','docker.socket':'inactive','containerd.service':'inactive'}}
 for key,pid,args in [('supervisor',100,['/usr/bin/python3','-I','-S','-B',profile['release']+'/service.py','supervise']),('daemon',200,['/usr/bin/dockerd','--config-file',profile['release']+'/daemon.json'])]:state[key]={'pid':pid,'uid':0,'start_ticks':'1','boot_id':'fixture-boot','argv_sha256':hashlib.sha256(b'\0'.join(x.encode() for x in args)+b'\0').hexdigest()}
 binding={'generation':state['run_id'],'cycle_id':state['proof_cycle_id'],'boot_id':state['proof_boot_id'],'started_boottime':100}
 images=['sha256:a4e776abbb1b6d9372c661610c6ed8faac9a8f15aa5858e77271b2dcd900950f','sha256:7631cf0694bd7ce08b1c4052bef663c5142de1614f0ca75d4966a1ed0b2ba4e4'];containers={}
 for i,(name,x) in enumerate(common.ITEMS.items()):containers[name]={'id':x['id'],'running':True,'pid':800+i,'volume':x['volume'],'image_id':images[i],'ip':'172.17.0.'+str(i+2),'restart_policy':'no','actual_published_ports':{},'image_digest':x['digest'],'volume_source':common.ROOT+'/volumes/'+x['volume']+'/_data','destination':x['destination'],'port':x['port']}
 state['resources']={'network_id':common.NET,'internal':True,'subnet':'172.17.0.0/16','containers':containers,'proof_binding':copy.deepcopy(binding)};state['isolation']={'status':'PASS','failures':[],'pending':[],'proof_binding':copy.deepcopy(binding)}
 return profile,m,raw,raw_config,state

def seal(state):
 state=copy.deepcopy(state);state.pop('publication_sha256',None);state['publication_sha256']=managed.digest(state);return state

class ProtectedModel(Offline):
 def setUp(self):
  super().setUp();self.v,self.m,self.raw,self.config,self.state=fixture()
 def reader(self,path,*args,**kwargs):
  path=Path(path)
  if path==managed.REGISTRY:return json.dumps(self.v).encode()
  if path==managed.manifest_path(self.v['bundle_sha256']):return self.raw
  if path==managed.PUBLIC/'daemon.json':return json.dumps(seal(self.state)).encode()
  if path==Path(self.v['release'])/'daemon.json':return self.config
  raise FileNotFoundError
 def context(self):
  from contextlib import ExitStack
  stack=ExitStack();stack.enter_context(patch('managed.trusted_bytes',side_effect=self.reader));stack.enter_context(patch('common.boot',return_value='fixture-boot'));stack.enter_context(patch('common.alive',return_value=True));stack.enter_context(patch('renewal.clock',return_value=105));return stack
 def test_valid_v2_profile_and_publication(self):
  with self.context():self.assertEqual(common.daemon_state()['run_id'],self.state['run_id'])
 def test_valid_v1_is_explicit(self):
  self.v['version']=1
  with patch('managed.trusted_bytes',side_effect=self.reader),patch('managed.os.path.lexists',return_value=False):self.assertEqual(managed.installation()['version'],1)
 def test_v1_cannot_point_at_v2_manifest(self):
  self.v['version']=1
  with patch('managed.trusted_bytes',side_effect=self.reader),patch('managed.os.path.lexists',return_value=True):
   with self.assertRaisesRegex(RuntimeError,'LEGACY_PROFILE_POINTS'):managed.installation()
 def test_uninstalled_is_explicit(self):
  with patch('managed.trusted_bytes',side_effect=FileNotFoundError),patch('managed.os.path.lexists',return_value=False):self.assertIsNone(managed.installation())
 def test_partial_installation_never_becomes_legacy(self):
  with patch('managed.trusted_bytes',side_effect=FileNotFoundError),patch('managed.os.path.lexists',return_value=True):
   with self.assertRaisesRegex(RuntimeError,'INSTALLATION_INCOMPLETE'):managed.installation()
 def test_disabled_v2_does_not_downgrade(self):
  with patch('managed.trusted_bytes',return_value=json.dumps({'version':2,'disabled':True,'previous_release':'a'*64}).encode()):
   with self.assertRaisesRegex(RuntimeError,'INSTALLATION_DISABLED'):managed.installation()
 def test_legacy_tombstone_cannot_disable_v2_as_legacy(self):
  with patch('managed.trusted_bytes',return_value=json.dumps({'version':1,'disabled':True,'previous_release':'a'*64}).encode()),patch('managed.os.path.lexists',return_value=True):
   with self.assertRaisesRegex(RuntimeError,'DISABLE_DOWNGRADE_FORBIDDEN'):managed.installation()
 def test_boolean_version_is_not_v1(self):
  self.v['version']=True
  with patch('managed.trusted_bytes',side_effect=self.reader):
   with self.assertRaisesRegex(RuntimeError,'VERSION_INVALID'):managed.installation()
 def test_missing_manifest_blocks(self):
  def reader(path,*a,**kw):
   if Path(path)==managed.REGISTRY:return json.dumps(self.v).encode()
   raise FileNotFoundError
  with patch('managed.trusted_bytes',side_effect=reader):
   with self.assertRaisesRegex(RuntimeError,'MANIFEST_MISSING'):managed.installation()
 def test_manifest_tampering_blocks(self):
  self.raw=b'{}'
  with self.context():
   with self.assertRaisesRegex(RuntimeError,'MANIFEST_DIVERGED'):managed.installation()
 def test_missing_publication_cannot_read_user_state(self):
  original=self.reader
  def reader(path,*a,**kw):
   if Path(path)==managed.PUBLIC/'daemon.json':raise FileNotFoundError
   return original(path,*a,**kw)
  with patch('managed.trusted_bytes',side_effect=reader),patch('common.read',side_effect=AssertionError('LEGACY_FALLBACK')):
   with self.assertRaisesRegex(RuntimeError,'PUBLICATION_MISSING'):common.read_daemon_state()
 def test_wrong_publication_hash_blocks(self):
  original=self.reader
  def reader(path,*a,**kw):
   if Path(path)==managed.PUBLIC/'daemon.json':return json.dumps(dict(seal(self.state),publication_sha256='0'*64)).encode()
   return original(path,*a,**kw)
  with patch('managed.trusted_bytes',side_effect=reader):
   with self.assertRaisesRegex(RuntimeError,'INTEGRITY_FAILED'):managed.read_state()
 def test_installation_config_or_bundle_mismatch_blocks(self):
  for key in ['installation_bundle_sha256','daemon_config_sha256']:
   old=copy.deepcopy(self.state)
   with self.subTest(key=key):
    self.state[key]='0'*64
    with self.context():
     with self.assertRaises(RuntimeError):common.daemon_state()
    self.state=old
 def test_generation_cycle_and_boot_mixes_block(self):
  for mutate in [lambda s:s.update(proof_generation='other'),lambda s:s['resources']['proof_binding'].update(cycle_id='c'*32),lambda s:s['isolation']['proof_binding'].update(generation='other'),lambda s:s['supervisor'].update(boot_id='other'),lambda s:s.update(proof_boot_id='other')]:
   old=copy.deepcopy(self.state);mutate(self.state)
   with self.subTest(state=self.state['proof_cycle_id']),self.context():
    with self.assertRaises(RuntimeError):common.daemon_state()
   self.state=old
 def test_35_seconds_still_expires(self):
  with self.context(),patch('renewal.clock',return_value=135):
   with self.assertRaisesRegex(RuntimeError,'STALE'):common.daemon_state()
 def test_future_or_slow_interval_blocks(self):
  for end in [99,106,113]:
   self.state['proof_completed_boottime']=end
   with self.subTest(end=end),self.context():
    with self.assertRaises(RuntimeError):common.daemon_state()
 def test_nonroot_and_wrong_process_context_block(self):
  for key,value in [('uid',1000),('argv_sha256','0'*64),('pid',0),('start_ticks','invalid')]:
   old=copy.deepcopy(self.state);self.state['supervisor'][key]=value
   with self.subTest(key=key),self.context():
    with self.assertRaises(RuntimeError):common.daemon_state()
   self.state=old
 def test_lost_supervisor_blocks(self):
  with self.context(),patch('common.alive',return_value=False):
   with self.assertRaisesRegex(RuntimeError,'NOT_READY'):common.daemon_state()
 def test_incomplete_isolation_never_passes(self):
  for key,value in [('status','FAIL'),('pending',['query']),('failures',['IPv6'])]:
   old=copy.deepcopy(self.state);self.state['isolation'][key]=value
   with self.subTest(key=key),self.context():
    with self.assertRaisesRegex(RuntimeError,'ISOLATION_NOT_APPROVED'):common.daemon_state()
   self.state=old
 def test_ips_interpreted_semantically(self):
  c=self.state['resources']['containers']['eiah-validation-postgres']
  for ip in ['172.17.999.1','172.18.0.2','::1','172.17.0.0','172.17.255.255','172.17.0.1','172.17.0.3']:
   c['ip']=ip
   with self.subTest(ip=ip),self.context():
    with self.assertRaises(RuntimeError):common.daemon_state()
 def test_unexpected_resources_images_mounts_ports_block(self):
  for key,value in [('id','unknown'),('volume','historical'),('image_id','other'),('image_digest','other'),('volume_source','/var/lib/docker'),('port',5433),('actual_published_ports',{'5432/tcp':[{'HostIp':'0.0.0.0'}]})]:
   old=copy.deepcopy(self.state);self.state['resources']['containers']['eiah-validation-postgres'][key]=value
   with self.subTest(key=key),self.context():
    with self.assertRaises(RuntimeError):common.daemon_state()
   self.state=old
 def test_unexpected_container_blocks(self):
  self.state['resources']['containers']['unknown']={}
  with self.context():
   with self.assertRaisesRegex(RuntimeError,'CONTAINER_SET'):common.daemon_state()
 def test_user_never_executes_docker_in_v2(self):
  with self.context(),patch('common.run') as run:
   with self.assertRaisesRegex(RuntimeError,'DOCKER_API_FORBIDDEN'):DOCKER_IMPL('info')
   run.assert_not_called()
 def test_resource_read_uses_publication_not_docker(self):
  with self.context():self.assertEqual(common.validate_resources(running=True)['network_id'],common.NET)
 def test_snapshot_uses_single_cycle_and_no_docker(self):
  with self.context(),patch('common.runtime_processes',return_value=[{'pid':200,'comm':'dockerd'},{'pid':300,'comm':'containerd-shim-runc-v2'},{'pid':301,'comm':'containerd-shim-runc-v2'}]):
   result=common.published_snapshot();self.assertEqual(result['proof_cycle_id'],self.state['proof_cycle_id']);self.assertEqual(result['authority'],'ROOT_FULL_PROOF')
 def test_manual_app_start_does_not_escalate(self):
  with self.context(),patch('runtime.read',return_value=None),patch('runtime.port_lines',return_value=[]),patch('runtime.Path.exists',return_value=True),patch('runtime.artifacts'),patch('runtime.run') as run,patch('builtins.print') as output:
   with self.assertRaises(SystemExit):runtime.start()
   self.assertEqual(json.loads(output.call_args.args[0])['status'],'MANUAL_ADMIN_REQUIRED');run.assert_not_called()
 def test_internal_snapshot_failure_has_no_legacy_fallback(self):
  with patch('runtime.os.getuid',return_value=1000),patch('runtime.sys.argv',['runtime.py','infrastructure-snapshot']),patch('managed.installation',side_effect=RuntimeError('INSTALLATION_MANIFEST_DIVERGED')),patch('runtime.Path.mkdir',side_effect=AssertionError('WRITE')):
   with self.assertRaisesRegex(RuntimeError,'MANIFEST_DIVERGED'):runtime.main()

class MetadataAndUnits(Offline):
 def read_fixture(self,change=None,acl=b'',race=False):
  good=types.SimpleNamespace(st_mode=stat.S_IFREG|0o640,st_uid=0,st_gid=1000,st_nlink=1,st_size=2,st_mtime_ns=1,st_ctime_ns=1,st_dev=1,st_ino=1)
  if change:setattr(good,*change)
  after=copy.copy(good)
  if race:after.st_mtime_ns=2
  with patch('managed.os.open',return_value=999),patch('managed.os.close'),patch('managed.os.fstat',side_effect=[good,after]),patch('managed.os.read',side_effect=[b'{}',b'']),patch('managed.os.getxattr',return_value=acl):return managed.trusted_bytes('/fixture',exact_mode=0o640,gid=1000,stable=True)
 def test_exact_root_publication_metadata_accepted(self):self.assertEqual(self.read_fixture(),b'{}')
 def test_wrong_owner_group_mode_hardlink_rejected(self):
  for field,value in [('st_uid',1000),('st_gid',999),('st_mode',stat.S_IFREG|0o644),('st_nlink',2)]:
   with self.subTest(field=field):
    with self.assertRaises(RuntimeError):self.read_fixture((field,value))
 def test_in_place_change_during_read_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'CHANGED_DURING_READ'):self.read_fixture(race=True)
 def test_extended_acl_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'ACCESS_ACL'):self.read_fixture(acl=b'fixture')
 def test_root_socket_and_acl_required(self):
  with patch('managed.os.lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFSOCK|0o660,st_uid=0,st_gid=1000)):
   with self.assertRaisesRegex(RuntimeError,'ROOT_EXCLUSIVE'):managed.check_private_socket()
  with patch('managed.os.lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFSOCK|0o660,st_uid=0,st_gid=0)),patch('managed.no_access_acl') as acl:managed.check_private_socket();acl.assert_called_once()
 def test_socket_symlink_rejected(self):
  with patch('managed.os.lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFLNK|0o777,st_uid=0,st_gid=0)):
   with self.assertRaisesRegex(RuntimeError,'ROOT_EXCLUSIVE'):managed.check_private_socket()
 def test_system_manager_and_privilege_properties(self):
  u=deploy.units(Path('/usr/local/lib/eiah-runtime-validation/releases')/('a'*64));app=u[managed.APP_UNIT];infra=u[managed.INFRA_UNIT]
  for s in ['User=jusall','Group=jusall','NoNewPrivileges=yes','CapabilityBoundingSet=','HOME=/home/jusall','Type=notify','NotifyAccess=main','After='+managed.INFRA_UNIT,'BindsTo='+managed.INFRA_UNIT]:self.assertIn(s,app)
  for text in u.values():self.assertNotIn('ConditionUser',text);self.assertNotIn('pulseaudio',text);self.assertNotIn('graphical-session',text);self.assertNotIn('docker.service',text);self.assertIn('Restart=no',text);self.assertIn('SendSIGKILL=no',text)
  self.assertNotIn(managed.APP_UNIT,infra)
 def test_acyclic_start_and_reverse_stop_order(self):
  units=deploy.units(Path('/approved'));edges={n:[s.split('=',1)[1] for s in t.splitlines() if s.startswith('After=') and s.split('=',1)[1] in units] for n,t in units.items()};order=[];visiting=set()
  def visit(n):
   self.assertNotIn(n,visiting)
   if n in order:return
   visiting.add(n)
   for dep in edges[n]:visit(dep)
   visiting.remove(n);order.append(n)
  for n in units:visit(n)
  self.assertEqual(order,[managed.INFRA_UNIT,managed.APP_UNIT]);self.assertEqual(list(reversed(order)),[managed.APP_UNIT,managed.INFRA_UNIT])
 def test_stop_is_nonblocking_job_then_observed_inactive(self):
  with patch('managed.installation',return_value={'version':2}),patch('common.run',side_effect=['','MainPID=0\nControlGroup=\nActiveState=inactive']) as run,patch('common.port_lines',return_value=[]),patch('managed.application_observation',return_value={'jobs':[]}),patch('managed.application_quiescence',return_value={'state':'STOPPED_NORMALLY'}):
   managed.stop_application_if_exposed();self.assertIn('--no-block',run.call_args_list[0].args[0]);self.assertNotIn('--user',str(run.call_args_list))
 def test_partial_stop_blocks_database_progress(self):
  with patch('managed.installation',return_value={'version':2}),patch('common.run',side_effect=['','MainPID=10\nActiveState=deactivating']),patch('common.port_lines',return_value=[]),patch('managed.time.monotonic',side_effect=[0,156]),patch('managed.application_observation',return_value={'jobs':[]}):
   with self.assertRaisesRegex(RuntimeError,'APPLICATION_STOP_INCOMPLETE'):managed.stop_application_if_exposed()
 def test_no_linger_or_user_manager_install_operations(self):
  import inspect
  text=inspect.getsource(deploy.inactive);self.assertNotIn('runuser',text);self.assertNotIn('--user',text);self.assertNotIn('loginctl',text)
 def test_effective_kernel_context_accepts_unprivileged_service(self):
  value='NoNewPrivs: 1\nCapEff: 0000\nCapPrm: 0000\nCapInh: 0000\nCapAmb: 0000\n'
  with patch('managed.os.getuid',return_value=1000),patch('managed.os.geteuid',return_value=1000),patch('managed.os.getgid',return_value=1000),patch('managed.os.getgroups',return_value=[1000]),patch('managed.Path.read_text',return_value=value):self.assertTrue(managed.assert_application_context()['no_new_privileges'])
 def test_missing_nnp_or_effective_capabilities_block(self):
  for value in ['NoNewPrivs: 0\nCapEff: 0\nCapPrm: 0\nCapInh: 0\nCapAmb: 0','NoNewPrivs: 1\nCapEff: 1\nCapPrm: 0\nCapInh: 0\nCapAmb: 0']:
   with patch('managed.os.getuid',return_value=1000),patch('managed.os.geteuid',return_value=1000),patch('managed.os.getgid',return_value=1000),patch('managed.os.getgroups',return_value=[1000]),patch('managed.Path.read_text',return_value=value):
    with self.assertRaises(RuntimeError):managed.assert_application_context()
 def test_membership_in_root_group_blocks(self):
  with patch('managed.os.getuid',return_value=1000),patch('managed.os.geteuid',return_value=1000),patch('managed.os.getgid',return_value=1000),patch('managed.os.getgroups',return_value=[1000,0]):
   with self.assertRaisesRegex(RuntimeError,'GROUP_INVALID'):managed.assert_application_context()
 def test_six_package_commands_preserved(self):
  v=json.loads((common.BASE/'package.json').read_text())['scripts']
  self.assertEqual({k for k in v if k.startswith('runtime:')},{'runtime:start','runtime:status','runtime:stop','runtime:diagnose','runtime:recover','runtime:verify'})
 def test_preparation_is_versioned_root_socket_not_live_change(self):
  before=(common.BASE/'ops/runtime-validation/daemon.json').read_bytes()
  with tempfile.TemporaryDirectory() as d:
   result=deploy.prepare(Path(__file__).parent,Path(d));value=json.loads((Path(d)/'bundle.json').read_text());self.assertEqual(value['version'],2);self.assertEqual(value['daemon_config']['group'],'root');self.assertEqual(result['socket_group'],'root');self.assertIn('@RELEASE@',value['unit_templates'][managed.INFRA_UNIT])
  self.assertEqual(before,(common.BASE/'ops/runtime-validation/daemon.json').read_bytes())
 def test_install_root_entry_still_refuses_worktree(self):
  with patch('deploy.os.geteuid',return_value=0),patch('deploy.sys.flags',types.SimpleNamespace(isolated=True,no_site=True,dont_write_bytecode=True)):
   with self.assertRaisesRegex(RuntimeError,'BOOTSTRAP_MUST_BE_INSTALLED'):deploy.root_bootstrap()

if __name__=='__main__':unittest.main(verbosity=2)
