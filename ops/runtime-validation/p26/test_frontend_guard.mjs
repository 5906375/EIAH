import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('frontend guard admits the explicit API and rejects other targets before connect',()=>{
 let accepted=0;
 class Socket {connect(){accepted++;return this;}}
 const source=fs.readFileSync(new URL('./frontend-preload.mjs',import.meta.url),'utf8').replace("import net from 'node:net';",'');
 vm.runInNewContext(source,{net:{Socket},Error,Number});
 const s=new Socket();
 s.connect({host:'127.0.0.1',port:8080});
 assert.equal(accepted,1);
 for(const target of [{host:'127.0.0.1',port:5432},{host:'example.invalid',port:443},{path:'/tmp/socket'}]){
  assert.throws(()=>s.connect(target),e=>e.code==='VALIDATION_FRONTEND_TCP_DENIED');
 }
 assert.equal(accepted,1);
});
