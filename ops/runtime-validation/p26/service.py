#!/usr/bin/env python3
"""Protected entry. Verify the entire executable closure before any project import."""
import os,sys,json,stat,hashlib
from pathlib import Path

def bootstrap():
 if os.geteuid()!=0 or not sys.flags.isolated or not sys.flags.no_site or not sys.flags.dont_write_bytecode:raise RuntimeError('PROTECTED_ISOLATED_ROOT_ENTRY_REQUIRED')
 folder=Path(__file__).absolute().parent
 if folder.parent!=Path('/usr/local/lib/eiah-runtime-validation/releases'):raise RuntimeError('PROTECTED_RELEASE_REQUIRED')
 for f in [*folder.parents,folder]:
  s=f.lstat()
  if not stat.S_ISDIR(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022:raise RuntimeError('UNTRUSTED_RELEASE_PARENT')
 def read(name):
  p=folder/name;fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
  try:
   s=os.fstat(fd)
   if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or s.st_mode&0o022:raise RuntimeError('UNTRUSTED_RELEASE_FILE')
   with os.fdopen(os.dup(fd),'rb') as f:return f.read(300000)
  finally:os.close(fd)
 raw=read('bundle.json')
 if hashlib.sha256(raw).hexdigest()!=folder.name:raise RuntimeError('RELEASE_MANIFEST_CHANGED')
 manifest=json.loads(raw)
 expected={'common.py','isolation.py','isolation_diagnostic.py','secure_paths.py','renewal.py','managed.py','recovery.py','service.py','resume-docker.py','daemon.json'}
 if set(manifest['files'])!=expected:raise RuntimeError('RELEASE_CLOSURE_CHANGED')
 if {f.name for f in folder.iterdir()}!=expected|{'bundle.json'}:raise RuntimeError('UNEXPECTED_RELEASE_FILE')
 for name,digest in manifest['files'].items():
  if hashlib.sha256(read(name)).hexdigest()!=digest:raise RuntimeError('RELEASE_CONTENT_CHANGED')
 sys.path.insert(0,str(folder));return folder

def main():
 folder=bootstrap()
 import managed,common,fcntl
 from secure_paths import SecureDirectory
 managed.configure(folder)
 args=sys.argv[1:]
 if args==['supervise']:
  from recovery import load_launcher
  return load_launcher().main(managed=True)
 if args==['diagnose-recovery']:
  from recovery import snapshot
  print(common.safe_metadata(snapshot()),end='');return
 if args==['diagnose-reconciliation']:
  from recovery import stopped_snapshot
  value=stopped_snapshot();value.pop('publication');value.pop('incident')
  print(common.safe_metadata(value),end='');return
 if len(args)==3 and args[0] in ['recover','reconcile-stopped'] and args[1]=='--expected-sha256':
  import re
  common.require(re.fullmatch('[0-9a-f]{64}',args[2]),'INVALID_RECOVERY_DIGEST')
  with SecureDirectory.open_absolute('/run',owner_uid=0) as tree:
   fd=tree.open_lock('eiah-runtime-validation-p26.lock')
   try:
    fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    from recovery import ordered_recovery
    ident,out=common.new_run('recovery-runs');seq=0
    def record(value):
     nonlocal seq
     seq+=1;common.save(out/(str(seq).zfill(3)+'.json'),dict(value,information_class='INTERNAL',run_id=ident,observed_at=common.now()))
    from recovery import stopped_snapshot,reconcile_stopped
    if args[0]=='recover':
     physical=ordered_recovery(args[2],record=record)
     try:
      current=stopped_snapshot()
      result=reconcile_stopped(current['expected_sha256'],record=record)
     except Exception as err:
      try:record({'stage':'post-recovery-publication','status':'PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE','physical_stop_previously_verified':True,'code':common.error_code(err)})
      except Exception:pass
      raise RuntimeError('PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE') from err
    else:result=reconcile_stopped(args[2],record=record)
    print(common.safe_metadata(result),end='')
   finally:os.close(fd)
  return
 raise RuntimeError('UNSUPPORTED_PROTECTED_ACTION')
if __name__=='__main__':
 try:main()
 except Exception as err:
  import re
  print(json.dumps({'status':'BLOCKED','code':str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else type(err).__name__.upper()}));sys.exit(1)
