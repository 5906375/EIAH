#!/usr/bin/env python3
"""Execute offline regression with a deny-by-default audit fence. No production launchers."""
import os,sys,json,unittest,io,datetime
from pathlib import Path
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
events={'allowed_fixture_python_processes':0,'network_connections':0,'process_signals':0}
def audit(event,args):
 if event in ['socket.connect','socket.connect_ex','socket.sendto']:
  events['network_connections']+=1;raise AssertionError('OFFLINE_NETWORK_FORBIDDEN')
 if event in ['os.kill','os.killpg']:
  events['process_signals']+=1;raise AssertionError('OFFLINE_SIGNAL_FORBIDDEN')
 if event=='subprocess.Popen':
  executable=str(args[0]);argv=list(args[1])
  if executable!=sys.executable or not all(x in argv for x in ['-I','-B','-c']):raise AssertionError('OFFLINE_COMMAND_FORBIDDEN')
  events['allowed_fixture_python_processes']+=1
sys.addaudithook(audit)
suite=unittest.defaultTestLoader.loadTestsFromNames(['test_lifecycle','test_focal_security','test_isolation_diagnostic','test_isolation_variants','test_isolation_comprehensive','test_p261','test_p261_resume','test_p261b','test_p261c31','test_r2','test_r41','test_invoker'])
stream=io.StringIO();result=unittest.TextTestRunner(stream=stream,verbosity=2).run(suite)
value={'information_class':'INTERNAL','observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'scope':'offline synthetic only; not operational acceptance','tests_run':result.testsRun,'successful':result.wasSuccessful(),'failures':len(result.failures),'errors':len(result.errors),'skipped':len(result.skipped),'audit':events,'output':stream.getvalue(),'sudo_or_service_installation':False,'Docker_mutations_or_real_signals':False}
print(json.dumps(value))
sys.exit(0 if result.wasSuccessful() else 1)
