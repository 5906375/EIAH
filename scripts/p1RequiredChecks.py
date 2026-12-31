tests=[('apps/api/src/tests/runs.authz.test.ts', 12), ('apps/api/src/tests/runs.human-decision.test.ts', 7), ('apps/api/src/tests/runs.approval-store.test.ts', 15), ('packages/core/src/security/adminScopes.test.ts', 6), ('apps/api/src/tests/require-scope.fail-closed.test.ts', 6), ('apps/api/src/tests/run-worker.execution-eligibility.test.ts', 64), ('apps/api/src/tests/run-execution-lease.test.ts', 21), ('apps/api/src/tests/run-worker.lease.test.ts', 13), ('packages/core/src/queue/runQueue.ownership-contract.test.ts', 26), ('apps/api/src/tests/run-worker.canonical-contract.test.ts', 12), ('scripts/tests/p1RunFoundation.test.mts', 41), ('scripts/tests/p1RunOutboxPublisher.test.mts', 52), ('scripts/tests/p1WorkerDelivery.test.mts', 53), ('scripts/tests/p1WorkerTransport.test.mts', 8), ('scripts/tests/p1RunEffects.test.mts', 60), ('scripts/tests/p1RunSettlement.test.mts', 40), ('scripts/tests/p1RunComposition.test.mts', 60), ('scripts/tests/p1RunTrustedPorts.test.mts', 86)]
groups={'scripts/tests/p1RunFoundation.test.mts': ('P1', 41), 'scripts/tests/p1RunOutboxPublisher.test.mts': ('PUB', 52), 'scripts/tests/p1WorkerDelivery.test.mts': ('P1W', 53), 'scripts/tests/p1WorkerTransport.test.mts': ('P1Q', 8), 'scripts/tests/p1RunEffects.test.mts': ('P1E', 60), 'scripts/tests/p1RunSettlement.test.mts': ('P1S', 40), 'scripts/tests/p1RunComposition.test.mts': ('P1C', 60), 'scripts/tests/p1RunTrustedPorts.test.mts': ('P1T', 86)}
apitest='apps/api/src/tests/run-worker.canonical-contract.test.ts'
pins={'apps/api/src/tests/runs.authz.test.ts': 'a85dac4ac18c4a6a8ba5f17fdad2a4c3a029e6cbb26836933f1ad6a6ca2936d0', 'apps/api/src/tests/runs.human-decision.test.ts': 'ecf2fbf6e8f9e758d7e901a7b53451250c9797f19e7ccde5f711be2087f7d475', 'apps/api/src/tests/runs.approval-store.test.ts': '9c6d6c3d944e0bb84a9c45d72096308d368959cb7816afe2a3ae0d9d97d9619c', 'packages/core/src/security/adminScopes.test.ts': '713f50db6abe257131e469a68b4857135ade32c60e06cb3a94bc23cdc50bb048', 'apps/api/src/tests/require-scope.fail-closed.test.ts': '41c76823982fdbe2197f4fdc1fc8acf4bcf588c3210df2a5244fbd8ea37356df', 'apps/api/src/tests/run-worker.execution-eligibility.test.ts': '4001718536f859cd2be2ead98a2bf824899e82ebea354e1c559383e1dcba28b6', 'apps/api/src/tests/run-execution-lease.test.ts': '2218f299e4474ff863e891677128ab784670400d0054c7f58ca7ff85f0043bce', 'apps/api/src/tests/run-worker.lease.test.ts': 'e20af1734fa4113661c5320ae994c15a429bc834a65b0b809bf4b0a26f247ada', 'packages/core/src/queue/runQueue.ownership-contract.test.ts': 'ef01b10e80eb955d179935ae458acb2d527ee8c50a67ff8ffcf90696b2ea4e25', 'apps/api/src/tests/run-worker.canonical-contract.test.ts': '0ca4bd4830bcc74b9bc4517dd92c96ede96a622c87d96379d39a43b735561fad', 'scripts/tests/p1RunFoundation.test.mts': '5115f2ca22b05bdba93818085cf470225c62f96ea046e0f1e4099cd5c275a212', 'scripts/tests/p1RunOutboxPublisher.test.mts': 'a27ebee6fa229054d290cc724d2705bc41ee7d52a18e351fdb792c4d693761ff', 'scripts/tests/p1WorkerDelivery.test.mts': '87316362da06ba3ea371c832ce41f03c5fa52f6c8b5781e1a0b3110ef8bfdc99', 'scripts/tests/p1WorkerTransport.test.mts': '2d7ae115e8fa36f8432d65fd6aa1130ba5e39f883dddda8546378fccfb237629', 'scripts/tests/p1RunEffects.test.mts': '30d31144e919b9b9e50321492cdb9d7bfbf7b6828c04cb47f14147bddf8d405b', 'scripts/tests/p1RunSettlement.test.mts': 'a2bed321ea45136bc13c7039764180c479e46ae1356748a9cb80af6cf67e2961', 'scripts/tests/p1RunComposition.test.mts': 'dd45084f95bb517e103562420eebaa61771b8afcae754a56dbd92c57936889a5', 'scripts/tests/p1RunTrustedPorts.test.mts': 'ebb866457617f224c58d9c3d0bf40d38722efd063fae7d81ec2842a6efaf379e'}
# Private CI only. Reuse the approved isolated TAP runner and local dependencies.
import ctypes as C, errno, os, re, shutil, signal, subprocess as sp, tempfile, hashlib
from pathlib import Path
def require(ok,why):
    if not ok:raise SystemExit(why)
