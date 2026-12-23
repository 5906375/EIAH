"""Exact reachable FORWARD policies; aggregate all required checks before readiness."""
import shutil,shlex,json,ipaddress
from common import *

class IsolationCheckError(RuntimeError):
 def __init__(self,report):
  self.report=report
  super().__init__(report['failures'][0] if report['failures'] else 'ISOLATION_INCOMPLETE')

def parse_filter(raw):
 policies={};rules={}
 for line in raw.splitlines():
  if line.startswith(':'):
   t=line.split();policies[t[0][1:]]=t[1]
  elif line.startswith('-A '):
   t=shlex.split(line);rules.setdefault(t[1],[]).append(t)
 return policies,rules

class Assessment:
 def __init__(self,offline=False):self.checks={};self.offline=offline
 def check(self,name,ok,code):
  self.checks[name]={'status':'PASS' if ok else 'FAIL','code':None if ok else code}
 def pending(self,name):self.checks[name]={'status':'PENDING_NOT_CAPTURED','code':None}
 def na(self,name,reason):self.checks[name]={'status':'NOT_APPLICABLE','reason':reason,'code':None}
 def value(self,observations,key,name):
  obs=observations.get(key)
  if obs is None and self.offline:self.pending(name);return None
  if obs is None or obs.get('read_status')!='OK':
   self.check(name,False,'QUERY_UNAVAILABLE_'+name.upper().replace('-','_'));return None
  return obs.get('value')
 def finish(self):
  failures=[v['code'] for v in self.checks.values() if v['status']=='FAIL']
  pending=[k for k,v in self.checks.items() if v['status']=='PENDING_NOT_CAPTURED']
  return {'checks':self.checks,'failures':failures,'pending':pending,'status':'FAIL' if failures else 'INCOMPLETE' if pending else 'PASS'}

def reachable_chains(rules):
 reached={'FORWARD'};changed=True
 terminals={'ACCEPT','DROP','RETURN','REJECT','LOG','NFLOG','QUEUE','NFQUEUE','TRACE','NOTRACK','MARK','CONNMARK','CT','TCPMSS','DNAT','SNAT','MASQUERADE'}
 while changed:
  changed=False
  for name in list(reached):
   for row in rules.get(name,[]):
    for flag in ['-j','--jump','-g','--goto']:
     if flag in row and row.index(flag)+1<len(row):
      target=row[row.index(flag)+1]
      if target not in terminals and target not in reached:reached.add(target);changed=True
 return reached

def assess_filter(policies,rules):
 a=Assessment()
 original=[['-A','FORWARD','-j','DOCKER-USER'],['-A','FORWARD','-j','DOCKER-ISOLATION-STAGE-1'],['-A','FORWARD','-i',BRIDGE,'-o',BRIDGE,'-j','ACCEPT']]
 forward=rules.get('FORWARD')
 layout='p2_with_return_hook' if forward==original else 'p26_without_return_hook' if forward==original[1:] else None
 stage1=[['-A','DOCKER-ISOLATION-STAGE-1','!','-s','172.17.0.0/16','-o',BRIDGE,'-j','DROP'],['-A','DOCKER-ISOLATION-STAGE-1','!','-d','172.17.0.0/16','-i',BRIDGE,'-j','DROP'],['-A','DOCKER-ISOLATION-STAGE-1','-j','RETURN']]
 reached=reachable_chains(rules)
 a.check('forward-policy',policies.get('FORWARD')=='DROP','FORWARD_POLICY_CHANGED')
 a.check('forward-layout',layout is not None,'FORWARD_ORDER_OR_RULES_CHANGED')
 a.check('isolation-stage-1',rules.get('DOCKER-ISOLATION-STAGE-1')==stage1,'ISOLATION_RULES_CHANGED')
 if 'DOCKER-USER' in reached:
  a.check('docker-user',rules.get('DOCKER-USER')==[['-A','DOCKER-USER','-j','RETURN']],'DOCKER_USER_CHANGED')
 else:a.na('docker-user','Proven unreachable from FORWARD; no assertion about its contents or safety in other hooks')
 a.check('reachable-graph',not reached-{'FORWARD','DOCKER-ISOLATION-STAGE-1','DOCKER-USER'},'UNSUPPORTED_REACHABLE_CHAIN')
 if 'DOCKER-ISOLATION-STAGE-2' in reached:a.check('isolation-stage-2',False,'UNREVIEWED_STAGE_2_PATH')
 else:a.na('isolation-stage-2','No path from the exact FORWARD/stage-1 graph')
 result=a.finish()
 result.update(layout=layout,forward_policy=policies.get('FORWARD'),ordered_forward_rules=forward if layout else None,ordered_isolation_rules=stage1 if rules.get('DOCKER-ISOLATION-STAGE-1')==stage1 else None,docker_user_return_only=True if 'DOCKER-USER' in reached and a.checks['docker-user']['status']=='PASS' else None,reachable_known_chains=sorted(reached & {'FORWARD','DOCKER-USER','DOCKER-ISOLATION-STAGE-1','DOCKER-ISOLATION-STAGE-2'}),unknown_reachable_chain_count=len(reached-{'FORWARD','DOCKER-USER','DOCKER-ISOLATION-STAGE-1','DOCKER-ISOLATION-STAGE-2'}))
 return result

