"""Offline permissions and FD regression. Only controlled user-owned temporary files mutate.

The '/' anchor is redirected into a temporary tree; owner=uid is genuine, not root.
Real root-owned0751/0750/0640 evidence is a separate read-only diagnostic.
"""
import errno,fcntl,os,stat,tempfile,types,unittest
from pathlib import Path
from unittest.mock import patch
import managed

REAL_OPEN=os.open
REAL_FSTAT=os.fstat
REAL_READ=os.read
REAL_GETXATTR=os.getxattr

class DirectoryReaderPermissions(unittest.TestCase):
 def setUp(self):
  self.assertNotEqual(os.geteuid(),0,'FIXTURES_MUST_BE_UNPRIVILEGED')
  self.temp=tempfile.TemporaryDirectory(prefix='eiah-c31-');self.addCleanup(self.temp.cleanup)
  self.root=Path(self.temp.name);self.control=self.root/'control';self.public=self.control/'public';self.file=self.public/'state.json'
  self.control.mkdir(mode=0o751);self.control.chmod(0o751)
  self.public.mkdir(mode=0o750);self.public.chmod(0o750)
  self.data=b'{"fixture":"original"}';self.file.write_bytes(self.data);self.file.chmod(0o640)
  self.operations=[];self.before_leaf=None
  # Cleanup can traverse only directories created by this fixture, even after negative modes.
  self.addCleanup(self.restore_modes)
 def restore_modes(self):
  self.root.chmod(0o700)
  self.control.chmod(0o751)
  for p in [self.public,self.control/'retained']:
   if p.exists() and not p.is_symlink():p.chmod(0o750)
 def open(self,path,flags,*args,**kwargs):
  self.operations.append((os.fspath(path),flags))
  if os.fspath(path)=='/' and 'dir_fd' not in kwargs:return REAL_OPEN(self.root,flags,*args,**kwargs)
  if os.fspath(path)=='state.json' and self.before_leaf:
   callback=self.before_leaf;self.before_leaf=None;callback()
  return REAL_OPEN(path,flags,*args,**kwargs)
 def read(self,path='/control/public/state.json',**kwargs):
  options=dict(owner=os.getuid(),gid=os.getgid(),exact_mode=0o640,stable=True);options.update(kwargs)
  with patch('managed.os.open',side_effect=self.open):return managed.trusted_bytes(path,**options)
 def test_exact_0751_0750_0640_modes_preserved(self):
  self.assertEqual(self.read(),self.data)
  self.assertEqual([stat.S_IMODE(p.stat().st_mode) for p in [self.control,self.public,self.file]],[0o751,0o750,0o640])
 def test_search_allowed_directory_read_denied(self):
  self.control.chmod(0o111)
  with self.assertRaises(PermissionError):REAL_OPEN(self.control,os.O_RDONLY|os.O_DIRECTORY)
  self.assertEqual(self.read(),self.data)
  self.assertEqual(stat.S_IMODE(self.control.stat().st_mode),0o111)
 def test_directory_without_search_permission_blocks(self):
  self.control.chmod(0o400)
  with self.assertRaises(PermissionError):self.read()
 def test_intermediate_0750_directory_accepted(self):self.assertEqual(self.read(),self.data)
 def test_final_0640_file_accepted(self):self.assertEqual(self.read(),self.data)
 def test_wrong_expected_parent_owner_blocks(self):
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PARENT'):self.read(owner=os.getuid()+1)
 def test_wrong_final_owner_blocks(self):
  def metadata(fd):
   s=REAL_FSTAT(fd)
   if stat.S_ISREG(s.st_mode):
    value=types.SimpleNamespace(**{k:getattr(s,k) for k in ['st_mode','st_uid','st_gid','st_nlink','st_size','st_mtime_ns','st_ctime_ns','st_dev','st_ino']});value.st_uid+=1;return value
   return s
  with patch('managed.os.fstat',side_effect=metadata):
   with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):self.read()
 def test_wrong_expected_final_group_blocks(self):
  with self.assertRaisesRegex(RuntimeError,'PUBLICATION_GROUP_CHANGED'):self.read(gid=os.getgid()+1)
 def test_group_writable_parent_blocks(self):
  self.control.chmod(0o771)
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PARENT'):self.read()
 def test_world_writable_parent_blocks(self):
  self.control.chmod(0o753)
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PARENT'):self.read()
 def test_group_writable_final_file_blocks(self):
  self.file.chmod(0o660)
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):self.read()
 def test_excess_read_permission_rejected_by_exact_mode(self):
  self.file.chmod(0o644)
  with self.assertRaisesRegex(RuntimeError,'PUBLICATION_MODE_CHANGED'):self.read()
 def test_final_file_without_read_authorization_blocks(self):
  self.file.chmod(0o000)
  with self.assertRaises(PermissionError):self.read()
 def test_intermediate_symlink_blocks(self):
  (self.control/'alias').symlink_to(self.public,target_is_directory=True)
  with self.assertRaises(OSError):self.read('/control/alias/state.json')
 def test_final_symlink_blocks(self):
  (self.public/'alias').symlink_to(self.file)
  with self.assertRaises(OSError):self.read('/control/public/alias')
 def test_final_hardlink_blocks(self):
  os.link(self.file,self.public/'alias')
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):self.read()
 def test_directory_instead_of_final_regular_file_blocks(self):
  (self.public/'directory').mkdir(mode=0o750)
  with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_FILE'):self.read('/control/public/directory')
 def test_explicit_non_directory_O_PATH_object_blocks(self):
  def metadata(fd):
   s=REAL_FSTAT(fd)
   if fcntl.fcntl(fd,fcntl.F_GETFL)&os.O_PATH:return types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=s.st_uid)
   return s
  with patch('managed.os.fstat',side_effect=metadata):
   with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PARENT'):self.read()
 def test_directory_flags_and_final_read_mode(self):
  self.assertEqual(self.read(),self.data)
  for name,flags in self.operations:
   if name in ['control','public']:
    for flag in [os.O_PATH,os.O_DIRECTORY,os.O_NOFOLLOW,os.O_CLOEXEC]:self.assertEqual(flags&flag,flag)
   elif name=='state.json':
    self.assertFalse(flags&os.O_PATH);self.assertEqual(flags&os.O_ACCMODE,os.O_RDONLY)
    for flag in [os.O_NOFOLLOW,os.O_CLOEXEC,os.O_NONBLOCK]:self.assertEqual(flags&flag,flag)
 def test_acl_queried_only_on_readable_leaf_fd(self):
  calls=[]
  def acl(fd,*args,**kwargs):
   self.assertFalse(fcntl.fcntl(fd,fcntl.F_GETFL)&os.O_PATH);self.assertTrue(stat.S_ISREG(REAL_FSTAT(fd).st_mode));calls.append(fd)
   return REAL_GETXATTR(fd,*args,**kwargs)
  with patch('managed.os.getxattr',side_effect=acl):self.assertEqual(self.read(),self.data)
  self.assertEqual(len(calls),1)
 def test_present_extended_acl_blocks(self):
  with patch('managed.os.getxattr',return_value=b'synthetic-acl'):
   with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_ACCESS_ACL'):self.read()
 def test_acl_query_permission_error_blocks(self):
  with patch('managed.os.getxattr',side_effect=PermissionError(errno.EACCES,'synthetic')):
   with self.assertRaises(PermissionError):self.read()
 def test_acl_unsupported_keeps_existing_explicit_limit(self):
  with patch('managed.os.getxattr',side_effect=OSError(errno.ENOTSUP,'synthetic unsupported')):self.assertEqual(self.read(),self.data)
 def test_changed_during_read_blocks(self):
  once=[False]
  def read(fd,size):
   data=REAL_READ(fd,size)
   if data and not once[0]:once[0]=True;self.file.write_bytes(b'fixture changed size')
   return data
  with patch('managed.os.read',side_effect=read):
   with self.assertRaisesRegex(RuntimeError,'PUBLICATION_CHANGED_DURING_READ'):self.read()
 def test_pinned_parent_survives_path_replacement(self):
  def replace():
   self.public.rename(self.control/'retained');self.public.mkdir(mode=0o750)
   (self.public/'state.json').write_bytes(b'replacement')
  self.before_leaf=replace
  self.assertEqual(self.read(),self.data)
  self.assertEqual((self.public/'state.json').read_bytes(),b'replacement')
 def test_bound_on_file_size_preserved(self):
  with self.assertRaisesRegex(RuntimeError,'TRUSTED_FILE_TOO_LARGE'):self.read(max_bytes=5)
 def test_relative_path_rejected(self):
  with self.assertRaisesRegex(RuntimeError,'TRUSTED_ABSOLUTE_PATH_REQUIRED'):self.read('control/public/state.json')

if __name__=='__main__':unittest.main(verbosity=2)
