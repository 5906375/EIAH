#!/usr/bin/env python3
"""Start only the authorized two validation containers, with no registry access."""
import json,subprocess,os
from pathlib import Path
BASE=Path(__file__).resolve().parents[2]
SOCK='unix:///run/docker-eiah-runtime-validation.sock'
EXPECTED_ROOT='/var/lib/docker-eiah-runtime-validation'
NAMES={'eiah-validation-postgres','eiah-validation-redis'}
VOLUMES={'eiah_runtime_validation_p1_postgres_data','eiah_runtime_validation_p1_redis_data'}
def docker(*args):
 p=subprocess.run(['docker','--host',SOCK,*args],cwd=BASE,capture_output=True,text=True)
 if p.returncode:raise SystemExit('Docker operation failed ('+args[0]+'); inspect locally without printing secrets')
 return p.stdout
if docker('info','--format','{{.DockerRootDir}}').strip()!=EXPECTED_ROOT:raise SystemExit('Wrong DockerRootDir; stop')
if docker('ps','-aq').strip():raise SystemExit('Expected fresh daemon with no existing containers; inspect before reuse')
if set(docker('volume','ls','-q').split()) & VOLUMES:raise SystemExit('Validation volume already exists; refusing implicit reuse')
for image in ['pgvector/pgvector:pg16','redis:7']:
 docker('image','inspect',image,'--format','{{.Id}}')
docker('compose','--project-name','eiah-runtime-validation','--file','ops/runtime-validation/compose.access.yml','config','--quiet')
docker('compose','--project-name','eiah-runtime-validation','--file','ops/runtime-validation/compose.access.yml','up','-d','--no-build','--pull','never','postgres','redis')
ids=docker('ps','-aq').split()
# Request no Env or raw health output; evidence is safe runtime metadata only.
records=[]
for container in ids:
 raw=docker('inspect','--format','{{json .Name}}|{{json .Id}}|{{json .Image}}|{{json .Mounts}}|{{json .NetworkSettings.Ports}}|{{json .HostConfig.RestartPolicy}}',container).strip().split('|')
 name,ident,image,mounts,ports,restart=[json.loads(x) for x in raw]
 if name.lstrip('/') not in NAMES:raise SystemExit('Unexpected container in isolated daemon')
 if any(m['Type']!='volume' or m.get('Name') not in VOLUMES or not m['Source'].startswith(EXPECTED_ROOT+'/volumes/') for m in mounts):raise SystemExit('Unexpected volume mount')
 if any(binding['HostIp']!='127.0.0.1' for bindings in ports.values() if bindings for binding in bindings):raise SystemExit('Non-loopback published port')
 records.append({'name':name,'id':ident,'image_id':image,'mounts':mounts,'ports':ports,'restart_policy':restart})
e=BASE/'ops/evidence/latest/runtime-validation-p1-2026-12-12'
with (e/'infrastructure-created.json').open('x') as f:json.dump({'information_class':'INTERNAL','docker_root_dir':EXPECTED_ROOT,'containers':records,'historical_containers_loaded':False,'migrations_executed':False,'seeds_executed':False},f,indent=2);f.write('\n')
print(json.dumps({'validation_containers_created':len(records),'historical_containers_loaded':False,'names':sorted(NAMES)}))
