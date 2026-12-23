"""Offline capture replay and aggregate isolation checks. No Docker or real packets."""
import copy,json,unittest
from pathlib import Path
from unittest.mock import patch
from common import BASE,ITEMS,NET,BRIDGE
from isolation import assess_isolation,validate_filter,collect_isolation,IsolationCheckError,replay_sanitized_capture
from test_isolation_variants import RESUMED,GOOD,evaluate
import itertools

def complete_fixture():
 resources={'network_id':NET,'internal':True,'docker_ipv6_enabled':False,'containers':{}}
 observations={'version':{'read_status':'OK','value':'iptables v1.8.4 (legacy)'},'active':{'read_status':'OK','value':RESUMED},'legacy':{'read_status':'OK','value':RESUMED},'nft':{'read_status':'OK','value':''},'ip6':{'read_status':'OK','value':':FORWARD ACCEPT [0:0]\n'},'bridge':{'read_status':'OK','value':[{'ifname':BRIDGE,'linkinfo':{'info_kind':'bridge'},'addr_info':[{'local':'172.17.0.1','prefixlen':16}]}]}}
 for index,(name,x) in enumerate(ITEMS.items(),2):
  resources['containers'][name]={'id':x['id'],'volume':x['volume'],'running':True,'restart_policy':'no','actual_published_ports':{},'ip':'172.17.0.'+str(index)}
  observations['route:'+name]={'read_status':'OK','value':[{'dev':BRIDGE,'prefsrc':'172.17.0.1'}]}
  observations['addresses:'+name]={'read_status':'OK','value':'00000000000000000000000000000001 01 80 10 80 lo\n'}
  observations['ipv6routes:'+name]={'read_status':'OK','value':'0'*32+' 00 '+'0'*32+' 00 '+'0'*32+' ffffffff 00000001 00000000 00200200 lo\n'}
 return observations,resources

