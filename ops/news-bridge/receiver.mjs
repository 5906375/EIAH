// EIAH News — entrada de rascunhos. Sem cron, coleta, login ou publicação.
const RADARS={preduimp:'Logística & Comex',portos:'Portos & Inovação',imobiliario:'Imobiliário',legal:'Legal'};
const CHANNELS=['Grupos','LinkedIn','Instagram','TikTok / Reels','YouTube'];
const encoder=new TextEncoder();
class Failure extends Error{constructor(status,message){super(message);this.status=status;}}
const fail=(s,m)=>{throw new Failure(s,m);};
const hash=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(text))),b=>b.toString(16).padStart(2,'0')).join('');
function text(v,max=2000){if(typeof v!=='string'||!v.trim()||v.length>max)fail(400,'Campo textual inválido.');return v.trim();}
function exactKeys(o,keys){if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.includes(k)))fail(400,'Formato não permitido.');}
function isoDay(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail(400,'Data inválida.');return v;}
function dayBR(iso){return iso.slice(8,10)+'/'+iso.slice(5,7)+'/'+iso.slice(0,4);}
function validate(p,radar){
 exactKeys(p,['schema_version','radar_id','external_id','generated_at','public_sources_only','status','content']);
 if(p.schema_version!==1||p.radar_id!==radar||p.public_sources_only!==true)fail(400,'Origem ou escopo inválido.');
 const day=isoDay(text(p.external_id,100).replace(radar+':',''));
 if(p.external_id!==radar+':'+day)fail(400,'Identificador inválido.');
 if(typeof p.generated_at!=='string'||!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(p.generated_at)||!Number.isFinite(Date.parse(p.generated_at)))fail(400,'Horário inválido.');
 const actual=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(p.generated_at));
 if(actual!==day)fail(400,'Data da execução incompatível com o identificador.');
 if(p.status==='no_update'){if(p.content!==null)fail(400,'Sem novidade não deve conter edição.');return {...p,content:null};}
 if(p.status!=='draft')fail(400,'Somente rascunhos são permitidos.');
 const c=p.content;exactKeys(c,['date','vertical','title','summary','articles','texts']);
 if(c.date!==dayBR(day)||c.vertical!==RADARS[radar])fail(400,'Data ou vertical incompatível com o radar.');
 const out={date:c.date,vertical:c.vertical,title:text(c.title,240),summary:text(c.summary,2000),articles:[],texts:{}};
 if(!Array.isArray(c.articles)||c.articles.length<1||c.articles.length>12)fail(400,'Inclua de 1 a 12 notícias.');
 for(const a of c.articles){
  exactKeys(a,['date','status','title','body','impact','source','url']);const article={};
  for(const k of ['date','status','title','body','impact','source','url'])article[k]=text(a[k],k==='body'?6000:2000);
  let u;try{u=new URL(article.url);}catch{fail(400,'Fonte inválida.');}
  if(u.protocol!=='https:'||u.username||u.password||u.port||/^(?:localhost|\d+\.\d+\.\d+\.\d+)$/.test(u.hostname)||u.hostname.includes(':')||!u.hostname.includes('.')||/^(?:chat\.whatsapp\.com|wa\.me|chatgpt\.com)$/.test(u.hostname))fail(400,'Use fontes públicas HTTPS verificáveis.');
  article.url=u.href;out.articles.push(article);
 }
 exactKeys(c.texts,CHANNELS);
 for(const k of CHANNELS)if(c.texts[k]!==undefined)out.texts[k]=text(c.texts[k],15000);
 if(JSON.stringify(out).length>100000)fail(413,'Edição muito grande.');return {...p,content:out};
}
async function auth(request,env){
 let keys;try{keys=JSON.parse(env.NEWS_IMPORT_KEYS);}catch{fail(503,'Entrada não configurada.');}
 const radar=request.headers.get('X-EIAH-Radar');if(!Object.hasOwn(RADARS,radar||''))fail(401,'Autenticação necessária.');
 const expected=keys?.[radar];if(typeof expected!=='string'||!(/^[a-f0-9]{64}$/).test(expected))fail(503,'Entrada não configurada para este radar.');
 const value=request.headers.get('Authorization')||'';const match=value.match(/^Bearer ([a-f0-9]{64})$/);
 if(!match)fail(401,'Autenticação necessária.');
 const [a,b]=await Promise.all([hash(match[1]),hash(expected)]);let different=0;for(let i=0;i<64;i++)different|=a.charCodeAt(i)^b.charCodeAt(i);
 if(different)fail(401,'Autenticação necessária.');return radar;
}
async function body(request){
 if(!request.headers.get('Content-Type')?.startsWith('application/json'))fail(415,'Use JSON.');
 if(+request.headers.get('Content-Length')>150000)fail(413,'Solicitação muito grande.');
 const reader=request.body?.getReader();if(!reader)fail(400,'Corpo ausente.');let size=0,chunks=[];
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>150000){await reader.cancel();fail(413,'Solicitação muito grande.');}chunks.push(value);}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
 try{return JSON.parse(new TextDecoder().decode(bytes));}catch{fail(400,'JSON inválido.');}
}
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
async function importDraft(db,p){
 const fullHash=await hash(JSON.stringify({status:p.status,content:p.content}));
 const existing=await db.prepare('SELECT payload_hash,edition_id FROM news_import_receipts WHERE radar_id=? AND external_id=?').bind(p.radar_id,p.external_id).first();
 if(existing){if(existing.payload_hash!==fullHash)fail(409,'Esta execução já foi recebida com outro conteúdo. Revise no painel.');return {duplicate:true,edition_id:existing.edition_id,status:existing.edition_id?'draft_received':'no_update'};}
 // Dedupe exata de notícias (ordem independente), não de datas de edição ou textos sociais.
 const itemHash=p.content?await hash(JSON.stringify(p.content.articles.map(a=>JSON.stringify(a)).sort())):await hash(p.external_id);
 const id='radar-'+(await hash(p.radar_id+':'+p.external_id)).slice(0,40),event='import-'+id,now=new Date().toISOString();
 const edition=p.content?id:null;
 const statements=[db.prepare('INSERT OR IGNORE INTO news_import_receipts(radar_id,external_id,payload_hash,item_hash,edition_id,received_at) VALUES(?,?,?,?,?,?)').bind(p.radar_id,p.external_id,fullHash,itemHash,edition,now)];
 if(p.content){
  statements.push(db.prepare(`INSERT OR IGNORE INTO news_editions(id,content_json,revision,version,state,approval_rev,approved_by,approved_at,approved_targets,public_json,published_at,mutation_id,updated_at)
   SELECT ?,?,1,1,'draft',NULL,NULL,NULL,NULL,NULL,NULL,?,? WHERE EXISTS(SELECT 1 FROM news_import_receipts WHERE radar_id=? AND external_id=? AND payload_hash=? AND edition_id=?)`).bind(id,JSON.stringify(p.content),event,now,p.radar_id,p.external_id,fullHash,id));
  statements.push(db.prepare(`INSERT OR IGNORE INTO news_audit(event_id,edition_id,revision,action,actor,occurred_at,content_hash,targets)
   SELECT ?,id,1,'create',?,updated_at,?,'[]' FROM news_editions WHERE id=? AND mutation_id=?`).bind(event,'radar:'+p.radar_id,await hash(JSON.stringify(p.content)),id,event));
 }
 const committed=await db.batch(statements);
 const receipt=await db.prepare('SELECT payload_hash,edition_id FROM news_import_receipts WHERE radar_id=? AND external_id=?').bind(p.radar_id,p.external_id).first();
 if(!receipt){const prior=await db.prepare('SELECT edition_id FROM news_import_receipts WHERE radar_id=? AND item_hash=?').bind(p.radar_id,itemHash).first();if(prior)return {duplicate:true,edition_id:prior.edition_id,status:'previously_received'};fail(503,'Recebimento não confirmado.');}
 if(receipt.payload_hash!==fullHash)fail(409,'Esta execução já foi recebida com outro conteúdo. Revise no painel.');
 return {duplicate:committed[0].meta.changes!==1,edition_id:receipt.edition_id,status:edition?'draft_received':'no_update'};
}
async function handle(request,env={}){
 try{
  const url=new URL(request.url);if(url.pathname!=='/ingest')return json({error:'Não encontrado.'},404);
  if(request.method!=='POST')return json({error:'Método não permitido.'},405);
  if(url.protocol!=='https:')fail(400,'HTTPS obrigatório.');
  const radar=await auth(request,env);
  if(!env.NEWS_DB)fail(503,'Banco não configurado.');
  const db=env.NEWS_DB.withSession?env.NEWS_DB.withSession('first-primary'):env.NEWS_DB;
  // Orçamento por radar, reservado antes da leitura/gravação. Sem login ou dados pessoais.
  const now=Math.floor(Date.now()/1000);
  const rate=await db.prepare(`INSERT INTO news_import_limits(radar_id,attempts,reset_at) VALUES(?,1,?) ON CONFLICT(radar_id) DO UPDATE SET attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END,reset_at=CASE WHEN reset_at<=? THEN ? ELSE reset_at END WHERE reset_at<=? OR attempts<30 RETURNING attempts`).bind(radar,now+3600,now,now,now+3600,now).all();
  if(!rate.results?.length)fail(429,'Limite temporário de importações atingido.');
  const p=validate(await body(request),radar);const result=await importDraft(db,p);return json({ok:true,...result},result.duplicate?200:201);
 }catch(e){return json({error:e instanceof Failure?e.message:'Não foi possível confirmar a importação. Nenhuma publicação foi solicitada.'},e instanceof Failure?e.status:503);}
}
export {handle,validate,importDraft};
export default {fetch:handle};
