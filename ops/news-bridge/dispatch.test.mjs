import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
function run(event){const dir=mkdtempSync(join(tmpdir(),'news-transport-'));try{const path=join(dir,'event.json');writeFileSync(path,JSON.stringify(event));return spawnSync(process.execPath,[fileURLToPath(new URL('./dispatch.mjs',import.meta.url))],{encoding:'utf8',env:{...process.env,GITHUB_EVENT_PATH:path,GITHUB_EVENT_NAME:'workflow_dispatch',MANUAL_FILE:'exports/preduimp/2026-12-15.json',NEWS_IMPORT_KEY:'ab'.repeat(32)}});}finally{rmSync(dir,{recursive:true,force:true});}}
test('public repository cannot read or transmit draft files',()=>{
 const result=run({repository:{private:false,full_name:'5906375/EIAH'}});assert.notEqual(result.status,0);assert.match(result.stderr,/Transporte permitido apenas/);assert.ok(!result.stderr.includes('ENOENT'));assert.ok(!result.stderr.includes('ab'.repeat(32)));
});
test('other private repository also fails closed before opening a draft',()=>{
 const result=run({repository:{private:true,full_name:'example/other'}});assert.notEqual(result.status,0);assert.match(result.stderr,/Transporte permitido apenas/);assert.ok(!result.stderr.includes('ENOENT'));
});

test('authorized EIAH-NEWS private repository reaches file validation',()=>{
 const result=run({repository:{private:true,full_name:'5906375/EIAH-NEWS'}});assert.notEqual(result.status,0);assert.ok(!result.stderr.includes('Transporte permitido apenas'));assert.match(result.stderr,/ENOENT/);assert.ok(!result.stderr.includes('ab'.repeat(32)));
});
