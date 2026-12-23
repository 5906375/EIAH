"""R2 synthetic regression. No operational command, socket, signal or protected write."""
import contextlib,copy,io,json,os,subprocess,tempfile,types,unittest,hashlib
from pathlib import Path
from unittest.mock import Mock,patch
import common,managed,recovery,renewal,runtime,isolation
from test_p261 import Offline,RECORD,binding
from test_p261b import fixture,seal

class BudgetRegression(Offline):
 def attempt(self,observer_cost=0,identity_cost=0,query_cost=0,timeout=False,cleanup=None,remaining=12,suspend=0):
  tick=[0.0];boottime=[100.0];events=[];calls=[]
  def observer(*args):
   events.append(args)
   if args[1]=='STARTED':tick[0]+=observer_cost;boottime[0]+=observer_cost
  def identity(pid):tick[0]+=identity_cost;boottime[0]+=identity_cost+suspend;return RECORD
  child=Mock(pid=12345,returncode=0);child.poll.return_value=0
  def communicate(timeout):
   calls.append(timeout);tick[0]+=query_cost;boottime[0]+=query_cost
   if timeout_error:raise subprocess.TimeoutExpired(['fixture'],timeout)
   return ('synthetic','')
  timeout_error=timeout;child.communicate.side_effect=communicate
  with patch('common.time.monotonic',side_effect=lambda:tick[0]),patch('renewal.clock',side_effect=lambda:boottime[0]),patch.object(common,'RUN_DEADLINE',remaining),patch.object(common,'RUN_BOOTTIME_DEADLINE',100+remaining),patch.object(common,'RUN_OBSERVER',observer),patch('subprocess.Popen',return_value=child) as spawn,patch('common.process',side_effect=identity),patch('common.terminate',side_effect=cleanup) as stop:
   try:value=common.capture(['/usr/bin/fixture']);error=None
   except Exception as err:value=None;error=err
  return value,error,events,calls,spawn,stop
 def test_full_available_budget(self):
  value,err,events,limits,spawn,stop=self.attempt();self.assertIsNone(err);self.assertEqual(limits,[12]);stop.assert_not_called()
 def test_observer_and_identity_consume_budget(self):
  _,err,_,limits,_,_=self.attempt(observer_cost=2,identity_cost=3);self.assertIsNone(err);self.assertEqual(limits,[7])
 def test_no_spawn_after_observer_exhausts_budget(self):
  _,err,events,_,spawn,_=self.attempt(observer_cost=12);self.assertEqual(str(err),'PROOF_CYCLE_BUDGET_EXCEEDED');spawn.assert_not_called();self.assertEqual(events[-1][4]['stage'],'observer')
 def test_identity_cost_exhaustion_does_not_query(self):
  _,err,events,limits,_,_=self.attempt(identity_cost=12);self.assertEqual(str(err),'PROOF_CYCLE_BUDGET_EXCEEDED');self.assertEqual(limits,[])
 def test_query_completion_after_budget_is_not_success(self):
  _,err,_,_,_,_=self.attempt(query_cost=13);self.assertEqual(str(err),'PROOF_CYCLE_BUDGET_EXCEEDED')
 def test_suspend_during_identity_uses_boottime(self):
  _,err,_,limits,_,_=self.attempt(suspend=40);self.assertEqual(str(err),'PROOF_CYCLE_BUDGET_EXCEEDED');self.assertEqual(limits,[])
 def test_timeout_uses_only_graceful_termination(self):
  _,err,events,_,_,stop=self.attempt(timeout=True);self.assertEqual(str(err),'COMMAND_TIMEOUT');stop.assert_called_once_with(RECORD,timeout=1);self.assertEqual(events[-1][4]['cause'],'COMMAND_TIMEOUT')
 def test_timeout_preserves_cause_when_cleanup_fails(self):
  _,err,events,_,_,_=self.attempt(timeout=True,cleanup=RuntimeError('GRACEFUL_STOP_TIMEOUT'));self.assertEqual(err.diagnostic['cause'],'COMMAND_TIMEOUT');self.assertEqual(err.diagnostic['cleanup_failure'],'GRACEFUL_STOP_TIMEOUT');self.assertIsInstance(err.__cause__,subprocess.TimeoutExpired)
 def test_no_query_when_initial_budget_exhausted(self):
  _,err,_,_,spawn,_=self.attempt(remaining=0);self.assertEqual(str(err),'PROOF_CYCLE_BUDGET_EXCEEDED');spawn.assert_not_called()
 def test_command_failure_records_exit_code(self):
  with patch('common.capture',return_value=types.SimpleNamespace(returncode=7,stdout='')):
   with self.assertRaises(common.CommandFailure) as error:common.run(['/usr/bin/fixture'])
  self.assertEqual(error.exception.diagnostic['returncode'],7)
 def test_cycle_restores_context_after_start_observer_failure(self):
  saved=(common.RUN_OBSERVER,common.RUN_DEADLINE,common.RUN_BOOTTIME_DEADLINE)
  with self.assertRaises(OSError):renewal.Cycle('fixture',Mock(side_effect=OSError('synthetic'))).perform(Mock(),Mock(),Mock())
  self.assertEqual(saved,(common.RUN_OBSERVER,common.RUN_DEADLINE,common.RUN_BOOTTIME_DEADLINE))
 def test_no_next_cycle_stage_after_budget_is_spent(self):
  tick=[100];events=[]
  with patch('renewal.clock',side_effect=lambda:tick[0]):
   cycle=renewal.Cycle('fixture',events.append)
   def resources():tick[0]+=13;return {}
   collect=Mock()
   with self.assertRaisesRegex(RuntimeError,'BUDGET_EXCEEDED'):cycle.perform(resources,collect,Mock())
   collect.assert_not_called()
 def test_isolation_retains_query_cause(self):
  failure=common.CommandFailure('COMMAND_TIMEOUT',{'query':'fixture','cause':'COMMAND_TIMEOUT','cleanup_failure':None})
  with patch('isolation.run',side_effect=failure),patch('isolation.docker',side_effect=failure),patch('isolation.shutil.which',return_value='/fixture'):
   with self.assertRaises(isolation.IsolationCheckError) as error:isolation.collect_isolation({'containers':{}})
  detail=error.exception.report['query_failures']['version'];self.assertEqual(detail['cause'],'COMMAND_TIMEOUT');self.assertEqual(detail['diagnostic']['query'],'fixture')

