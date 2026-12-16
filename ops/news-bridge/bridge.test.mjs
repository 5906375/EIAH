import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from './receiver.mjs';
class Binding{
 constructor(){this.db=new DatabaseSync(':memory:');this.db.exec(readFileSync(new URL('./schema-base-test.sql',import.meta.url),'utf8'));this.db.exec(readFileSync(new URL('./migration.sql',import.meta.url),'utf8'));}
 prepare(sql){const db=this.db;const execute=(params=[])=>{const s=db.prepare(sql);if(s.columns().length)return {results:s.all(...params),meta:{changes:db.prepare('SELECT changes() AS n').get().n}};return {results:[],meta:s.run(...params)};};return {bind(...params){return {sql,params,first:async()=>execute(params).results[0]||null,all:async()=>execute(params)};}};}
 async batch(statements){this.db.exec('BEGIN');try{const r=statements.map(({sql,params})=>{const s=this.db.prepare(sql);return s.columns().length?{results:s.all(...params)}:{results:[],meta:s.run(...params)};});this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
}
const key='11'.repeat(32);
const payload=()=>({schema_version:1,radar_id:'preduimp',external_id:'preduimp:2026-12-15',generated_at:'2026-12-15T11:05:00Z',public_sources_only:true,status:'draft',content:{date:'15/12/2026',vertical:'Logística & Comex',title:'TESTE LOCAL — não publicar',summary:'Exemplo exclusivamente de teste.',articles:[{date:'15/12/2026',status:'TESTE LOCAL',title:'Exemplo',body:'Dado fictício apenas para testar importação.',impact:'Não utilizar como notícia.',source:'Fixture de teste',url:'https://www.gov.br/siscomex/pt-br/noticias'}],texts:{Grupos:'TESTE LOCAL — não publicar'}}});
function client(){const env={NEWS_DB:new Binding(),NEWS_IMPORT_KEYS:JSON.stringify({preduimp:key,legal:'22'.repeat(32)})};return {env,db:env.NEWS_DB.db,async send(p=payload(),headers={},method='POST',path='/ingest'){return worker.fetch(new Request('https://inbox.example.test'+path,{method,headers:{'Content-Type':'application/json','X-EIAH-Radar':'preduimp',Authorization:'Bearer '+key,...headers},body:method==='POST'?JSON.stringify(p):undefined}),env);}};}
const count=(c,t)=>c.db.prepare('SELECT count(*) AS n FROM '+t).get().n;
test('only authenticated POST is accepted; fails closed without secrets',async()=>{
 const c=client();assert.equal((await c.send(null,{},'GET')).status,405);assert.equal((await c.send(undefined,{},'POST','/news/admin')).status,404);
 assert.equal((await c.send(undefined,{Authorization:'Bearer '+'33'.repeat(32)})).status,401);
 assert.equal((await c.send(undefined,{'X-EIAH-Radar':'legal'})).status,401);
 delete c.env.NEWS_IMPORT_KEYS;assert.equal((await c.send()).status,503);assert.equal(count(c,'news_editions'),0);
});
test('received content is a private draft with no approval, public copy or session',async()=>{
 const c=client(),r=await c.send();assert.equal(r.status,201);const d=await r.json();assert.ok(d.edition_id);const row=c.db.prepare('SELECT * FROM news_editions').get();
 assert.equal(row.state,'draft');for(const field of ['approval_rev','approved_by','approved_at','approved_targets','public_json','published_at'])assert.equal(row[field],null);
 const event=c.db.prepare('SELECT * FROM news_audit').get();assert.equal(event.actor,'radar:preduimp');assert.equal(event.action,'create');assert.equal(event.targets,'[]');assert.equal(count(c,'news_sessions'),0);
});
test('retries and concurrent requests create a single edition and one audit record',async()=>{
 const c=client();const results=await Promise.all([c.send(),c.send(),c.send()]);assert.ok(results.every(r=>[200,201].includes(r.status)));assert.equal(results.filter(r=>r.status===201).length,1);
 assert.equal(count(c,'news_editions'),1);assert.equal(count(c,'news_audit'),1);assert.equal(count(c,'news_import_receipts'),1);
 const r=await c.send();assert.equal((await r.json()).duplicate,true);
});
test('replay cannot overwrite owner edits or approved/public content',async()=>{
 const c=client();await c.send();c.db.exec("UPDATE news_editions SET content_json='{\"title\":\"human edit\"}',state='published',public_json='{\"title\":\"public\"}',version=9");
 await c.send();assert.equal(c.db.prepare('SELECT version FROM news_editions').get().version,9);
 const altered=payload();altered.content.title='Different';assert.equal((await c.send(altered)).status,409);assert.equal(c.db.prepare('SELECT public_json FROM news_editions').get().public_json,'{"title":"public"}');
});
test('same exact articles on a later day are not imported again',async()=>{
 const c=client();await c.send();const p=payload();p.external_id='preduimp:2026-12-16';p.generated_at='2026-12-16T11:05:00Z';p.content.date='16/12/2026';
 const r=await c.send(p);assert.equal((await r.json()).status,'previously_received');assert.equal(count(c,'news_editions'),1);
});
test('no update registers receipt without inventing an edition',async()=>{
 const c=client(),p=payload();p.status='no_update';p.content=null;assert.equal((await c.send(p)).status,201);assert.equal(count(c,'news_editions'),0);assert.equal(count(c,'news_audit'),0);assert.equal(count(c,'news_import_receipts'),1);
});
test('rejects publication fields, wrong vertical, private links and non-public declarations',async()=>{
 const cases=[p=>p.status='published',p=>p.public_sources_only=false,p=>p.content.vertical='Legal',p=>p.content.public_json='x',p=>p.content.articles[0].url='https://chat.whatsapp.com/private',p=>p.content.articles[0].url='http://www.gov.br',p=>p.content.articles[0].url='https://127.0.0.1/internal',p=>p.generated_at='2026-12-14T11:00:00Z',p=>p.content.date='07/12/2026'];
 for(const mutate of cases){const c=client(),p=payload();mutate(p);assert.equal((await c.send(p)).status,400);assert.equal(count(c,'news_editions'),0);}
});
test('audit failure rolls back edition and receipt together',async()=>{
 const c=client();c.db.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON news_audit BEGIN SELECT RAISE(ABORT,'fixture'); END");assert.equal((await c.send()).status,503);assert.equal(count(c,'news_editions'),0);assert.equal(count(c,'news_import_receipts'),0);
});
test('hourly budget and body size apply without exposing credentials',async()=>{
 const c=client();for(let i=0;i<30;i++)assert.ok((await c.send()).status<300);const r=await c.send();assert.equal(r.status,429);assert.ok(!(await r.text()).includes(key));
 const d=client(),p=payload();p.content.summary='x'.repeat(160000);assert.equal((await d.send(p)).status,413);assert.equal(count(d,'news_editions'),0);
});

const verticals={preduimp:'Logística & Comex',portos:'Portos & Inovação',imobiliario:'Imobiliário',legal:'Legal'};
test('four configured radars create isolated private drafts with their own audit actors',async()=>{
 const c=client();c.env.NEWS_IMPORT_KEYS=JSON.stringify(Object.fromEntries(Object.keys(verticals).map(r=>[r,key])));
 const ids=new Set();
 for(const [radar,vertical] of Object.entries(verticals)){
  const p=payload();p.radar_id=radar;p.external_id=radar+':2026-12-15';p.content.vertical=vertical;
  const r=await c.send(p,{'X-EIAH-Radar':radar});assert.equal(r.status,201);
  const receipt=await r.json();ids.add(receipt.edition_id);
  const row=c.db.prepare('SELECT * FROM news_editions WHERE id=?').get(receipt.edition_id);
  assert.equal(row.state,'draft');assert.equal(JSON.parse(row.content_json).vertical,vertical);
  for(const field of ['approval_rev','approved_by','approved_at','approved_targets','public_json','published_at'])assert.equal(row[field],null);
  assert.equal(c.db.prepare('SELECT actor FROM news_audit WHERE edition_id=?').get(receipt.edition_id).actor,'radar:'+radar);
  assert.equal((await (await c.send(p,{'X-EIAH-Radar':radar})).json()).duplicate,true);
 }
 assert.equal(ids.size,4);assert.equal(count(c,'news_editions'),4);assert.equal(count(c,'news_audit'),4);
});
test('missing radar key and cross-radar payload cannot silently use preduimp scope',async()=>{
 const c=client(),p=payload();p.radar_id='portos';p.external_id='portos:2026-12-15';p.content.vertical=verticals.portos;
 assert.equal((await c.send(p,{'X-EIAH-Radar':'portos'})).status,503);
 assert.equal((await c.send(p)).status,400);assert.equal(count(c,'news_editions'),0);
});
