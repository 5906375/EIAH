#!/usr/bin/env python3
"""Manual sudo collector: read-only kernel rules; no application secrets or Docker state writes."""
import os,sys,json,subprocess,datetime,uuid,hashlib,shlex,shutil,re
from pathlib import Path
os.umask(0o077)
BASE=Path('/home/jusall/projects/EIAH_RUNTIME_VALIDATION')
E=BASE/'ops/evidence/latest/runtime-validation-p2-2026-12-12'
if os.geteuid()!=0 or os.environ.get('SUDO_UID')!='1000':raise SystemExit('Run manually with sudo as the workspace owner')
D=['/usr/bin/docker','--host','unix:///run/docker-eiah-runtime-validation.sock']
def run(args):
 r=subprocess.run(args,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10)
 if r.returncode:raise RuntimeError('Read-only command failed: '+Path(args[0]).name)
 return r.stdout.strip()
net=json.loads(run(D+['network','inspect','--format','{{json .}}','eiah-runtime-validation-p1']))
if net['Id']!='6e11901a1726e6257f064a777d71a1647172689b07c6739e05df26cdfbdf4134' or not net['Internal']:raise SystemExit('Network identity changed')
ids=['92c07bc7c902052bdc242305f6040494e1f47084a8ae74adb8faaef6da8de156','ff793b8a6d3130216876ae839d2b34c3f3bdfebb86fb04f090d2a8c06279bae7']
if sorted(net['Containers'])!=sorted(ids):raise SystemExit('Unexpected network attachment')
saves=[name for name in ['iptables-save','iptables-legacy-save','iptables-nft-save','ip6tables-save'] if shutil.which(name)]
tables={}
for name in saves:
 binary=shutil.which(name)
 try:raw=run([binary,'-t','filter'])
 except RuntimeError:
  tables[name]={'read_status':'UNAVAILABLE'};continue
 chains={};rules=[]
 for line in raw.splitlines():
  if line.startswith(':'):
   p=line.split();chains[p[0][1:]]=p[1]
  elif line.startswith('-A '):rules.append(shlex.split(line))
 reachable={'FORWARD'}
 changed=True
 while changed:
  changed=False
  for r in rules:
   if r[1] not in reachable:continue
   for marker in ['-j','-g']:
    if marker in r:
     target=r[r.index(marker)+1]
     if target in chains and target not in reachable:reachable.add(target);changed=True
 chosen=[]
 for r in rules:
  if r[1] not in reachable:continue
  if '--comment' in r:r[r.index('--comment')+1]='WITHHELD_COMMENT'
  if any(a in r for a in ['--string','--hex-string','--u32','--match-set','--log-prefix']):
   chosen.append({'chain':r[1],'unsupported_sensitive_match_redacted':True,'tokens_sha256':hashlib.sha256(json.dumps(r).encode()).hexdigest()})
  else:chosen.append({'chain':r[1],'tokens':r})
 tables[name]={'read_status':'OK','binary':os.path.realpath(binary),'reachable_chain_policies':{k:v for k,v in chains.items() if k in reachable},'ordered_rules':chosen}
result={'information_class':'INTERNAL','observed_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'collector_uid':os.geteuid(),'network_id':net['Id'],'bridge':'br-6e11901a1726','subnet':'172.17.0.0/16','internal':net['Internal'],'docker_ipv6_enabled':net['EnableIPv6'],'containers':ids,'iptables_version':run([shutil.which('iptables'),'--version']),'iptables_binary':os.path.realpath(shutil.which('iptables')),'ipv4_forwarding':Path('/proc/sys/net/ipv4/ip_forward').read_text().strip(),'kernel_filter_tables':tables,'interpretation':'Collected active filter rules only; collection alone is not a PASS verdict. No packets sent, no rule/configuration changed.','credentials_read':False}
text=json.dumps(result,indent=2)+'\n'
if re.search(r'(?:postgres(?:ql)?|redis)://[^\s]+@|\b(?:sk-|tok_|ghp_)[A-Za-z0-9_]{20,}',text):raise SystemExit('Sensitive metadata refused')
p=E/('isolation-kernel-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8]+'.json')
with p.open('x') as f:f.write(text)
os.chown(p,1000,int(os.environ['SUDO_GID']));os.chmod(p,0o600)
print('READY '+str(p))
