"""Post-reboot, notification and protected bootstrap acceptance, entirely offline."""
import contextlib,copy,json,os,stat,sys,tempfile,types,unittest
from pathlib import Path
from unittest.mock import patch,Mock
import common,diagnostic,managed,service,runtime
from test_p261 import Offline

class NoOrphanAcceptance(Offline):
 def inspect(self,state=None,runtimes=None,endpoints=False,root=False,daemon=False):
  state=state or {'status':'READY','run_id':'old-run','supervisor':{'pid':1},'daemon':{'pid':2}}
  with patch('diagnostic.read_daemon_state',return_value=state),patch('diagnostic.runtime_processes',return_value=runtimes or []),patch('diagnostic.path_present',return_value=endpoints),patch('diagnostic.alive',side_effect=lambda r:bool(r) and (root if r['pid']==1 else daemon)),patch('managed.state_path',return_value=None),patch('diagnostic.read',side_effect=FileNotFoundError):return diagnostic.inspect()
 def test_old_ready_record_after_reboot_is_stopped_not_recovery(self):
  value=self.inspect();self.assertEqual(value['status'],'STOPPED');self.assertFalse(value['recovery_required']);self.assertEqual(value['isolation'],'NOT_APPROVED_CURRENTLY');self.assertEqual(value['historical_record_status'],'READY')
 def test_unknown_runtime_cannot_be_declared_stopped(self):
  for name in ['dockerd','containerd','containerd-shim-runc-v2','runc']:
   with self.subTest(name=name):self.assertEqual(self.inspect(runtimes=[{'pid':999,'comm':name}])['status'],'RECOVERY_REQUIRED')
 def test_endpoints_without_matching_process_require_review(self):self.assertTrue(self.inspect(endpoints=True)['recovery_required'])
 def test_live_supervisor_without_daemon_is_blocked(self):self.assertEqual(self.inspect(root=True)['status'],'BLOCKED')
 def test_missing_supervisor_with_daemon_still_orphan(self):self.assertEqual(self.inspect(daemon=True)['status'],'ORPHANED_DAEMON')
 def test_missing_state_and_no_process_is_stopped(self):
  with patch('diagnostic.read_daemon_state',side_effect=FileNotFoundError),patch('diagnostic.runtime_processes',return_value=[]),patch('diagnostic.path_present',return_value=False):self.assertEqual(diagnostic.inspect()['status'],'STOPPED')
 def test_dangling_symlink_is_not_absence(self):
  with tempfile.TemporaryDirectory() as d:
   link=Path(d)/'endpoint';link.symlink_to(Path(d)/'absent');self.assertTrue(diagnostic.path_present(link))
 def test_recover_does_not_offer_orphan_recovery_when_stopped(self):
  with patch('diagnostic.inspect',return_value={'status':'STOPPED','recovery_required':False}),patch('managed.installation',return_value=None),patch('builtins.print') as output:
   runtime.recover();value=json.loads(output.call_args.args[0]);self.assertFalse(value['executed']);self.assertEqual(value['next'],'NORMAL_RESUME_AFTER_OPERATIONAL_AUTHORIZATION')

