"""Bounded complete proofs. CLOCK_BOOTTIME includes Linux suspend; no heartbeat approval."""
import time,os
LIMIT=35
BUDGET=12
INTERVAL=5

def clock():
 if not hasattr(time,'CLOCK_BOOTTIME'):raise RuntimeError('PROOF_CLOCK_UNAVAILABLE')
 return time.clock_gettime(time.CLOCK_BOOTTIME)

def age_valid(state,boot,max_age=LIMIT):
 if state.get('proof_clock')=='CLOCK_BOOTTIME':
  if state.get('proof_boot_id')!=boot:raise RuntimeError('PROOF_BOOT_CHANGED')
  age=clock()-state['proof_started_boottime']
 else:age=time.time()-state['checked_epoch']
 if not 0<=age<min(max_age,LIMIT):raise RuntimeError('KERNEL_PROOF_STALE')
 return age

class Cycle:
 def __init__(self,generation,emit):
  self.generation=generation;self.emit=emit;self.id=os.urandom(16).hex();self.started=clock();self.deadline=time.monotonic()+BUDGET;self.last=None
 def event(self,stage,status,duration=None,code=None,diagnostic=None):
  from common import now
  value={'information_class':'INTERNAL','generation':self.generation,'cycle_id':self.id,'observed_at':now(),'cycle_started_boottime':self.started,'elapsed_seconds':clock()-self.started,'stage':stage,'status':status,'last_completed':self.last,'duration_seconds':duration,'code':code,'heartbeat_is_not_isolation':True}
  if diagnostic is not None:value['diagnostic']=diagnostic
  self.emit(value)
 def command(self,stage,status,duration=None,code=None,diagnostic=None):
  if status=='COMPLETE':self.last=stage
  self.event(stage,status,duration,code,diagnostic)
 def perform(self,resources,isolation,services):
  import common
  old=(common.RUN_OBSERVER,common.RUN_DEADLINE,common.RUN_BOOTTIME_DEADLINE)
  common.RUN_OBSERVER=self.command;common.RUN_DEADLINE=self.deadline;common.RUN_BOOTTIME_DEADLINE=self.started+BUDGET
  try:
   self.event('cycle','STARTED')
   common.query_budget(BUDGET)
   current=resources();common.query_budget(BUDGET)
   proof=isolation(current);common.query_budget(BUDGET)
   system=services();common.query_budget(BUDGET)
   common.require(proof.get('status')=='PASS' and not proof.get('failures') and not proof.get('pending'),'INCOMPLETE_PROOF_REFUSED')
   common.require(clock()-self.started<=BUDGET,'PROOF_CYCLE_BUDGET_EXCEEDED')
   self.last='complete-isolation';self.event('cycle','VALIDATED')
   common.query_budget(BUDGET);common.require(clock()-self.started<=BUDGET,'PROOF_CYCLE_BUDGET_EXCEEDED')
   binding={'generation':self.generation,'cycle_id':self.id,'boot_id':common.boot(),'started_boottime':self.started}
   current=dict(current,proof_binding=binding);proof=dict(proof,proof_binding=binding)
   return current,proof,system,{'proof_generation':self.generation,'proof_clock':'CLOCK_BOOTTIME','proof_boot_id':common.boot(),'proof_started_boottime':self.started,'proof_completed_boottime':clock(),'proof_cycle_id':self.id}
  except Exception as err:
   import re
   code=str(err) if re.fullmatch('[A-Z0-9_]+',str(err)) else type(err).__name__.upper()
   try:self.event('cycle','FAILED',code=code,diagnostic=getattr(err,'diagnostic',None))
   except Exception:pass
   raise
  finally:common.RUN_OBSERVER,common.RUN_DEADLINE,common.RUN_BOOTTIME_DEADLINE=old
