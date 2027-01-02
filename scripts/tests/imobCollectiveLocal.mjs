// Isolated contract exercise. Synthetic, ephemeral issuer. No production signer or human decision.
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {prepareEiahImobEntry,reviewMaterial,permitMaterial,sealImobControls}
  from '../lib/eiahImobEntry.js'
import {prepareImobEvidence} from '../lib/imobCollectiveDomain.js'
import {readCollectiveGuardianChecks} from '../../packages/core/src/actions/guardian.js'

const root = process.env.SYNTHETIC_ROOT
const slots=['imob','j360','fin-nexus','guardian']
const permissions=['imob.collective.create','imob.collective.participate','imob.collective.read','imob.collective.review']
const actor={tenantId:'qa-tenant',workspaceId:'qa-space',userId:'qa-user'}
const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const signed=material=>sign(null,material,privateKey).toString('base64url')
const consult={operation:'consult'}, recover={operation:'recover'}
const yes={outcome:'ratify',reason:'synthetic only',previous:null}
const look=r=>({operation:'inspect',receipt:r.digest})
const choose=(r,vote=yes)=>({operation:'decide',receipt:r.digest,vote})
const mustFail=async(fn,why)=>assert.rejects(async()=>fn(),why)
let fetches=0
globalThis.fetch=async()=>{fetches++;throw Error('NETWORK_DISABLED')}
export async function runCases({db,db2,inventory,tamper,disable,healthy}) {
  const digest=await sealImobControls(root)
  const counts=async()=> (await inventory()).rows
  function sample(label,edit=()=>{}) {
    const data={questionRef:'q-'+label,document:{ref:'doc-1',assetId:'IM-1'},
      proposal:{ref:'offer-1',assetId:'IM-1',priceCents:40000},budget:{ref:'cap-1',limitCents:50000}}
    edit(data)
    const question=prepareImobEvidence(data),now=Date.now()-10000
    const p={actor:{...actor},environment:'isolated',membershipId:'qa-member',sessionRef:'qa-session',
      authority:'qa-user',parentRunId:'qa-run',previous:null,approvalId:'approval-'+label,
      questionRef:question.questionRef,questionDigest:question.questionDigest,controlsDigest:digest,
      approvedAtMs:now,fromMs:now,untilMs:now+500000,retention:'discard-at-close',
      grants:Object.fromEntries(slots.map(slot=>[slot,{id:'grant-'+label+'-'+slot,untilMs:now+480000}])),
      policy:{policyVersion:'qa-imob-v1',createScope:permissions[0],participateScope:permissions[1],
        profiles:Object.fromEntries(slots.map(slot=>[slot,{agentKey:slot,agentVersion:'v1',assignmentId:'id-'+slot}]))},
      limits:{durationMs:30000,participants:4,attempts:1,budgetCents:0},timeoutMs:5000}
    const live={actor:{...actor},sessionRef:p.sessionRef,memberId:p.membershipId,authenticatedHuman:true,
      active:true,imob:true,permissions:[...permissions],authorizedDigest:p.questionDigest,approvalId:p.approvalId,
      revokedAtMs:null,revokedGrants:[],validUntilMs:p.untilMs,decisionRef:null}
    const trusted={approved:{permit:p,signature:''},trustedKey:publicKey,authority:'qa-user',root,
      live:async()=>live,evidence:async()=>data,decision:async()=>null,
      health:async()=>{const ok=await healthy()
        return {ok,json:async()=>({status:ok?'healthy':'degraded',dependencies:{
          database:ok?'connected':'disconnected',agentRuntime:'ready'}})}}}
    function seal(){trusted.approved.signature=signed(permitMaterial(p))}
    seal()
    function approve(r,vote=yes,changes={}) {
      const proof={id:'vote-'+label,atMs:Date.now()-10,untilMs:p.untilMs-10,...changes}
      live.decisionRef=proof.id
      const signedVote=signed(reviewMaterial(p,r.consultationId,r.digest,vote,proof))
      trusted.decision=async()=>({...proof,signature:signedVote})
    }
    const entry=(prisma=db,who=actor)=>prepareEiahImobEntry({prisma,authContext:who},trusted)
    const call=(payload=consult,database=db)=>entry(database).handle(payload)
    return {call,data,p,live,trusted,entry,seal,approve}
  }
  const original=await counts()
  const a=sample('clean')
  const receipt=await a.call()
  assert.equal(receipt.guardian.state,'eligible')
  assert.equal(receipt.grantsExecution,false)
  assert.equal(receipt.guardian.grantsExecution,false)
  assert.equal(Object.keys(receipt.guardian.controls).length,6)
  for(const c of Object.values(receipt.guardian.controls))assert.equal(c.status,'verified')
  for(const k of ['externalTools','grantsExecution','businessWrites','promoteKnowledge'])assert.equal(receipt.aggregation[k],false)
  assert.deepEqual(receipt.grants.map(g=>g.slot),slots)
  assert.deepEqual(receipt.aggregation.contributions.map(c=>c.brief.role),slots.slice(1,3))
  assert.equal(JSON.stringify(receipt).includes('IM-1'),false)
  assert.equal((await a.call(look(receipt),db2)).item.digest,receipt.digest)
  assert.equal((await a.call(consult,db2)).digest,receipt.digest)
  assert.equal(await counts(),original+2)
  console.log('A | EIAH_IMOB_J360_FIN_NEXUS_GUARDIAN=PASS | SEIS_CONTROLES | SOMENTE_RECOMENDACAO')

  await mustFail(()=>a.call(choose(receipt)),/IMOB_REVIEW/)
  a.approve(receipt)
  await mustFail(()=>a.call(choose(receipt,{...yes,reason:'altered'})),/SIGNATURE/)
  await mustFail(()=>a.call(choose(receipt,{...yes,outcome:'reject'})),/SIGNATURE/)
  await mustFail(()=>a.call(choose(receipt,{...yes,previous:'a'.repeat(64)})),/SIGNATURE/)
  a.approve({...receipt,digest:'f'.repeat(64)})
  await mustFail(()=>a.call(choose(receipt)),/SIGNATURE/)
  a.approve(receipt,yes,{untilMs:Date.now()-5})
  await mustFail(()=>a.call(choose(receipt)),/REVIEW_TIME/)
  a.approve(receipt)
  a.live.decisionRef=null
  await mustFail(()=>a.call(choose(receipt)),/REVIEW/)
  a.approve(receipt)
  a.live.permissions.pop()
  await mustFail(()=>a.call(choose(receipt)),/DENIED/)
  a.live.permissions.push(permissions[3])
  const decision=await a.call(choose(receipt))
  assert.equal(decision.grantsExecution,false)
  assert.equal(decision.receiptDigest,receipt.digest)
  assert.equal((await a.call(choose(receipt),db2)).digest,decision.digest)
  a.approve(receipt,yes,{id:'replaced-proof'})
  await mustFail(()=>a.call(choose(receipt)),/REVIEW_CHANGED/)
  assert.equal(await counts(),original+3)
  const recheck={...yes,outcome:'reevaluate',previous:decision.digest}
  a.approve(receipt,recheck)
  const replaced=await a.call(choose(receipt,recheck))
  assert.equal(replaced.previous,decision.digest)
  assert.equal((await a.call(look(receipt),db2)).history.length,2)
  for(const field of ['tenantId','workspaceId','userId']){
    await mustFail(()=>a.entry(db,{...actor,[field]:'foreign'}).handle(look(receipt)),/IMOB_SCOPE/)
  }
  for(const [k,x] of Object.entries({active:false,imob:false,memberId:'other',sessionRef:'wrong',authenticatedHuman:false,
    permissions:['runs.approve'],authorizedDigest:'0'.repeat(64),revokedAtMs:Date.now(),validUntilMs:Date.now()-1})){
    const prev=a.live[k];a.live[k]=x
    for(const cmd of [consult,look(receipt),recover])await mustFail(()=>a.call(cmd),/DENIED|EXPIRED/)
    a.live[k]=prev
  }
  const other=sample('clean')
  other.p.approvalId=other.live.approvalId='other-grant';other.seal()
  await mustFail(()=>other.call(look(receipt)),/RECEIPT/)
  assert.equal((await other.call(recover)).status,'absent')
  console.log('B | PERMISSAO_ESPECIFICA=PASS | ASSINATURA_TESTE_VINCULADA_AO_RECIBO_E_DECISAO | SEM_HERANCA_RUNS')
  const before=await counts()
  for(const role of slots){
    const expired=sample('expired-'+role)
    expired.p.grants[role].untilMs=Date.now()-1;expired.seal()
    await mustFail(()=>expired.call(),/EXPIRED/)
    const revoked=sample('revoked-'+role)
    revoked.live.revokedGrants=[revoked.p.grants[role].id]
    await mustFail(()=>revoked.call(),/DENIED/)
  }
  const changed=sample('wrong')
  changed.p.limits.durationMs=40000
  await mustFail(()=>changed.call(),/SIGNATURE/)
  const missing=sample('missing')
  missing.p.policy.profiles.guardian.agentVersion='v2';missing.seal()
  await mustFail(()=>missing.call(),/ASSIGNMENT/)
  await disable(true)
  try{await mustFail(()=>a.call(),/ASSIGNMENT/)}finally{await disable(false)}
  const changedSource=sample('changed')
  changedSource.data.proposal.priceCents++
  await mustFail(()=>changedSource.call(),/IMOB_SOURCE/)
  assert.equal(await counts(),before)
  console.log('C | QUATRO_VIGENCIAS_INDEPENDENTES=PASS | REVOGACOES_E_ATRIBUICAO_DIVERGENTE_RECUSADAS | ZERO_REGISTROS_NOVOS')
  const pending=sample('interrupted')
  let healthCalls=0
  pending.trusted.health=async()=>{healthCalls++;throw Error('UNREACHABLE')}
  pending.trusted.evidence=async()=>{
    if(await counts()>before)pending.live.revokedGrants=[pending.p.grants.guardian.id]
    return pending.data
  }
  await mustFail(()=>pending.call(),/DENIED/)
  assert.equal(await counts(),before+1);assert.equal(healthCalls,0)
  pending.live.revokedGrants=[];pending.trusted.evidence=async()=>pending.data
  const stopped=await pending.call(recover,db2)
  assert.equal(stopped.status,'review_required');assert.equal(stopped.retry,false);assert.equal(stopped.head,null)
  await mustFail(()=>pending.call(),/REVIEW_REQUIRED/)
  const noSource=sample('source-withdrawn')
  const start=await counts()
  noSource.trusted.evidence=async()=>await counts()>start ? null : noSource.data
  await mustFail(()=>noSource.call(),/IMOB_NO_SOURCE/)
  assert.equal(await counts(),start+1)
  for(const [label,change,state] of [
    ['document',d=>d.document.assetId='IM-2','veto'],
    ['over',d=>d.proposal.priceCents=50001,'veto'],
    ['absent',d=>d.budget.limitCents=null,'incomplete']]){
    const env=sample(label,change)
    const r=await env.call()
    assert.equal(r.guardian.state,state)
    assert.ok(r.aggregation.divergences.length>0)
    if(label==='absent')assert.ok(r.aggregation.missingSources.length>0)
    env.approve(r)
    await mustFail(()=>env.call(choose(r)),/BLOCKED/)
    const no={...yes,outcome:'reject'}
    env.approve(r,no)
    const rejection=await env.call(choose(r,no))
    assert.equal(rejection.grantsExecution,false)
    const check=await env.call(look(r),db2)
    assert.deepEqual(check.item.aggregation.divergences,r.aggregation.divergences)
    assert.deepEqual(check.item.aggregation.missingSources,r.aggregation.missingSources)
  }
  const degraded=sample('degraded')
  degraded.trusted.health=async()=>({ok:false,json:async()=>({status:'degraded'})})
  const failed=await degraded.call()
  assert.deepEqual(failed.aggregation.recommendations.map(v=>v.position),['support','support'])
  assert.equal(failed.guardian.state,'incomplete')
  const blank=await mkdtemp(join(root,'empty-'))
  try{
    const results=await readCollectiveGuardianChecks(blank,async()=>{throw Error('LAB_OFFLINE')},new AbortController().signal)
    assert.equal(Object.values(results).length,6)
    for(const item of Object.values(results))assert.notEqual(item.status,'verified')
  }finally{await rm(blank,{recursive:true})}
  const artifact=join(root,'ops/evidence/latest/domain-go-live/rollback-plan.md')
  const old=await readFile(artifact)
  await writeFile(artifact,'altered')
  try{await mustFail(()=>a.call(),/IMOB_CONTROLS/)}finally{await writeFile(artifact,old)}
  const slow=sample('timeout')
  slow.p.limits.durationMs=1500;slow.p.timeoutMs=1200;slow.seal()
  let aborted=false
  slow.trusted.health=signal=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>{aborted=true;reject(Error('STOPPED'))},{once:true})
  })
  await mustFail(()=>slow.call(),/TIMEOUT/)
  await new Promise(resolve=>setTimeout(resolve,40))
  assert.equal(aborted,true)
  const afterTimeout=await slow.call(recover,db2)
  assert.equal(afterTimeout.head,null);assert.equal(afterTimeout.retry,false)
  assert.equal(afterTimeout.status,'review_required')
  const race=sample('concurrency')
  const initial=await counts()
  const results=await Promise.allSettled([race.call(consult,db),race.call(consult,db2)])
  const success=results.filter(x=>x.status==='fulfilled')
  assert.ok(success.length>0)
  assert.equal(new Set(success.map(x=>x.value.digest)).size,1)
  for(const x of results.filter(x=>x.status==='rejected')){
    assert.match(String(x.reason.code??x.reason.message),/23505|40001|REVIEW_REQUIRED|CONFLICT|DUPLICATE_SLOT/)
  }
  assert.equal(await counts(),initial+2)
  assert.equal((await race.call(recover)).trace.length,1)
  const next=sample('clean')
  Object.assign(next.p,structuredClone(a.p),{previous:receipt.digest})
  next.seal()
  const revised=await next.call()
  assert.equal(revised.previous,receipt.digest)
  assert.equal((await a.call(look(receipt))).current,false)
  await mustFail(()=>a.call(choose(receipt)),/SUPERSEDED/)
  const audit=await next.call(recover,db2)
  assert.equal(audit.head,revised.digest);assert.equal(audit.retry,false);assert.equal(audit.grantsExecution,false)
  await tamper(revised.consultationId)
  await mustFail(()=>next.call(look(revised),db2),/CHAIN/)
  console.log('D | FONTES_GUARDIAN_VETO_DIVERGENCIA_LACUNA_TIMEOUT_RECUPERACAO_CONCORRENCIA_INTEGRIDADE=PASS')
  const baseline=await counts()
  for(const k of ['businessWrites','tool','promoteKnowledge','worker','dispatch','source','policy','signature','authContext']){
    await mustFail(()=>a.call({...consult,[k]:true}),/IMOB_INPUT/)
  }
  for(const operation of ['dispatch','execute','approve','promote','publish']){
    await mustFail(()=>a.call({operation}),/IMOB_OPERATION/)
  }
  for(const [k,x] of Object.entries({durationMs:60001,participants:5,attempts:2,budgetCents:1,timeoutMs:0})){
    const bad=sample('outside-'+k)
    if(k==='timeoutMs')bad.p[k]=x
    else bad.p.limits[k]=x
    bad.seal()
    await mustFail(()=>bad.call(),/LIMIT/)
  }
  assert.equal(fetches,0)
  const inv=await inventory()
  assert.equal(inv.rows,baseline);assert.equal(inv.parentUnchanged,true)
  console.log('E | PARAMETROS_SINTETICOS=PASS | 5000_30000_MS | 4_POSICOES_1_TENTATIVA_CUSTO_ZERO | FETCH_ZERO | RUN_INALTERADO')
  console.log('RECIBO_SINTETICO',receipt.digest,'DECISAO_SIMULADA',decision.digest,'SELO_ANTES_DA_INJECAO',audit.lastSeal)
  console.log('REGISTROS_CONTROLE',inv.rows,'CONSULTAS',inv.streams,'INICIO=NAO_AUTORIZADO')
}
