// Executar apenas em ambiente autorizado com Secret. Não passar chaves no argumento.
import {readFile} from 'node:fs/promises';
import {validate} from './receiver.mjs';
const file=process.argv[2];
if(!file)throw Error('Uso: node send-draft.mjs resultado.json');
const endpoint=new URL(process.env.NEWS_IMPORT_URL||'');
if(endpoint.protocol!=='https:'||endpoint.pathname!=='/ingest'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw Error('Configure NEWS_IMPORT_URL com HTTPS e /ingest.');
const key=process.env.NEWS_IMPORT_KEY;if(!/^[a-f0-9]{64}$/.test(key||''))throw Error('Configure NEWS_IMPORT_KEY no ambiente protegido.');
const payload=JSON.parse(await readFile(file,'utf8'));validate(payload,payload.radar_id);
const r=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'Content-Type':'application/json','X-EIAH-Radar':payload.radar_id,Authorization:'Bearer '+key},body:JSON.stringify(payload)});
let receipt;try{receipt=await r.json();}catch{throw Error('O destino não retornou confirmação JSON.');}
if(!r.ok||receipt.ok!==true||!['draft_received','no_update','previously_received'].includes(receipt.status)||typeof receipt.duplicate!=='boolean'||(receipt.status==='draft_received'&&!/^radar-[a-f0-9]{40}$/.test(receipt.edition_id||'')))throw Error('Importação não confirmada (HTTP '+r.status+').');
console.log(JSON.stringify({status:receipt.status,edition_id:receipt.edition_id,duplicate:receipt.duplicate}));
