"""Unprivileged read-only diagnosis. Never executes application probes, writes or signals."""
import json
from pathlib import Path
from common import *
from renewal import age_valid

def path_present(path):
 # Dangling links remain evidence requiring review; never mistake them for absence.
 try:Path(path).lstat();return True
 except FileNotFoundError:return False

def inspect():
 result={'information_class':'INTERNAL','observed_at':now(),'read_only':True,'isolation':'NOT_APPROVED_CURRENTLY','recovery_required':False}
 runtimes=runtime_processes()
 socket=path_present('/run/docker-eiah-runtime-validation.sock')
 pidfile=path_present('/run/docker-eiah-runtime-validation.pid')
 result.update(socket_present=socket,pidfile_present=pidfile,runtime_processes=runtimes)
 absent=not runtimes and not socket and not pidfile
 try:state=read_daemon_state()
 except FileNotFoundError:
  result.update(status='STOPPED' if absent else 'RECOVERY_REQUIRED',recovery_required=not absent);return result
 except Exception as err:
  result.update(status='BLOCKED',code=str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else type(err).__name__.upper());return result
 root_alive=alive(state.get('supervisor'));daemon_alive=alive(state.get('daemon'))
 result.update(run_id=state.get('run_id'),supervisor_alive=root_alive,daemon_alive=daemon_alive,identity_authority='PROTECTED_PUBLICATION' if __import__('managed').state_path() else 'LEGACY_USER_STATE_CANDIDATE')
 if daemon_alive and not root_alive:result.update(status='ORPHANED_DAEMON',reason='SUPERVISOR_MISSING',recovery_required=True)
 elif not daemon_alive:
  if root_alive:result.update(status='BLOCKED',reason='SUPERVISOR_WITHOUT_MATCHING_DAEMON')
  elif absent:result.update(status='STOPPED',reason='NO_CURRENT_RUNTIME_RESOURCES',historical_record_status=state.get('status'),orphan_recovery='NOT_APPLICABLE')
  else:result.update(status='RECOVERY_REQUIRED',reason='UNPROVEN_RUNTIME_OR_ENDPOINT',recovery_required=True)
 elif state.get('status')!='READY':result.update(status='BLOCKED',reason=state.get('status'))
 else:
  try:
   age=age_valid(state,boot());require(state.get('isolation',{}).get('status')=='PASS','KERNEL_ISOLATION_NOT_APPROVED')
   result.update(status='READY',proof_age_seconds=age,isolation='PASS_WITHIN_RECORDED_SCOPE')
  except RuntimeError as err:result.update(status=str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else 'BLOCKED')
 try:
  app=read(LOCAL/'runtime.json')
  result['application']={'recorded_status':app.get('status'),'supervisor_alive':alive(app.get('supervisor')),'children_alive':{k:alive(v) for k,v in app.get('children',{}).items() if k in ['proxy','api','frontend']}}
 except (OSError,ValueError,KeyError):result['application']={'recorded_status':'UNAVAILABLE'}
 result['infrastructure_status']=result['status']
 result['application_status']=result['application'].get('recorded_status') if result['application'].get('supervisor_alive') else 'STOPPED'
 result['operational_ready']=result['status']=='READY' and result['application_status']=='READY' and bool(result['application'].get('children_alive')) and all(result['application']['children_alive'].values())
 return result
