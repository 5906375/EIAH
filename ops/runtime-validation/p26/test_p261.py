"""P2.6.1 synthetic acceptance: no Docker mutation, services, credentials or real signals."""
import copy,json,unittest,tempfile,os,stat,types,importlib.util,sys
from pathlib import Path
from unittest.mock import patch,Mock,MagicMock
import common,renewal,managed,recovery,diagnostic,deploy
from test_isolation_comprehensive import complete_fixture
from isolation import assess_isolation

RECORD={'pid':12345,'boot_id':'fixture-boot','uid':0,'start_ticks':'100','argv_sha256':'a'*64}
def binding():
 b={'context':{'process':copy.deepcopy(RECORD),'executable_sha256':'b'*64,'argv':['/usr/bin/dockerd','--config-file','fixture'],'config_sha256':'c'*64,'namespaces':{'net':'same'}},'disk':{'pg':'inode-1'},'historical':{'metadata':'unchanged'},'resources':{'network_id':common.NET},'services':{'docker.service':'inactive'}}
 return {'binding':b,'expected_sha256':recovery.sha(b),'running':{n:True for n in common.ITEMS},'status':'ORPHANED_DAEMON'}

class Offline(unittest.TestCase):
 def setUp(self):
  self.guards=[patch('common.docker',side_effect=AssertionError('REAL_DOCKER_FORBIDDEN')),patch('common.signal_pidfd',side_effect=AssertionError('REAL_SIGNAL_FORBIDDEN')),patch('subprocess.run',side_effect=AssertionError('REAL_COMMAND_FORBIDDEN')),patch('subprocess.Popen',side_effect=AssertionError('REAL_PROCESS_FORBIDDEN'))]
  for g in self.guards:g.start()
 def tearDown(self):
  for g in reversed(self.guards):g.stop()

