"""Privileged P2.6 writes: pinned directory fds; no symlink traversal or path-based chown."""
import os,stat
from pathlib import Path

class PathSafetyError(RuntimeError):
 pass

def check(ok,code):
 if not ok:raise PathSafetyError(code)

def component(name):
 check(isinstance(name,str) and name not in ['', '.', '..'] and '/' not in name and '\0' not in name,'UNSAFE_PATH_COMPONENT')
 return name

class SecureDirectory:
 def __init__(self,fd,owner_uid=1000,owner_gid=1000):
  self.fd=fd;self.owner_uid=owner_uid;self.owner_gid=owner_gid
  try:self._directory(os.fstat(fd))
  except BaseException:os.close(fd);raise

 def _directory(self,s):
  check(stat.S_ISDIR(s.st_mode),'PATH_NOT_DIRECTORY')
  check(s.st_uid in [0,self.owner_uid],'UNTRUSTED_DIRECTORY_OWNER')
  check(not s.st_mode & 0o022,'DIRECTORY_WRITABLE_BY_OTHER_USERS')

 @classmethod
 def open_absolute(cls,path,owner_uid=1000,owner_gid=1000):
  path=Path(path);check(path.is_absolute(),'ABSOLUTE_PATH_REQUIRED')
  current=cls(os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC),owner_uid,owner_gid)
  try:
   for name in path.parts[1:]:
    nxt=current.child(name)
    current.close();current=nxt
   return current
  except BaseException:current.close();raise

 @classmethod
 def from_fd(cls,fd,owner_uid,owner_gid):
  # The caller supplies an already opened anchor; used for bounded fixture tests.
  return cls(os.dup(fd),owner_uid,owner_gid)

 def close(self):
  if self.fd is not None:os.close(self.fd);self.fd=None

 def __enter__(self):return self
 def __exit__(self,*args):self.close()

 def private(self):
  s=os.fstat(self.fd)
  check(s.st_uid==self.owner_uid and not s.st_mode & 0o077,'PRIVATE_DIRECTORY_REQUIRED')
  return self

 def child(self,name,create=False,exclusive=False):
  name=component(name);created=False
  if create:
   try:os.mkdir(name,0o700,dir_fd=self.fd);created=True
   except FileExistsError:
    if exclusive:raise
  fd=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=self.fd)
  try:
   s=os.fstat(fd);self._directory(s)
   if created:
    check(s.st_uid==os.geteuid(),'NEW_DIRECTORY_OWNER_CHANGED')
    os.fchmod(fd,0o700)
    os.fchown(fd,self.owner_uid,self.owner_gid)
  except BaseException:os.close(fd);raise
  return SecureDirectory(fd,self.owner_uid,self.owner_gid)

 def descend(self,relative):
  relative=Path(relative);check(not relative.is_absolute(),'RELATIVE_PATH_REQUIRED')
  current=SecureDirectory(os.dup(self.fd),self.owner_uid,self.owner_gid)
  try:
   for name in relative.parts:
    nxt=current.child(name);current.close();current=nxt
   return current
  except BaseException:current.close();raise

 def _file(self,s,expected_uid=None):
  check(stat.S_ISREG(s.st_mode),'PATH_NOT_REGULAR_FILE')
  check(s.st_uid==(self.owner_uid if expected_uid is None else expected_uid),'UNTRUSTED_FILE_OWNER')
  check(s.st_nlink==1,'HARDLINK_REFUSED')
  check(not s.st_mode & 0o077,'PRIVATE_FILE_REQUIRED')

 def _existing(self,name):
  try:s=os.stat(name,dir_fd=self.fd,follow_symlinks=False)
  except FileNotFoundError:return None
  self._file(s);return s

 def write_text(self,name,text,atomic=False):
  name=component(name);self.private()
  if atomic:self._existing(name)
  target=name+'.tmp-'+os.urandom(16).hex() if atomic else name
  fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=self.fd)
  try:
   self._file(os.fstat(fd),expected_uid=os.geteuid())
   # fchown acts on the newly opened inode, never on a traversed pathname.
   data=text.encode('utf-8');position=0
   while position<len(data):
    written=os.write(fd,data[position:]);check(written>0,'SHORT_WRITE')
    position+=written
   os.fsync(fd)
   self._file(os.fstat(fd),expected_uid=os.geteuid())
   os.fchown(fd,self.owner_uid,self.owner_gid)
  finally:os.close(fd)
  if atomic:
   self._existing(name)
   os.replace(target,name,src_dir_fd=self.fd,dst_dir_fd=self.fd)
  os.fsync(self.fd)

 def read_text(self,name,missing_ok=False,max_bytes=65536,require_private=True):
  name=component(name)
  if require_private:self.private()
  try:fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=self.fd)
  except FileNotFoundError:
   if missing_ok:return None
   raise
  try:
   self._file(os.fstat(fd))
   data=bytearray()
   while True:
    chunk=os.read(fd,min(8192,max_bytes+1-len(data)))
    if not chunk:break
    data.extend(chunk);check(len(data)<=max_bytes,'FILE_TOO_LARGE')
   return data.decode('utf-8')
  finally:os.close(fd)

 def open_lock(self,name):
  name=component(name)
  try:fd=os.open(name,os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=self.fd)
  except FileExistsError:fd=os.open(name,os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=self.fd)
  try:self._file(os.fstat(fd),expected_uid=0)
  except BaseException:os.close(fd);raise
  return fd

 def write_public_metadata(self,name,text,group=0,mode=0o644):
  """Root-owned read-only publication; private writes retain their original stricter policy."""
  check(os.geteuid()==0 and self.owner_uid==0,'ROOT_PUBLICATION_REQUIRED')
  check(mode in [0o640,0o644],'PUBLICATION_MODE_REFUSED');name=component(name)
  def existing():
   try:s=os.stat(name,dir_fd=self.fd,follow_symlinks=False)
   except FileNotFoundError:return
   check(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PUBLICATION_TARGET_UNTRUSTED')
  existing();tmp=name+'.tmp-'+os.urandom(16).hex()
  fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=self.fd)
  try:
   data=text.encode();position=0
   while position<len(data):
    written=os.write(fd,data[position:]);check(written>0,'SHORT_WRITE');position+=written
   os.fchown(fd,0,group);os.fchmod(fd,mode);os.fsync(fd)
  finally:os.close(fd)
  existing();os.replace(tmp,name,src_dir_fd=self.fd,dst_dir_fd=self.fd);os.fsync(self.fd)
