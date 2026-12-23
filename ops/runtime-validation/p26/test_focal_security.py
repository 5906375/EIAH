"""Focal regression: IPv6 family, privileged import boundary and safe filesystem writes.
All mutations are disposable fixtures under /tmp. Docker is never invoked.
"""
import os,sys,json,stat,tempfile,unittest,subprocess,runpy
from pathlib import Path
from unittest.mock import patch
from isolation import validate_ipv6_addresses
from secure_paths import SecureDirectory,PathSafetyError

HERE=Path(__file__).resolve().parent
def ipv6_row(address,interface='eth0'):
 import ipaddress
 return ipaddress.IPv6Address(address).packed.hex()+' 01 40 20 80 '+interface+'\n'

class IPv6Tests(unittest.TestCase):
 def test_loopback_remains_ipv6_and_is_allowed(self):
  validate_ipv6_addresses(ipv6_row('::1','lo'))
 def test_link_local_ipv6_is_allowed(self):
  validate_ipv6_addresses(ipv6_row('fe80::1234'))
 def test_global_ipv6_still_blocks(self):
  with self.assertRaisesRegex(RuntimeError,'CONTAINER_IPV6_GLOBAL_ADDRESS'):
   validate_ipv6_addresses(ipv6_row('2001:4860:4860::8888'))
 def test_malformed_address_blocks(self):
  with self.assertRaisesRegex(RuntimeError,'CONTAINER_IPV6_ADDRESS_FORMAT'):
   validate_ipv6_addresses('1 01 40 20 80 lo\n')

class ImportBoundaryTests(unittest.TestCase):
 def test_root_launcher_import_never_loads_application_or_reads_private_files(self):
  code=r"""
import sys,json,runpy,subprocess,importlib.abc
from pathlib import Path
from unittest.mock import patch
folder=Path(sys.argv[1]);sys.path.insert(0,str(folder))
class BlockApplication(importlib.abc.MetaPathFinder):
 def find_spec(self,fullname,path=None,target=None):
  if fullname in ['application','p2_env','validation_env']:
   raise AssertionError('Application import during privileged module load')
sys.meta_path.insert(0,BlockApplication())
def audit(event,args):
 if event=='open' and isinstance(args[0],(str,bytes)):
  name=str(args[0])
  if '/local/' in name or name.endswith('.env'):
   raise AssertionError('Private configuration opened during import')
sys.addaudithook(audit)
with patch.object(subprocess,'Popen',side_effect=AssertionError('No processes allowed')),patch.object(subprocess,'run',side_effect=AssertionError('No commands allowed')):
 runpy.run_path(str(folder/'resume-docker.py'),run_name='p26_import_probe')
assert not any(name in sys.modules for name in ['application','p2_env','validation_env'])
print(json.dumps({'import':'PASS','application_modules_loaded':False,'private_files_opened':False,'commands_invoked':False}))
"""
  r=subprocess.run([sys.executable,'-I','-B','-c',code,str(HERE)],capture_output=True,text=True)
  self.assertEqual(r.returncode,0,r.stderr)
  self.assertFalse(json.loads(r.stdout)['application_modules_loaded'])
 def test_application_import_refuses_root_before_loading_p2_environment(self):
  code=r"""
import sys,runpy
from unittest.mock import patch
sys.path.insert(0,sys.argv[1])
with patch('os.geteuid',return_value=0):
 try:runpy.run_path(sys.argv[1]+'/application.py',run_name='application_import_probe')
 except RuntimeError as e:assert str(e)=='PRIVILEGED_APPLICATION_IMPORT_FORBIDDEN'
 else:raise AssertionError('Root application import was allowed')
assert 'p2_env' not in sys.modules and 'validation_env' not in sys.modules
"""
  r=subprocess.run([sys.executable,'-I','-B','-c',code,str(HERE)],capture_output=True,text=True)
  self.assertEqual(r.returncode,0,r.stderr)

class SecurePathsTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory()
  self.base=Path(self.temp.name);self.anchor=self.base/'anchor';self.anchor.mkdir(mode=0o700)
  self.outside=self.base/'outside';self.outside.mkdir(mode=0o700)
  fd=os.open(self.anchor,os.O_RDONLY|os.O_DIRECTORY)
  try:self.tree=SecureDirectory.from_fd(fd,os.getuid(),os.getgid())
  finally:os.close(fd)
 def tearDown(self):
  self.tree.close();self.temp.cleanup()
 def test_intermediate_symlink_rejected_before_write_or_chown(self):
  (self.anchor/'redirect').symlink_to(self.outside,target_is_directory=True)
  with patch('secure_paths.os.fchown') as chown:
   with self.assertRaises(OSError):self.tree.descend('redirect/nested')
   chown.assert_not_called()
  self.assertEqual(list(self.outside.iterdir()),[])
 def test_evidence_symlink_not_followed_or_chowned(self):
  victim=self.outside/'victim';victim.write_text('unchanged')
  (self.anchor/'proof.json').symlink_to(victim)
  with patch('secure_paths.os.fchown') as chown:
   with self.assertRaises(FileExistsError):self.tree.write_text('proof.json','replacement')
   chown.assert_not_called()
  self.assertEqual(victim.read_text(),'unchanged')
 def test_atomic_state_symlink_rejected(self):
  victim=self.outside/'victim';victim.write_text('unchanged')
  (self.anchor/'daemon.json').symlink_to(victim)
  with self.assertRaises(PathSafetyError):self.tree.write_text('daemon.json','replacement',atomic=True)
  self.assertEqual(victim.read_text(),'unchanged')
 def test_hardlinked_state_rejected(self):
  victim=self.outside/'victim';victim.write_text('unchanged');victim.chmod(0o600)
  os.link(victim,self.anchor/'daemon.json')
  with self.assertRaisesRegex(PathSafetyError,'HARDLINK_REFUSED'):
   self.tree.write_text('daemon.json','replacement',atomic=True)
  self.assertEqual(victim.read_text(),'unchanged')
 def test_group_writable_intermediate_rejected(self):
  bad=self.anchor/'bad';bad.mkdir(mode=0o700);bad.chmod(0o770)
  with self.assertRaisesRegex(PathSafetyError,'DIRECTORY_WRITABLE_BY_OTHER_USERS'):self.tree.descend('bad')
 def test_pinned_directory_prevents_parent_symlink_redirection(self):
  with self.tree.child('original',create=True) as pinned:
   (self.anchor/'original').rename(self.anchor/'retained')
   (self.anchor/'original').symlink_to(self.outside,target_is_directory=True)
   pinned.write_text('proof.json','pinned')
  self.assertFalse((self.outside/'proof.json').exists())
  self.assertEqual((self.anchor/'retained/proof.json').read_text(),'pinned')
 def test_new_file_ownership_uses_open_fd(self):
  actual=os.fchown
  with patch('secure_paths.os.fchown',wraps=actual) as chown:
   self.tree.write_text('proof.json','proof')
   self.assertIsInstance(chown.call_args.args[0],int)
  self.assertEqual(stat.S_IMODE((self.anchor/'proof.json').stat().st_mode),0o600)
 def test_immutable_evidence_is_not_overwritten(self):
  self.tree.write_text('proof.json','original')
  with self.assertRaises(FileExistsError):self.tree.write_text('proof.json','replacement')
  self.assertEqual((self.anchor/'proof.json').read_text(),'original')
 def test_regular_private_state_can_be_atomically_updated(self):
  self.tree.write_text('daemon.json','first',atomic=True)
  self.tree.write_text('daemon.json','second',atomic=True)
  self.assertEqual(self.tree.read_text('daemon.json'),'second')
 def test_stop_request_symlink_is_not_read(self):
  victim=self.outside/'victim';victim.write_text('private')
  (self.anchor/'request.json').symlink_to(victim)
  with self.assertRaises(OSError):self.tree.read_text('request.json')
 def test_non_regular_request_is_rejected_without_blocking(self):
  os.mkfifo(self.anchor/'request.json',0o600)
  with self.assertRaisesRegex(PathSafetyError,'PATH_NOT_REGULAR_FILE'):self.tree.read_text('request.json')
 def test_parent_traversal_is_refused(self):
  with self.assertRaisesRegex(PathSafetyError,'UNSAFE_PATH_COMPONENT'):self.tree.descend('..')
if __name__=='__main__':unittest.main(verbosity=2)