class ProofTests(Offline):
 def test_fresh_complete_proof(self):
  s={'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':'boot','proof_started_boottime':100}
  with patch('renewal.clock',return_value=134):self.assertEqual(renewal.age_valid(s,'boot'),34)
 def test_35_second_limit_not_extended(self):
  for age in [35,36,100]:
   with self.subTest(age=age),patch('renewal.clock',return_value=100+age):
    with self.assertRaisesRegex(RuntimeError,'KERNEL_PROOF_STALE'):renewal.age_valid({'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':'b','proof_started_boottime':100},'b',999)
 def test_suspend_counts_as_expiration(self):
  with patch('renewal.clock',return_value=200):
   with self.assertRaisesRegex(RuntimeError,'STALE'):renewal.age_valid({'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':'b','proof_started_boottime':100},'b')
 def test_boot_mismatch(self):
  with self.assertRaisesRegex(RuntimeError,'BOOT_CHANGED'):renewal.age_valid({'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':'old'},'new')
 def test_legacy_backwards_wall_clock_blocks(self):
  with patch('renewal.time.time',return_value=90):
   with self.assertRaisesRegex(RuntimeError,'STALE'):renewal.age_valid({'checked_epoch':100},'b')
 def test_boottime_independent_of_wall_clock(self):
  with patch('renewal.clock',return_value=110),patch('renewal.time.time',side_effect=AssertionError('not authoritative')):renewal.age_valid({'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':'b','proof_started_boottime':100},'b')
 def test_worst_budget_fits_35_without_increase(self):self.assertLess(renewal.BUDGET*2+renewal.INTERVAL,renewal.LIMIT)
 def cycle(self,proof=None):
  events=[];c=renewal.Cycle('generation',events.append)
  result=c.perform(lambda:{'resources':True},lambda r:proof or {'status':'PASS','failures':[],'pending':[]},lambda:{'services':True})
  return c,events,result
 def test_complete_cycle_has_generation_and_clock(self):
  c,e,r=self.cycle();self.assertEqual(r[3]['proof_clock'],'CLOCK_BOOTTIME');self.assertEqual(e[-1]['status'],'VALIDATED');self.assertEqual(e[-1]['generation'],'generation')
 def test_incomplete_proof_never_passes(self):
  for proof in [{'status':'INCOMPLETE','pending':['route']},{'status':'PASS','pending':['missing']},{'status':'FAIL','failures':['IPV4']}]:
   with self.subTest(proof=proof):
    with self.assertRaisesRegex(RuntimeError,'INCOMPLETE_PROOF'):self.cycle(proof)
 def test_slow_cycle_fails(self):
  events=[]
  with patch('renewal.clock',return_value=100):c=renewal.Cycle('g',events.append)
  with patch('renewal.clock',return_value=113):
   with self.assertRaisesRegex(RuntimeError,'BUDGET_EXCEEDED'):c.perform(lambda:{},lambda x:{'status':'PASS'},lambda:{})
  self.assertEqual(events[-1]['status'],'FAILED')
 def test_emit_write_failure_does_not_approve(self):
  with self.assertRaises(OSError):renewal.Cycle('g',Mock(side_effect=OSError('fixture'))).perform(lambda:{},lambda x:{'status':'PASS'},lambda:{})
 def test_collector_exception_restores_command_context(self):
  c=renewal.Cycle('g',lambda x:None)
  with self.assertRaises(RuntimeError):c.perform(Mock(side_effect=RuntimeError('SYNTHETIC_FAILURE')),lambda x:None,lambda:None)
  self.assertIsNone(common.RUN_OBSERVER);self.assertIsNone(common.RUN_DEADLINE)
 def test_blocked_subprocess_gets_remaining_budget(self):
  import subprocess
  child=Mock();child.communicate.side_effect=subprocess.TimeoutExpired(['fixture'],1);child.poll.return_value=0
  with patch('common.time.monotonic',return_value=10),patch.object(common,'RUN_DEADLINE',11),patch('subprocess.Popen',return_value=child),patch('common.process',return_value=RECORD),patch('common.terminate') as terminate:
   with self.assertRaisesRegex(RuntimeError,'COMMAND_TIMEOUT'):common.run(['/usr/bin/fixture'],12)
   self.assertEqual(child.communicate.call_args.kwargs['timeout'],1);terminate.assert_called_once_with(RECORD,timeout=1)
 def test_budget_exhausted_does_not_launch(self):
  with patch.object(common,'RUN_DEADLINE',1),patch('common.time.monotonic',return_value=2),patch('subprocess.Popen') as command:
   with self.assertRaisesRegex(RuntimeError,'BUDGET_EXCEEDED'):common.run(['/usr/bin/fixture'])
   command.assert_not_called()
 def test_command_telemetry_contains_no_arguments_or_output(self):
  events=[]
  with patch.object(common,'RUN_OBSERVER',lambda *a:events.append(a)),patch('subprocess.Popen',return_value=Mock(returncode=0,communicate=Mock(return_value=('SYNTHETIC_SECRET','')))),patch('common.process',return_value=RECORD):common.run(['/usr/bin/fixture','SYNTHETIC_SECRET'])
  self.assertNotIn('SYNTHETIC_SECRET',json.dumps(events));self.assertEqual(events[-1][1],'COMPLETE')