def stopped_app(state='failed'):
 return {'fields':{'Id':managed.APP_UNIT,'User':'jusall','Group':'jusall','MainPID':'0','ControlPID':'0','ActiveState':state,'SubState':state,'ControlGroup':'','FragmentPath':'/etc/systemd/system/'+managed.APP_UNIT,'NeedDaemonReload':'no'},'cgroup_members':[],'jobs':[],'processes':[],'listeners':[]}

class QuiescenceRegression(Offline):
 def check(self,value=None,second=None):
  value=value or stopped_app()
  with patch('managed.application_observation',side_effect=[value,second or copy.deepcopy(value)]):return managed.application_quiescence()
 def test_failed_empty_is_physically_stopped(self):self.assertEqual(self.check()['state'],'STOPPED_AFTER_FAILURE')
 def test_inactive_empty_is_normally_stopped(self):self.assertEqual(self.check(stopped_app('inactive'))['state'],'STOPPED_NORMALLY')
 def test_any_main_or_control_pid_blocks(self):
  for key in ['MainPID','ControlPID']:
   value=stopped_app();value['fields'][key]='123'
   with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'NOT_QUIESCENT'):self.check(value)
 def test_remaining_cgroup_child_or_listener_or_job_blocks(self):
  for key in ['cgroup_members','processes','listeners','jobs']:
   value=stopped_app();value[key]=[123]
   with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'NOT_QUIESCENT'):self.check(value)
 def test_active_and_transition_states_block(self):
  for state in ['active','activating','deactivating','reloading']:
   with self.subTest(state=state),self.assertRaisesRegex(RuntimeError,'NOT_QUIESCENT'):self.check(stopped_app(state))
 def test_identity_change_between_observations_blocks(self):
  a=stopped_app();b=copy.deepcopy(a);b['fields']['ControlGroup']='/different'
  with self.assertRaisesRegex(RuntimeError,'IDENTITY_CHANGED'):self.check(a,b)
 def test_observation_failure_cannot_be_empty(self):
  with patch('managed.application_observation',side_effect=PermissionError('fixture')):
   with self.assertRaises(PermissionError):managed.application_quiescence()
 def test_concurrent_start_refused_before_stop_job(self):
  value=stopped_app();value['jobs']=[['1',managed.APP_UNIT,'start','waiting']]
  with patch('managed.installation',return_value={'version':2}),patch('managed.application_observation',return_value=value),patch('common.run') as run:
   with self.assertRaisesRegex(RuntimeError,'CONCURRENT_START'):managed.stop_application_if_exposed()
   run.assert_not_called()
 def test_cgroup_unavailable_propagates(self):
  with patch('managed.Path.read_text',side_effect=PermissionError('fixture')):
   with self.assertRaises(PermissionError):managed.cgroup_members('/system.slice/'+managed.APP_UNIT)
 def test_real_temporary_cgroup_members_and_descendants(self):
  with tempfile.TemporaryDirectory() as d:
   root=Path(d);unit=root/'system.slice'/managed.APP_UNIT;unit.mkdir(parents=True);(unit/'cgroup.procs').write_text('');child=unit/'child';child.mkdir();(child/'cgroup.procs').write_text('123\n')
   original=Path.read_text
   def read(path,*a,**kw):return '1 0 0:1 / '+str(root)+' rw - cgroup2 cgroup rw\n' if str(path)=='/proc/self/mountinfo' else original(path,*a,**kw)
   with patch('managed.Path.read_text',read):self.assertEqual(managed.cgroup_members('/system.slice/'+managed.APP_UNIT),[123]);self.assertEqual(managed.cgroup_members('/system.slice/absent'),[])
 def test_wrong_cgroup_path_is_not_followed(self):
  with self.assertRaisesRegex(RuntimeError,'CGROUP_IDENTITY_INVALID'):managed.cgroup_members('/../../tmp')
 def unit(self,change=None,returncode=0,jobs='',cgroup_error=None):
  v=fixture()[0];fields=stopped_app()['fields'];fields['DropInPaths']='';fields['ExecStart']='{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 -B '+str(common.BASE/'ops/runtime-validation/p26/runtime.py')+' supervise ; }'
  if change:fields.update(change)
  capture=Mock(side_effect=[types.SimpleNamespace(returncode=returncode,stdout='\n'.join(k+'='+v for k,v in fields.items())),types.SimpleNamespace(returncode=0,stdout=jobs)])
  with patch('common.capture',capture),patch('managed.installation',return_value=v),patch('managed.manifest',return_value=fixture()[1]),patch('managed.trusted_bytes',return_value=fixture()[1]['unit_templates'][managed.APP_UNIT].replace('@RELEASE@',v['release']).encode()),patch('managed.cgroup_members',side_effect=cgroup_error,return_value=[]):return managed.unit_observation(managed.APP_UNIT)
 def test_complete_unit_query_verified(self):self.assertEqual(self.unit()['fields']['User'],'jusall')
 def test_nonzero_unit_query_blocks(self):
  with self.assertRaisesRegex(RuntimeError,'QUERY_UNAVAILABLE'):self.unit(returncode=1)
 def test_owner_fragment_exec_reload_or_cgroup_identity_blocks(self):
  for change in [{'User':'root'},{'Group':'root'},{'FragmentPath':'/tmp/unit'},{'ExecStart':'/tmp/other'},{'NeedDaemonReload':'yes'},{'ControlGroup':'/other'}]:
   with self.subTest(change=change),self.assertRaises(RuntimeError):self.unit(change)
 def test_unknown_cgroup_query_blocks(self):
  with self.assertRaises(PermissionError):self.unit(cgroup_error=PermissionError('fixture'))