def validate_filter(raw):
 result=assess_filter(*parse_filter(raw))
 if result['status']!='PASS':raise IsolationCheckError(result)
 return result

def validate_ipv6_addresses(raw):
 for line in raw.splitlines():
  t=line.split()
  require(len(t)==6 and re.fullmatch('[0-9a-fA-F]{32}',t[0]),'CONTAINER_IPV6_ADDRESS_FORMAT')
  address=ipaddress.IPv6Address(int(t[0],16))
  require(address.is_loopback or address.is_link_local,'CONTAINER_IPV6_GLOBAL_ADDRESS')

def validate_ipv6_routes(raw):
 for line in raw.splitlines():
  t=line.split()
  require(len(t)==10 and re.fullmatch('[0-9a-fA-F]{32}',t[0]) and re.fullmatch('[0-9a-fA-F]{2}',t[1]) and re.fullmatch('[0-9a-fA-F]{8}',t[8]),'CONTAINER_IPV6_ROUTE_FORMAT')
  if t[0]=='0'*32 and t[1]=='00':require(t[-1]=='lo' or int(t[8],16)&0x200,'CONTAINER_IPV6_DEFAULT_ROUTE')

def assess_isolation(observations,resources,offline=False):
 a=Assessment(offline);ipv4=None;routes={};ipv6={}
 if 'network-inspection' in observations:a.value(observations,'network-inspection','network-query')
 version=a.value(observations,'version','backend')
 if version is not None:a.check('backend','legacy' in version,'IPTABLES_BACKEND_CHANGED')
 active=a.value(observations,'active','active-filter')
 if active is not None:
  ipv4=assess_filter(*parse_filter(active))
  for k,v in ipv4['checks'].items():a.checks['ipv4-'+k]=v
 legacy=a.value(observations,'legacy','legacy-filter')
 if legacy is not None and active is not None:
  # Only reachable decisions matter; ignore detached chains in the backend comparison.
  def projected(raw):
   policies,rules=parse_filter(raw);reached=reachable_chains(rules)
   return ({k:v for k,v in policies.items() if k in reached},{k:v for k,v in rules.items() if k in reached})
  a.check('legacy-correspondence',projected(legacy)==projected(active),'LEGACY_RULESET_MISMATCH')
 nft=a.value(observations,'nft','nft-compat-filter')
 if nft is not None:
  policies,rules=parse_filter(nft);a.check('nft-compat-empty','FORWARD' not in policies and not rules.get('FORWARD'),'ADDITIONAL_NFT_FILTER_REQUIRES_REVIEW')
 v6filter=a.value(observations,'ip6','ipv6-filter')
 if v6filter is not None:
  policies,rules=parse_filter(v6filter)
  # This is an observation, never claimed as an IPv6 blocking barrier.
  a.check('ipv6-filter-shape',policies.get('FORWARD')=='ACCEPT' and not any(rules.get(k) for k in reachable_chains(rules)),'IPV6_FILTER_REQUIRES_REVIEW')
 bridge=a.value(observations,'bridge','bridge')
 if bridge is not None:
  a.check('bridge-kind',len(bridge)==1 and bridge[0].get('ifname')==BRIDGE and bridge[0].get('linkinfo',{}).get('info_kind')=='bridge','BRIDGE_IDENTITY_CHANGED')
  a.check('bridge-subnet',len(bridge)==1 and any(v.get('local')=='172.17.0.1' and v.get('prefixlen')==16 for v in bridge[0].get('addr_info',[])),'BRIDGE_SUBNET_CHANGED')
 for field,wanted,code in [('network_id',NET,'NETWORK_IDENTITY_CHANGED'),('internal',True,'NETWORK_NOT_INTERNAL'),('docker_ipv6_enabled',False,'DOCKER_IPV6_ENABLED')]:
  if field not in resources and offline:a.pending(field)
  else:a.check(field,resources.get(field)==wanted,code)
 containers=resources.get('containers',{})
 if not containers and offline:a.pending('container-set')
 else:a.check('container-set',set(containers)==set(ITEMS),'CONTAINER_SET_MISMATCH')
 for name,x in ITEMS.items():
  item=containers.get(name,{})
  conditions=[('id',item.get('id')==x['id'],'CONTAINER_IDENTITY_CHANGED'),('volume',item.get('volume')==x['volume'],'VOLUME_IDENTITY_CHANGED'),('running',item.get('running') is True,'CONTAINER_NOT_RUNNING'),('restart_policy',item.get('restart_policy') in ['no',''],'RESTART_POLICY_CHANGED'),('actual_published_ports',not item.get('actual_published_ports'),'UNEXPECTED_ACTUAL_DOCKER_PORT_PUBLICATION')]
  for field,ok,code in conditions:
   if field not in item and offline:a.pending(name+'-'+field)
   else:a.check(name+'-'+field,ok,code)
  try:valid_ip=ipaddress.ip_address(item.get('ip','')) in ipaddress.ip_network('172.17.0.0/16')
  except ValueError:valid_ip=False
  if 'ip' not in item and offline:a.pending(name+'-ip')
  else:a.check(name+'-ip',valid_ip,'CONTAINER_IP_CHANGED')
  route=a.value(observations,'route:'+name,name+'-route')
  if route is not None:
   valid=len(route)==1 and route[0].get('dev')==BRIDGE and route[0].get('prefsrc')=='172.17.0.1'
   a.check(name+'-route-match',valid,'HOST_ROUTE_CHANGED')
   if valid:routes[name]={'destination':item['ip'],'device':BRIDGE,'source':'172.17.0.1'}
  addresses=a.value(observations,'addresses:'+name,name+'-ipv6-addresses')
  if addresses is not None:
   try:validate_ipv6_addresses(addresses);valid=True
   except RuntimeError as err:valid=False;code=str(err)
   a.check(name+'-ipv6-address-scope',valid,'CONTAINER_IPV6_GLOBAL_ADDRESS' if valid else code)
  raw_routes=a.value(observations,'ipv6routes:'+name,name+'-ipv6-routes')
  if raw_routes is not None:
   try:validate_ipv6_routes(raw_routes);valid=True
   except RuntimeError as err:valid=False;code=str(err)
   a.check(name+'-ipv6-route-scope',valid,'CONTAINER_IPV6_DEFAULT_ROUTE' if valid else code)
  if addresses is not None and raw_routes is not None and a.checks.get(name+'-ipv6-address-scope',{}).get('status')=='PASS' and a.checks.get(name+'-ipv6-route-scope',{}).get('status')=='PASS':
   ipv6[name]={'global_address':False,'usable_default_route':False}
 result=a.finish()
 result.update(information_class='INTERNAL',observed_at=now(),bridge=BRIDGE,network_id=resources.get('network_id'),subnet='172.17.0.0/16',internal=resources.get('internal'),ipv4=ipv4,host_routes=routes,container_ipv6=ipv6,queries={k:v.get('read_status') for k,v in observations.items()},host_local_exception=True,offline=offline,scope='Legacy forwarded IPv4 decisions; IPv6 relies on current container address/route checks. Host-local is an explicit exception. Native nft inventory is not certified by compatibility output.',firewall_changed=False)
 return result

