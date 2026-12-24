"""P2 environment only. Never inherit application connections or production secrets."""
import os,sys,json,urllib.parse,re
from pathlib import Path
BASE=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(BASE/'ops/runtime-validation'))
from validation_env import validation_environment,sanitize as sanitize_p1,infrastructure_snapshot
LOCAL=Path(__file__).resolve().parent/'local'
def p2_environment():
 env,secrets=validation_environment()
 raw=json.loads((LOCAL/'database-app.json').read_text())['DATABASE_URL']
 u=urllib.parse.urlsplit(raw)
 if u.scheme!='postgresql' or u.hostname!='127.0.0.1' or u.port!=15433 or u.path!='/eiah_validation' or u.username!='eiah_validation_app' or not u.password or u.query or u.fragment:raise RuntimeError('Invalid P2 application database endpoint')
 env['DATABASE_URL']=urllib.parse.urlunsplit(u._replace(query=urllib.parse.urlencode({'options':'-c default_transaction_read_only=off -c statement_timeout=10000 -c lock_timeout=2000'})))
 env['EIAH_ACCESS_PERSISTENCE_MODE']='migrated'
 env['PYTHONDONTWRITEBYTECODE']='1'
 secrets.append(urllib.parse.unquote(u.password))
 return env,secrets
def sanitize(text,secrets):
 text=sanitize_p1(text,secrets)
 text=re.sub(r'\btok_[A-Za-z0-9_-]{16,}\b','[REDACTED_TOKEN]',text)
 text=re.sub(r'\bscrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+','[REDACTED_PASSWORD_HASH]',text)
 text=re.sub(r'\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b','[REDACTED_JWT]',text)
 return text
SAFE_MESSAGES={'api.started','worker.topology_resolved','worker.archive.skipped','worker.upload-retention.skipped','worker.skipped','http.request.completed','api.unhandled_route_error','api.unhandled_rejection','api.uncaught_exception','api.worker_bootstrap_failed'}
def safe_api_log(line,secrets):
 try:value=json.loads(line)
 except (ValueError,TypeError):return json.dumps({'msg':'api.unstructured_output_suppressed','bytes':len(line.encode())})+'\n'
 if not isinstance(value,dict):return json.dumps({'msg':'api.non_object_output_suppressed'})+'\n'
 out={'msg':value.get('msg') if value.get('msg') in SAFE_MESSAGES else 'api.event'}
 for key in ['level','statusCode','durationMs']:
  if isinstance(value.get(key),(int,float)):out[key]=value[key]
 if isinstance(value.get('time'),str) and re.fullmatch(r'[0-9TZ:.\-+]+',value['time']):out['time']=value['time']
 if value.get('httpMethod') in ['GET','POST','PATCH','PUT','DELETE','OPTIONS','HEAD']:out['httpMethod']=value['httpMethod']
 if isinstance(value.get('path'),str):out['path']=value['path'].split('?',1)[0].split('#',1)[0]
 if isinstance(value.get('traceId'),str) and re.fullmatch(r'[a-fA-F0-9-]{36}',value['traceId']):out['traceId']=value['traceId']
 for key in ['consumes','apiConsumers']:
  if isinstance(value.get(key),dict):out[key]={k:v for k,v in value[key].items() if isinstance(v,bool)}
 for key,expected in [('environmentId','eiah-runtime-validation'),('serviceRole','api')]:
  if value.get(key)==expected:out[key]=expected
 error=value.get('err')
 if isinstance(error,dict) and isinstance(error.get('code'),str) and re.fullmatch(r'[A-Z0-9_]{1,64}',error['code']):out['error_code']=error['code']
 return sanitize(json.dumps(out),secrets)+'\n'