class AggregateTests(unittest.TestCase):
 def test_complete_synthetic_evidence_passes(self):
  o,r=complete_fixture();self.assertEqual(assess_isolation(o,r)['status'],'PASS')
 def test_user_chain_absent_and_unreachable_is_not_applicable(self):
  raw=RESUMED.replace(':DOCKER-USER - [0:0]\n','').replace('-A DOCKER-USER -j RETURN\n','')
  result=validate_filter(raw);self.assertEqual(result['checks']['docker-user']['status'],'NOT_APPLICABLE')
 def test_unreachable_chain_contents_not_assumed_safe(self):
  raw=RESUMED.replace('-A DOCKER-USER -j RETURN','-A DOCKER-USER -j ACCEPT')
  result=validate_filter(raw);self.assertIsNone(result['docker_user_return_only'])
  self.assertIn('No path',result['checks']['isolation-stage-2']['reason'])
 def test_reachable_user_chain_accept_blocks(self):
  with self.assertRaises(IsolationCheckError):validate_filter(GOOD.replace('-A DOCKER-USER -j RETURN','-A DOCKER-USER -j ACCEPT'))
 def test_stage2_unreachable_contents_do_not_change_forward(self):
  raw=RESUMED.replace('COMMIT',':DOCKER-ISOLATION-STAGE-2 - [0:0]\n-A DOCKER-ISOLATION-STAGE-2 -j ACCEPT\nCOMMIT')
  self.assertEqual(validate_filter(raw)['checks']['isolation-stage-2']['status'],'NOT_APPLICABLE')
 def test_reachable_stage2_blocks(self):
  raw=RESUMED.replace('-A DOCKER-ISOLATION-STAGE-1 -j RETURN','-A DOCKER-ISOLATION-STAGE-1 -j DOCKER-ISOLATION-STAGE-2')
  with self.assertRaises(IsolationCheckError) as cm:validate_filter(raw)
  self.assertIn('UNREVIEWED_STAGE_2_PATH',cm.exception.report['failures'])
  self.assertIn('ISOLATION_RULES_CHANGED',cm.exception.report['failures'])
 def test_multiple_failures_reported_together(self):
  o,r=complete_fixture();o['active']['value']=RESUMED.replace(':FORWARD DROP',':FORWARD ACCEPT').replace('! -d 172.17.0.0/16','-d 172.17.0.0/16')
  o['addresses:eiah-validation-postgres']['value']='20014860486000000000000000008888 01 40 00 80 eth0\n'
  o['route:eiah-validation-redis']['value']=[{'dev':'eth0','prefsrc':'192.0.2.1'}]
  failures=assess_isolation(o,r)['failures']
  for code in ['FORWARD_POLICY_CHANGED','ISOLATION_RULES_CHANGED','CONTAINER_IPV6_GLOBAL_ADDRESS','HOST_ROUTE_CHANGED']:self.assertIn(code,failures)
 def test_global_ipv6_blocks(self):
  o,r=complete_fixture();o['addresses:eiah-validation-redis']['value']='20014860486000000000000000008888 01 40 00 80 eth0\n'
  self.assertIn('CONTAINER_IPV6_GLOBAL_ADDRESS',assess_isolation(o,r)['failures'])
 def test_ipv6_default_ethernet_route_blocks(self):
  o,r=complete_fixture();o['ipv6routes:eiah-validation-redis']['value']='0'*32+' 00 '+'0'*32+' 00 '+'0'*32+' 00000001 00000000 00000000 00000001 eth0\n'
  self.assertIn('CONTAINER_IPV6_DEFAULT_ROUTE',assess_isolation(o,r)['failures'])
 def test_ipv6_malformed_route_blocks(self):
  o,r=complete_fixture();o['ipv6routes:eiah-validation-redis']['value']='invalid\n'
  self.assertIn('CONTAINER_IPV6_ROUTE_FORMAT',assess_isolation(o,r)['failures'])
 def test_nft_forward_rule_blocks(self):
  o,r=complete_fixture();o['nft']['value']=':FORWARD ACCEPT [0:0]\n-A FORWARD -j ACCEPT\n'
  self.assertIn('ADDITIONAL_NFT_FILTER_REQUIRES_REVIEW',assess_isolation(o,r)['failures'])
 def test_nft_detached_chains_do_not_fabricate_forward_path(self):
  o,r=complete_fixture();o['nft']['value']=':INPUT ACCEPT [0:0]\n-A INPUT -j ACCEPT\n'
  self.assertEqual(assess_isolation(o,r)['status'],'PASS')
 def test_ipv6_forward_rules_are_not_accepted_generically(self):
  o,r=complete_fixture();o['ip6']['value']+='-A FORWARD -j ACCEPT\n'
  self.assertIn('IPV6_FILTER_REQUIRES_REVIEW',assess_isolation(o,r)['failures'])
 def test_network_ipv6_enabled_blocks(self):
  o,r=complete_fixture();r['docker_ipv6_enabled']=True
  self.assertIn('DOCKER_IPV6_ENABLED',assess_isolation(o,r)['failures'])
 def test_wrong_container_volume_and_identity_block_together(self):
  o,r=complete_fixture();r['containers']['eiah-validation-postgres'].update(id='unexpected',volume='historical')
  failures=assess_isolation(o,r)['failures']
  self.assertIn('CONTAINER_IDENTITY_CHANGED',failures);self.assertIn('VOLUME_IDENTITY_CHANGED',failures)
 def test_non_internal_network_and_published_ports_block(self):
  o,r=complete_fixture();r['internal']=False;r['containers']['eiah-validation-redis']['actual_published_ports']={'6379/tcp':[{'HostIp':'0.0.0.0','HostPort':'6379'}]}
  failures=assess_isolation(o,r)['failures']
  self.assertIn('NETWORK_NOT_INTERNAL',failures);self.assertIn('UNEXPECTED_ACTUAL_DOCKER_PORT_PUBLICATION',failures)
 def test_all_fourteen_snapshots_replay_without_inventing_missing_data(self):
  e=BASE/'ops/evidence/latest/runtime-validation-p26-2026-12-14/daemon-runs';checked=0;active=0
  for ident in ['20261214T072326Z-37316feb4721','20261214T073042Z-9185b6dc5b4d']:
   for file in sorted((e/ident).glob('kernel-diagnostic-*.json')):
    snapshot=json.loads(file.read_text());result=replay_sanitized_capture(snapshot)
    self.assertEqual(result['ipv4']['status'],'PASS',file.name)
    self.assertEqual(result['checks']['ipv4-docker-user']['status'],'NOT_APPLICABLE')
    self.assertIn('eiah-validation-postgres-route',result['pending'])
    self.assertNotEqual(result['status'],'PASS')
    if snapshot['phase'] in ['containers-before-validation','validation-failure-before-stop','validation-failure-delayed-before-stop']:
     self.assertEqual(result['failures'],[],file.name);self.assertEqual(result['status'],'INCOMPLETE');active+=1
    checked+=1
  self.assertEqual((checked,active),(14,6))
 def test_p2_reference_replay_does_not_claim_missing_routes_or_current_readiness(self):
  file=BASE/'ops/evidence/latest/runtime-validation-p2-2026-12-12/isolation-kernel-20261212T181919Z-5f32f705.json'
  result=replay_sanitized_capture(json.loads(file.read_text()))
  self.assertEqual(result['ipv4']['status'],'PASS');self.assertEqual(result['ipv4']['layout'],'p2_with_return_hook')
  self.assertEqual(result['checks']['ipv4-docker-user']['status'],'PASS')
  self.assertEqual(result['status'],'INCOMPLETE')
 def test_required_unavailable_query_blocks_live_and_is_not_pass(self):
  o,r=complete_fixture();o['ipv6routes:eiah-validation-redis']={'read_status':'UNAVAILABLE'}
  result=assess_isolation(o,r);self.assertEqual(result['status'],'FAIL')
  self.assertTrue(any(c.startswith('QUERY_UNAVAILABLE') for c in result['failures']))
 def test_sanitized_unknown_predicate_blocks_replay(self):
  folder=BASE/'ops/evidence/latest/runtime-validation-p26-2026-12-14/daemon-runs/20261214T073042Z-9185b6dc5b4d'
  snap=json.loads((folder/'kernel-diagnostic-03-containers-before-validation.json').read_text())
  snap['kernel_filter_tables']['iptables-save']['unsupported_reachable_rules']=1
  self.assertEqual(replay_sanitized_capture(snap)['checks']['active-filter']['status'],'FAIL')
 def test_unreachable_unknown_chain_does_not_open_cross_bridge_path(self):
  interfaces=[BRIDGE,'eth0','br-ffffffffffff','lo'];addresses=['172.17.0.2','172.17.255.254','192.0.2.1'];checked=0
  for raw in [RESUMED.replace('-A DOCKER-USER -j RETURN','-A DOCKER-USER -j ACCEPT'),RESUMED.replace('-A DOCKER-USER -j RETURN\n','')]:
   validate_filter(raw)
   for incoming,outgoing,source,destination in itertools.product(interfaces,interfaces,addresses,addresses):
    packet={'i':incoming,'o':outgoing,'s':source,'d':destination}
    self.assertEqual(evaluate(raw,packet),evaluate(GOOD,packet));checked+=1
  self.assertEqual(checked,288)
 def test_live_collector_finishes_all_readonly_checks_after_filter_failure(self):
  o,r=complete_fixture();bad=RESUMED.replace(':FORWARD DROP',':FORWARD ACCEPT')
  calls=[];records=[]
  def run(args,**kwargs):
   calls.append(args)
   if '--version' in args:return 'iptables v1.8.4 (legacy)'
   binary=Path(args[0]).name
   if binary in ['iptables-save','iptables-legacy-save']:return bad
   if binary=='iptables-nft-save':return ''
   if binary=='ip6tables-save':return ':FORWARD ACCEPT [0:0]\n'
   if 'addr' in args:return json.dumps(o['bridge']['value'])
   if 'route' in args:return json.dumps([{'dev':BRIDGE,'prefsrc':'172.17.0.1'}])
   raise AssertionError(args)
  def docker(*args):
   calls.append(list(args))
   if args[0]=='network':return json.dumps([{'Id':NET,'Internal':True,'EnableIPv6':False}])
   if args[-1]=='/proc/net/if_inet6':return o['addresses:eiah-validation-postgres']['value']
   if args[-1]=='/proc/net/ipv6_route':return o['ipv6routes:eiah-validation-postgres']['value']
   raise AssertionError(args)
  with patch('isolation.run',side_effect=run),patch('isolation.docker',side_effect=docker),patch('isolation.shutil.which',side_effect=lambda name,**kwargs:'/usr/sbin/'+name):
   with self.assertRaises(IsolationCheckError):collect_isolation(r,records.append)
  self.assertEqual(len(records),1);self.assertIn('FORWARD_POLICY_CHANGED',records[0]['failures'])
  self.assertEqual(len([c for c in calls if '/proc/net/ipv6_route' in c]),2)
  self.assertEqual(len([c for c in calls if '/proc/net/if_inet6' in c]),2)
if __name__=='__main__':unittest.main(verbosity=2)