class ApplicationLifecycleRegression(Offline):
 def exercise(self,fail_at=None,cleanup_failure=False,save_failure=False):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);base=Path(self.tmp.name);(base/'local').mkdir();out=base/'out';out.mkdir();events=[];children={};pids=iter([2001,2002,2003])
  proof={'continuity':{'system_identifier':'fixture'},'endpoints':{},'artifacts':{},'compiled_controls':{'compiled_topology':{}},'prisma_driver':{}}
  def probe(mode,*a,**kw):
   events.append('probe-'+mode)
   if fail_at==('direct' if mode=='direct' else 'loopback'):raise RuntimeError('SYNTHETIC_PREFLIGHT_'+mode.upper())
   return copy.deepcopy(proof)
  def spawn(args,**kw):
   name='proxy' if 'proxy.py' in ' '.join(args) else 'api' if 'index.js' in ' '.join(args) else 'frontend'
   p=Mock(pid=next(pids),stdout=iter([]));p.poll.side_effect=lambda:children[name]['exit'];p.wait.return_value=0;children[name]={'handle':p,'exit':None};events.append('spawn-'+name);return p
  def terminate(record,*a,**kw):
   events.append('stop-'+str(record['pid']))
   if cleanup_failure:raise RuntimeError('SYNTHETIC_CLEANUP_FAILED')
   for c in children.values():
    if c['handle'].pid==record['pid']:c['exit']=0
  def http_checks():
   if fail_at=='http':raise RuntimeError('SYNTHETIC_HTTP_FAILED')
   events.append('http-verified');return {}
  fake_app=types.ModuleType('application');fake_app.infrastructure_snapshot=lambda:{'endpoints':{}};fake_app.safe_api_log=lambda line,secrets:line
  stop_event=Mock();stop_event.is_set.return_value=False;stop_event.wait.return_value=True;fail_event=Mock();fail_event.is_set.return_value=False
  saved=[]
  def save(path,value,*a,**kw):
   saved.append((str(path),copy.deepcopy(value)))
   if save_failure and Path(path).name=='processes-stopped.json':raise OSError('fixture')
  from contextlib import ExitStack
  with ExitStack() as stack:
   patches=[patch.dict('sys.modules',{'application':fake_app}),patch('managed.installation',return_value={'version':2}),patch('managed.assert_application_context'),patch('managed.notify_ready',side_effect=lambda:events.append('READY')),patch('runtime.LOCAL',base/'local'),patch('runtime.STATE',base/'local/runtime.json'),patch('runtime.new_run',return_value=('fixture-run',out)),patch('runtime.clean_environment',return_value=({'PATH':'fixture','LANG':'C','COREPACK_ENABLE_NETWORK':'0','COREPACK_ENABLE_AUTO_PIN':'0'},[])),patch('runtime.daemon_state',return_value={'run_id':'root-fixture','isolation':{'status':'PASS'}}),patch('runtime.artifacts'),patch('runtime.check_services'),patch('runtime.port_lines',return_value=[]),patch('runtime.probe',side_effect=probe),patch('runtime.subprocess.Popen',side_effect=spawn),patch('runtime.process',side_effect=lambda pid:{'pid':pid,'uid':1000}),patch('runtime.signal.signal'),patch('runtime.threading.Event',side_effect=[stop_event,fail_event]),patch('runtime.threading.Thread'),patch('runtime.Path.exists',return_value=True),patch('runtime.http',return_value=(200,b'')),patch('runtime.http_checks',side_effect=http_checks),patch('runtime.inspect_own_listeners',return_value={}),patch('runtime.save',side_effect=save),patch('runtime.terminate',side_effect=terminate)]
   for p in patches:stack.enter_context(p)
   try:runtime.supervise();error=None
   except Exception as e:error=e
  return events,saved,children,error
 def test_success_ready_follows_all_http_and_preflight_gates(self):
  events,saved,children,err=self.exercise();self.assertIsNone(err);self.assertLess(events.index('http-verified'),events.index('READY'));self.assertEqual(sum(x=='READY' for x in events),1);self.assertTrue(all(x['exit']==0 for x in children.values()));self.assertEqual(saved[-1][1]['status'],'STOPPED')
 def test_direct_failure_nonzero_path_no_ready_or_children(self):
  events,saved,children,err=self.exercise('direct');self.assertIsNotNone(err);self.assertEqual(str(err),'SYNTHETIC_PREFLIGHT_DIRECT');self.assertNotIn('READY',events);self.assertFalse(children);self.assertEqual(saved[-1][1]['status'],'FAILED')
 def test_partial_start_failure_stops_owned_proxy(self):
  events,saved,children,err=self.exercise('loopback');self.assertEqual(str(err),'SYNTHETIC_PREFLIGHT_LOOPBACK');self.assertEqual(children['proxy']['exit'],0);self.assertNotIn('READY',events)
 def test_late_http_failure_stops_all_children(self):
  events,saved,children,err=self.exercise('http');self.assertEqual(str(err),'SYNTHETIC_HTTP_FAILED');self.assertTrue(all(x['exit']==0 for x in children.values()));self.assertNotIn('READY',events)
 def test_original_failure_retained_separate_cleanup_failure(self):
  events,saved,children,err=self.exercise('http',cleanup_failure=True);self.assertEqual(str(err),'SYNTHETIC_HTTP_FAILED');self.assertTrue(err.cleanup_failures);self.assertEqual(saved[-1][1]['status'],'STOP_INCOMPLETE')
 def test_normal_stop_cleanup_failure_returns_error(self):
  *_,err=self.exercise(cleanup_failure=True);self.assertEqual(str(err),'APPLICATION_CLEANUP_INCOMPLETE')
 def test_cleanup_evidence_error_does_not_hide_original(self):
  *_,err=self.exercise('http',save_failure=True);self.assertEqual(str(err),'SYNTHETIC_HTTP_FAILED');self.assertEqual(err.cleanup_failures[-1]['stage'],'cleanup-evidence')
 def test_entry_exits_nonzero_for_propagated_failure(self):
  source=(Path(runtime.__file__)).read_text();tail=source[source.index("if __name__=='__main__':"):]
  with patch('builtins.print'):
   with self.assertRaises(SystemExit) as e:exec(compile(tail,str(runtime.__file__),'exec'),{'__name__':'__main__','main':Mock(side_effect=RuntimeError('SYNTHETIC_FAIL')),'json':json,'re':common.re,'sys':common.sys})
  self.assertEqual(e.exception.code,1)

