"""INTERNAL diagnostic capture only. Never approves isolation or changes kernel rules."""
import os,json,shlex,hashlib,subprocess,shutil,ipaddress,re,datetime

KNOWN_CHAINS={'INPUT','OUTPUT','FORWARD','PREROUTING','POSTROUTING','DOCKER','DOCKER-USER','DOCKER-ISOLATION-STAGE-1','DOCKER-ISOLATION-STAGE-2'}
VERDICTS={'ACCEPT','DROP','RETURN','REJECT','LOG','NFLOG','QUEUE','NFQUEUE','TRACE','NOTRACK','DNAT','SNAT','MASQUERADE','CT','MARK','CONNMARK','TCPMSS'}
MODULES={'conntrack','state','comment','tcp','udp','icmp','icmp6','icmpv6','addrtype','physdev','mark','connmark','multiport','limit','set'}
def digest(value):return hashlib.sha256(value.encode()).hexdigest()
def label(value,known):
 return value if value in known else 'opaque-'+digest(value)[:16]
def chain(value):return label(value,KNOWN_CHAINS|VERDICTS)
def interface(value):
 return value if re.fullmatch(r'(?:lo|eth\d+|ens\d+|enp\d+s\d+|docker\d+|br-[0-9a-f]{12}|veth[0-9a-f]+)\+?',value) else 'opaque-interface-'+digest(value)[:16]
def sanitize_tokens(tokens):
 output=[];unknown=False;comments=False;i=0
 bare={'!','-f','--fragment','--syn'}
 while i<len(tokens):
  token=tokens[i]
  if token in bare:output.append(token);i+=1;continue
  if token=='--comment':
   output.extend([token,'WITHHELD_COMMENT']);comments=True
   if i+1>=len(tokens):unknown=True
   i+=2;continue
  if token.startswith('-') and i+1<len(tokens):
   value=tokens[i+1];clean=None
   if token in ['-A','-j','--jump','-g','--goto']:clean=chain(value)
   elif token in ['-i','-o','--in-interface','--out-interface']:clean=interface(value);unknown|=clean.startswith('opaque-')
   elif token in ['-s','-d','--source','--destination']:
    try:ipaddress.ip_network(value,strict=False);clean=value
    except ValueError:pass
   elif token in ['-p','--protocol'] and (value in ['all','tcp','udp','icmp','icmpv6','ipv6-icmp'] or (value.isdigit() and 0<=int(value)<=255)):clean=value
   elif token=='-m':clean=label(value,MODULES);unknown|=clean.startswith('opaque-')
   elif token in ['--ctstate','--state'] and set(value.split(','))<=set(['NEW','ESTABLISHED','RELATED','INVALID','UNTRACKED','SNAT','DNAT']):clean=value
   elif token in ['--src-type','--dst-type'] and value in ['LOCAL','UNICAST','BROADCAST','MULTICAST','ANYCAST','UNREACHABLE','PROHIBIT','BLACKHOLE']:clean=value
   elif token in ['--dport','--sport','--dports','--sports','--ports'] and re.fullmatch(r'[0-9,:]{1,128}',value):clean=value
   elif token in ['--mark','--set-mark','--set-xmark'] and re.fullmatch(r'(?:0x[0-9a-fA-F]+|\d+)(?:/(?:0x[0-9a-fA-F]+|\d+))?',value):clean=value
   if clean is not None:output.extend([token,clean])
   else:output.extend(['WITHHELD_OPTION','opaque-'+digest(token+'\0'+value)[:16]]);unknown=True
   i+=2;continue
  output.append('opaque-token-'+digest(token)[:16]);unknown=True;i+=1
 return output,unknown,comments

