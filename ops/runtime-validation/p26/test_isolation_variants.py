"""Two narrowly allowed FORWARD layouts, packet semantics and fail-closed mutations.
Synthetic packets only. No Docker, live kernel queries or network traffic.
"""
import unittest,ipaddress,itertools,json
from pathlib import Path
from isolation import validate_filter,parse_filter
from common import BRIDGE,BASE
from test_lifecycle import GOOD
RESUMED=GOOD.replace('-A FORWARD -j DOCKER-USER\n','')

def evaluate(raw,packet):
 policies,rules=parse_filter(raw)
 def matches(tokens):
  i=2;invert=False
  while i<len(tokens):
   token=tokens[i]
   if token=='!':invert=True;i+=1;continue
   if token=='-j':return True,tokens[i+1]
   value=tokens[i+1]
   if token=='-i':ok=packet['i']==value
   elif token=='-o':ok=packet['o']==value
   elif token=='-s':ok=ipaddress.ip_address(packet['s']) in ipaddress.ip_network(value)
   elif token=='-d':ok=ipaddress.ip_address(packet['d']) in ipaddress.ip_network(value)
   else:raise AssertionError('Unsupported synthetic evaluator predicate')
   if invert:ok=not ok;invert=False
   if not ok:return False,None
   i+=2
  raise AssertionError('No target')
 def visit(name,depth=0):
  if depth>8:raise AssertionError('Unexpected loop')
  for tokens in rules.get(name,[]):
   ok,target=matches(tokens)
   if not ok:continue
   if target in ['ACCEPT','DROP','RETURN']:return target
   verdict=visit(target,depth+1)
   if verdict!='RETURN':return verdict
  return policies[name] if policies[name]!='-' else 'RETURN'
 return visit('FORWARD')