class NotificationAcceptance(Offline):
 def notify(self,target):
  fake=Mock();factory=Mock();factory.return_value.__enter__=Mock(return_value=fake);factory.return_value.__exit__=Mock(return_value=False)
  with patch.dict(os.environ,{'NOTIFY_SOCKET':target}),patch('managed.socket.socket',factory):managed.notify_ready()
  return fake
 def test_notify_filesystem_socket_exact_ready(self):self.notify('/run/user/1000/systemd/notify').sendto.assert_called_once_with(b'READY=1','/run/user/1000/systemd/notify')
 def test_notify_abstract_socket_exact_ready(self):self.notify('@fixture-notify').sendto.assert_called_once_with(b'READY=1','\0fixture-notify')
 def test_notify_missing_target_fails(self):
  with patch.dict(os.environ,{},clear=True):
   with self.assertRaisesRegex(RuntimeError,'NOTIFY_SOCKET_REQUIRED'):managed.notify_ready()
 def test_notify_failure_is_not_suppressed(self):
  factory=Mock();factory.return_value.__enter__=Mock(return_value=Mock(sendto=Mock(side_effect=OSError('fixture'))));factory.return_value.__exit__=Mock(return_value=False)
  with patch.dict(os.environ,{'NOTIFY_SOCKET':'@fixture'}),patch('managed.socket.socket',factory):
   with self.assertRaises(OSError):managed.notify_ready()
 def test_infrastructure_notify_follows_publication_and_age_checks(self):
  s=(Path(__file__).parent/'resume-docker.py').read_text();part=s[s.index("   initial={'information_class'"):s.index("   stage='supervising'")]
  self.assertLess(part.index("save(LOCAL/'daemon.json'"),part.index('notify_ready()'));self.assertEqual(part.count('age_valid(initial,boot())'),2)
 def test_application_notify_follows_postbootstrap_and_http(self):
  import inspect
  s=inspect.getsource(runtime.supervise);self.assertLess(s.index('checks=http_checks()'),s.index('notify_ready()'));self.assertLess(s.index("update('READY')"),s.index('notify_ready()'))

class BundleBootstrapAcceptance(Offline):
 def verify(self,change=None,extra=False,file_metadata=None,parent_metadata=None):
  # Model a protected namespace; real temporary bytes are read, ownership/path are synthetic.
  import hashlib
  names=set(managed.CODE)|{'daemon.json'}
  data={n:('synthetic:'+n).encode() for n in names}
  manifest={'version':1,'files':{n:hashlib.sha256(v).hexdigest() for n,v in sorted(data.items())}}
  raw=json.dumps(manifest,sort_keys=True).encode();ident=hashlib.sha256(raw).hexdigest();data['bundle.json']=raw
  if change:change(data)
  folder=Path('/usr/local/lib/eiah-runtime-validation/releases')/ident
  original_open=os.open
  with tempfile.TemporaryDirectory() as d:
   for n,v in data.items():(Path(d)/n).write_bytes(v)
   directory=parent_metadata or types.SimpleNamespace(st_mode=stat.S_IFDIR|0o700,st_uid=0)
   metadata=file_metadata or types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=0,st_nlink=1)
   def read_open(path,*args,**kwargs):return original_open(Path(d)/Path(path).name,*args,**kwargs)
   old=list(sys.path)
   try:
    with patch('service.__file__',str(folder/'service.py')),patch('service.os.geteuid',return_value=0),patch('service.sys.flags',types.SimpleNamespace(isolated=True,no_site=True,dont_write_bytecode=True)),patch('service.Path.lstat',return_value=directory),patch('service.Path.iterdir',return_value=[folder/n for n in data]+([folder/'extra.py'] if extra else [])),patch('service.os.open',side_effect=read_open),patch('service.os.fstat',return_value=metadata):return service.bootstrap()
   finally:sys.path[:]=old
 def test_exact_approved_closure_accepted(self):self.assertEqual(self.verify().parent,Path('/usr/local/lib/eiah-runtime-validation/releases'))
 def test_content_change_rejected_before_any_project_import(self):
  with self.assertRaisesRegex(RuntimeError,'CONTENT_CHANGED'):self.verify(lambda d:d.update({'common.py':b'tampered'}))
 def test_manifest_change_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'MANIFEST_CHANGED'):self.verify(lambda d:d.update({'bundle.json':b'{}'}))
 def test_additional_executable_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_RELEASE_FILE'):self.verify(extra=True)
 def test_group_writable_parent_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_RELEASE_PARENT'):self.verify(parent_metadata=types.SimpleNamespace(st_mode=stat.S_IFDIR|0o770,st_uid=0))
 def test_hardlinked_release_file_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_RELEASE_FILE'):self.verify(file_metadata=types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=0,st_nlink=2))
 def test_user_owned_release_file_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_RELEASE_FILE'):self.verify(file_metadata=types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=1000,st_nlink=1))

if __name__=='__main__':unittest.main(verbosity=2)