def filter_snapshot(raw):
 policies={};rules=[];parse_errors=0
 for line in raw.splitlines():
  if line.startswith(':'):
   t=line.split()
   if len(t)>=2:policies[t[0][1:]]=t[1]
   else:parse_errors+=1
  elif line.startswith('-A '):
   try:t=shlex.split(line)
   except ValueError:parse_errors+=1;continue
   if len(t)<3:parse_errors+=1;continue
   rules.append(t)
 reachable={'FORWARD'};changed=True
 while changed:
  changed=False
  for t in rules:
   if t[1] not in reachable:continue
   for flag in ['-j','--jump','-g','--goto']:
    if flag in t and t.index(flag)+1<len(t):
     target=t[t.index(flag)+1]
     if target in policies and target not in reachable:reachable.add(target);changed=True
 ordered=[];per_chain={};unsupported=0
 for t in rules:
  if t[1] not in reachable:continue
  clean,unknown,comments=sanitize_tokens(t);unsupported+=int(unknown)
  per_chain[t[1]]=per_chain.get(t[1],0)+1
  ordered.append({'chain':chain(t[1]),'chain_position':per_chain[t[1]],'tokens':clean,'unsupported_match_or_option_withheld':unknown,'comment_withheld':comments})
 return {'ruleset_sha256':digest(raw),'reachable_chain_policies':{chain(k):v if v in ['ACCEPT','DROP','-'] else 'WITHHELD_POLICY' for k,v in policies.items() if k in reachable},'ordered_reachable_rules':ordered,'reachable_chains':sorted(chain(v) for v in reachable),'total_rule_count':len(rules),'reachable_rule_count':len(ordered),'unsupported_reachable_rules':unsupported,'parse_errors':parse_errors,'approval':'NOT_EVALUATED'}

def query(args):
 try:
  from common import capture
  r=capture(args,timeout=10)
 except subprocess.TimeoutExpired:return {'read_status':'UNAVAILABLE','reason':'TIMEOUT'},None
 except OSError:return {'read_status':'UNAVAILABLE','reason':'EXECUTABLE_ERROR'},None
 except RuntimeError:return {'read_status':'UNAVAILABLE','reason':'COMMAND_TIMEOUT_OR_IDENTITY'},None
 if r.returncode:return {'read_status':'UNAVAILABLE','reason':'COMMAND_EXIT','exit_code':r.returncode},None
 return {'read_status':'OK'},r.stdout

def nft_snapshot(raw):
 value=json.loads(raw);objects=value.get('nftables',[])
 all_chains=[obj['chain'] for obj in objects if 'chain' in obj]
 all_rules=[obj['rule'] for obj in objects if 'rule' in obj]
 def key(obj,name='chain'):return (obj.get('family'),obj.get('table'),obj.get(name))
 known_keys={key(obj,'name') for obj in all_chains}
 reachable={key(obj,'name') for obj in all_chains if obj.get('hook')=='forward'}
 changed=True
 while changed:
  changed=False
  for obj in all_rules:
   if key(obj) not in reachable:continue
   for item in obj.get('expr',[]):
    if not isinstance(item,dict):continue
    for flag in ['jump','goto']:
     target=item.get(flag,{})
     if isinstance(target,dict):
      dest=(obj.get('family'),obj.get('table'),target.get('target'))
      if dest in known_keys and dest not in reachable:reachable.add(dest);changed=True
 chains=[];rules=[];known_tables={'filter','nat','mangle','raw','security'}
 for c in all_chains:
  if key(c,'name') not in reachable:continue
  chains.append({'family':c.get('family') if c.get('family') in ['ip','ip6','inet','bridge','arp','netdev'] else 'WITHHELD','table':label(str(c.get('table','')),known_tables),'chain':chain(str(c.get('name',''))),'hook':c.get('hook') if c.get('hook') in ['forward','prerouting','postrouting','input','output','ingress'] else None,'priority':c.get('prio') if isinstance(c.get('prio'),int) else None,'policy':c.get('policy') if c.get('policy') in ['accept','drop'] else None})
 for r in all_rules:
  if key(r) not in reachable:continue
  expr=r.get('expr',[]);kinds=[];jumps=[]
  for item in expr:
   if isinstance(item,dict):
    kinds.extend(k if k in ['match','counter','accept','drop','return','jump','goto','reject','notrack','log','mangle','dnat','snat','masquerade'] else 'WITHHELD_EXPRESSION' for k in item)
    for flag in ['jump','goto']:
     if isinstance(item.get(flag),dict):jumps.append({'kind':flag,'target':chain(str(item[flag].get('target','')))})
  rules.append({'table':label(str(r.get('table','')),known_tables),'chain':chain(str(r.get('chain',''))),'expression_kinds':kinds,'jumps':jumps,'expressions_sha256':digest(json.dumps(expr,sort_keys=True)),'expression_values_withheld':True})
 return {'ruleset_sha256':digest(raw),'chains':chains,'ordered_forward_reachable_rule_summaries':rules,'total_chain_count':len(all_chains),'forward_reachable_chain_count':len(chains),'native_semantics':'NOT_INTERPRETED; expression hashes do not prove policy compatibility'}