def collect_isolation(resources,record=None):
 observations={};causes=[]
 def capture(key,callback):
  try:observations[key]={'read_status':'OK','value':callback()}
  except Exception as err:
   causes.append(err);observations[key]={'read_status':'UNAVAILABLE','type':type(err).__name__,'cause':error_code(err),'diagnostic':getattr(err,'diagnostic',None)}
 capture('version',lambda:run(['/usr/sbin/iptables','--version']))
 for key,binary in [('active','iptables-save'),('legacy','iptables-legacy-save'),('nft','iptables-nft-save'),('ip6','ip6tables-save')]:
  def read_table(binary=binary):
   path=shutil.which(binary,path='/usr/sbin:/usr/bin:/sbin:/bin')
   require(path is not None,'KERNEL_QUERY_UNAVAILABLE')
   return run([path,'-t','filter'])
  capture(key,read_table)
 capture('bridge',lambda:json.loads(run(['/usr/sbin/ip','-j','-d','addr','show','dev',BRIDGE])))
 # Query only already approved container IDs; reads continue after another check failed.
 for name,x in ITEMS.items():
  item=resources.get('containers',{}).get(name,{})
  def host_route(item=item):
   ip=ipaddress.ip_address(item.get('ip',''))
   require(ip in ipaddress.ip_network('172.17.0.0/16'),'CONTAINER_IP_CHANGED')
   return json.loads(run(['/usr/sbin/ip','-j','route','get',str(ip)]))
  capture('route:'+name,host_route)
  capture('addresses:'+name,lambda x=x:docker('exec',x['id'],'cat','/proc/net/if_inet6'))
  capture('ipv6routes:'+name,lambda x=x:docker('exec',x['id'],'cat','/proc/net/ipv6_route'))
 # validate_resources checked the real Docker network immediately before this call.
 enriched=dict(resources)
 try:
  net=json.loads(docker('network','inspect','eiah-runtime-validation-p1'))[0]
  enriched.update(network_id=net['Id'],internal=net['Internal'],docker_ipv6_enabled=net['EnableIPv6'])
 except Exception as err:
  causes.append(err);observations['network-inspection']={'read_status':'UNAVAILABLE','type':type(err).__name__,'cause':error_code(err),'diagnostic':getattr(err,'diagnostic',None)}
 result=assess_isolation(observations,enriched)
 result['query_failures']={k:{x:v[x] for x in ['type','cause','diagnostic'] if x in v} for k,v in observations.items() if v.get('read_status')!='OK'}
 if record:record(result)
 if result['status']!='PASS':raise IsolationCheckError(result) from (causes[0] if causes else None)
 return result

