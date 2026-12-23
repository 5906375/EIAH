"""Unprivileged application-only imports. Not loaded by the Docker supervisor."""
import os,sys
from common import BASE,require
require(os.geteuid()!=0,'PRIVILEGED_APPLICATION_IMPORT_FORBIDDEN')
sys.path.insert(0,str(BASE/'ops/runtime-validation/p2'))
from p2_env import p2_environment,sanitize,safe_api_log,infrastructure_snapshot as legacy_snapshot
def infrastructure_snapshot():
 from managed import installation
 v=installation()
 if v and v['version']==2:
  from common import published_snapshot
  return published_snapshot()
 return legacy_snapshot()