def offline():
    # Applied only inside this disposable Python process and its descendants.
    # Unix socket pairs used by Node's subprocess pipes remain available.
    lib = C.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = [C.c_uint32]
    lib.seccomp_init.restype = C.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [C.c_char_p]
    lib.seccomp_rule_add.argtypes = [C.c_void_p, C.c_uint32, C.c_int, C.c_uint]
    lib.seccomp_load.argtypes = [C.c_void_p]
    lib.seccomp_release.argtypes = [C.c_void_p]
    ctx = lib.seccomp_init(0x7fff0000)
    require(ctx, "SECCOMP_INIT")
    try:
        for call in (b"socket", b"connect", b"io_uring_setup"):
            nr = lib.seccomp_syscall_resolve_name(call)
            require(nr >= 0 and lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0) == 0,
                    "SECCOMP_" + call.decode())
        require(lib.seccomp_load(ctx) == 0, "SECCOMP_LOAD")
    finally:
        lib.seccomp_release(ctx)
    print("PASS | BLOQUEIO_SOCKET_CONNECT_IO_URING")


def run_one(path,count,loader,e):
    print('\nSUITE =',path,'| PREVISTOS =',count,flush=True)
    base=sandbox392/('packages/core' if path.startswith('packages/core/') else 'apps/api')
    if path in groups:base=sandbox392
    args=[NODE,'--import',loader,'--test','--test-reporter=tap','--test-concurrency=1',str(sandbox392/path)]
    proc=sp.Popen(args,cwd=str(base),env=e,stdin=sp.DEVNULL,stdout=sp.PIPE,stderr=sp.STDOUT,
                  start_new_session=True,text=True,errors='replace')
    timed=False
    try:
        log,_=proc.communicate(timeout=180)
    except BaseException as err:
        timed=isinstance(err,sp.TimeoutExpired)
        try: os.killpg(proc.pid,signal.SIGKILL)
        except ProcessLookupError: pass
        log,_=proc.communicate()
        if not timed:raise
        print('TIMEOUT=180S')
    values={}
    for k in keys:
        hits=re.findall(r'^# '+k+r' (\d+)[ \t]*$',log,re.M)
        if len(hits)==1: values[k]=int(hits[0])
    want={k:(count if k in ('pass','tests') else 0) for k in keys}
    plan=re.findall(r'^1\.\.(\d+)[ \t]*$',log,re.M)
    ids=[int(v) for v in re.findall(r'^ok (\d+) - ',log,re.M)]
    print('CASOS_TAP_INDIVIDUAIS =',len(ids))
    good=(ids==list(range(1,count+1)) and not timed and proc.returncode==0 and values==want and plan==[str(count)]
          and not re.search(r'^(?:not ok |Bail out!)',log,re.M))
    if path in groups:
        prefix=groups[path][0]
        labels=re.findall(r"^(?:not )?ok [0-9]+ - "+prefix+r"-([0-9]+) ",log,re.M)
        full=labels==["%02d"%i for i in range(1,count+1)]
        print(prefix+"_IDS_TAP =",len(labels),"| ORDEM_COMPLETA =",full)
        good=good and full
        if not labels:print(prefix+"_SEM_CASOS_IDENTIFICADOS=REVISAR_CARREGAMENTO")
    if not good and not ids and plan==["1"] and count>1:print("FALHA_NO_NIVEL_DO_ARQUIVO_POSSIVEL=SIM")
    print('EXIT =',proc.returncode,'| PLANO =',plan,'| TAP =',values)
    print('RESULTADO='+('PASS' if good else 'REVISAR'))
    if not good:
        print("FALHA_TAP",path)
        if len(values)!=len(keys): print('RESUMO_TAP_INCOMPLETO=SIM')
    return good,values



offline()
sandbox392=Path(__file__).resolve().parents[1]
require(Path.cwd()==sandbox392,'CI_ROOT')
NODE=shutil.which('node')
require(NODE and len(tests)==18 and len(dict(tests))==18 and sum(dict(tests).values())==582,'CI_PLAN')
loader=sandbox392/'apps/api/node_modules/tsx/dist/loader.mjs'
require(loader.is_file(),'TSX_LOCAL')
keys=('tests','pass','fail','cancelled','skipped','todo')
total=0
for path,count in tests:
    f=sandbox392/path
    require(f.is_file() and f.resolve()==f and hashlib.sha256(f.read_bytes()).hexdigest()==pins[path],'SUITE_HASH_'+path)
    with tempfile.TemporaryDirectory() as home:
        e=dict(PATH=os.environ['PATH'],HOME=home,TMPDIR=home,XDG_CACHE_HOME=home,CI='true',NODE_ENV='test',
               AWS_EC2_METADATA_DISABLED='true',NO_COLOR='1',TSX_DISABLE_CACHE='1',NODE_DISABLE_COMPILE_CACHE='1',
               COREPACK_ENABLE_NETWORK='0',npm_config_offline='true',CHECKPOINT_DISABLE='1')
        if path==apitest:e['DATABASE_URL']='postgresql://127.0.0.1:1/eiah_offline_0392'
        ok,values=run_one(path,count,loader,e)
        require(ok,'CI_BLOCKED_'+path)
        total+=values['pass']
require(total==582,'CI_TOTAL')
print('P1_CI_18_SUITES_582_PASS')
