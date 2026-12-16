import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
// Bloqueio antes de ler rascunhos ou disponibilizar credenciais ao remetente.
if(event.repository?.private!==true||event.repository?.full_name!=='5906375/EIAH-News-Editorial')throw Error('Transporte permitido apenas no repositório editorial privado autorizado.');
let files;
if(process.env.GITHUB_EVENT_NAME==='workflow_dispatch')files=[process.env.MANUAL_FILE];
else{
 const base=event.before,head=event.after;
 if(!/^[a-f0-9]{40}$/.test(base||'')||!(/^[a-f0-9]{40}$/).test(head||''))throw Error('Evento de commit inválido.');
 // No primeiro commit use workflow_dispatch para selecionar um arquivo explicitamente.
 if(/^0+$/.test(base))throw Error('Primeiro commit: execute manualmente selecionando o JSON.');
 files=execFileSync('git',['diff','--name-only','--diff-filter=AM','-z',base,head],{encoding:'utf8'}).split('\0').filter(Boolean);
}
files=files.filter(f=>/^exports\/preduimp\/\d{4}-\d{2}-\d{2}\.json$/.test(f));
if(!files.length||files.length>10)throw Error('Selecione de 1 a 10 arquivos JSON do Pré-DUIMP.');
for(const file of files){
 const p=JSON.parse(readFileSync(file,'utf8'));
 if(p.radar_id!=='preduimp'||p.external_id!=='preduimp:'+file.split('/').at(-1).replace('.json',''))throw Error('Arquivo incompatível com o radar.');
 const script=join(dirname(fileURLToPath(import.meta.url)),'send-draft.mjs');
 execFileSync(process.execPath,[script,file],{stdio:'inherit',env:process.env});
}