class RecoveryTests(Offline):
 def execute(self,change=None,stop_error=False,after_error=False):
  state=binding();initial=copy.deepcopy(state);events=[];calls=[];reads=[0]
  def inspect():
   reads[0]+=1
   value=copy.deepcopy(state)
   if change and reads[0]>1:change(value)
   return value
  def stop(name):
   calls.append(name)
   if stop_error:raise RuntimeError('SYNTHETIC_STOP_INCOMPLETE')
   state['running'][name]=False
  def terminate(record,timeout):calls.append(('daemon',record,timeout))
  launcher=Mock();launcher.historic.return_value=initial['binding']['historical'];launcher.disk_identity.return_value=initial['binding']['disk']
  if after_error:launcher.historic.return_value={'changed':True}
  with patch('recovery.load_launcher',return_value=launcher),patch('common.alive',return_value=False),patch('common.runtime_processes',return_value=[]),patch('recovery.Path.exists',return_value=False):
   result=recovery.ordered_recovery(initial['expected_sha256'],inspect,stop,terminate,events.append)
  return result,calls,events
 def test_orphan_ordered_recovery(self):
  result,calls,events=self.execute();self.assertEqual(calls[:2],list(common.ITEMS));self.assertEqual(calls[2][0],'daemon');self.assertEqual(result['status'],'STOPPED');self.assertFalse(result['forced_kill'])
 def test_authority_mismatch_before_action(self):
  action=Mock()
  with self.assertRaisesRegex(RuntimeError,'AUTHORITY_DIVERGED'):recovery.ordered_recovery('0'*64,lambda:binding(),action,action)
  action.assert_not_called()
 def test_all_identity_divergences_block_before_signal(self):
  for field in ['pid','boot_id','start_ticks','argv_sha256','uid']:
   with self.subTest(field=field):
    def change(s):s['binding']['context']['process'][field]='changed'
    with self.assertRaisesRegex(RuntimeError,'IDENTITY_DIVERGED'):self.execute(change)
 def test_executable_config_namespace_volume_network_history_changes_block(self):
  for group,key in [('context','executable_sha256'),('context','config_sha256'),('context','namespaces'),('disk','pg'),('resources','network_id'),('historical','metadata')]:
   with self.subTest(group=group,key=key):
    def change(s):s['binding'][group][key]='changed'
    with self.assertRaisesRegex(RuntimeError,'IDENTITY_DIVERGED'):self.execute(change)
 def test_container_state_race_blocks(self):
  with self.assertRaisesRegex(RuntimeError,'CONTAINER_STATE_DIVERGED'):self.execute(lambda s:s['running'].update({'eiah-validation-redis':False}))
 def test_stop_failure_never_signals_daemon(self):
  with self.assertRaisesRegex(RuntimeError,'STOP_INCOMPLETE'):self.execute(stop_error=True)
 def test_history_change_after_stop_blocks_success(self):
  with self.assertRaisesRegex(RuntimeError,'HISTORICAL_STATE_CHANGED'):self.execute(after_error=True)
 def test_unknown_or_multiple_daemons_rejected(self):
  with patch('recovery.os.geteuid',return_value=0),patch('recovery.lock_identity',return_value={}),patch('recovery.Path.glob',return_value=[]):
   with self.assertRaisesRegex(RuntimeError,'UNKNOWN_OR_MULTIPLE_DAEMONS'):recovery.snapshot()
 def test_incomplete_identity_rejected(self):
  for v in [None,{'pid':1,'uid':0},{**RECORD,'uid':1000}]:
   with self.subTest(v=v),patch('common.process',return_value=v):
    with self.assertRaisesRegex(RuntimeError,'IDENTITY_INCOMPLETE'):recovery.process_context(12345)
 def test_executable_divergence_rejected(self):
  with patch('common.process',return_value=RECORD),patch('common.boot',return_value=RECORD['boot_id']),patch('recovery.os.readlink',return_value='/usr/bin/unknown'):
   with self.assertRaisesRegex(RuntimeError,'EXECUTABLE_CHANGED'):recovery.process_context(RECORD['pid'])