class PublicationRegression(Offline):
 def fixture(self):
  b={'installation':fixture()[0],'boot_id':'fixture','disk':{'persistent':'same'},'incident_publication_sha256':'a'*64};incident={'run_id':'fixture'};pub={'status':'STOPPING'}
  value={'binding':b,'expected_sha256':recovery.sha(b),'incident':incident,'publication':pub}
  def inspect():return copy.deepcopy(value)
  def write(s):value['publication']=copy.deepcopy(s)
  return value,inspect,write
 def test_reconcile_stopped_is_coherent_and_idempotent(self):
  value,inspect,write=self.fixture();events=[];first=recovery.reconcile_stopped(value['expected_sha256'],inspect,write,events.append);self.assertTrue(first['publication_coherent']);self.assertEqual(value['publication']['isolation'],{'status':'NOT_APPROVED'});self.assertEqual(recovery.reconcile_stopped(value['expected_sha256'],inspect,Mock(side_effect=AssertionError('DUPLICATE_WRITE')))['status'],'ALREADY_STOPPED')
 def test_binding_drift_refused_before_write(self):
  value,inspect,write=self.fixture();action=Mock()
  with self.assertRaisesRegex(RuntimeError,'AUTHORITY_DIVERGED'):recovery.reconcile_stopped('0'*64,inspect,action)
  action.assert_not_called()
 def test_identity_race_before_write(self):
  value,inspect,write=self.fixture();second=inspect();second['binding']['disk']={'changed':True};action=Mock()
  with self.assertRaisesRegex(RuntimeError,'IDENTITY_DIVERGED'):recovery.reconcile_stopped(value['expected_sha256'],Mock(side_effect=[inspect(),second]),action)
  action.assert_not_called()
 def test_write_failure_explicit_physical_publication_divergence(self):
  value,inspect,write=self.fixture();events=[]
  with self.assertRaisesRegex(RuntimeError,'PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE') as err:recovery.reconcile_stopped(value['expected_sha256'],inspect,Mock(side_effect=OSError('fixture')),events.append)
  self.assertIsInstance(err.exception.__cause__,OSError);self.assertEqual(events[-1]['status'],'PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE');self.assertEqual(value['publication']['status'],'STOPPING')
 def test_write_that_does_not_publish_cannot_succeed(self):
  value,inspect,_=self.fixture()
  with self.assertRaisesRegex(RuntimeError,'PUBLICATION_INCOMPLETE'):recovery.reconcile_stopped(value['expected_sha256'],inspect,lambda v:None)
 def test_active_state_refused_by_inspector(self):
  with self.assertRaisesRegex(RuntimeError,'RUNTIME_PROCESSES_REMAIN'):recovery.reconcile_stopped('a'*64,Mock(side_effect=RuntimeError('RUNTIME_PROCESSES_REMAIN')),Mock())
 def test_publish_stopped_without_physical_proof_refused(self):
  with patch('managed.installation',return_value={'version':2}):
   with self.assertRaisesRegex(RuntimeError,'PHYSICAL_STOP_PROOF_REQUIRED'):managed.publish({'status':'STOPPED'})
 def test_republication_digest_excludes_previous_digest(self):
  value={'publication_sha256':'old','status':'STOPPING'};v,m,raw,config,state=fixture();writer=Mock();tree=Mock();tree.__enter__=Mock(return_value=writer);tree.__exit__=Mock(return_value=False)
  with patch('managed.installation',return_value=v),patch('managed.manifest',return_value=m),patch('managed.trusted_bytes',return_value=config),patch('secure_paths.SecureDirectory.open_absolute',return_value=tree):managed.publish(value)
  actual=json.loads(writer.write_public_metadata.call_args.args[1]);digest=actual.pop('publication_sha256');self.assertEqual(digest,managed.digest(actual))
 def test_inert_upgrade_preserves_stopping_incident(self):
  v,m,raw,config,state=fixture();incident=seal(dict(state,status='STOPPING'));writer=Mock();tree=Mock();tree.__enter__=Mock(return_value=writer);tree.__exit__=Mock(return_value=False)
  def reader(path,*a,**kw):return json.dumps(incident).encode() if Path(path)==managed.PUBLIC/'daemon.json' else config
  with patch('managed.installation',return_value=v),patch('managed.manifest',return_value=m),patch('managed.trusted_bytes',side_effect=reader),patch('secure_paths.SecureDirectory.open_absolute',return_value=tree):managed.publish({'status':'STOPPED','installation_state':'INSTALLED_NOT_STARTED','isolation':{'status':'NOT_APPROVED'}})
  result=json.loads(writer.write_public_metadata.call_args.args[1]);self.assertEqual(result['status'],'STOPPING');self.assertEqual(result['pending_incident'],incident);self.assertEqual(result['installation_state'],'INSTALLED_AWAITING_RECONCILIATION')