def collect_kernel_diagnostic(phase,bridge,network_id,resources=None):
 observed=datetime.datetime.now(datetime.timezone.utc).isoformat()
 tables={};binaries={}
 for name in ['iptables-save','iptables-legacy-save','iptables-nft-save','ip6tables-save']:
  binary=shutil.which(name,path='/usr/sbin:/usr/bin:/sbin:/bin')
  if not binary:tables[name]={'read_status':'UNAVAILABLE','reason':'MISSING_BINARY'};continue
  status,raw=query([binary,'-t','filter'])
  if raw is not None:
   try:status.update(filter_snapshot(raw))
   except (ValueError,IndexError,TypeError):status.update(read_status='UNAVAILABLE',reason='PARSE_ERROR',ruleset_sha256=digest(raw))
  tables[name]=status;binaries[name]=os.path.realpath(binary)
 versions={}
 for name in ['iptables','iptables-legacy','iptables-nft']:
  binary=shutil.which(name,path='/usr/sbin:/usr/bin:/sbin:/bin')
  if not binary:versions[name]={'read_status':'UNAVAILABLE','reason':'MISSING_BINARY'};continue
  status,raw=query([binary,'--version'])
  if raw is not None:
   raw=raw.strip()
   status['version']=raw if re.fullmatch(r'iptables v[0-9.]+(?: \((?:legacy|nf_tables)\))?',raw) else 'WITHHELD_UNRECOGNIZED_VERSION'
  versions[name]=status
 binary=shutil.which('nft',path='/usr/sbin:/usr/bin:/sbin:/bin')
 if binary:
  native,raw=query([binary,'--json','list','ruleset'])
  if raw is not None:
   try:native.update(nft_snapshot(raw))
   except (ValueError,TypeError):native.update(read_status='UNAVAILABLE',reason='PARSE_ERROR',ruleset_sha256=digest(raw))
 else:native={'read_status':'UNAVAILABLE','reason':'MISSING_BINARY'}
 addr,raw=query(['/usr/sbin/ip','-j','-d','addr','show','dev',bridge])
 if raw is not None:
  try:
   rows=json.loads(raw)
   addr['interfaces']=[{'ifname':interface(x.get('ifname','')),'ifindex':x.get('ifindex'),'kind':x.get('linkinfo',{}).get('info_kind') if x.get('linkinfo',{}).get('info_kind') in ['bridge','veth'] else 'OTHER','addresses':[{'family':v.get('family'),'local':str(ipaddress.ip_address(v['local'])),'prefixlen':v.get('prefixlen')} for v in x.get('addr_info',[]) if v.get('family') in ['inet','inet6']]} for x in rows]
  except (ValueError,TypeError,KeyError):addr.update(read_status='UNAVAILABLE',reason='PARSE_ERROR')
 endpoints={}
 for name,item in (resources or {}).get('containers',{}).items():
  endpoints[name]={'id':item['id'],'running':item['running'],'ip':item['ip'],'volume':item['volume'],'restart_policy':item['restart_policy'],'actual_published_ports':item['actual_published_ports']}
 return {'information_class':'INTERNAL','diagnostic_only':True,'approval':'NOT_EVALUATED','observed_at':observed,'phase':phase,'network_id':network_id,'bridge':bridge,'container_endpoints':endpoints,'backend_versions':versions,'binary_identity':binaries,'kernel_filter_tables':tables,'native_nftables':native,'bridge_observation':addr,'raw_stderr_or_unsanitized_output_stored':False,'firewall_or_routes_changed':False,'limitation':'Unavailable queries, unsupported matches and hashed native nft expressions require interpretation. Collection alone cannot approve isolation.'}
