// Real React StrictMode/launcher over Vite; every API is synthetic and all foreign hosts are blocked.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {randomBytes} from 'node:crypto';
const base='http://127.0.0.1:5173';
// Offline validation loads real build bytes through request interception; no HTTP server or P2.6 process is started.
const offlineArg=process.argv.find(arg=>arg.startsWith('--offline-build='));
const offlineBuild=offlineArg?resolve(offlineArg.slice('--offline-build='.length)):null;
async function offlineAsset(route,url){
 const asset=resolve(offlineBuild,'.'+decodeURIComponent(url.pathname));
 if(asset!==offlineBuild&&!asset.startsWith(offlineBuild+sep))return route.abort();
 const ext=extname(asset),types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
 try{return await route.fulfill({body:await readFile(ext?asset:resolve(offlineBuild,'index.html')),contentType:types[ext]||'text/html'});}
 catch{return route.fulfill({status:404,body:'Synthetic offline asset unavailable'});}
}
const root='ops/evidence/latest/front-door-conversation-options-p313-2026-12-14/after';
const id=new Date().toISOString().replace(/[-:.]/g,'')+'-'+randomBytes(3).toString('hex');
const out=`${root}/browser-runs/${id}`;
await mkdir(out,{recursive:true,mode:0o700});
const ownerA={userId:'synthetic-user-A',tenantId:'synthetic-tenant-A',workspaceId:'synthetic-workspace-A'};
const legacyKey=o=>`eiah:chat:${o.tenantId}:${o.workspaceId}:EIAH:default`;
const key=o=>`${legacyKey(o)}:owner:${encodeURIComponent(JSON.stringify([o.userId,o.tenantId,o.workspaceId]))}`;
const metadata=(owner,name)=>({version:'eiah.user-presentation.v1',...owner,fullName:name,organizationName:'Organização Sintética',workspaceName:'Workspace Sintético'});
const initialSession=(owner,name)=>({...owner,token:'synthetic-fixture-only',activeDomain:'core',availableDomains:['core'],roles:[],entitlements:{},branding:{brandName:'Organização Sintética',workspaceLabel:'Workspace Sintético'},experience:{roleProfile:'workspace_member',primaryNavigation:[],landingPath:'/app/chat'},presentationIdentity:metadata(owner,name)});
const results=[];const allRequests=[];const foreignAttempts=[];const errors=[];let pageForFailure;
const browser=await chromium.launch({headless:true});
async function open({width=1440,name='Ana Exemplo',owner=ownerA,history=null,legacy=null,hour=9,profileReady=true,serverOwner=owner,contextWait=null,touch=false}={}){
 const context=await browser.newContext({viewport:{width,height:900},hasTouch:touch,isMobile:touch,timezoneId:'America/Sao_Paulo'});
 const page=await context.newPage();pageForFailure=page;
 const state={session:initialSession(serverOwner,name),requests:[],foreignBlocked:[],errors:[]};
 page.on('pageerror',e=>{state.errors.push(e.message);errors.push(e.message);});
 await page.clock.setFixedTime(new Date(`2026-12-14T${String(hour).padStart(2,'0')}:00:00-03:00`));
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(!['127.0.0.1','localhost'].includes(url.hostname)||!['5173',''].includes(url.port)){state.foreignBlocked.push(url.hostname);foreignAttempts.push({hostname:url.hostname});return route.abort();}
  if(!url.pathname.startsWith('/api/'))return offlineBuild?offlineAsset(route,url):route.continue();
  const event={method:req.method(),path:url.pathname};state.requests.push(event);allRequests.push(event);
  if(req.method()==='GET'&&url.pathname.endsWith('/session/context')){if(contextWait)await contextWait;return route.fulfill({json:{ok:true,data:state.session}});}
  if(req.method()==='GET'&&url.pathname.endsWith('/agents'))return route.fulfill({json:{ok:true,items:[]}});
  if(req.method()==='GET'&&url.pathname.endsWith('/profile/me'))return route.fulfill({json:{ok:true,data:{fullName:state.session.presentationIdentity.fullName,tenant:{id:state.session.tenantId,name:'Organização Sintética'},workspace:{id:state.session.workspaceId,name:'Workspace Sintético'}}}});
  if(req.method()==='POST'&&url.pathname.startsWith('/helpdesk/'))return route.fulfill({json:{ok:true,data:{id:'synthetic-help'}}});
  return route.fulfill({status:req.method()==='GET'?200:403,json:{ok:false,items:[],data:null,error:{code:'SYNTHETIC_UNAVAILABLE'}}});
 });
 await context.addInitScript(({session,history,legacy,legacyKey,newKey,profileReady})=>{
  window.__receptionUnhandled=[];window.addEventListener('unhandledrejection',event=>window.__receptionUnhandled.push(String(event.reason?.name||'UnhandledRejection')));
  localStorage.setItem('eiah_token',session.token);localStorage.setItem('tenant_id',session.tenantId);localStorage.setItem('workspace_id',session.workspaceId);localStorage.setItem('user_id',session.userId);
  if(!sessionStorage.getItem('p31-fixture-initialized')){
   if(history)sessionStorage.setItem(newKey,JSON.stringify(history));
   if(legacy)sessionStorage.setItem(legacyKey,legacy);
   sessionStorage.setItem('p31-fixture-initialized','1');
  }
  // Fixture represents profile already read elsewhere. It does not authenticate or call a real API.
  if(profileReady)Object.defineProperty(window,'updateSession',{configurable:true,set(fn){
   Object.defineProperty(window,'updateSession',{configurable:true,writable:true,value:fn});fn({presentationIdentity:session.presentationIdentity});
  }});
 },{session:initialSession(owner,name),history,legacy,legacyKey:legacyKey(owner),newKey:key(owner),profileReady});
 await page.goto(base+'/app/chat',{waitUntil:contextWait?'domcontentloaded':'networkidle'});
 await page.getByTestId('launcher-conversation-surface').waitFor();
 await page.waitForFunction(user=>window.getSessionState?.().userId===user,owner.userId);
 return{context,page,state,greeting:page.locator('[data-message-id="assistant-eiah-reception-v1"]')};
}
async function ready(c){await c.greeting.waitFor();await assert.doesNotReject(()=>c.page.waitForFunction(()=>document.querySelectorAll('[data-message-id="assistant-eiah-reception-v1"]').length===1));assert.equal(c.state.errors.length,0);}
async function snapshot(page,owner){return page.evaluate(k=>sessionStorage.getItem(k),key(owner));}
async function completedTurn(c){
 await c.page.waitForFunction(k=>{
  const history=JSON.parse(sessionStorage.getItem(k)||'null');
  const replies=history?.messages?.filter(m=>m.role==='assistant'&&m.id!=='assistant-eiah-reception-v1');
  return replies?.length===1&&replies.every(m=>m.status==='done'&&m.content.length>30);
 },key(ownerA));
 await c.page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-eiah-reception-option="true"]')).some(n=>!n.disabled));
}
async function newConversation(c){
 const action=c.page.getByRole('button',{name:'Nova conversa',exact:true});
 if(!await action.isVisible())await c.page.getByRole('button',{name:/^Painel do workspace/}).click();
 await action.click();await ready(c);
}
async function switchTo(c,next){c.state.session=next;await c.page.evaluate(v=>window.updateSession(v),next);await c.page.waitForFunction(user=>window.getSessionState?.().presentationIdentity?.userId===user,next.userId);}
async function lateOpen(options={}){
 let release;const pending=new Promise(resolve=>{release=resolve;});
 const c=await open({...options,profileReady:false,contextWait:pending});
 assert.equal(await c.greeting.count(),0);release();await ready(c);
 assert.equal(c.state.requests.filter(r=>r.path.endsWith('/profile/me')).length,0);
 return c;
}
const receptionLabels=['Conhecer a EIAH','Como funciona a plataforma?','Explorar soluções para minha atividade'];
async function visibleTurn(c,sent,filename,owner=ownerA,historicalUsers=0){
 await c.page.waitForFunction(({k,count})=>{
  const h=JSON.parse(sessionStorage.getItem(k)||'null');const a=h?.messages?.filter(m=>m.role==='assistant'&&m.id!=='assistant-eiah-reception-v1');
  return a?.length===count&&a.every(m=>m.status==='done'&&m.content.length>50);
 },{k:key(owner),count:sent.length});
 await c.page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-eiah-reception-option="true"]')).every(n=>!n.disabled));
 const history=JSON.parse(await snapshot(c.page,owner));
 const turns=history.messages.filter(m=>m.id!=='assistant-eiah-reception-v1'&&m.role!=='system').slice(historicalUsers);
 assert.deepEqual(turns.map(m=>m.role),sent.flatMap(()=>['user','assistant']));
 assert.deepEqual(turns.filter(m=>m.role==='user').map(m=>m.content),sent);
 assert.equal(await c.page.locator('[data-message-role="user"]').count(),sent.length+historicalUsers);
 assert.equal(await c.page.locator('[data-message-id^="assistant-"]').count(),sent.length+1);
 const domOrder=await c.page.getByTestId('launcher-conversation-surface').locator('[data-message-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.messageId));
 const expectedOrder=history.messages.filter(m=>m.role!=='system'||m.id.startsWith('system-identity')).map(m=>m.id);
 assert.deepEqual(domOrder,expectedOrder);
 const assistant=turns.at(-1);assert.equal(assistant.presentationSnapshot.snapshotVersion,'v1');
 const response=c.page.locator(`[data-message-id="${assistant.id}"]`);const text=await response.locator('.prose').innerText();
 const label=sent.at(-1);
 if(label===receptionLabels[0]){assert.match(text,/Sou o EIAH/);assert.match(text,/Como a plataforma EIAH se organiza/);assert.match(text,/contexto/);}
 if(label===receptionLabels[1]){assert.match(text,/menu principal/);for(const area of ['Runs','Chat','Billing','Perfil'])assert.ok(text.includes(area));}
 if(label===receptionLabels[2])assert.match(text,/Qual é sua atividade e o que você gostaria de resolver ou melhorar\?/);
 await c.page.waitForFunction(id=>{
  const el=document.querySelector(`[data-message-id="${id}"] .prose`),v=document.querySelector('[data-testid="launcher-conversation-surface"]');
  if(!el||!v)return false;const r=el.getBoundingClientRect(),b=v.getBoundingClientRect();
  const intersection=Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top);
  // A tall response cannot fit in one viewport. Require its beginning automatically aligned, allowing existing container padding,
  // then verify BOTH ends remain reachable below. Short responses retain the previous full-visibility assertion.
  return r.height>b.height ? r.top>=b.top-3&&r.top<=b.top+16&&intersection>=b.height-16 : intersection>=r.height-3;
 },assistant.id);
 const geometry=await response.locator('.prose').evaluate(el=>{
  const r=el.getBoundingClientRect(),v=el.closest('[data-testid="launcher-conversation-surface"]').getBoundingClientRect(),style=getComputedStyle(el);
  return {body:{top:r.top,bottom:r.bottom,width:r.width,height:r.height},viewport:{top:v.top,bottom:v.bottom,height:v.height},visibleHeight:Math.max(0,Math.min(r.bottom,v.bottom)-Math.max(r.top,v.top)),display:style.display,visibility:style.visibility,opacity:style.opacity,internalClipping:el.scrollHeight>el.clientHeight+1};
 });
 assert.ok(geometry.body.height>40&&geometry.body.width>100);assert.equal(geometry.visibility,'visible');assert.notEqual(geometry.display,'none');assert.equal(geometry.internalClipping,false);
 if(geometry.body.height>geometry.viewport.height){
  assert.ok(geometry.body.top>=geometry.viewport.top-3&&geometry.body.top<=geometry.viewport.top+16);
  assert.ok(geometry.visibleHeight>=geometry.viewport.height-16);
 }else assert.ok(geometry.visibleHeight>=geometry.body.height-3);
 assert.deepEqual(await c.page.evaluate(()=>window.__receptionUnhandled),[]);assert.deepEqual(c.state.errors,[]);
 await c.page.screenshot({path:`${out}/${filename}.png`,fullPage:true});
 if(geometry.body.height>geometry.viewport.height){
  await response.locator('.prose').evaluate(el=>el.scrollIntoView({block:'start'}));
  assert.ok(await response.locator('.prose').evaluate(el=>{const r=el.getBoundingClientRect(),v=el.closest('[data-testid=launcher-conversation-surface]').getBoundingClientRect();return r.top>=v.top-3&&r.top<=v.top+16;}));
  await c.page.screenshot({path:`${out}/${filename}-start.png`,fullPage:true});
  await response.locator('.prose').evaluate(el=>el.scrollIntoView({block:'end'}));
  assert.ok(await response.locator('.prose').evaluate(el=>{const r=el.getBoundingClientRect(),v=el.closest('[data-testid=launcher-conversation-surface]').getBoundingClientRect();return r.bottom<=v.bottom+3&&r.bottom>=v.bottom-16;}));
  await c.page.screenshot({path:`${out}/${filename}-end.png`,fullPage:true});
 }
 await writeFile(`${out}/${filename}.json`,JSON.stringify({information_class:'INTERNAL',identity_confirmed_after_mount:true,specialists:0,entitlements:{},label,userMessage:turns.at(-2).content,assistantMessage:assistant.content,presentationSnapshot:assistant.presentationSnapshot,renderedText:text,geometry,order:turns.map(m=>({id:m.id,role:m.role})),domOrder,all_reception_options_reenabled:true,no_unhandled_rejection:true},null,2),{flag:'wx',mode:0o600});
 return history;
}
try{
 if(!process.argv.includes('--recovery-only')&&!process.argv.includes('--acceptance-only')&&!process.argv.includes('--guidance-only')){
 for(const width of [320,375,390,768,1024,1366,1440]){
  const legacy=JSON.stringify({messages:[{id:'unowned-old',role:'user',content:'Conversa legada sintética sem autoria'}],runId:null});
  const c=await open({width,legacy});await ready(c);
  assert.match(await c.greeting.innerText(),/Bom dia, Ana! Boas-vindas à EIAH/);
  assert.match(await c.greeting.innerText(),/Organização Sintética/);
  assert.equal(await c.page.getByRole('button',{name:'Conhecer a EIAH',exact:true}).count(),1);
  assert.equal(await c.page.getByRole('button',{name:'Como funciona a plataforma?',exact:true}).count(),1);
  assert.equal(await c.page.getByRole('button',{name:'Explorar soluções para minha atividade',exact:true}).count(),1);
  assert.equal(await c.page.evaluate(k=>sessionStorage.getItem(k),legacyKey(ownerA)),legacy);
  assert.equal(c.state.requests.filter(x=>x.path.endsWith('/profile/me')).length,0);
  assert.equal(await c.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  const geometry=await c.page.locator('[data-eiah-reception-option="true"]').evaluateAll(nodes=>nodes.map(n=>{
   const r=n.getBoundingClientRect(),s=getComputedStyle(n);
   return{x:r.x,y:r.y,width:r.width,height:r.height,radius:s.borderTopLeftRadius,border:s.borderTopWidth,align:s.textAlign,fontSize:s.fontSize,whiteSpace:s.whiteSpace};
  }));
  await writeFile(`${out}/geometry-${width}.json`,JSON.stringify({width,geometry},null,2),{flag:'wx',mode:0o600});
  assert.equal(geometry.length,3);
  for(const g of geometry){assert.ok(g.width<=420.1);assert.ok(g.height>=40&&g.height<=72);assert.equal(g.radius,'6px');assert.equal(g.border,'1px');assert.equal(g.align,'left');assert.equal(g.whiteSpace,'normal');}
  for(let i=1;i<geometry.length;i++){assert.ok(Math.abs(geometry[i].width-geometry[0].width)<1);assert.ok(Math.abs(geometry[i].x-geometry[0].x)<1);assert.ok(Math.abs(geometry[i].y-geometry[i-1].y-geometry[i-1].height-6)<1);}
  assert.equal(await c.greeting.getByText('Quer aprofundar algo?',{exact:true}).count(),0);
  assert.equal(await c.greeting.getByText('Por onde gostaria de começar?',{exact:true}).count(),1);
  const first=c.page.locator('[data-eiah-reception-option="true"]').first();
  const normal=await first.evaluate(n=>getComputedStyle(n).backgroundColor);await first.hover();
  await c.page.waitForFunction(before=>getComputedStyle(document.querySelector('[data-eiah-reception-option="true"]')).backgroundColor!==before,normal);
  await c.page.mouse.move(0,0);
  await c.page.screenshot({path:`${out}/reception-${width}.png`,fullPage:true});
  const before=await snapshot(c.page,ownerA);await c.page.reload({waitUntil:'networkidle'});await ready(c);
  assert.equal(await snapshot(c.page,ownerA),before);assert.equal(await c.greeting.count(),1);
  await c.page.clock.setFixedTime(new Date('2026-12-14T14:00:00-03:00'));
  await newConversation(c);
  await c.page.waitForFunction(()=>document.querySelector('[data-message-id="assistant-eiah-reception-v1"]')?.textContent.includes('Boa tarde'));
  assert.equal(await c.page.evaluate(k=>sessionStorage.getItem(k),legacyKey(ownerA)),legacy);
  results.push({scenario:'automatic greeting, StrictMode, refresh, new conversation, legacy preservation, no specialists, responsive width',width,status:'PASS',profile_requests_on_reception:0,legacy_bytes_unchanged:true});
  await c.context.close();
 }
 {
  const c=await open({name:''});await ready(c);
  await c.page.waitForFunction(()=>document.querySelector('[data-message-id="assistant-eiah-reception-v1"]')?.textContent.startsWith('Bom dia!'));
  assert.doesNotMatch(await c.greeting.innerText(),/undefined|synthetic-user|@/);
  results.push({scenario:'no name available; neutral greeting',status:'PASS'});await c.context.close();
 }
 {
  const history={owner:ownerA,messages:[{id:'old-user',role:'user',content:'Pergunta histórica sintética',status:'done'},{id:'old-reply',role:'assistant',content:'Resposta histórica preservada',status:'done'}],runId:null,tracking:null};
  const c=await open({history});await c.page.getByText('Resposta histórica preservada',{exact:true}).waitFor();
  assert.equal(await c.greeting.count(),0);assert.deepEqual(JSON.parse(await snapshot(c.page,ownerA)),history);
  await c.page.reload({waitUntil:'networkidle'});await c.page.getByText('Resposta histórica preservada',{exact:true}).waitFor();assert.equal(await c.greeting.count(),0);
  results.push({scenario:'owned historical conversation and return preserved without inserting reception',status:'PASS'});await c.context.close();
 }
 {
  const c=await open();await ready(c);const original=await snapshot(c.page,ownerA);
  const ownerB={...ownerA,userId:'synthetic-user-B'};const b=initialSession(ownerB,'Bia Exemplo');b.token='synthetic-session-B';
  await switchTo(c,b);await ready(c);await c.page.waitForFunction(()=>document.querySelector('[data-message-id="assistant-eiah-reception-v1"]')?.textContent.includes('Bia'));
  assert.doesNotMatch(await c.greeting.innerText(),/Ana/);assert.equal(await snapshot(c.page,ownerA),original);
  await switchTo(c,initialSession(ownerA,'Ana Exemplo'));await ready(c);await c.page.waitForFunction(()=>document.querySelector('[data-message-id="assistant-eiah-reception-v1"]')?.textContent.includes('Ana'));
  assert.equal(await snapshot(c.page,ownerA),original);
  for(const changed of [{...ownerA,workspaceId:'synthetic-workspace-B'},{...ownerA,tenantId:'synthetic-tenant-B',workspaceId:'synthetic-workspace-C'}]){
   await switchTo(c,initialSession(changed,'Cris Exemplo'));await ready(c);await c.page.waitForFunction(()=>document.querySelector('[data-message-id="assistant-eiah-reception-v1"]')?.textContent.includes('Cris'));
   assert.equal(await snapshot(c.page,ownerA),original);assert.ok(await snapshot(c.page,changed));
  }
  results.push({scenario:'identity/tenant/workspace change and return, with original history unchanged',status:'PASS'});await c.context.close();
 }
 {
  const legacy=JSON.stringify({owner:ownerA,messages:[{id:'old-label-only',role:'user',content:'Legado com rótulo de autoria não comprovado'}],runId:null});
  const c=await open({legacy});await ready(c);
  assert.equal(await c.page.locator('[data-message-id="old-label-only"]').count(),0);
  assert.equal(await c.page.evaluate(k=>sessionStorage.getItem(k),legacyKey(ownerA)),legacy);
  results.push({scenario:'shared legacy owner label is not auto-adopted; original bytes retained',status:'PASS'});await c.context.close();
 }
 {
  const c=await open();await ready(c);const raw=JSON.parse(await snapshot(c.page,ownerA));
  raw.messages[0].content+='\n\nPor onde gostaria de começar?';const original=JSON.stringify(raw);
  await c.page.evaluate(({k,raw})=>sessionStorage.setItem(k,raw),{k:key(ownerA),raw:original});
  await c.page.reload({waitUntil:'networkidle'});await ready(c);
  assert.equal((await c.greeting.innerText()).match(/Por onde gostaria de começar\?/g)?.length,1);
  assert.equal(await snapshot(c.page,ownerA),original);
  assert.equal(await c.page.locator('[data-eiah-reception-option="true"]').count(),3);
  results.push({scenario:'frozen P3.1 reception keeps original bytes and presents the question once',status:'PASS'});await c.context.close();
 }
 for(const label of ['Conhecer a EIAH','Como funciona a plataforma?','Explorar soluções para minha atividade']){
  const c=await open();await ready(c);
  const composer=c.page.locator('.front-door-composer textarea').last();const draft='Rascunho sintético ainda não enviado';
  await composer.fill(draft);
  await c.page.getByRole('button',{name:label,exact:true}).click();
  assert.equal(await composer.inputValue(),draft);
  await c.page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-message-id^="assistant-"]:not([data-message-id="assistant-eiah-reception-v1"])')).some(n=>n.textContent.length>30));
  await completedTurn(c);
  assert.equal(await composer.inputValue(),draft);
  assert.equal(await c.page.locator('[data-message-role="user"]').count(),1);
  assert.equal(await c.page.locator('[data-message-role="user"]').innerText(),label);
  assert.equal(await c.page.locator('[data-message-id^="assistant-"]').count(),2);
  assert.equal(await c.page.getByRole('button',{name:label,exact:true}).isDisabled(),false);
  const response=c.page.locator('[data-message-id^="assistant-"]:not([data-message-id="assistant-eiah-reception-v1"])').first();
  await c.page.screenshot({path:`${out}/choice-${['Conhecer a EIAH','Como funciona a plataforma?','Explorar soluções para minha atividade'].indexOf(label)+1}.png`,fullPage:true});
  const text=await response.innerText();
  if(label==='Conhecer a EIAH')assert.match(text,/Como a plataforma EIAH se organiza/);
  if(label==='Como funciona a plataforma?')assert.match(text,/menu principal/);
  if(label==='Explorar soluções para minha atividade')assert.match(text,/objetivo principal/);
  const generic=response.getByRole('button').first();assert.ok(await generic.count());
  const auto=await generic.getAttribute('data-option-interaction')==='informational_turn';
  const nextLabel=await generic.locator('span').first().innerText().catch(()=>generic.innerText());
  await generic.click();
  if(auto){await visibleTurn(c,[label,nextLabel],`continued-${receptionLabels.indexOf(label)}`);assert.equal(await composer.inputValue(),draft);}
  else{assert.equal(await composer.inputValue(),nextLabel);assert.equal(await c.page.locator('[data-message-role="user"]').count(),1);}
  assert.ok(await response.getByText('Quer aprofundar algo?',{exact:true}).count());
  const persisted=await snapshot(c.page,ownerA);await c.page.reload({waitUntil:'networkidle'});await ready(c);
  assert.equal(await snapshot(c.page,ownerA),persisted);
  assert.equal(await c.page.locator('[data-message-role="user"]').count(),auto?2:1);
  assert.equal(await c.page.locator('[data-message-id^="assistant-"]').count(),auto?3:2);
  results.push({scenario:'single-click canonical turn; classified continuation auto-sends, unclassified remains manual; draft/history stable',label,status:'PASS'});await c.context.close();
 }
 {
  const c=await open();await ready(c);
  const composer=c.page.locator('.front-door-composer textarea').last();await composer.fill('Rascunho preservado em concorrência');
  await c.page.evaluate(()=>{
   const b=document.querySelectorAll('[data-eiah-reception-option="true"]');
   b[0].dispatchEvent(new MouseEvent('click',{bubbles:true}));
   b[0].dispatchEvent(new MouseEvent('click',{bubbles:true}));
   b[1].dispatchEvent(new MouseEvent('click',{bubbles:true}));
   document.querySelector('[data-front-door-send="true"]').dispatchEvent(new MouseEvent('click',{bubbles:true}));
  });
  await completedTurn(c);
  assert.equal(await composer.inputValue(),'Rascunho preservado em concorrência');
  assert.equal(await c.page.locator('[data-message-role="user"]').count(),1);
  assert.equal(await c.page.locator('[data-message-role="user"]').innerText(),'Conhecer a EIAH');
  await newConversation(c);
  assert.equal(await c.page.getByRole('button',{name:'Conhecer a EIAH',exact:true}).isEnabled(),true);
  await c.page.getByRole('button',{name:'Conhecer a EIAH',exact:true}).click();
  await completedTurn(c);
  assert.equal(await c.page.locator('[data-message-role="user"]').count(),1);
  results.push({scenario:'synchronous duplicate, concurrent other choice and manual send suppressed; StrictMode; draft retained; new conversation resets dispatch',status:'PASS'});await c.context.close();
 }
 {
  const c=await open();await ready(c);const buttons=c.page.locator('[data-eiah-reception-option="true"]');
  await buttons.nth(0).focus();await c.page.keyboard.press('Tab');assert.equal(await buttons.nth(1).evaluate(n=>n===document.activeElement),true);
  const focusStyle=await buttons.nth(1).evaluate(n=>({visible:n.matches(':focus-visible'),shadow:getComputedStyle(n).boxShadow}));assert.ok(focusStyle.visible);assert.notEqual(focusStyle.shadow,'none');
  await c.page.screenshot({path:`${out}/keyboard-focus.png`,fullPage:true});
  await c.page.keyboard.press('Enter');
  await completedTurn(c);
  assert.equal(await c.page.locator('[data-message-role="user"]').innerText(),'Como funciona a plataforma?');
  results.push({scenario:'keyboard tab order, visible focus, Enter activates one informational choice',status:'PASS'});await c.context.close();
 }
 {
  const c=await open();await ready(c);await c.page.locator('[data-eiah-reception-option="true"]').nth(2).focus();await c.page.keyboard.press('Space');
  await completedTurn(c);
  assert.equal(await c.page.locator('[data-message-role="user"]').innerText(),'Explorar soluções para minha atividade');
  results.push({scenario:'Space activates one informational choice',status:'PASS'});await c.context.close();
 }

 {
  let release;const pending=new Promise(resolve=>{release=resolve;});
  const history={owner:ownerA,messages:[{id:'private-A',role:'assistant',content:'Histórico privado sintético de A',status:'done'}],runId:null,tracking:null};
  const serverOwner={...ownerA,userId:'synthetic-user-server-B'};
  const c=await open({history,profileReady:false,serverOwner,contextWait:pending});
  assert.equal(await c.page.locator('[data-message-id="private-A"]').count(),0);
  assert.equal(await c.greeting.count(),0);const original=await snapshot(c.page,ownerA);
  release();await c.page.waitForFunction(id=>window.getSessionState?.().userId===id,serverOwner.userId);await ready(c);
  assert.equal(await c.page.locator('[data-message-id="private-A"]').count(),0);
  assert.equal(await snapshot(c.page,ownerA),original);
  results.push({scenario:'stale persisted user id cannot expose history while server identity is pending or differs',status:'PASS'});await c.context.close();
 }
 }
 if(!process.argv.includes('--recovery-only')&&!process.argv.includes('--guidance-only')){
 // Acceptance: real session lifecycle, no preloaded presentation profile and no specialist catalogue.
 for(const [index,label] of receptionLabels.entries()){
  const c=await lateOpen();const composer=c.page.locator('.front-door-composer textarea').last();await composer.fill('Rascunho sintético preservado');
  await c.page.getByRole('button',{name:label,exact:true}).click();
  await visibleTurn(c,[label],`late-choice-${index+1}`);
  assert.equal(await composer.inputValue(),'Rascunho sintético preservado');
  const before=await snapshot(c.page,ownerA);await c.page.reload({waitUntil:'networkidle'});await ready(c);assert.equal(await snapshot(c.page,ownerA),before);
  results.push({scenario:'late server identity, fresh workspace, individual one-click answer visible and semantic',label,status:'PASS'});await c.context.close();
 }
 for(const width of [390,1440]){
  const c=await lateOpen({width});const sent=[];const composer=c.page.locator('.front-door-composer textarea').last();await composer.fill('Rascunho da sequência sintética');
  for(const [index,label] of receptionLabels.entries()){
   await c.page.getByRole('button',{name:label,exact:true}).click();sent.push(label);
   await visibleTurn(c,sent,`late-sequence-${width}-${index+1}`);
   assert.equal(await composer.inputValue(),'Rascunho da sequência sintética');
  }
  // Returning to an initial option preserves the entire conversation; it is not permanently disabled.
  await c.page.getByRole('button',{name:receptionLabels[0],exact:true}).click();sent.push(receptionLabels[0]);
  await visibleTurn(c,sent,`late-sequence-${width}-reuse`);
  const original=await snapshot(c.page,ownerA);await c.page.reload({waitUntil:'networkidle'});await ready(c);assert.equal(await snapshot(c.page,ownerA),original);
  results.push({scenario:'late identity, all three choices sequentially visible in order, reselect after response, history retained',width,status:'PASS'});await c.context.close();
 }
 {
  const c=await lateOpen();await c.page.getByRole('button',{name:receptionLabels[0],exact:true}).click();
  await visibleTurn(c,[receptionLabels[0]],'late-user-A');const original=await snapshot(c.page,ownerA);
  const ownerB={...ownerA,userId:'synthetic-user-B'};const next=initialSession(ownerB,'Bia Exemplo');next.token='synthetic-session-B';
  await switchTo(c,next);await ready(c);await c.page.getByRole('button',{name:receptionLabels[1],exact:true}).click();
  await visibleTurn(c,[receptionLabels[1]],'after-user-scope-change',ownerB);
  assert.equal(await snapshot(c.page,ownerA),original);
  results.push({scenario:'typing callback follows confirmed user-scope change; prior history remains isolated',status:'PASS'});await c.context.close();
 }
 }
 if(!process.argv.includes('--guidance-only')){
  const c=await lateOpen();const failed=JSON.parse(await snapshot(c.page,ownerA));
  failed.messages.push(...receptionLabels.map((label,i)=>({id:`synthetic-orphan-${i}`,role:'user',content:label})));
  const original=JSON.stringify(failed);await c.page.evaluate(({k,raw})=>sessionStorage.setItem(k,raw),{k:key(ownerA),raw:original});
  await c.page.reload({waitUntil:'networkidle'});await ready(c);assert.equal(await snapshot(c.page,ownerA),original);
  assert.equal(await c.page.locator('[data-eiah-reception-option="true"]:disabled').count(),0);
  const sent=[];
  for(const [i,label] of receptionLabels.entries()){
   await c.page.getByRole('button',{name:label,exact:true}).click();sent.push(label);
   const history=await visibleTurn(c,sent,`recovered-history-${i+1}`,ownerA,3);
   assert.deepEqual(history.messages.slice(0,failed.messages.length),failed.messages);
  }
  results.push({scenario:'existing three unanswered selections preserved; retry each option yields visible answer without reset or automatic replay',status:'PASS'});await c.context.close();
 }

 if(!process.argv.includes('--acceptance-only')&&!process.argv.includes('--recovery-only')){
 async function lastResponse(c,owner=ownerA){const h=JSON.parse(await snapshot(c.page,owner));return c.page.locator(`[data-message-id="${h.messages.at(-1).id}"]`);}
 async function groupGeometry(c,group,width,name,touch=false){
  await group.scrollIntoViewIfNeeded();
  const data=await group.evaluate(g=>{
   const r=g.getBoundingClientRect();return {width:r.width,heading:g.firstElementChild.textContent,options:[...g.querySelectorAll('button')].map(b=>{
    const r=b.getBoundingClientRect(),s=getComputedStyle(b);return {x:r.x,y:r.y,width:r.width,height:r.height,border:s.borderTopWidth,radius:s.borderTopLeftRadius,align:s.textAlign,paddingLeft:s.paddingLeft,color:s.color,background:s.backgroundColor,textWrap:s.whiteSpace,interaction:b.dataset.optionInteraction,minHeight:s.minHeight,transform:s.transform};})};
  });
  await writeFile(`${out}/${name}-${width}.json`,JSON.stringify({information_class:'INTERNAL',width,touch,data},null,2),{flag:'wx',mode:0o600});
  assert.ok(data.width<=420.1);assert.ok(data.options.length>0);
  for(const g of data.options){assert.ok(g.height>=(touch?44:40),JSON.stringify({width,touch,g}));assert.equal(g.border,'1px');assert.equal(g.radius,'6px');assert.equal(g.align,'left');assert.equal(g.paddingLeft,'12px');assert.equal(g.textWrap,'normal');}
  for(let i=1;i<data.options.length;i++){const a=data.options[i-1],b=data.options[i];assert.ok(Math.abs(a.x-b.x)<1&&Math.abs(a.width-b.width)<1);assert.ok(Math.abs(b.y-a.y-a.height-6)<1);}
  assert.equal(await c.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await c.page.screenshot({path:`${out}/${name}-${width}.png`,fullPage:true});
return data;
 }
 for(const width of [320,375,768,1366,1440].filter(width=>!process.argv.some(a=>a.startsWith('--width='))||process.argv.includes('--width='+width))){
  const touch=width===375;const c=await lateOpen({width,touch});const sent=[];
  const composer=c.page.locator('.front-door-composer textarea').last();await composer.fill('Rascunho dos níveis, sem envio');
  await groupGeometry(c,c.greeting.locator('.eiah-reception-options'),width,'compact-initial',touch);
  await c.page.getByRole('button',{name:receptionLabels[0],exact:true}).click();sent.push(receptionLabels[0]);await visibleTurn(c,sent,`guidance-${width}-1`);
  let response=await lastResponse(c);let group=response.locator('.eiah-reception-options');
  let g=await groupGeometry(c,group,width,'compact-level2',touch);assert.equal(g.heading,'Quer aprofundar algo?');assert.ok(g.options.every(x=>x.interaction==='informational_turn'));
  for(const [i,label] of ['Explique as páginas','Entender Chat','Entender Billing'].entries()){
   response=await lastResponse(c);const button=response.getByRole('button',{name:label,exact:true});assert.equal(await button.getAttribute('data-option-interaction'),'informational_turn');
   if(i===0){
    await button.focus();await c.page.keyboard.press('Tab');const second=response.getByRole('button').nth(1);assert.equal(await second.evaluate(n=>n===document.activeElement),true);
    await c.page.keyboard.press('Shift+Tab');assert.equal(await button.evaluate(n=>n===document.activeElement&&n.matches(':focus-visible')),true);
    await c.page.screenshot({path:`${out}/guidance-keyboard-${width}.png`,fullPage:true});await c.page.keyboard.press('Enter');
   }else if(i===1){await button.focus();await c.page.keyboard.press('Space');}else await button.click();
   sent.push(label);const h=await visibleTurn(c,sent,`guidance-${width}-${i+2}`);
   const body=h.messages.at(-1).content;if(i===0)assert.match(body,/menu principal/);if(i===1)assert.match(body,/Como funciona a página Chat/);if(i===2)assert.match(body,/Billing|billing/);
   assert.equal(await composer.inputValue(),'Rascunho dos níveis, sem envio');
   const r=await lastResponse(c);if(await r.locator('.eiah-reception-options').count())await groupGeometry(c,r.locator('.eiah-reception-options'),width,`compact-level${i+3}`,touch);
  }
  const h=JSON.parse(await snapshot(c.page,ownerA));assert.equal(new Set(h.messages.filter(m=>m.role==='assistant').map(m=>m.content)).size,5);
  const raw=await snapshot(c.page,ownerA);await c.page.reload({waitUntil:'networkidle'});await ready(c);assert.equal(await snapshot(c.page,ownerA),raw);
  results.push({scenario:'late identity, four real informational answers, stacked groups, keyboard, draft, DOM/viewport and restoration',width,touch,status:'PASS'});await c.context.close();
 }
 {
  const c=await lateOpen();await c.page.getByRole('button',{name:receptionLabels[0],exact:true}).click();await visibleTurn(c,[receptionLabels[0]],'fast-path-initial');
  const response=await lastResponse(c);await response.getByRole('button',{name:'Me mostre o caminho mais rápido',exact:true}).click();
  const h=await visibleTurn(c,[receptionLabels[0],'Me mostre o caminho mais rápido'],'fast-path-answer');assert.match(h.messages.at(-1).content,/Qual página é melhor/);
  results.push({scenario:'existing fastest-path guidance gets distinct real answer on one click',status:'PASS'});await c.context.close();
 }
 {
  const c=await lateOpen();await c.page.getByRole('button',{name:receptionLabels[0],exact:true}).click();await visibleTurn(c,[receptionLabels[0]],'duplicate-guidance-before');
  const response=await lastResponse(c);await response.locator('button').first().scrollIntoViewIfNeeded();
  await response.evaluate(el=>{const b=el.querySelectorAll('button');b[0].dispatchEvent(new MouseEvent('click',{bubbles:true}));b[0].dispatchEvent(new MouseEvent('click',{bubbles:true}));b[1].dispatchEvent(new MouseEvent('click',{bubbles:true}));document.querySelector('[data-front-door-send]').dispatchEvent(new MouseEvent('click',{bubbles:true}));});
  await visibleTurn(c,[receptionLabels[0],'Explique as páginas'],'duplicate-guidance-after');
  const original=await snapshot(c.page,ownerA);await c.page.waitForTimeout(200);assert.equal(await snapshot(c.page,ownerA),original);
  results.push({scenario:'synchronous duplicate/concurrent guidance and manual send suppressed; options reenabled',status:'PASS'});await c.context.close();
 }
 for(const kind of ['user','tenant','workspace','new-conversation']){
  const c=await lateOpen();await c.page.getByRole('button',{name:receptionLabels[0],exact:true}).click();await visibleTurn(c,[receptionLabels[0]],`stale-${kind}-before`);
  const response=await lastResponse(c);await response.getByRole('button',{name:'Explique as páginas',exact:true}).click();
  // Observe the real typewriter in flight, not a fabricated late assistant result.
  await c.page.waitForFunction(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.messages.some(m=>m.status==='streaming'),key(ownerA));
  let activeOwner=ownerA;
  if(kind==='new-conversation')await newConversation(c);
  else{activeOwner={...ownerA,[kind+'Id']:'synthetic-'+kind+'-other'};await switchTo(c,initialSession(activeOwner,'Bia Exemplo'));await ready(c);}
  const old=kind==='new-conversation'?null:await snapshot(c.page,ownerA);
  await c.page.getByRole('button',{name:receptionLabels[1],exact:true}).click();await visibleTurn(c,[receptionLabels[1]],`stale-${kind}-after`,activeOwner);
  await c.page.waitForTimeout(300);assert.equal(await c.page.locator('[data-message-role="user"]').count(),1);
  if(old)assert.equal(await snapshot(c.page,ownerA),old);
  results.push({scenario:'scope/conversation change during real typing rejects stale answer; next turn works',kind,status:'PASS'});await c.context.close();
 }
 {
  const c=await lateOpen();const h=JSON.parse(await snapshot(c.page,ownerA));
  const frozen={...h.messages[0],id:'synthetic-old-help',content:'Orientação histórica sintética preservada',presentationSnapshot:{...h.messages[0].presentationSnapshot,routeIntent:'help',renderVariant:'simple_help',eiahMode:'help',quickReplySource:'backend_payload',quickReplies:['Explique as páginas','Aprovar pagamento']}};
  h.messages.push(frozen);const raw=JSON.stringify(h);await c.page.evaluate(({k,raw})=>sessionStorage.setItem(k,raw),{k:key(ownerA),raw});
  await c.page.reload({waitUntil:'networkidle'});await ready(c);assert.equal(await snapshot(c.page,ownerA),raw);
  const r=c.page.locator('[data-message-id="synthetic-old-help"]');const manual=r.getByRole('button',{name:'Aprovar pagamento',exact:true});
  assert.equal(await manual.getAttribute('data-option-interaction'),'fill_composer');await manual.click();assert.equal(await c.page.locator('[data-message-role="user"]').count(),0);
  assert.equal(await c.page.locator('.front-door-composer textarea').last().inputValue(),'Aprovar pagamento');
  await r.getByRole('button',{name:'Explique as páginas',exact:true}).click();
  await c.page.waitForFunction(k=>{const h=JSON.parse(sessionStorage.getItem(k));return h.messages.length===4&&h.messages.at(-1).status==='done';},key(ownerA));
  assert.deepEqual(JSON.parse(await snapshot(c.page,ownerA)).messages.slice(0,2),h.messages);
  assert.match(await (await lastResponse(c)).locator('.prose').innerText(),/menu principal/);
  results.push({scenario:'historical snapshot preserved; mixed unknown sensitive option stays manual while declared guidance continues',status:'PASS'});await c.context.close();
 }
 }
 assert.equal(errors.length,0);
 const forbidden=allRequests.filter(x=>x.method!=='GET'&&/runs|billing|payment|capability|llm|onboarding|auth\/login/.test(x.path));assert.deepEqual(forbidden,[]);
 assert.deepEqual(allRequests.filter(x=>x.method!=='GET'&&!x.path.startsWith('/api/helpdesk/')),[]);
 await writeFile(`${out}/results.json`,JSON.stringify({information_class:'INTERNAL',status:'PASS',observed_at:new Date().toISOString(),real_backend_requests:0,external_requests_allowed:0,real_login_or_signup:false,source:offlineBuild?'Actual isolated frontend build in Chromium; static bytes and API fixtures intercepted locally, no server or runtime started':'Actual Vite/React StrictMode and launcher; all APIs intercepted with synthetic fixtures',offline_static_build:offlineBuild,results,requests:allRequests,external_attempts_blocked:foreignAttempts,forbidden_operational_requests:forbidden,browser_errors:errors,limits:['Does not authenticate a real person or certify backend business/RBAC journeys','Legacy regression scenarios retain preloaded profile; six new acceptance scenarios confirm server identity after mount, without profile injection or a fabricated assistant answer','Fresh-user-global first-access is not inferred']},null,2),{flag:'wx',mode:0o600});
 console.log(JSON.stringify({status:'PASS',scenarios:results.length,out,real_backend_requests:0,external_allowed:0}));
}catch(e){
 if(pageForFailure&&!pageForFailure.isClosed())await pageForFailure.screenshot({path:`${out}/failure.png`,fullPage:true}).catch(()=>{});
 await writeFile(`${out}/failure.json`,JSON.stringify({information_class:'INTERNAL',status:'FAIL',type:e.name,message:e.message,stack:e.stack,geometry:pageForFailure&&!pageForFailure.isClosed()?await pageForFailure.evaluate(()=>{const v=document.querySelector('[data-testid=launcher-conversation-surface]'),b=[...document.querySelectorAll('[data-message-id^=assistant-] .prose')].at(-1);const rect=n=>{const r=n.getBoundingClientRect();return{top:r.top,bottom:r.bottom,height:r.height,width:r.width};};return v&&b?{body:rect(b),message:rect(b.closest('[data-message-id]')),viewport:rect(v),scrollTop:v.scrollTop,scrollHeight:v.scrollHeight,clientHeight:v.clientHeight}:null;}):null,completed:results,browser_errors:errors,requests:allRequests},null,2),{flag:'wx',mode:0o600});
 console.error(JSON.stringify({status:'FAIL',type:e.name,message:e.message,out}));process.exitCode=1;
}finally{await browser.close();}