def replay_sanitized_capture(snapshot):
 """Incomplete captures are replayed without inventing absent chains or route data."""
 observations={}
 for target,source in [('active','iptables-save'),('legacy','iptables-legacy-save'),('nft','iptables-nft-save'),('ip6','ip6tables-save')]:
  table=snapshot['kernel_filter_tables'][source]
  if table.get('read_status')!='OK' or table.get('unsupported_reachable_rules',0) or table.get('parse_errors',0):
   observations[target]={'read_status':'UNAVAILABLE'};continue
  policies=table.get('reachable_chain_policies',{})
  rows=table.get('ordered_reachable_rules',table.get('ordered_rules',[]))
  raw='\n'.join(':'+k+' '+v+' [0:0]' for k,v in policies.items())+'\n'+'\n'.join(shlex.join(r['tokens']) for r in rows)
  observations[target]={'read_status':'OK','value':raw}
 if 'backend_versions' in snapshot:
  v=snapshot['backend_versions'].get('iptables',{})
  observations['version']={'read_status':v.get('read_status'),'value':v.get('version')}
 if snapshot.get('bridge_observation',{}).get('read_status')=='OK':
  bridge=snapshot['bridge_observation']['interfaces']
  observations['bridge']={'read_status':'OK','value':[{'ifname':v['ifname'],'linkinfo':{'info_kind':v['kind']},'addr_info':v['addresses']} for v in bridge]}
 if 'iptables_version' in snapshot:observations['version']={'read_status':'OK','value':snapshot['iptables_version']}
 resources={'network_id':snapshot['network_id'],'containers':snapshot.get('container_endpoints',{})}
 for field,source in [('internal','internal'),('docker_ipv6_enabled','docker_ipv6_enabled')]:
  if source in snapshot:resources[field]=snapshot[source]
 return assess_isolation(observations,resources,offline=True)
