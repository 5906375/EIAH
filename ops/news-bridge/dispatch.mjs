import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
// Bloqueio antes de ler rascunhos ou disponibilizar credenciais ao remetente.
if(event.repository?.private!==true||event.repository?.full_name!=='5906375/EIAH-NEWS')throw Error('Transporte permitido apenas no repositório editorial privado autorizado.');
let files;
if(process.env.GITHUB_EVENT_NAME==='workflow_dispatch')files=[process.env.MANUAL_FILE];
else{
 const base=event.before,head=event.after;
 if(!/^[a-f0-9]{40}$/.test(base||'')||!(/^[a-f0-9]{40}$/).test(head||''))throw Error('Evento de commit inválido.');
 // No primeiro commit use workflow_dispatch para selecionar um arquivo explicitamente.
 if(/^0+$/.test(base))throw Error('Primeiro commit: execute manualmente selecionando o JSON.');
 files=execFileSync('git',['diff','--name-only','--diff-filter=AM','-z',base,head],{encoding:'utf8'}).split('\0').filter(Boolean);
}
const allowed=/^exports\/(preduimp|portos|imobiliario|legal)\/(\d{4}-\d{2}-\d{2})\.json$/;
if(process.env.GITHUB_EVENT_NAME==='workflow_dispatch'&&!allowed.test(files[0]||''))throw Error('Arquivo manual fora dos radares autorizados.');
files=files.filter(f=>allowed.test(f));
if(files.length>10)throw Error('Selecione até 10 arquivos JSON dos radares autorizados.');
// Mudanças no código executam os testes do workflow, sem reenviar edições antigas.
if(!files.length)console.log('Nenhum rascunho alterado; transporte não solicitado.');
// Valide todo o lote antes do primeiro envio, inclusive a correspondência pasta/radar/dia.
const {validate}=await import('./receiver.mjs');
for(const file of files){
 const [,radar,day]=file.match(allowed);
 const p=JSON.parse(readFileSync(file,'utf8'));
 if(p.radar_id!==radar||p.external_id!==radar+':'+day)throw Error('Arquivo incompatível com o radar.');
 validate(p,radar);
}
let failures=0;
for(const file of files){
 const script=join(dirname(fileURLToPath(import.meta.url)),'send-draft.mjs');
 console.log(JSON.stringify({file,radar_id:file.split('/')[1]}));
 try{execFileSync(process.execPath,[script,file],{stdio:'inherit',env:process.env});}
 catch{failures++;console.error('Recebimento não confirmado para '+file);}
}
if(failures)throw Error(failures+' transferência(s) não confirmada(s). Consulte os recibos por arquivo.');
