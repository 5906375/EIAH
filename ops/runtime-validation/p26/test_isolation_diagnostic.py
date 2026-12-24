"""Focal diagnostic tests; synthetic rules only, no Docker/kernel commands."""
import json,unittest
from unittest.mock import patch
from isolation import validate_filter
from isolation_diagnostic import filter_snapshot,sanitize_tokens,nft_snapshot,collect_kernel_diagnostic
from test_lifecycle import GOOD
from common import BRIDGE,NET

class DiagnosticTests(unittest.TestCase):
 def test_original_rules_order_and_policy_preserved_in_capture(self):
  report=filter_snapshot(GOOD)
  self.assertEqual(report['reachable_chain_policies']['FORWARD'],'DROP')
  self.assertEqual([x['tokens'] for x in report['ordered_reachable_rules'][:3]],[['-A','FORWARD','-j','DOCKER-USER'],['-A','FORWARD','-j','DOCKER-ISOLATION-STAGE-1'],['-A','FORWARD','-i',BRIDGE,'-o',BRIDGE,'-j','ACCEPT']])
  self.assertEqual(report['approval'],'NOT_EVALUATED')
 def test_added_early_accept_is_captured_and_strict_validator_still_blocks(self):
  raw=GOOD.replace('-A FORWARD -j DOCKER-USER','-A FORWARD -j ACCEPT\n-A FORWARD -j DOCKER-USER')
  report=filter_snapshot(raw)
  self.assertEqual(report['ordered_reachable_rules'][0]['tokens'],['-A','FORWARD','-j','ACCEPT'])
  with self.assertRaisesRegex(RuntimeError,'FORWARD_ORDER_OR_RULES_CHANGED'):validate_filter(raw)
 def test_reordered_rules_are_not_silently_normalized(self):
  raw=GOOD.replace('-A FORWARD -j DOCKER-USER\n-A FORWARD -j DOCKER-ISOLATION-STAGE-1','-A FORWARD -j DOCKER-ISOLATION-STAGE-1\n-A FORWARD -j DOCKER-USER')
  self.assertNotEqual(filter_snapshot(raw)['ordered_reachable_rules'],filter_snapshot(GOOD)['ordered_reachable_rules'])
  with self.assertRaises(RuntimeError):validate_filter(raw)
 def test_comments_and_unknown_match_values_are_withheld(self):
  marker='SYNTHETIC_PRIVATE_SENTINEL_DO_NOT_STORE'
  tokens=['-A','FORWARD','-m','comment','--comment',marker,'-m','string','--string',marker,'-j','DROP']
  clean,unknown,comment=sanitize_tokens(tokens)
  self.assertNotIn(marker,json.dumps(clean));self.assertTrue(unknown);self.assertTrue(comment)
 def test_unknown_reachable_chain_is_followed_without_exposing_name(self):
  name='SYNTHETIC_INTERNAL_CHAIN'
  raw=GOOD.replace(':DOCKER-USER - [0:0]',':DOCKER-USER - [0:0]\n:'+name+' - [0:0]').replace('-A DOCKER-USER -j RETURN','-A DOCKER-USER -j '+name+'\n-A '+name+' -j ACCEPT\n-A DOCKER-USER -j RETURN')
  report=filter_snapshot(raw)
  self.assertNotIn(name,json.dumps(report))
  self.assertTrue(any(row['chain'].startswith('opaque-') and row['tokens'][-1]=='ACCEPT' for row in report['ordered_reachable_rules']))
 def test_conntrack_interface_source_and_destination_are_preserved(self):
  tokens=['-A','FORWARD','!','-s','172.17.0.0/16','-o',BRIDGE,'-m','conntrack','--ctstate','RELATED,ESTABLISHED','-j','ACCEPT']
  clean,unknown,_=sanitize_tokens(tokens)
  self.assertEqual(clean,tokens);self.assertFalse(unknown)
 def test_nft_only_forward_reachable_chains_are_collected(self):
  marker='SYNTHETIC_NATIVE_MATCH_VALUE'
  raw=json.dumps({'nftables':[{'chain':{'family':'inet','table':'filter','name':'FORWARD','hook':'forward','prio':0,'policy':'drop'}},{'chain':{'family':'inet','table':'filter','name':'DOCKER-USER'}},{'chain':{'family':'inet','table':'filter','name':'INPUT','hook':'input','prio':0,'policy':'accept'}},{'rule':{'family':'inet','table':'filter','chain':'FORWARD','expr':[{'jump':{'target':'DOCKER-USER'}}]}},{'rule':{'family':'inet','table':'filter','chain':'DOCKER-USER','expr':[{'match':{'right':marker}},{'accept':None}]}},{'rule':{'family':'inet','table':'filter','chain':'INPUT','expr':[{'accept':None}]}}]})
  report=nft_snapshot(raw)
  self.assertEqual(report['forward_reachable_chain_count'],2);self.assertNotIn(marker,json.dumps(report))
  self.assertEqual([x['chain'] for x in report['ordered_forward_reachable_rule_summaries']],['FORWARD','DOCKER-USER'])
  self.assertIn('NOT_INTERPRETED',report['native_semantics'])
 def test_unavailable_queries_never_become_pass(self):
  with patch('isolation_diagnostic.shutil.which',return_value=None),patch('isolation_diagnostic.query',return_value=({'read_status':'UNAVAILABLE','reason':'COMMAND_EXIT','exit_code':1},None)):
   report=collect_kernel_diagnostic('fixture',BRIDGE,NET)
  self.assertEqual(report['approval'],'NOT_EVALUATED')
  self.assertTrue(all(v['read_status']=='UNAVAILABLE' for v in report['kernel_filter_tables'].values()))
  self.assertNotIn('PASS',json.dumps(report))
 def test_unsupported_match_is_explicit_not_accepted(self):
  raw=GOOD.replace('-A FORWARD -j DOCKER-USER','-A FORWARD -m set --match-set SYNTHETIC_SET src -j ACCEPT\n-A FORWARD -j DOCKER-USER')
  report=filter_snapshot(raw)
  self.assertGreater(report['unsupported_reachable_rules'],0)
  self.assertEqual(report['approval'],'NOT_EVALUATED')
  with self.assertRaises(RuntimeError):validate_filter(raw)
if __name__=='__main__':unittest.main(verbosity=2)