class StoppedSnapshotRegression(Offline):
 def run_snapshot(self,change=None):
  v,m,raw,config,state=fixture();state.update(status='STOPPING',evidence=str(managed.CONTROL/'evidence/daemon-runs'/state['run_id']),on_disk_before={n:{'container_id':x['id'],'volume':x['volume'],'volume_inode':i,'image_id':state['resources']['containers'][n]['image_id']} for i,(n,x) in enumerate(common.ITEMS.items())});incident=seal(state)
  data={'publication':incident,'private':{k:x for k,x in incident.items() if k not in ['publication_version','installation_bundle_sha256','daemon_config_sha256','publication_sha256']},'runtime':[],'endpoint':False,'ports':[],'infra':{'fields':dict(stopped_app()['fields'],Id=managed.INFRA_UNIT,User='root',Group='root'), 'cgroup_members':[],'jobs':[]},'app':{'state':'STOPPED_AFTER_FAILURE'},'disk':state['on_disk_before'],'historical':{'metadata':'unchanged'},'container_changes':{}}
  before={'on_disk':copy.deepcopy(data['disk']),'historical':copy.deepcopy(data['historical'])}
  if change:change(data)
  incident=data['publication'].get('pending_incident',data['publication'])
  def reader(path,*a,**kw):
   path=Path(path)
   if path==managed.CONTROL/'private/daemon.json':return json.dumps(data['private']).encode()
   if path==Path(state['evidence'])/'before.json':return json.dumps(before).encode()
   for n,x in common.ITEMS.items():
    if path==Path(common.ROOT)/'containers'/x['id']/'config.v2.json':return json.dumps({'ID':x['id'],'Name':'/'+n,'Image':before['on_disk'][n]['image_id'],'State':{**dict(Running=False,Paused=False,Restarting=False,Pid=0,ExitCode=0,OOMKilled=False),**data['container_changes']}}).encode()
   raise AssertionError(str(path))
  launcher=Mock();launcher.disk_identity.return_value=data['disk'];launcher.historic.return_value=data['historical']
  with contextlib.ExitStack() as st:
   patches=[patch('recovery.os.geteuid',return_value=0),patch('recovery.installation',return_value=v),patch('managed.manifest',return_value=m),patch('managed.read_state',side_effect=lambda:copy.deepcopy(data['publication'])),patch('recovery.trusted_bytes',side_effect=reader),patch('recovery.lock_identity',return_value={'device':1,'inode':2}),patch('common.runtime_processes',return_value=data['runtime']),patch('recovery.os.path.lexists',return_value=data['endpoint']),patch('common.port_lines',return_value=data['ports']),patch('managed.application_quiescence',return_value=data['app']),patch('managed.unit_observation',return_value=data['infra']),patch('common.process',return_value=RECORD),patch('recovery.Path.iterdir',return_value=[]),patch('recovery.load_launcher',return_value=launcher),patch('common.check_services',return_value=state['system_services']),patch('common.boot',return_value='fixture-boot')]
   for p in patches:st.enter_context(p)
   return recovery.stopped_snapshot()
 def test_stopping_absent_daemon_stopped_disks_is_readonly_proven(self):self.assertEqual(self.run_snapshot()['status'],'PHYSICALLY_STOPPED')
 def test_stopping_active_daemon_refused(self):
  with self.assertRaisesRegex(RuntimeError,'RUNTIME_PROCESSES_REMAIN'):self.run_snapshot(lambda d:d.update(runtime=[{'pid':999,'comm':'dockerd'}]))
 def test_endpoint_or_listener_refused(self):
  for k,v in [('endpoint',True),('ports',['listener'])]:
   with self.subTest(k=k),self.assertRaises(RuntimeError):self.run_snapshot(lambda d:d.update({k:v}))
 def test_private_incident_mismatch_refused(self):
  with self.assertRaisesRegex(RuntimeError,'PRIVATE_PUBLIC'):self.run_snapshot(lambda d:d['private'].update(run_id='other'))
 def test_volume_or_history_change_refused(self):
  for key in ['disk','historical']:
   with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'BASELINE_DIVERGED'):self.run_snapshot(lambda d:d.update({key:{'changed':True}}))
 def test_infra_concurrency_refused(self):
  with self.assertRaisesRegex(RuntimeError,'INFRA_NOT_QUIESCENT'):self.run_snapshot(lambda d:d['infra']['jobs'].append(['1',managed.INFRA_UNIT,'start','waiting']))
 def test_partial_publication_can_be_reconciled(self):
  def change(d):d['private']={'status':'STOPPED','stopped_incident':copy.deepcopy(d['publication']),'physical_stop':{'verified':True}}
  self.assertEqual(self.run_snapshot(change)['published_status'],'STOPPING')