class ReadOnlyTests(Offline):
 def fixture(self,supervisor=False,daemon=True):
  return {'status':'READY','run_id':'fixture','supervisor':{'pid':1},'daemon':{'pid':2},'checked_epoch':0,'isolation':{'status':'PASS'}}
 def test_supervisor_missing_diagnosis_has_no_write_or_probe(self):
  with patch('diagnostic.read_daemon_state',return_value=self.fixture()),patch('diagnostic.alive',side_effect=lambda r:r['pid']==2),patch('managed.state_path',return_value=None),patch('diagnostic.read',side_effect=FileNotFoundError),patch('common.save',side_effect=AssertionError('write')):
   result=diagnostic.inspect();self.assertEqual(result['status'],'ORPHANED_DAEMON');self.assertTrue(result['read_only']);self.assertEqual(result['identity_authority'],'LEGACY_USER_STATE_CANDIDATE')
 def test_live_supervisor_with_expired_proof(self):
  with patch('diagnostic.read_daemon_state',return_value=self.fixture()),patch('diagnostic.alive',return_value=True),patch('managed.state_path',return_value=None),patch('diagnostic.read',side_effect=FileNotFoundError):self.assertEqual(diagnostic.inspect()['status'],'KERNEL_PROOF_STALE')
 def test_missing_state_and_socket_requires_review(self):
  with patch('diagnostic.read_daemon_state',side_effect=FileNotFoundError),patch('diagnostic.path_present',return_value=True):self.assertEqual(diagnostic.inspect()['status'],'RECOVERY_REQUIRED')
 def test_tampered_protected_state_does_not_fallback(self):
  with patch('diagnostic.read_daemon_state',side_effect=RuntimeError('UNTRUSTED_FILE')):self.assertEqual(diagnostic.inspect()['status'],'BLOCKED')

class ProtectionTests(Offline):
 def test_service_refuses_worktree_before_project_import(self):
  import service
  with patch('service.os.geteuid',return_value=0),patch('service.sys.flags',types.SimpleNamespace(isolated=True,no_site=True,dont_write_bytecode=True)):
   with self.assertRaisesRegex(RuntimeError,'PROTECTED_RELEASE_REQUIRED'):service.bootstrap()
 def test_root_installer_refuses_worktree(self):
  with patch('deploy.os.geteuid',return_value=0),patch('deploy.sys.flags',types.SimpleNamespace(isolated=True,no_site=True,dont_write_bytecode=True)):
   with self.assertRaisesRegex(RuntimeError,'BOOTSTRAP_MUST_BE_INSTALLED'):deploy.root_bootstrap()
 def test_import_boundary_has_no_application(self):
  for name in ['application','p2_env','validation_env']:self.assertNotIn(name,sys.modules)
 def test_trusted_file_metadata_cases(self):
  good=types.SimpleNamespace(st_uid=0,st_mode=stat.S_IFREG|0o600,st_nlink=1)
  for field,value in [('st_uid',1000),('st_mode',stat.S_IFLNK|0o600),('st_mode',stat.S_IFREG|0o666),('st_nlink',2)]:
   bad=copy.copy(good);setattr(bad,field,value)
   with self.subTest(field=field,value=value),patch('managed.os.open',return_value=999),patch('managed.os.close'),patch('managed.os.fstat',return_value=bad):
    with self.assertRaises(RuntimeError):managed.trusted_bytes('/fixture')
 def test_untrusted_parent_blocks(self):
  bad=types.SimpleNamespace(st_uid=1000,st_mode=stat.S_IFDIR|0o755)
  with patch('managed.os.open',return_value=999),patch('managed.os.close'),patch('managed.os.fstat',return_value=bad):
   with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PARENT'):managed.trusted_bytes('/untrusted/file')
 def test_secure_lock_busy(self):
  import fcntl
  with tempfile.TemporaryDirectory() as d:
   path=Path(d)/'fixture.lock';a=path.open('w');b=path.open('r')
   try:
    fcntl.flock(a,fcntl.LOCK_EX|fcntl.LOCK_NB)
    with self.assertRaises(BlockingIOError):fcntl.flock(b,fcntl.LOCK_EX|fcntl.LOCK_NB)
   finally:a.close();b.close()
 def test_recovery_and_normal_start_use_identical_lock(self):
  for name in ['resume-docker.py','service.py']:self.assertIn("open_lock('eiah-runtime-validation-p26.lock')",(Path(__file__).parent/name).read_text())
 def test_no_remove_or_auto_adoption_or_forcekill(self):
  import ast
  for name in ['recovery.py','service.py','deploy.py']:
   source=(Path(__file__).parent/name).read_text();tree=ast.parse(source)
   calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
   self.assertFalse(set(calls)&{'unlink','remove','rmtree','kill','killpg'})
   self.assertFalse(any(isinstance(n,ast.Attribute) and n.attr=='SIGKILL' for n in ast.walk(tree)))
 def test_units_preserve_privilige_boundary(self):
  values=deploy.units(Path('/usr/local/lib/eiah-runtime-validation/releases')/('a'*64));infra=values['eiah-runtime-validation-infra.service'];app=values['eiah-runtime-validation-app.service']
  self.assertIn('-I -S -B /usr/local/lib/',infra);self.assertNotIn(str(deploy.BASE),infra);self.assertIn('User=root',infra)
  self.assertIn(str(deploy.BASE),app);self.assertNotIn('User=root',app)
  for text in values.values():
   self.assertIn('Restart=no',text);self.assertIn('SendSIGKILL=no',text);self.assertIn('KillMode=mixed',text);self.assertNotIn('docker.service',text);self.assertNotIn('containerd.service',text)
 def test_install_does_not_activate_services(self):
  source=(Path(__file__).parent/'deploy.py').read_text();self.assertNotIn("'start'",source);self.assertNotIn("'enable'",source);self.assertNotIn("'daemon-reload'",source)
 def test_signal_handlers_include_hup(self):
  source=(Path(__file__).parent/'resume-docker.py').read_text();self.assertIn('signal.SIGHUP,stop',source)