class SafeVariantTests(unittest.TestCase):
 def test_original_layout_still_accepted(self):
  self.assertEqual(validate_filter(GOOD)['layout'],'p2_with_return_hook')
 def test_observed_resume_layout_accepted_with_return_only_user_chain(self):
  proof=validate_filter(RESUMED)
  self.assertEqual(proof['layout'],'p26_without_return_hook')
  self.assertEqual(proof['ordered_forward_rules'],parse_filter(RESUMED)[1]['FORWARD'])
 def test_seven_observed_snapshots_have_exact_resumed_forward_and_isolation(self):
  folder=BASE/'ops/evidence/latest/runtime-validation-p26-2026-12-14/daemon-runs/20261214T072326Z-37316feb4721'
  expected=parse_filter(RESUMED)[1]
  paths=sorted(folder.glob('kernel-diagnostic-*.json'));self.assertEqual(len(paths),7)
  for path in paths:
   snap=json.loads(path.read_text());table=snap['kernel_filter_tables']['iptables-save']
   self.assertEqual(table['read_status'],'OK')
   for name in ['FORWARD','DOCKER-ISOLATION-STAGE-1']:
    self.assertEqual([r['tokens'] for r in table['ordered_reachable_rules'] if r['chain']==name],expected[name],path.name)
   self.assertEqual(table['reachable_chain_policies']['FORWARD'],'DROP')
   self.assertEqual(table['unsupported_reachable_rules'],0);self.assertEqual(table['parse_errors'],0)
 def test_packet_decisions_equivalent_and_all_cross_bridge_traffic_drops(self):
  interfaces=[BRIDGE,'eth0','br-ffffffffffff','lo']
  addresses=['172.17.0.2','172.17.255.254','192.0.2.1']
  checked=0
  for incoming,outgoing,source,destination in itertools.product(interfaces,interfaces,addresses,addresses):
   packet={'i':incoming,'o':outgoing,'s':source,'d':destination}
   old=evaluate(GOOD,packet);new=evaluate(RESUMED,packet)
   self.assertEqual(old,new,packet)
   inside=ipaddress.ip_network('172.17.0.0/16')
   permitted=incoming==BRIDGE and outgoing==BRIDGE and ipaddress.ip_address(source) in inside and ipaddress.ip_address(destination) in inside
   self.assertEqual(new,'ACCEPT' if permitted else 'DROP',packet);checked+=1
  self.assertEqual(checked,144)
 def test_missing_reachable_user_chain_remains_blocked(self):
  with self.assertRaisesRegex(RuntimeError,'DOCKER_USER_CHANGED'):validate_filter(GOOD.replace('-A DOCKER-USER -j RETURN\n',''))
 def test_non_noop_reachable_user_chain_remains_blocked(self):
  with self.assertRaisesRegex(RuntimeError,'DOCKER_USER_CHANGED'):validate_filter(GOOD.replace('-A DOCKER-USER -j RETURN','-A DOCKER-USER -j ACCEPT'))
 def test_extra_forward_rule_blocked_even_after_isolation(self):
  with self.assertRaisesRegex(RuntimeError,'FORWARD_ORDER_OR_RULES_CHANGED'):validate_filter(RESUMED.replace('COMMIT','-A FORWARD -j ACCEPT\nCOMMIT'))
 def test_accept_before_isolation_blocked(self):
  with self.assertRaises(RuntimeError):validate_filter(RESUMED.replace('-A FORWARD -j DOCKER-ISOLATION-STAGE-1','-A FORWARD -j ACCEPT\n-A FORWARD -j DOCKER-ISOLATION-STAGE-1'))
 def test_swapped_forward_order_blocked(self):
  lines=RESUMED.splitlines();a=lines.index('-A FORWARD -j DOCKER-ISOLATION-STAGE-1');lines[a],lines[a+1]=lines[a+1],lines[a]
  with self.assertRaises(RuntimeError):validate_filter('\n'.join(lines))
 def test_other_order_of_noop_hook_still_blocked(self):
  raw=GOOD.replace('-A FORWARD -j DOCKER-USER\n-A FORWARD -j DOCKER-ISOLATION-STAGE-1','-A FORWARD -j DOCKER-ISOLATION-STAGE-1\n-A FORWARD -j DOCKER-USER')
  with self.assertRaises(RuntimeError):validate_filter(raw)
 def test_missing_egress_drop_blocked(self):
  line='-A DOCKER-ISOLATION-STAGE-1 ! -d 172.17.0.0/16 -i '+BRIDGE+' -j DROP\n'
  with self.assertRaisesRegex(RuntimeError,'ISOLATION_RULES_CHANGED'):validate_filter(RESUMED.replace(line,''))
 def test_missing_ingress_drop_blocked(self):
  line='-A DOCKER-ISOLATION-STAGE-1 ! -s 172.17.0.0/16 -o '+BRIDGE+' -j DROP\n'
  with self.assertRaisesRegex(RuntimeError,'ISOLATION_RULES_CHANGED'):validate_filter(RESUMED.replace(line,''))
 def test_widened_subnet_blocked(self):
  with self.assertRaises(RuntimeError):validate_filter(RESUMED.replace('172.17.0.0/16','0.0.0.0/0'))
 def test_wrong_bridge_blocked(self):
  with self.assertRaises(RuntimeError):validate_filter(RESUMED.replace(BRIDGE,'br-ffffffffffff'))
 def test_forward_accept_policy_blocked(self):
  with self.assertRaisesRegex(RuntimeError,'FORWARD_POLICY_CHANGED'):validate_filter(RESUMED.replace(':FORWARD DROP',':FORWARD ACCEPT'))
 def test_accept_with_unrestricted_output_blocked(self):
  with self.assertRaises(RuntimeError):validate_filter(RESUMED.replace('-i '+BRIDGE+' -o '+BRIDGE,'-i '+BRIDGE))
 def test_added_isolation_accept_blocked(self):
  with self.assertRaises(RuntimeError):validate_filter(RESUMED.replace('-A DOCKER-ISOLATION-STAGE-1 -j RETURN','-A DOCKER-ISOLATION-STAGE-1 -j ACCEPT\n-A DOCKER-ISOLATION-STAGE-1 -j RETURN'))
if __name__=='__main__':unittest.main(verbosity=2)
