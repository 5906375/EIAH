import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
function run(event,file='exports/preduimp/2026-12-15.json'){const dir=mkdtempSync(join(tmpdir(),'news-transport-'));try{const path=join(dir,'event.json');writeFileSync(path,JSON.stringify(event));return spawnSync(process.execPath,[fileURLToPath(new URL('./dispatch.mjs',import.meta.url))],{encoding:'utf8',env:{...process.env,GITHUB_EVENT_PATH:path,GITHUB_EVENT_NAME:'workflow_dispatch',MANUAL_FILE:file,NEWS_IMPORT_KEY:'ab'.repeat(32)}});}finally{rmSync(dir,{recursive:true,force:true});}}
test('public repository cannot read or transmit draft files',()=>{
 const result=run({repository:{private:false,full_name:'5906375/EIAH'}});assert.notEqual(result.status,0);assert.match(result.stderr,/Transporte permitido apenas/);assert.ok(!result.stderr.includes('ENOENT'));assert.ok(!result.stderr.includes('ab'.repeat(32)));
});
test('other private repository also fails closed before opening a draft',()=>{
 const result=run({repository:{private:true,full_name:'example/other'}});assert.notEqual(result.status,0);assert.match(result.stderr,/Transporte permitido apenas/);assert.ok(!result.stderr.includes('ENOENT'));
});

test('authorized EIAH-NEWS private repository reaches file validation',()=>{
 const result=run({repository:{private:true,full_name:'5906375/EIAH-NEWS'}});assert.notEqual(result.status,0);assert.ok(!result.stderr.includes('Transporte permitido apenas'));assert.match(result.stderr,/ENOENT/);assert.ok(!result.stderr.includes('ab'.repeat(32)));
});

function batchRun(entries){
 const dir=mkdtempSync(join(tmpdir(),'news-four-radars-'));
 try{
  for(const file of ['dispatch.mjs','receiver.mjs'])copyFileSync(new URL('./'+file,import.meta.url),join(dir,file));
  writeFileSync(join(dir,'send-draft.mjs'),"console.log('STUB-SENT '+process.argv[2]);");
  for(const [file,p] of entries){mkdirSync(join(dir,file,'..'),{recursive:true});writeFileSync(join(dir,file),JSON.stringify(p));}
  const event=join(dir,'event.json');writeFileSync(event,JSON.stringify({repository:{private:true,full_name:'5906375/EIAH-NEWS'},before:'1'.repeat(40),after:'2'.repeat(40)}));
  // Real git diff in a temporary fixture repo, no network or credentials.
  const git=(args)=>{const r=spawnSync('git',args,{cwd:dir,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  git(['init','-q']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-qm','base']);const before=git(['rev-parse','HEAD']);
  git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','drafts']);const after=git(['rev-parse','HEAD']);
  writeFileSync(event,JSON.stringify({repository:{private:true,full_name:'5906375/EIAH-NEWS'},before,after}));
  return spawnSync(process.execPath,[join(dir,'dispatch.mjs')],{cwd:dir,encoding:'utf8',env:{...process.env,GITHUB_EVENT_PATH:event,GITHUB_EVENT_NAME:'push'}});
 }finally{rmSync(dir,{recursive:true,force:true});}
}
const draft=(radar,vertical)=>({schema_version:1,radar_id:radar,external_id:radar+':2026-12-16',generated_at:'2026-12-16T11:00:00Z',public_sources_only:true,status:'draft',content:{date:'16/12/2026',vertical,title:'TESTE LOCAL',summary:'Fixture sem publicação.',articles:[{date:'16/12/2026',status:'TESTE',title:'Fixture',body:'Somente teste local.',impact:'Nenhum.',source:'Fixture',url:'https://www.gov.br/'}],texts:{Grupos:'Teste local'}}});
test('one push dispatches all four radars without network',()=>{
 const rows=Object.entries({preduimp:'Logística & Comex',portos:'Portos & Inovação',imobiliario:'Imobiliário',legal:'Legal'}).map(([r,v])=>['exports/'+r+'/2026-12-16.json',draft(r,v)]);
 const r=batchRun(rows);assert.equal(r.status,0,r.stderr);assert.equal((r.stdout.match(/STUB-SENT /g)||[]).length,4);
});
test('mismatched folder and payload prevent every send in the batch',()=>{
 const r=batchRun([['exports/preduimp/2026-12-16.json',draft('preduimp','Logística & Comex')],['exports/legal/2026-12-16.json',draft('portos','Portos & Inovação')]]);
 assert.notEqual(r.status,0);assert.match(r.stderr,/Arquivo incompatível/);assert.ok(!r.stdout.includes('STUB-SENT'));
});
test('code-only push does not replay old editions or invent a transport receipt',()=>{
 const r=batchRun([['code-change.json',{fixture:true}]]);assert.equal(r.status,0,r.stderr);assert.ok(!r.stdout.includes('STUB-SENT'));assert.match(r.stdout,/Nenhum rascunho alterado/);
});

test('manual path outside known radars is rejected before reading it',()=>{
 const r=run({repository:{private:true,full_name:'5906375/EIAH-NEWS'}},'exports/unknown/2026-12-16.json');assert.notEqual(r.status,0);assert.match(r.stderr,/fora dos radares/);assert.ok(!r.stderr.includes('ENOENT'));
});