class ExtraSecurityRegression(Offline):
 run_snapshot=StoppedSnapshotRegression.run_snapshot
 # Inherited stopped-snapshot cases are intentionally not counted twice by the official runner.
 def test_unclean_running_or_oom_container_is_not_physical_stop(self):
  for changes in [{'Running':True},{'Pid':55},{'ExitCode':137},{'OOMKilled':True},{'Paused':True},{'Restarting':True}]:
   with self.subTest(changes=changes),self.assertRaisesRegex(RuntimeError,'STOPPED_CONTAINER_STATE_UNPROVEN'):self.run_snapshot(lambda d:d['container_changes'].update(changes))
 def test_unapproved_startup_can_be_reconciled_only_after_physical_proof(self):
  def change(d):
   incident=d['publication'];base={k:incident[k] for k in ['run_id','observed_at','supervisor','daemon','on_disk_before','system_services','evidence','publication_version','installation_bundle_sha256','daemon_config_sha256'] if k in incident}
   base.update(information_class='INTERNAL',observed_at='synthetic',status='STOPPING',startup_approved=False,startup_boot_id='fixture-boot',isolation={'status':'NOT_APPROVED'})
   d['publication']=seal(base);d['private']={k:v for k,v in base.items() if k not in ['publication_version','installation_bundle_sha256','daemon_config_sha256']}
  self.assertEqual(self.run_snapshot(change)['status'],'PHYSICALLY_STOPPED')
 def test_partial_start_with_running_container_still_blocks(self):
  def change(d):d['container_changes'].update(Running=True)
  with self.assertRaisesRegex(RuntimeError,'STOPPED_CONTAINER_STATE_UNPROVEN'):self.run_snapshot(change)
 def test_dropin_unit_configuration_is_refused(self):
  case=QuiescenceRegression()
  with self.assertRaisesRegex(RuntimeError,'UNIT_IDENTITY_CHANGED'):case.unit({'DropInPaths':'/etc/systemd/system/overrides.conf'})
 def test_required_root_lock_must_actually_be_held(self):
  import stat
  with patch('recovery.Path.lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=0,st_nlink=1,st_dev=1,st_ino=2)),patch('recovery.Path.read_text',return_value=''):
   with self.assertRaisesRegex(RuntimeError,'ROOT_LOCK_NOT_HELD'):recovery.lock_identity(require_held=True)
 def test_no_initial_stopped_publication_when_runtime_is_active(self):
  with patch('managed.installation',return_value={'version':2}),patch('managed.trusted_bytes',side_effect=FileNotFoundError),patch('recovery.lock_identity'),patch('recovery.no_runtime_activity',side_effect=RuntimeError('RUNTIME_PROCESSES_REMAIN')):
   with self.assertRaisesRegex(RuntimeError,'RUNTIME_PROCESSES_REMAIN'):managed.publish({'status':'STOPPED','installation_state':'INSTALLED_NOT_STARTED'})

class InstallerCompatibilityRegression(Offline):
 def test_existing_bootstrap_installation_protocol_preserves_pending_incident(self):
  import deploy,sys
  v,m,raw,config,state=fixture();old='1'*64;old_release=deploy.PREFIX/'releases'/old
  previous=dict(v,release=str(old_release),bundle_sha256=old)
  incident=seal(dict(state,status='STOPPING',installation_bundle_sha256=old))
  data={str(deploy.REGISTRY):json.dumps(previous).encode(),str(Path(v['release'])/'bundle.json'):raw,str(Path(v['release'])/'daemon.json'):config,str(managed.PUBLIC/'daemon.json'):json.dumps(incident).encode()}
  for n,text in deploy.units(old_release).items():data[str(Path('/etc/systemd/system')/n)]=text.encode()
  def reader(path,*a,**kw):
   if str(path) not in data:raise FileNotFoundError(str(path))
   return data[str(path)]
  class Directory:
   def __init__(self,path):self.path=Path(path)
   def __enter__(self):return self
   def __exit__(self,*a):pass
   def write_public_metadata(self,n,text,**kw):data[str(self.path/n)]=text.encode()
  before=list(sys.path)
  try:
   with tempfile.TemporaryDirectory() as d:
    fd=os.open(d,os.O_RDONLY|os.O_DIRECTORY)
    try:
     with patch('deploy.inactive'),patch('deploy.root_dir',side_effect=lambda *a,**kw:os.dup(fd)),patch('deploy.write_new'),patch('deploy.release_units',side_effect=deploy.units),patch('managed.trusted_bytes',side_effect=reader),patch('managed.manifest',return_value=m),patch('managed.installation',side_effect=lambda:json.loads(data[str(deploy.REGISTRY)])),patch('secure_paths.SecureDirectory.open_absolute',side_effect=lambda p,**kw:Directory(p)),patch('builtins.print'):
      deploy.publish_installation(Path(v['release']),v['bundle_sha256'],old)
    finally:os.close(fd)
  finally:sys.path[:]=before
  published=json.loads(data[str(managed.PUBLIC/'daemon.json')]);self.assertEqual(published['status'],'STOPPING');self.assertEqual(published['pending_incident'],incident);self.assertEqual(published['installation_bundle_sha256'],v['bundle_sha256']);self.assertEqual(json.loads(data[str(deploy.REGISTRY)])['bundle_sha256'],v['bundle_sha256']);self.assertEqual(data[str(old_release/'bundle.json')] if str(old_release/'bundle.json') in data else None,None)

class IntegratedC5Regression(Offline):
 def test_actual_supervisor_control_flow_c5_failure_to_coherent_stop(self):
  module=recovery.load_launcher();v,m,raw,config,baseline=fixture();world={'daemon':False,'running':{n:False for n in common.ITEMS},'publication':{'status':'STOPPED'},'incident':None,'app_stopped':False};events=[];storage={};lock={'device':1,'inode':2};history={'metadata':'unchanged'};disk={n:{'container_id':x['id'],'volume':x['volume'],'volume_inode':i} for i,(n,x) in enumerate(common.ITEMS.items())};cycles=[0]
  def app_observation():world['app_stopped']=True;events.append('application-absence-verified');return stopped_app()
  def publish(value):
   value=copy.deepcopy(value);value.update(publication_version=2,installation_bundle_sha256=v['bundle_sha256'],daemon_config_sha256=m['files']['daemon.json']);world['publication']=seal(value)
   if value['status']=='STOPPING':world['incident']=copy.deepcopy(world['publication'])
   events.append('publication-'+value['status'])
  def notify():
   events.append('infra-READY');world['app_stopped']=False
   case=ApplicationLifecycleRegression()
   try:
    app_events,_,children,error=case.exercise('direct');self.assertIsNotNone(error);self.assertFalse(children);self.assertNotIn('READY',app_events);events.append('app-preflight-failed-nonzero');events.append('app-unit-failed')
   finally:case.doCleanups()
  def resource(running=None):
   result=copy.deepcopy(baseline['resources']);result.pop('proof_binding',None)
   for n,c in result['containers'].items():c['running']=world['running'][n];c['pid']=800 if c['running'] else 0
   if running is not None:self.assertTrue(all(c['running']==running for c in result['containers'].values()))
   return result
  def docker(*args):
   if args[0]=='info':return common.ROOT
   self.assertEqual(args[0],'start');n=next(n for n,x in common.ITEMS.items() if x['id']==args[1]);world['running'][n]=True;return args[1]
  def collect(current,record=None):
   cycles[0]+=1
   if cycles[0]>1:
    events.append('renewal-failed');raise isolation.IsolationCheckError({'status':'FAIL','failures':['QUERY_UNAVAILABLE_NETWORK_QUERY'],'pending':[],'query_failures':{'network':{'cause':'COMMAND_TIMEOUT'}}})
   proof={'status':'PASS','failures':[],'pending':[]}
   if record:record(proof)
   return proof
  def stop_container(name):
   self.assertTrue(world['app_stopped']);world['running'][name]=False;events.append('graceful-'+name)
  def terminate(record,timeout):
   self.assertFalse(any(world['running'].values()));self.assertEqual(record,baseline['daemon']);world['daemon']=False;events.append('daemon-graceful-stop')
  child=Mock(pid=200);child.poll.side_effect=lambda:None if world['daemon'] else 0;child.wait.return_value=0
  def spawn(*a,**kw):self.assertFalse(world['daemon']);world['daemon']=True;return child
  def process(pid):return copy.deepcopy(baseline['daemon'] if pid==200 else baseline['supervisor'])
  def stopped_inspect(allow_current_supervisor=False):
   self.assertFalse(world['daemon']);self.assertFalse(any(world['running'].values()));self.assertTrue(world['app_stopped'])
   b={'installation':v,'boot_id':'fixture-boot','lock':lock,'disk':disk,'historical':history,'incident_publication_sha256':world['incident']['publication_sha256']}
   return {'binding':copy.deepcopy(b),'expected_sha256':recovery.sha(b),'incident':copy.deepcopy(world['incident']),'publication':copy.deepcopy(world['publication'])}
  class Directory:
   def __init__(self,path):self.path=Path(path)
   def __enter__(self):return self
   def __exit__(self,*a):pass
   def private(self):return self
   def child(self,name,**kw):return Directory(self.path/name)
   def open_lock(self,name):return os.open(Path(temp.name)/'root-lock',os.O_RDWR|os.O_CREAT,0o600)
   def read_text(self,name,**kw):
    if self.path==module.DAEMON_CONFIG.parent:return json.dumps(module.EXPECTED_CONFIG)
    return None
   def write_text(self,name,text,**kw):storage[str(self.path/name)]=json.loads(text)
  with tempfile.TemporaryDirectory() as folder:
   temp=types.SimpleNamespace(name=folder)
   with contextlib.ExitStack() as stack,contextlib.redirect_stdout(io.StringIO()):
    patches=[patch.object(module,'SecureDirectory',types.SimpleNamespace(open_absolute=lambda path,**kw:Directory(path))),patch('secure_paths.SecureDirectory.open_absolute',side_effect=lambda path,**kw:Directory(path)),patch.object(module,'DAEMON_CONFIG',Path(v['release'])/'daemon.json'),patch.object(module,'EXPECTED_CONFIG',json.loads(config)),patch.object(module,'LOCAL',managed.CONTROL/'private'),patch.object(module,'E',managed.CONTROL/'evidence'),patch.object(module,'runtime_processes',return_value=[]),patch.object(module.Path,'exists',return_value=False),patch.object(module,'check_services',return_value=baseline['system_services']),patch.object(module,'historic',return_value=history),patch.object(module,'disk_identity',return_value=disk),patch.object(module,'collect_kernel_diagnostic',return_value={'synthetic':True}),patch.object(module,'docker',side_effect=docker),patch.object(module,'validate_resources',side_effect=resource),patch.object(module,'collect_isolation',side_effect=collect),patch.object(module,'stop_container_safely',side_effect=stop_container),patch.object(module,'terminate',side_effect=terminate),patch.object(module,'process',side_effect=process),patch.object(module,'boot',return_value='fixture-boot'),patch.object(module.subprocess,'Popen',side_effect=spawn),patch.object(module.signal,'signal'),patch.object(module.os,'geteuid',return_value=0),patch.object(module.time,'sleep'),patch('common.boot',return_value='fixture-boot'),patch('managed.installation',return_value=v),patch('managed.read_state',side_effect=lambda:copy.deepcopy(world['publication'])),patch('managed.publish',side_effect=publish),patch('managed.runtime_write',side_effect=lambda tree,path,name,text,**kw:tree.write_text(name,text,**kw)),patch('managed.runtime_directory',side_effect=lambda tree,path:tree),patch('managed.notify_ready',side_effect=notify),patch('managed.application_observation',side_effect=app_observation),patch('common.run',side_effect=lambda args,**kw:'' if '--no-block' in args else 'MainPID=0\nActiveState=failed\nControlGroup='),patch('recovery.stopped_snapshot',side_effect=stopped_inspect),patch('recovery.lock_identity',return_value=lock)]
    for p in patches:stack.enter_context(p)
    with self.assertRaisesRegex(RuntimeError,'QUERY_UNAVAILABLE_NETWORK_QUERY'):module.main(managed=True)
  self.assertEqual(world['publication']['status'],'STOPPED');self.assertEqual(world['publication']['isolation'],{'status':'NOT_APPROVED'});self.assertFalse(world['daemon']);self.assertFalse(any(world['running'].values()))
  for a,b in [('infra-READY','app-preflight-failed-nonzero'),('app-unit-failed','renewal-failed'),('renewal-failed','graceful-eiah-validation-postgres'),('graceful-eiah-validation-postgres','graceful-eiah-validation-redis'),('graceful-eiah-validation-redis','daemon-graceful-stop'),('daemon-graceful-stop','publication-STOPPED')]:self.assertLess(events.index(a),events.index(b))
  self.assertTrue(any(k.endswith('/stopped.json') for k in storage));self.assertTrue(any(k.endswith('/failure.json') for k in storage));self.assertEqual(world['publication']['stopped_incident']['status'],'STOPPING')



class ServiceEntryRegression(Offline):
 def execute(self,action,inspection_failure=False):
  import service
  events=[];records=[];digest='a'*64;result={'status':'STOPPED','publication_coherent':True}
  with tempfile.TemporaryDirectory() as d:
   base=Path(d)
   class Directory:
    def __enter__(self):return self
    def __exit__(self,*a):pass
    def open_lock(self,name):return os.open(base/'lock',os.O_RDWR|os.O_CREAT,0o600)
   diagnostic={'publication':{},'incident':{},'status':'PHYSICALLY_STOPPED','expected_sha256':digest}
   def flock(fd,flags):import fcntl;events.append('exclusive-lock');self.assertEqual(flags,fcntl.LOCK_EX|fcntl.LOCK_NB)
   with patch('service.bootstrap',return_value=Path('/synthetic/release')),patch('managed.configure'),patch('service.sys.argv',['service.py',action]+([] if action=='diagnose-reconciliation' else ['--expected-sha256',digest])),patch('secure_paths.SecureDirectory.open_absolute',return_value=Directory()),patch('fcntl.flock',side_effect=flock),patch('common.new_run',return_value=('synthetic',base)),patch('common.save',side_effect=lambda path,value:records.append(value)),patch('recovery.ordered_recovery',side_effect=lambda *a,**kw:events.append('physical-recovery') or {'status':'STOPPED'}),patch('recovery.stopped_snapshot',side_effect=RuntimeError('UNIT_QUERY_UNAVAILABLE') if inspection_failure else lambda:copy.deepcopy(diagnostic)),patch('recovery.reconcile_stopped',side_effect=lambda *a,**kw:events.append('reconcile') or result),patch('builtins.print') as output:
    try:service.main();error=None
    except Exception as err:error=err
   printed=[a.args[0] for a in output.call_args_list]
  return events,records,error,printed
 def test_recover_requires_lock_before_existing_mechanism_and_publication(self):
  events,_,error,_=self.execute('recover');self.assertIsNone(error);self.assertEqual(events,['exclusive-lock','physical-recovery','reconcile'])
 def test_physical_success_metadata_inspection_failure_is_explicit(self):
  events,records,error,printed=self.execute('recover',True);self.assertEqual(str(error),'PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE');self.assertEqual(str(error.__cause__),'UNIT_QUERY_UNAVAILABLE');self.assertEqual(records[-1]['status'],'PHYSICALLY_STOPPED_PUBLICATION_INCOMPLETE');self.assertFalse(printed)
 def test_diagnose_reconciliation_is_readonly_without_lock_or_recovery(self):
  events,records,error,printed=self.execute('diagnose-reconciliation');self.assertIsNone(error);self.assertEqual(events,[]);self.assertEqual(records,[]);self.assertEqual(json.loads(printed[0])['status'],'PHYSICALLY_STOPPED')

if __name__=='__main__':unittest.main(verbosity=2)