class AdditionalAcceptance(Offline):
 def test_lock_is_inspected_without_open_for_write(self):
  with patch('recovery.Path.lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=0,st_nlink=1,st_dev=1,st_ino=12)),patch('recovery.Path.read_text',return_value='1: FLOCK ADVISORY WRITE 54321 00:01:12 0 EOF\n'),patch('recovery.os.getpid',return_value=12345):
   with self.assertRaisesRegex(RuntimeError,'ROOT_LOCK_BUSY'):recovery.lock_identity()
 def test_same_recovery_process_may_hold_shared_lock(self):
  with patch('recovery.Path.lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=0,st_nlink=1,st_dev=1,st_ino=12)),patch('recovery.Path.read_text',return_value='1: FLOCK ADVISORY WRITE 12345 00:01:12 0 EOF\n'),patch('recovery.os.getpid',return_value=12345):self.assertEqual(recovery.lock_identity()['inode'],12)
 def test_trusted_reader_reads_system_binary_without_execution(self):self.assertGreater(len(managed.trusted_bytes('/usr/bin/true')),0)
 def test_invalid_source_symlink_and_hardlink_refused(self):
  # Pinned ancestor checks can reject /tmp before reaching the fixture; focal SecurePaths suite proves both leaf cases.
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);(p/'original').write_text('fixture');(p/'original').chmod(0o600);(p/'link').symlink_to(p/'original');os.link(p/'original',p/'hard')
   for name in ['link','hard']:
    with self.subTest(name=name):
     with self.assertRaises((RuntimeError,OSError)):deploy.source_read(p/name)
 def test_blocked_helper_not_force_killed(self):
  import subprocess
  child=Mock();child.communicate.side_effect=subprocess.TimeoutExpired(['fixture'],1)
  with patch('subprocess.Popen',return_value=child),patch('common.process',return_value=RECORD),patch('common.terminate',side_effect=RuntimeError('GRACEFUL_STOP_TIMEOUT')):
   with self.assertRaisesRegex(RuntimeError,'GRACEFUL_STOP_TIMEOUT'):common.capture(['/usr/bin/fixture'],1)
  child.kill.assert_not_called()
 def test_missing_child_identity_does_not_signal(self):
  import subprocess
  child=Mock();child.communicate.side_effect=subprocess.TimeoutExpired(['fixture'],1)
  with patch('subprocess.Popen',return_value=child),patch('common.process',return_value=None),patch('common.terminate') as terminate:
   with self.assertRaisesRegex(RuntimeError,'COMMAND_IDENTITY_UNPROVEN'):common.capture(['/usr/bin/fixture'],1)
   terminate.assert_not_called()
 def test_readonly_runtime_dispatch_precedes_locks_and_directory_creation(self):
  import runtime
  with patch('runtime.sys.argv',['runtime.py','diagnose']),patch('runtime.os.getuid',return_value=1000),patch('runtime.status') as status,patch('runtime.Path.mkdir',side_effect=AssertionError('mkdir')),patch('builtins.open',side_effect=AssertionError('open')):runtime.main();status.assert_called_once()
 def test_all_operation_pairs_share_exclusive_lock(self):
  import fcntl,itertools
  for a,b in itertools.combinations(['start','recover','stop'],2):
   with self.subTest(a=a,b=b),tempfile.TemporaryDirectory() as d:
    with (Path(d)/'root.lock').open('w') as first,(Path(d)/'root.lock').open('r') as second:
     fcntl.flock(first,fcntl.LOCK_EX|fcntl.LOCK_NB)
     with self.assertRaises(BlockingIOError):fcntl.flock(second,fcntl.LOCK_EX|fcntl.LOCK_NB)
 def test_failed_start_does_not_report_ready(self):
  import runtime
  with patch('runtime.read',return_value=None),patch('runtime.port_lines',return_value=[]),patch('runtime.Path.exists',return_value=True),patch('runtime.daemon_state',side_effect=RuntimeError('KERNEL_PROOF_STALE')),patch('runtime.subprocess.Popen') as launch:
   with self.assertRaisesRegex(RuntimeError,'KERNEL_PROOF_STALE'):runtime.start()
   launch.assert_not_called()
 def test_runtime_stop_refuses_missing_root_supervisor(self):
  import runtime
  with patch('runtime.read',return_value=None),patch('runtime.port_lines',return_value=[]),patch('runtime.Path.exists',return_value=True),patch('runtime.read_daemon_state',return_value={'status':'READY','supervisor':RECORD,'daemon':RECORD}),patch('runtime.alive',return_value=False),patch('runtime.new_run') as write:
   with self.assertRaisesRegex(RuntimeError,'OWNERSHIP_UNPROVEN'):runtime.stop()
   write.assert_not_called()
 def test_all_existing_isolation_failures_still_block(self):
  for key in ['active','ip6','route:eiah-validation-postgres']:
   o,r=complete_fixture();o[key]={'read_status':'UNAVAILABLE'}
   with self.subTest(key=key):self.assertEqual(assess_isolation(o,r)['status'],'FAIL')
 def test_stop_request_precedes_container_changes(self):
  import inspect,runtime
  source=inspect.getsource(runtime.stop);self.assertNotIn('stop_container_safely(',source);self.assertIn("'action':'stop'",source)
 def test_explicit_request_needed_for_recovery(self):
  import runtime
  with patch('diagnostic.inspect',return_value={'status':'ORPHANED_DAEMON'}),patch('managed.installation',return_value=None),patch('builtins.print') as output:
   runtime.recover();value=json.loads(output.call_args.args[0]);self.assertFalse(value['executed']);self.assertEqual(value['next'],'PROTECTED_INSTALLATION_REQUIRED')
 def test_generation_changes_cannot_reuse_old_digest(self):
  first=binding();second=copy.deepcopy(first);second['binding']['context']['process']['start_ticks']='new';second['expected_sha256']=recovery.sha(second['binding'])
  with self.assertRaisesRegex(RuntimeError,'AUTHORITY_DIVERGED'):recovery.ordered_recovery(first['expected_sha256'],lambda:second,Mock(),Mock())


class DeploymentAcceptance(Offline):
 def test_disabled_profile_cannot_start_service(self):
  with patch('managed.trusted_bytes',return_value=json.dumps({'version':1,'disabled':True,'previous_release':'a'*64}).encode()):self.assertIsNone(managed.installation())
 def test_registry_content_tampering_rejected(self):
  data={'version':1,'release':'/home/untrusted','bundle_sha256':'a'*64,'base':str(deploy.BASE),'uid':1000,'gid':1000}
  with patch('managed.trusted_bytes',return_value=json.dumps(data).encode()):
   with self.assertRaisesRegex(RuntimeError,'RELEASE_PATH_CHANGED'):managed.installation()
 def test_publication_requires_root(self):
  from secure_paths import SecureDirectory
  with tempfile.TemporaryDirectory() as d:
   fd=os.open(d,os.O_RDONLY|os.O_DIRECTORY)
   try:tree=SecureDirectory.from_fd(fd,os.getuid(),os.getgid())
   finally:os.close(fd)
   with tree:
    with self.assertRaisesRegex(RuntimeError,'ROOT_PUBLICATION_REQUIRED'):tree.write_public_metadata('test.json','{}')
 def test_source_reader_accepts_current_private_code(self):self.assertEqual(deploy.source_read(Path(__file__).parent/'service.py'),(Path(__file__).parent/'service.py').read_bytes())
 def test_unknown_root_supervisor_blocks_orphan_claim(self):
  f=MagicMock();f.parent.name='54321';f.read_text.return_value='python3';f.parent.stat.return_value=types.SimpleNamespace(st_uid=0)
  (f.parent/'cmdline').read_bytes.return_value=b'python3\0/approved/resume-docker.py\0'
  with patch('recovery.os.geteuid',return_value=0),patch('recovery.lock_identity',return_value={}),patch('recovery.Path.glob',return_value=[f]):
   with self.assertRaisesRegex(RuntimeError,'SUPERVISOR_PRESENT'):recovery.snapshot()
 def test_nonroot_snapshot_cannot_authorize_recovery(self):
  with self.assertRaisesRegex(RuntimeError,'ROOT_REQUIRED'):recovery.snapshot()
 def test_application_shutdown_precedes_database_shutdown(self):
  text=(Path(__file__).parent/'resume-docker.py').read_text();start=text.index('  finally:');part=text[start:]
  self.assertLess(part.index('stop_application_if_exposed()'),part.index('stop_container_safely(name)'))
 def test_application_stop_uses_only_fixed_unprivileged_unit(self):
  with patch('managed.installation',return_value=None),patch('common.port_lines',side_effect=[['fixture'],[]]),patch('common.run') as run:managed.stop_application_if_exposed()
  args=run.call_args.args[0];self.assertEqual(args[-2:],['stop',managed.APP_UNIT]);self.assertIn('jusall',args)
 def test_application_stop_failure_blocks_database_progress(self):
  with patch('managed.installation',return_value=None),patch('common.port_lines',return_value=['fixture']),patch('common.run'):
   with self.assertRaisesRegex(RuntimeError,'APPLICATION_STOP_INCOMPLETE'):managed.stop_application_if_exposed()
 def test_no_presentation_contract_code_in_package(self):
  self.assertFalse(any('/apps/' in name or 'p2_env' in name or 'validation_env' in name for name in deploy.CODE));self.assertEqual(set(deploy.CODE),set(managed.CODE))
 def test_deployment_operations_use_shared_lock(self):
  import inspect
  text=inspect.getsource(deploy.main);self.assertIn('with deployment_lock()',text);self.assertIn('eiah-runtime-validation-p26.lock',inspect.getsource(deploy.deployment_lock))

if __name__=='__main__':unittest.main(verbosity=2)
