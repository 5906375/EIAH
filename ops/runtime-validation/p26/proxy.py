#!/usr/bin/env python3
"""Loopback TCP only, fixed current targets, no payload logs."""
import socketserver,select,threading
from common import *
from application import infrastructure_snapshot
os.umask(0o077)
def main():
 run_dir=Path(sys.argv[1]);require(run_dir.parent==E/'runs','RUN_PATH_INVALID')
 direct=read(run_dir/'direct.json')
 require(direct['status']=='PASS' and direct['phase']=='P2.6' and direct['run_id']==run_dir.name,'FRESH_DIRECT_REQUIRED')
 require(time.time()-datetime.datetime.fromisoformat(direct['finished_at'].replace('Z','+00:00')).timestamp()<120,'DIRECT_PROOF_STALE')
 daemon=daemon_state();current=infrastructure_snapshot()
 require(current['endpoints']==direct['endpoints'],'IMMEDIATE_CONTAINER_IDENTITY_CHANGED')
 resources=validate_resources(running=True)
 targets={15433:(current['endpoints']['eiah-validation-postgres']['address'],5432),16379:(current['endpoints']['eiah-validation-redis']['address'],6379)}
 class Server(socketserver.ThreadingTCPServer):
  allow_reuse_address=False;daemon_threads=True
 class Handler(socketserver.BaseRequestHandler):
  def handle(self):
   upstream=None
   try:
    require(alive(daemon['daemon']),'DAEMON_IDENTITY_CHANGED')
    upstream=socket.create_connection(self.server.target,timeout=5)
    self.request.setblocking(False);upstream.setblocking(False)
    peers={self.request:upstream,upstream:self.request}
    while True:
     ready,_,_=select.select(list(peers),[],[],30)
     for src in ready:
      data=src.recv(65536)
      if not data:return
      dst=peers[src];dst.settimeout(5);dst.sendall(data);dst.setblocking(False)
   except (OSError,RuntimeError):pass
   finally:
    if upstream:upstream.close()
 servers=[];stopped=threading.Event()
 def stop(sig=None,frame=None):stopped.set()
 signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
 try:
  for port,target in targets.items():
   s=Server(('127.0.0.1',port),Handler);s.target=target;servers.append(s)
  for s in servers:threading.Thread(target=s.serve_forever,daemon=True).start()
  save(run_dir/'proxy-ready.json',{'status':'PASS','process':process(os.getpid()),'run_id':run_dir.name,'observed_at':now(),'targets':{str(p):{'host':v[0],'port':v[1]} for p,v in targets.items()},'immediate_resources':resources,'kernel_run_id':daemon['run_id']})
  while not stopped.wait(1):require(alive(daemon['daemon']),'DAEMON_EXITED')
 finally:
  for s in servers:s.shutdown();s.server_close()
if __name__=='__main__':
 try:main()
 except Exception:sys.exit(1)
