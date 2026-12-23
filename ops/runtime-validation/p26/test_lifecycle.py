"""Pure fail-closed tests. No containers, network, credentials or application data."""
import unittest,tempfile
from unittest.mock import patch
from common import *
from isolation import validate_filter
GOOD="""*filter
:FORWARD DROP [0:0]
:DOCKER-USER - [0:0]
:DOCKER-ISOLATION-STAGE-1 - [0:0]
-A FORWARD -j DOCKER-USER
-A FORWARD -j DOCKER-ISOLATION-STAGE-1
-A FORWARD -i br-6e11901a1726 -o br-6e11901a1726 -j ACCEPT
-A DOCKER-ISOLATION-STAGE-1 ! -s 172.17.0.0/16 -o br-6e11901a1726 -j DROP
-A DOCKER-ISOLATION-STAGE-1 ! -d 172.17.0.0/16 -i br-6e11901a1726 -j DROP
-A DOCKER-ISOLATION-STAGE-1 -j RETURN
-A DOCKER-USER -j RETURN
COMMIT
"""
class Lifecycle(unittest.TestCase):
 def test_exact_active_rule_topology(self):self.assertEqual(validate_filter(GOOD)['forward_policy'],'DROP')
 def test_early_accept_rejected(self):
  with self.assertRaises(RuntimeError):validate_filter(GOOD.replace('-A FORWARD -j DOCKER-USER','-A FORWARD -j ACCEPT\n-A FORWARD -j DOCKER-USER'))
 def test_removed_egress_drop_rejected(self):
  with self.assertRaises(RuntimeError):validate_filter(GOOD.replace('! -d 172.17.0.0/16','-d 172.17.0.0/16'))
 def test_policy_drift_rejected(self):
  with self.assertRaises(RuntimeError):validate_filter(GOOD.replace(':FORWARD DROP',':FORWARD ACCEPT'))
 def test_pid_reuse_rejected_before_signal(self):
  record={'pid':123,'start_ticks':'20'}
  with patch('common.process',return_value={'pid':123,'start_ticks':'21'}),patch('common.open_pidfd') as openfd:
   with self.assertRaises(RuntimeError):terminate(record)
   openfd.assert_not_called()
 def test_pidfd_kernel_support(self):
  fd=open_pidfd(os.getpid());os.close(fd)
 def test_same_pid_different_boot_rejected(self):
  record={'pid':123,'boot_id':'old'}
  with patch('common.process',return_value={'pid':123,'boot_id':'new'}):self.assertFalse(alive(record))
 def test_evidence_refuses_overwrite(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d)/'e.json';save(p,{'original':True})
   with self.assertRaises(FileExistsError):save(p,{'original':False})
   self.assertEqual(read(p),{'original':True})
 def test_sensitive_metadata_refused(self):
  with self.assertRaises(RuntimeError):safe_metadata({'connection':'postgresql://user:fake@127.0.0.1/db'})
 def test_graceful_postgres_stop_has_no_force_escalation(self):
  c={'State':{'Running':True},'Config':{'StopSignal':'SIGINT'}}
  done={'State':{'Running':False,'ExitCode':0,'OOMKilled':False}}
  with patch('common.validate_resources'),patch('common.docker',side_effect=[json.dumps([c]),'',json.dumps([done])]) as command:
   stop_container_safely('eiah-validation-postgres')
   self.assertEqual(command.call_args_list[1].args[:3],('kill','--signal','SIGINT'))
   self.assertEqual(command.call_count,3)
 def test_stop_timeout_does_not_send_sigkill(self):
  c={'State':{'Running':True},'Config':{'StopSignal':'SIGINT'}}
  with patch('common.validate_resources'),patch('common.docker',side_effect=[json.dumps([c]),'']) as command,patch('common.time.monotonic',side_effect=[0,66]):
   with self.assertRaisesRegex(RuntimeError,'NO_FORCE_KILL'):stop_container_safely('eiah-validation-postgres')
   self.assertEqual(command.call_count,2)
 def test_abrupt_container_exit_is_not_clean(self):
  c={'State':{'Running':True},'Config':{'StopSignal':'SIGINT'}}
  done={'State':{'Running':False,'ExitCode':137,'OOMKilled':False}}
  with patch('common.validate_resources'),patch('common.docker',side_effect=[json.dumps([c]),'',json.dumps([done])]):
   with self.assertRaisesRegex(RuntimeError,'DID_NOT_EXIT_CLEANLY'):stop_container_safely('eiah-validation-postgres')
if __name__=='__main__':unittest.main(verbosity=2)
