/** Local build + Chromium safety proof. Never contacts Vercel or a database. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {apiWriterInventory} from './preview-write-audit.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const safeEnv=Object.fromEntries(['PATH','TMPDIR','LANG','HTTPS_PROXY','HTTP_PROXY','NO_PROXY'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const blank=Object.fromEntries(fs.readFileSync(path.join(root,'.env.example'),'utf8').split('\n').filter(l=>/^[A-Z][A-Z0-9_]*=/.test(l)).map(l=>[l.split('=')[0],'']));
// All values below are fake test markers; the known production HOST is a deny target, never a request destination.
const markers=['yfzglhwjtpirbwhqatdx.supabase.co','ISSUE11_FAKE_PUBLIC_KEY','ISSUE11_FAKE_SERVICE_KEY','ISSUE11_FAKE_AI_KEY','ISSUE11_FAKE_PUBLIC_OTHER'];
const demoEnv={...safeEnv,...blank,VERCEL_ENV:'preview',CRYSTRACK_PREVIEW_MODE:'synthetic-v1',
 NEXT_PUBLIC_SUPABASE_URL:'https://'+markers[0],NEXT_PUBLIC_SUPABASE_ANON_KEY:markers[1],
 SUPABASE_SERVICE_ROLE_KEY:markers[2],SUPABASE_SECRET_KEY:markers[2],OPENROUTER_API_KEY:markers[3],NEXT_PUBLIC_EXTRA:markers[4],NEXT_TELEMETRY_DISABLED:'1'};
let server;
let browser;
const logs=[];
function run(args,env) {
 const child=spawn(process.execPath,args,{cwd:root,env,stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',d=>process.stdout.write(d));child.stderr.on('data',d=>process.stderr.write(d));
 return once(child,'exit').then(([code])=>assert.equal(code,0,'Build command failed'));
}
async function availablePort() {
 const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;
 await new Promise((resolve,reject)=>socket.close(error=>error?reject(error):resolve()));return port;
}
async function start(env) {
 const port=await availablePort();
 server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 server.stdout.on('data',d=>logs.push(d.toString()));server.stderr.on('data',d=>logs.push(d.toString()));
 const origin=`http://127.0.0.1:${port}`;
 const deadline=Date.now()+30000;
 while(Date.now()<deadline) {
  if(server.exitCode!==null) throw new Error('Local Next server exited: '+logs.join(''));
  try {await fetch(origin);return origin;} catch {await new Promise(resolve=>setTimeout(resolve,200));}
 }
 throw new Error('Local Next server readiness timed out');
}
async function stop() {
 if(!server || server.exitCode!==null)return;
 const done=once(server,'exit');server.kill('SIGTERM');await done;server=undefined;
}
function files(folder) {return fs.readdirSync(folder,{withFileTypes:true}).flatMap(item=>item.isDirectory()?files(path.join(folder,item.name)):[path.join(folder,item.name)]);}
try {
 await run(['node_modules/next/dist/bin/next','build'],demoEnv);
 for(const file of files(path.join(root,'.next/static'))) {
  const body=fs.readFileSync(file).toString();
  for(const marker of markers) assert.ok(!body.includes(marker),`Hosted marker leaked into client artifact: ${path.relative(root,file)}`);
 }
 console.log('PASS: real Preview client artifacts contain no hosted credential/URL markers.');
 const origin=await start(demoEnv);
 for(const item of apiWriterInventory()) {
  const endpoint='/'+item.file.replace(/^src\/app\//,'').replace(/\/route.ts$/,'').replaceAll(/\[[^\]]+\]/g,'synthetic');
  for(const method of item.methods) {
   const response=await fetch(origin+endpoint,{method,headers:{'Content-Type':'application/json','Authorization':'Bearer synthetic-token','x-cron-secret':'synthetic-cron'},...(method==='GET'?{}:{body:'{}'}),redirect:'manual'});
   assert.equal(response.status,403,`${method} ${endpoint}`);
  }
 }
 assert.equal((await fetch(origin+'/api/not-allowed')).status,403);
 assert.equal((await fetch(origin+'/api/tasks/offline/source')).status,403);
 assert.equal((await fetch(origin+'/api/exchange-rate')).status,403);
 assert.equal((await fetch(origin+'/api/auth/callback?code=fake')).status,403);
 console.log('PASS: every inventoried API writer, auth callback and unknown integration is denied by the running Preview server.');
 browser=await chromium.launch({headless:true,...(process.env.CRYSTRACK_CHROMIUM_PATH?{executablePath:process.env.CRYSTRACK_CHROMIUM_PATH}:{}),args:['--no-sandbox'],env:safeEnv});
 const context=await browser.newContext({viewport:{width:1280,height:900}});
 const outbound=[];const browserErrors=[];
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin!==origin) {outbound.push(url.origin+url.pathname);await route.abort('blockedbyclient');return;}
  await route.continue();
 });
 const page=await context.newPage();
 page.on('pageerror',error=>browserErrors.push(error.message));
 await page.addInitScript(()=>{
  window.__previewSignals={fetch:[],socket:[],beacon:[],geolocation:0,push:0,worker:0,offlineStorage:0,offlineLocks:0};
  const open=indexedDB.open.bind(indexedDB);indexedDB.open=(...args)=>{if(args[0]==='crystrack-offline-today-v1')window.__previewSignals.offlineStorage++;return open(...args);};
  if(navigator.locks){const lock=navigator.locks.request.bind(navigator.locks);navigator.locks.request=(name,...args)=>{if(name==='crystrack-offline-today-v1')window.__previewSignals.offlineLocks++;return lock(name,...args);};}
  const originalFetch=window.fetch;
  window.fetch=function(input,init){window.__previewSignals.fetch.push(String(input instanceof Request?input.url:input));return originalFetch.call(this,input,init);};
  const OriginalSocket=window.WebSocket;
  window.WebSocket=class extends OriginalSocket {constructor(url,protocols){window.__previewSignals.socket.push(String(url));super(url,protocols);}};
  navigator.sendBeacon=(url)=>{window.__previewSignals.beacon.push(String(url));return false;};
  navigator.geolocation.getCurrentPosition=()=>{window.__previewSignals.geolocation++;throw new Error('Geolocation forbidden');};
  if(navigator.serviceWorker) { const original=navigator.serviceWorker.register.bind(navigator.serviceWorker); navigator.serviceWorker.register=(...args)=>{window.__previewSignals.worker++;return original(...args);}; }
  if(window.PushManager) PushManager.prototype.subscribe=()=>{window.__previewSignals.push++;return Promise.reject(new Error('Push forbidden'));};
 });
 const routes=['/','/plan','/tasks','/goals','/assignments','/calendar','/finance','/insights','/history','/ai','/settings','/auth','/auth/reset-password'];
 const signals=[];
 for(const route of routes) {
  console.log('Browser route:',route);
  assert.equal((await page.goto(origin+route)).status(),200,route);
  const previewNotice=route==='/auth/reset-password' ? 'Account recovery is unavailable in the read-only CrysTrack demo.' : 'Synthetic read-only demo';
  await page.getByText(previewNotice,{exact:false}).first().waitFor({state:'visible'}).catch(async error=>{
    const dir=path.join(root,'.preview-test');fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'failure.txt'),JSON.stringify({route,errors:browserErrors,text:await page.locator('body').innerText()},null,2));
    await page.screenshot({path:path.join(dir,'failure.png'),fullPage:true});throw error;
  });
  for(const marker of markers) assert.ok(!(await page.content()).includes(marker),'Marker in rendered HTML');
  if(route==='/') {
   await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor({state:'visible'});
   const fonts = await page.evaluate(async () => {
    const style = getComputedStyle(document.body);
    return Promise.all(['--font-inter-tight', '--font-instrument-serif'].map(async variable => {
     const family = style.getPropertyValue(variable).split(',')[0].trim();
     const loaded = await document.fonts.load(`16px ${family}`, 'CrysTrack');
     return { family, loaded: loaded.some(face => face.status === 'loaded') };
    }));
   });
   assert.match(fonts[0].family, /Inter[_ ]Tight/i);
   assert.match(fonts[1].family, /Instrument[_ ]Serif/i);
   assert.ok(fonts.every(font => font.loaded), 'Both self-hosted Google Fonts must load in Chromium');
   console.log('PASS: Inter Tight and Instrument Serif loaded from the local build.');
   const images=await page.evaluate(async()=>{
    const sources=['.arctic-scene img','.brand-mark img'];
    return Promise.all(sources.map(async selector=>{
     const image=document.querySelector(selector);
     await image.decode();
     if(image.naturalWidth===0) throw new Error('Image did not decode');
     return {path:new URL(image.currentSrc).pathname,filter:getComputedStyle(image).filter};
    }));
   });
   assert.deepEqual(images,[{path:'/arctic/forest.webp',filter:'brightness(0.74) saturate(0.68)'},{path:'/arctic/ct-emblem.webp',filter:'none'}]);
   for(const file of ['forest.webp','forest-828.webp','ct-emblem.webp']){
    assert.equal((await page.request.get(origin+'/arctic/'+file)).status(),200);
   }
  }
  if(route==='/tasks') {
   await page.getByRole('heading',{name:'Your tasks',exact:true}).waitFor();
   await page.getByRole('button',{name:/Bring .* into focus/}).first().waitFor();
   assert.equal(await page.getByTestId('task-week-grid').count(),0);
   await page.getByRole('button',{name:/^Done/}).click();
   assert.equal(await page.getByRole('button',{name:/^Done/}).getAttribute('aria-pressed'),'true');
   await page.getByRole('button',{name:/^All/}).click();
  }
  if(route==='/finance') {
   await page.getByRole('button',{name:'Manage commitments',exact:true}).click();
   const commitments=page.getByRole('dialog',{name:'Financial commitments'});
   await commitments.waitFor();
   await commitments.locator('summary').filter({hasText:'Manage bills & subscriptions'}).click();
   await page.getByTestId('recurring-bills').getByText('No recurring bills yet.',{exact:false}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Add bill',exact:true}).isDisabled(),true);
   await commitments.getByRole('button',{name:'Close financial commitments'}).click();
   assert.equal(await page.getByTestId('wealth-more').count(),0);
   assert.equal(await page.getByTestId('monthly-budgets').count(),0);
   assert.equal(await page.getByTestId('csv-tools').count(),0);
   assert.equal((await page.request.get(origin+'/api/wealth/csv/export?from=2026-09-01&to=2026-09-28')).status(),403);
  }
  if(route==='/history') await page.getByRole('heading',{name:'History, as recorded.',exact:true}).waitFor();
  if(route==='/ai') {
   await page.waitForURL(origin+'/');
   await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor();
  }
  if(route==='/auth'||route==='/auth/reset-password') assert.equal(await page.locator('input[type=password]').count(),0);
  signals.push(await page.evaluate(()=>window.__previewSignals));
 }
  // Exercise the real review dialog using read-only synthetic pending items.
 for(const viewport of [{width:1280,height:600},{width:390,height:600}]) {
  await page.setViewportSize(viewport);
  // A browser-only fixture simulates acknowledgement and subsequent reads;
  // the real preview server remains read-only and its writer audit is above.
  const fixture=await (await page.request.get(origin+'/api/dumps')).json();
  let remaining=[...fixture.items];
  let rejected=false;
  const dismissedIds=[];
  await page.route(origin+'/api/dumps', async route => {
   if(route.request().method()!=='GET') return route.fallback();
   return route.fulfill({json:{...fixture,items:remaining}});
  });
  await page.route(origin+'/api/dumps/cancel', async route => {
   if(!rejected) {
    rejected=true;
    return route.fulfill({status:503,json:{error:'Cancellation unavailable. Retry.'}});
   }
   const ids=route.request().postDataJSON().itemIds;
   assert.ok(ids.every(id=>remaining.some(item=>item.id===id)));
   dismissedIds.push(...ids);
   remaining=remaining.filter(item=>!ids.includes(item.id));
   return route.fulfill({json:{cancelled:true}});
  });
  await page.goto(origin+'/');
  await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor();
  await page.locator('#ct-intro').waitFor({state:'hidden'});
  const pending=page.getByRole('button',{name:/sorted items waiting.*review before saving/});
  await pending.click();
  const dialog=page.getByRole('dialog',{name:'Check before saving'});
  const list=dialog.locator('.dump-review-list');
  const footer=dialog.getByRole('button',{name:/^Confirm all/});
  await dialog.waitFor();
  assert.equal(await dialog.evaluate(el=>Boolean(el.closest('.arctic-topbar'))),false,'Review must escape header stacking context');
  assert.equal(await list.locator('.proto-dump-card').count(),3);
  assert.ok(await list.evaluate(el=>el.scrollHeight>el.clientHeight),'Long review list must overflow its independent scroll container');
  const footerBefore=await footer.boundingBox();
  assert.ok(footerBefore&&footerBefore.y>=0&&footerBefore.y+footerBefore.height<=viewport.height,'Confirm footer must stay within viewport');
  await list.hover();
  await page.mouse.wheel(0,800);
  await page.waitForFunction(()=>document.querySelector('.dump-review-list')?.scrollTop>0);
  const footerAfter=await footer.boundingBox();
  assert.ok(footerAfter&&Math.abs(footerBefore.y-footerAfter.y)<2,'Footer must not move while cards scroll');
  assert.equal(await footer.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true,'Dashboard must not cover the confirm button');
  await list.evaluate(el=>{el.scrollTop=0;});
  const amount=dialog.locator('input[id^="dump-amount-"]').first();
  await amount.fill('abc');
  await dialog.locator('button[aria-label^="Confirm "]').first().click();
  await dialog.getByRole('status').filter({hasText:'Enter a valid positive amount'}).waitFor();
  // A failed cancel leaves the item visible. Retrying dismisses only one item.
  const dismiss=dialog.locator('button[aria-label^="Dismiss "]').first();
  await dismiss.click();
  await dialog.getByRole('status').filter({hasText:'Cancellation unavailable. Retry.'}).waitFor();
  assert.equal(await list.locator('.proto-dump-card').count(),3);
  await dismiss.click();
  await dialog.getByRole('button',{name:'Confirm all (2)',exact:true}).waitFor();
  assert.equal(remaining.length,2);
  if(viewport.width>760) await page.keyboard.press('Escape');
  else await dialog.getByRole('button',{name:'Cancel dump',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(remaining.length,0);
  assert.equal(new Set(dismissedIds).size,3);
  await pending.waitFor({state:'hidden'});
  await Promise.all([page.waitForResponse(response=>response.url()===origin+'/api/dumps'&&response.request().method()==='GET'),page.reload()]);
  await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor();
  await pending.waitFor({state:'hidden'});
  await page.unroute(origin+'/api/dumps');
  await page.unroute(origin+'/api/dumps/cancel');
 }
 console.log('PASS: desktop/mobile dump review scrolling, validation, acknowledged cancellation, retry and reload.');

 // Desktop navigation must be hover-controlled, not pinned open by click focus.
 await page.setViewportSize({width:1280,height:900});
 await page.goto(origin+'/');
 await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor();
 await page.locator('#ct-intro').waitFor({state:'hidden'});
 const rail=page.getByRole('navigation',{name:'Main navigation'});
 const waitRailWidth=width=>page.waitForFunction(expected=>Math.abs(document.querySelector('.arctic-rail').getBoundingClientRect().width-expected)<1,width);
 await page.mouse.move(1100,850);
 await waitRailWidth(60);
 await rail.hover();
 await waitRailWidth(178);
 await rail.getByRole('link',{name:'Tasks',exact:true}).click();
 await page.waitForURL(origin+'/tasks');
 await page.getByRole('heading',{name:'Your tasks',exact:true}).waitFor();
 await waitRailWidth(178);
 await page.mouse.move(1100,850);
 await waitRailWidth(60);
 assert.equal(await rail.getByRole('link',{name:'Tasks',exact:true}).getAttribute('aria-current'),'page');
 assert.equal(await rail.locator('.arctic-rail-selection').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(67, 94, 107)');
 assert.equal(await page.locator('.arctic-avatar').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(67, 94, 107)');
 const selectedFilter=page.locator('.filter-pills button[aria-pressed=true]').first();
 await selectedFilter.waitFor();
 assert.equal(await selectedFilter.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(67, 94, 107)');
 await page.keyboard.press('Tab');
 await rail.getByRole('link',{name:'Assignments',exact:true}).focus();
 await waitRailWidth(178);
 console.log('PASS: desktop rail collapses after pointer exit, selected state remains, keyboard focus remains accessible.');

 // Targeted polish: input focus is contained by the bar, and amount inspection
 // stays usable without the dotted line or translucent dialog.
 await page.goto(origin+'/finance');
 await page.locator('.dump-command input').waitFor();
 const dumpInput=page.locator('.dump-command input');
 await dumpInput.focus();
 assert.equal(await dumpInput.evaluate(el=>getComputedStyle(el).outlineStyle),'none');
 await page.getByRole('heading',{name:/Money, counted/}).waitFor();
 await page.getByRole('button',{name:'$',exact:true}).click();
 const amountTrigger=page.locator('.wealth-balance .money-amount-trigger');
 await amountTrigger.waitFor();
 assert.equal(await amountTrigger.evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
 await amountTrigger.click();
 const details=page.getByRole('dialog',{name:'Amount details'});
 await details.waitFor();
 assert.equal(await details.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(20, 37, 46)');
 await details.getByRole('button',{name:'Close details'}).click();
 await details.waitFor({state:'hidden'});
 await page.getByRole('button',{name:'₦',exact:true}).click();

 // The restricted Preview must show the same Arctic brand and forest scene,
 // without creating a real Supabase client or exposing live auth controls.
 await page.goto(origin+'/auth');
 await page.getByRole('heading',{name:/Explore/}).waitFor();
 await page.locator('.auth-environment').waitFor();
 await page.locator('.auth-brand').waitFor();
 const authEmblem=page.locator('.auth-brand__mark img');
 const authForest=page.locator('.auth-environment__image');
 assert.equal(await authEmblem.getAttribute('src'),'/arctic/ct-emblem.webp');
 await page.waitForFunction(()=>[...document.querySelectorAll('.auth-brand__mark img,.auth-environment__image')].every(img=>img.complete&&img.naturalWidth>0),'Auth imagery must finish loading');
 assert.ok(await authEmblem.evaluate(img=>img.naturalWidth>0),'Approved CrysTrack emblem must load on auth');
 assert.ok(await authForest.evaluate(img=>img.naturalWidth>0),'Approved Arctic forest background must load on auth');
 assert.equal(await page.locator('.auth-card').count(),1);
 assert.equal(await page.locator('input[type=password]').count(),0,'Synthetic auth preview must never expose real sign-in');
 const glass=await page.locator('.auth-card').evaluate(el=>getComputedStyle(el));
 assert.ok(glass.backdropFilter.includes('blur'),'Auth panel must retain the Arctic glass treatment');
 await page.screenshot({path:path.join(root,'.preview-test/auth-arctic-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin+'/auth');
 await page.getByRole('heading',{name:/Explore/}).waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('.auth-brand__mark img,.auth-environment__image')].every(img=>img.complete&&img.naturalWidth>0));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Mobile auth must not overflow horizontally');
 await page.screenshot({path:path.join(root,'.preview-test/auth-arctic-mobile.png'),fullPage:true});
 await page.setViewportSize({width:1280,height:900});
 await page.goto(origin+'/auth/reset-password');
 await page.getByRole('heading',{name:'Password recovery',exact:true}).waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('.auth-brand__mark img,.auth-environment__image')].every(img=>img.complete&&img.naturalWidth>0));
 assert.ok(await page.locator('.auth-environment__image').evaluate(img=>img.naturalWidth>0));
 await page.screenshot({path:path.join(root,'.preview-test/auth-recovery-arctic-desktop.png'),fullPage:true});
 console.log('PASS: authentication and recovery use the approved emblem, forest scene and Arctic glass preview without live Auth.');


 await page.goto(origin+'/settings');
 await page.getByText('Synthetic read-only demo',{exact:false}).first().waitFor();
 const reminderSwitch=page.getByRole('switch',{name:'Class reminders',exact:true});
 const before=await reminderSwitch.getAttribute('aria-checked');
 await reminderSwitch.click();
 await reminderSwitch.and(page.locator(`[aria-checked="${before==='true'?'false':'true'}"]`)).waitFor();
 await reminderSwitch.click();
 await reminderSwitch.and(page.locator(`[aria-checked="${before}"]`)).waitFor();
 await page.getByRole('button',{name:'Account',exact:true}).click();
 const upload=page.getByRole('dialog',{name:'Account'}).locator('input[type=file]');
 assert.ok(await upload.count(),'Avatar upload control must be probed');
 await upload.first().setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from('synthetic demo bytes')});
 await page.getByText('Uploads are disabled in the synthetic demo.',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>localStorage.length),0,'Demo interactions must not persist data');
 await page.getByRole('button',{name:'Close settings',exact:true}).click();
 await page.getByRole('button',{name:'Manage',exact:true}).first().click();
 await page.getByRole('button',{name:'Connect Telegram',exact:true}).click();
 await page.getByText('This is a read-only synthetic demo. Changes and integrations are disabled.',{exact:true}).waitFor();
 await page.getByRole('button',{name:/^(Retry setup|Enable reminders)$/}).click();
 await page.getByText('Push is disabled in the synthetic demo.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Close settings',exact:true}).click();
 await page.getByText('Arctic Dark is the CrysTrack theme.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Privacy & Data',exact:true}).click();
 await page.getByTestId('ai-privacy-controls').waitFor();
 assert.equal(await page.getByRole('switch',{name:'Use external AI',exact:true}).isDisabled(),true);
 assert.equal(await page.getByRole('switch',{name:'Include my Wealth data',exact:true}).isDisabled(),true);
 assert.equal(await page.getByRole('button',{name:'Clear local AI history',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'Review what AI receives',exact:true}).click();
 await page.getByLabel('Current automatic AI context',{exact:true}).waitFor();
 assert.match(await page.getByLabel('Current automatic AI context',{exact:true}).textContent(),/Synthetic context only/);
 assert.equal(await page.evaluate(()=>localStorage.length),0,'Synthetic privacy review never persists permission');
 signals.push(await page.evaluate(()=>window.__previewSignals));
 assert.deepEqual(outbound,[],'The browser attempted an external network request');
 for(const sample of signals) {
  assert.equal(sample.offlineStorage,0);assert.equal(sample.offlineLocks,0);assert.equal(sample.geolocation,0);assert.equal(sample.push,0);assert.equal(sample.worker,0);assert.deepEqual(sample.socket,[]);assert.deepEqual(sample.beacon,[]);
  for(const url of sample.fetch) assert.equal(new URL(url,origin).origin,origin,'Browser transport left the demo origin');
 }
 assert.deepEqual(browserErrors,[],'Browser runtime errors');
 const artifactDir=path.join(root,'.preview-test');fs.mkdirSync(artifactDir,{recursive:true});
 await page.goto(origin+'/');await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor();
 await page.screenshot({path:path.join(artifactDir,'synthetic-today.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/tasks');
 await page.getByText('Synthetic read-only demo',{exact:false}).first().waitFor();
 const mobileForest=await page.locator('.arctic-scene img').evaluate(async image=>{await image.decode();return new URL(image.currentSrc).pathname;});
 assert.equal(mobileForest,'/arctic/forest-828.webp');
 await page.screenshot({path:path.join(artifactDir,'synthetic-mobile.png'),fullPage:true});

 // Persist actual rendered synthetic screenshots for the eight approved doors.
 // No real account, production URL, write, hosted credentials or private HTML.
 // This is evidence capture, not a claim that pixels match the reference.
 await page.emulateMedia({reducedMotion:'reduce'});
 // The fictional timetable and reporting fixture are pinned to this day.
 // Set only the browser clock for screenshot consistency, not production data.
 await page.clock.setFixedTime(new Date('2026-12-16T14:08:00+01:00'));
 const visualRoutes=[
  ['today','/','Life overview'],
  ['tasks','/tasks','Your tasks'],
  ['assignments','/assignments','Assignments, honest dates.'],
  ['goals','/goals','Goals, checked in.'],
  ['calendar','/calendar','Calendar, with the timetable.'],
  ['wealth','/finance','Money moved'],
  ['history','/history','History, as recorded.'],
  ['settings','/settings','Settings.'],
 ];
 const visualDir=path.join(artifactDir,'visual');fs.mkdirSync(visualDir,{recursive:true});
 const measurements=[];
 for(const viewport of [{width:1440,height:900},{width:1366,height:768},{width:1280,height:600},{width:1024,height:768},{width:768,height:1024},{width:390,height:844},{width:360,height:800}]) {
  await page.setViewportSize(viewport);
  for(const [name,route,heading] of visualRoutes) {
   assert.equal((await page.goto(origin+route)).status(),200,route);
   await page.getByText('Synthetic read-only demo',{exact:false}).first().waitFor({state:'visible'});
   await page.getByRole('heading',{name:heading,exact:true}).first().waitFor({state:'visible'});
   await page.locator('#dump-box-input').waitFor({state:'visible'});
   if(name==='today'){
    await page.locator('.panorama[data-class-state="ready"]').waitFor({state:'visible'});
    await page.locator('.panorama .class-pin').first().waitFor({state:'visible'});
    await page.locator('.today-head .day-context').getByText('2 classes',{exact:true}).waitFor({state:'visible'});
    await page.locator('.overview-panel .balance-value').first().waitFor({state:'visible'});
    const gauge=page.locator('.rhythm-panel .gauge-wrap');
    await gauge.waitFor({state:'visible'});
    assert.equal(await gauge.locator('.gauge-ticks line').count(),25,'Approved gauge tick marks');
    const g=await gauge.evaluate(el=>{const r=el.getBoundingClientRect(),n=el.querySelector('.gauge-number').getBoundingClientRect();return{w:r.width,h:r.height,x:n.x+n.width/2-r.x,y:n.y-r.y,n:n.height};});
    assert.ok(Math.abs(g.x-g.w/2)<1&&Math.abs(g.y-(g.h/2-g.n*.22))<1,'Percentage is centered at approved vertical offset');
    assert.equal(await page.locator('.week-panel .chart-grid span').count(),3,'Chart scale/gridlines');
    assert.equal(await page.locator('.week-panel .bar-column').count(),7,'Seven weekly bars');
    assert.equal(await page.locator('.week-panel .bar-column[aria-pressed=true]').count(),1,'Selected weekday and tooltip');
    assert.equal(await page.locator('.week-panel .bar-column.selected .bar-tooltip').count(),1);

   }
   if(name==='history'){await page.locator('.arctic-history-toolbar').waitFor({state:'visible'});await page.locator('.history-timeline').waitFor({state:'visible'});}
   if(name==='assignments') await page.locator('.assignment-horizon').waitFor({state:'visible'});
   if(name==='goals'){await page.locator('.arctic-goal-summary').waitFor({state:'visible'});await page.getByRole('heading',{name:'Savings, with purpose'}).waitFor({state:'visible'});}
   if(name==='calendar'){
    await page.locator('[data-calendar-state="ready"] .arctic-calendar-grid').waitFor({state:'visible'});
    assert.equal(await page.locator('.calendar-grid .calendar-day').count(),42,'Approved month grid always has six rows');
    assert.equal(await page.locator('.arctic-agenda-panel details').count(),0,'Agenda is flat, not legacy accordion');
    await page.locator('.agenda-class .agenda-time strong').first().waitFor({state:'visible'});
    await page.locator('.agenda-class .agenda-copy h3').first().waitFor({state:'visible'});
    const dot=page.locator('.calendar-dots i').first();
    const geometry=await dot.evaluate(el=>({w:el.getBoundingClientRect().width,h:el.getBoundingClientRect().height,r:getComputedStyle(el).borderRadius}));
    assert.ok(Math.abs(geometry.w-4)<.5&&Math.abs(geometry.h-4)<.5&&geometry.r==='50%','Calendar uses circular 4px dots');
   }
   if(name==='wealth') await page.locator('.arctic-balance-panel').waitFor({state:'visible'});
   // History can keep a connection open. Capture after the rendered UI, fonts and images are ready instead of requiring network silence.
   await page.waitForLoadState('domcontentloaded');
   await page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all(Array.from(document.images).filter(image=>image.loading!=='lazy').map(image=>image.decode().catch(()=>{})));
    window.scrollTo(0,0);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   });
   const metrics=await page.evaluate(()=>{
    const rect=selector=>{
     const el=document.querySelector(selector);
     if(!el)return null;
     const r=el.getBoundingClientRect();
     return {x:r.x,y:r.y,width:r.width,height:r.height};
    };
    return {
     viewport:{width:innerWidth,height:innerHeight},
     document:{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight},
     header:rect('.arctic-topbar'),rail:rect('.arctic-rail'),main:rect('.arctic-main'),
     overview:rect('.overview-panel'),stage:rect('.pin-stage'),
     dock:rect('.arctic-dock'),
     fonts:[...document.fonts].map(font=>({family:font.family,status:font.status})),
    };
   });
   assert.ok(metrics.document.width<=viewport.width+1,name+' has horizontal overflow at '+viewport.width);
   const filename=name+'-'+viewport.width+'x'+viewport.height+'.png';
   await page.screenshot({path:path.join(visualDir,filename),fullPage:false,animations:'disabled'});
   if([1440,390].includes(viewport.width)){
    await page.screenshot({path:path.join(visualDir,name+'-full-'+viewport.width+'x'+viewport.height+'.png'),fullPage:true,animations:'disabled'});
   }
   measurements.push({name,route,filename,...metrics});
   console.log('Visual evidence: '+filename+'; document width '+metrics.document.width);
   if(name==='today' && [1440,390].includes(viewport.width)){
    assert.ok(metrics.stage && metrics.stage.height>0,'Class timeline must be rendered');
    const pins=page.locator('.panorama .class-pin');
    for(let i=0;i<Math.min(2,await pins.count());i++){
     await pins.nth(i).click();
     const detail=page.getByRole('dialog').filter({has:page.getByRole('button',{name:'Close class details'})});
     await detail.waitFor({state:'visible'});
     await detail.locator('.class-forest-photo').evaluate(async image=>{await image.decode();if(!image.naturalWidth)throw Error('Class forest failed to decode');});
     await page.screenshot({path:path.join(visualDir,'today-class-'+(i+1)+'-'+viewport.width+'x'+viewport.height+'.png'),fullPage:false,animations:'disabled'});
     await detail.getByRole('button',{name:'Close class details'}).click();
     await detail.waitFor({state:'hidden'});
    }
   }
  }
 }
 assert.deepEqual(outbound,[],'Visual evidence must remain on the local synthetic origin');
 assert.deepEqual(browserErrors,[],'Visual capture browser runtime errors');
 fs.writeFileSync(path.join(visualDir,'measurements.json'),JSON.stringify({
  revision:process.env.GITHUB_SHA||null,
  mode:'synthetic-v1',browser:'Chromium',reducedMotion:true,
  note:'Synthetic data and safety banner differ from private reference; screenshots are not a pixel-diff verdict.',
  measurements,
 },null,2));
 await browser.close();browser=undefined;await stop();
 console.log('PASS: Chromium navigation across 13 routes, switch interaction and upload probe made zero external requests, no geolocation/push/session transport, and no runtime errors.');
 const blocked=await start({...demoEnv,CRYSTRACK_PREVIEW_MODE:''});
 for(const route of ['/','/api/profile','/api/auth/callback?code=fake','/_next/static/synthetic.js']) assert.equal((await fetch(blocked+route)).status,503,route);
 await stop();
 console.log('PASS: missing runtime demo flag fails closed, including API, callback and static assets.');
 fs.writeFileSync(path.join(artifactDir,'result.json'),JSON.stringify({routes,apiWriters:apiWriterInventory().length,externalRequests:outbound,offlineStorageActivations:signals.reduce((n,s)=>n+s.offlineStorage,0),offlineLockRequests:signals.reduce((n,s)=>n+s.offlineLocks,0),clientArtifactMarkersAbsent:markers.length,blockedMode:'passed',browserErrors},null,2));
} finally {if(browser)await browser.close();await stop();}
,exact:true}).click();
 const amountTrigger=page.locator('.wealth-balance .money-amount-trigger');
 await amountTrigger.waitFor();
 assert.equal(await amountTrigger.evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
 await amountTrigger.click();
 const details=page.getByRole('dialog',{name:'Amount details'});
 await details.waitFor();
 assert.equal(await details.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(20, 37, 46)');
 await details.getByRole('button',{name:'Close details'}).click();
 await details.waitFor({state:'hidden'});
 await page.getByRole('button',{name:'₦',exact:true}).click();

 // The restricted Preview must show the same Arctic brand and forest scene,
 // without creating a real Supabase client or exposing live auth controls.
 await page.goto(origin+'/auth');
 await page.getByRole('heading',{name:/Explore/}).waitFor();
 await page.locator('.auth-environment').waitFor();
 await page.locator('.auth-brand').waitFor();
 const authEmblem=page.locator('.auth-brand__mark img');
 const authForest=page.locator('.auth-environment__image');
 assert.equal(await authEmblem.getAttribute('src'),'/arctic/ct-emblem.webp');
 await page.waitForFunction(()=>[...document.querySelectorAll('.auth-brand__mark img,.auth-environment__image')].every(img=>img.complete&&img.naturalWidth>0),'Auth imagery must finish loading');
 assert.ok(await authEmblem.evaluate(img=>img.naturalWidth>0),'Approved CrysTrack emblem must load on auth');
 assert.ok(await authForest.evaluate(img=>img.naturalWidth>0),'Approved Arctic forest background must load on auth');
 assert.equal(await page.locator('.auth-card').count(),1);
 assert.equal(await page.locator('input[type=password]').count(),0,'Synthetic auth preview must never expose real sign-in');
 const glass=await page.locator('.auth-card').evaluate(el=>getComputedStyle(el));
 assert.ok(glass.backdropFilter.includes('blur'),'Auth panel must retain the Arctic glass treatment');
 await page.screenshot({path:path.join(root,'.preview-test/auth-arctic-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.goto(origin+'/auth');
 await page.getByRole('heading',{name:/Explore/}).waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('.auth-brand__mark img,.auth-environment__image')].every(img=>img.complete&&img.naturalWidth>0));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Mobile auth must not overflow horizontally');
 await page.screenshot({path:path.join(root,'.preview-test/auth-arctic-mobile.png'),fullPage:true});
 await page.setViewportSize({width:1280,height:900});
 await page.goto(origin+'/auth/reset-password');
 await page.getByRole('heading',{name:'Password recovery',exact:true}).waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('.auth-brand__mark img,.auth-environment__image')].every(img=>img.complete&&img.naturalWidth>0));
 assert.ok(await page.locator('.auth-environment__image').evaluate(img=>img.naturalWidth>0));
 await page.screenshot({path:path.join(root,'.preview-test/auth-recovery-arctic-desktop.png'),fullPage:true});
 console.log('PASS: authentication and recovery use the approved emblem, forest scene and Arctic glass preview without live Auth.');


 await page.goto(origin+'/settings');
 await page.getByText('Synthetic read-only demo',{exact:false}).first().waitFor();
 const reminderSwitch=page.getByRole('switch',{name:'Class reminders',exact:true});
 const before=await reminderSwitch.getAttribute('aria-checked');
 await reminderSwitch.click();
 await reminderSwitch.and(page.locator(`[aria-checked="${before==='true'?'false':'true'}"]`)).waitFor();
 await reminderSwitch.click();
 await reminderSwitch.and(page.locator(`[aria-checked="${before}"]`)).waitFor();
 await page.getByRole('button',{name:'Account',exact:true}).click();
 const upload=page.getByRole('dialog',{name:'Account'}).locator('input[type=file]');
 assert.ok(await upload.count(),'Avatar upload control must be probed');
 await upload.first().setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from('synthetic demo bytes')});
 await page.getByText('Uploads are disabled in the synthetic demo.',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>localStorage.length),0,'Demo interactions must not persist data');
 await page.getByRole('button',{name:'Close settings',exact:true}).click();
 await page.getByRole('button',{name:'Manage',exact:true}).first().click();
 await page.getByRole('button',{name:'Connect Telegram',exact:true}).click();
 await page.getByText('This is a read-only synthetic demo. Changes and integrations are disabled.',{exact:true}).waitFor();
 await page.getByRole('button',{name:/^(Retry setup|Enable reminders)$/}).click();
 await page.getByText('Push is disabled in the synthetic demo.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Close settings',exact:true}).click();
 await page.getByText('Arctic Dark is the CrysTrack theme.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Privacy & Data',exact:true}).click();
 await page.getByTestId('ai-privacy-controls').waitFor();
 assert.equal(await page.getByRole('switch',{name:'Use external AI',exact:true}).isDisabled(),true);
 assert.equal(await page.getByRole('switch',{name:'Include my Wealth data',exact:true}).isDisabled(),true);
 assert.equal(await page.getByRole('button',{name:'Clear local AI history',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'Review what AI receives',exact:true}).click();
 await page.getByLabel('Current automatic AI context',{exact:true}).waitFor();
 assert.match(await page.getByLabel('Current automatic AI context',{exact:true}).textContent(),/Synthetic context only/);
 assert.equal(await page.evaluate(()=>localStorage.length),0,'Synthetic privacy review never persists permission');
 signals.push(await page.evaluate(()=>window.__previewSignals));
 assert.deepEqual(outbound,[],'The browser attempted an external network request');
 for(const sample of signals) {
  assert.equal(sample.offlineStorage,0);assert.equal(sample.offlineLocks,0);assert.equal(sample.geolocation,0);assert.equal(sample.push,0);assert.equal(sample.worker,0);assert.deepEqual(sample.socket,[]);assert.deepEqual(sample.beacon,[]);
  for(const url of sample.fetch) assert.equal(new URL(url,origin).origin,origin,'Browser transport left the demo origin');
 }
 assert.deepEqual(browserErrors,[],'Browser runtime errors');
 const artifactDir=path.join(root,'.preview-test');fs.mkdirSync(artifactDir,{recursive:true});
 await page.goto(origin+'/');await page.getByRole('heading',{name:'Life overview',exact:true}).waitFor();
 await page.screenshot({path:path.join(artifactDir,'synthetic-today.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});await page.goto(origin+'/tasks');
 await page.getByText('Synthetic read-only demo',{exact:false}).first().waitFor();
 const mobileForest=await page.locator('.arctic-scene img').evaluate(async image=>{await image.decode();return new URL(image.currentSrc).pathname;});
 assert.equal(mobileForest,'/arctic/forest-828.webp');
 await page.screenshot({path:path.join(artifactDir,'synthetic-mobile.png'),fullPage:true});

 // Persist actual rendered synthetic screenshots for the eight approved doors.
 // No real account, production URL, write, hosted credentials or private HTML.
 // This is evidence capture, not a claim that pixels match the reference.
 await page.emulateMedia({reducedMotion:'reduce'});
 // The fictional timetable and reporting fixture are pinned to this day.
 // Set only the browser clock for screenshot consistency, not production data.
 await page.clock.setFixedTime(new Date('2026-12-16T14:08:00+01:00'));
 const visualRoutes=[
  ['today','/','Life overview'],
  ['tasks','/tasks','Your tasks'],
  ['assignments','/assignments','Assignments, honest dates.'],
  ['goals','/goals','Goals, checked in.'],
  ['calendar','/calendar','Calendar, with the timetable.'],
  ['wealth','/finance','Money moved'],
  ['history','/history','History, as recorded.'],
  ['settings','/settings','Settings.'],
 ];
 const visualDir=path.join(artifactDir,'visual');fs.mkdirSync(visualDir,{recursive:true});
 const measurements=[];
 for(const viewport of [{width:1440,height:900},{width:1366,height:768},{width:1280,height:600},{width:1024,height:768},{width:768,height:1024},{width:390,height:844},{width:360,height:800}]) {
  await page.setViewportSize(viewport);
  for(const [name,route,heading] of visualRoutes) {
   assert.equal((await page.goto(origin+route)).status(),200,route);
   await page.getByText('Synthetic read-only demo',{exact:false}).first().waitFor({state:'visible'});
   await page.getByRole('heading',{name:heading,exact:true}).first().waitFor({state:'visible'});
   await page.locator('#dump-box-input').waitFor({state:'visible'});
   if(name==='today'){
    await page.locator('.panorama[data-class-state="ready"]').waitFor({state:'visible'});
    await page.locator('.panorama .class-pin').first().waitFor({state:'visible'});
    await page.locator('.today-head .day-context').getByText('2 classes',{exact:true}).waitFor({state:'visible'});
    await page.locator('.overview-panel .balance-value').first().waitFor({state:'visible'});
    const gauge=page.locator('.rhythm-panel .gauge-wrap');
    await gauge.waitFor({state:'visible'});
    assert.equal(await gauge.locator('.gauge-ticks line').count(),25,'Approved gauge tick marks');
    const g=await gauge.evaluate(el=>{const r=el.getBoundingClientRect(),n=el.querySelector('.gauge-number').getBoundingClientRect();return{w:r.width,h:r.height,x:n.x+n.width/2-r.x,y:n.y-r.y,n:n.height};});
    assert.ok(Math.abs(g.x-g.w/2)<1&&Math.abs(g.y-(g.h/2-g.n*.22))<1,'Percentage is centered at approved vertical offset');
    assert.equal(await page.locator('.week-panel .chart-grid span').count(),3,'Chart scale/gridlines');
    assert.equal(await page.locator('.week-panel .bar-column').count(),7,'Seven weekly bars');
    assert.equal(await page.locator('.week-panel .bar-column[aria-pressed=true]').count(),1,'Selected weekday and tooltip');
    assert.equal(await page.locator('.week-panel .bar-column.selected .bar-tooltip').count(),1);

   }
   if(name==='history'){await page.locator('.arctic-history-toolbar').waitFor({state:'visible'});await page.locator('.history-timeline').waitFor({state:'visible'});}
   if(name==='assignments') await page.locator('.assignment-horizon').waitFor({state:'visible'});
   if(name==='goals'){await page.locator('.arctic-goal-summary').waitFor({state:'visible'});await page.getByRole('heading',{name:'Savings, with purpose'}).waitFor({state:'visible'});}
   if(name==='calendar'){
    await page.locator('[data-calendar-state="ready"] .arctic-calendar-grid').waitFor({state:'visible'});
    assert.equal(await page.locator('.calendar-grid .calendar-day').count(),42,'Approved month grid always has six rows');
    assert.equal(await page.locator('.arctic-agenda-panel details').count(),0,'Agenda is flat, not legacy accordion');
    await page.locator('.agenda-class .agenda-time strong').first().waitFor({state:'visible'});
    await page.locator('.agenda-class .agenda-copy h3').first().waitFor({state:'visible'});
    const dot=page.locator('.calendar-dots i').first();
    const geometry=await dot.evaluate(el=>({w:el.getBoundingClientRect().width,h:el.getBoundingClientRect().height,r:getComputedStyle(el).borderRadius}));
    assert.ok(Math.abs(geometry.w-4)<.5&&Math.abs(geometry.h-4)<.5&&geometry.r==='50%','Calendar uses circular 4px dots');
   }
   if(name==='wealth') await page.locator('.arctic-balance-panel').waitFor({state:'visible'});
   // History can keep a connection open. Capture after the rendered UI, fonts and images are ready instead of requiring network silence.
   await page.waitForLoadState('domcontentloaded');
   await page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all(Array.from(document.images).filter(image=>image.loading!=='lazy').map(image=>image.decode().catch(()=>{})));
    window.scrollTo(0,0);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   });
   const metrics=await page.evaluate(()=>{
    const rect=selector=>{
     const el=document.querySelector(selector);
     if(!el)return null;
     const r=el.getBoundingClientRect();
     return {x:r.x,y:r.y,width:r.width,height:r.height};
    };
    return {
     viewport:{width:innerWidth,height:innerHeight},
     document:{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight},
     header:rect('.arctic-topbar'),rail:rect('.arctic-rail'),main:rect('.arctic-main'),
     overview:rect('.overview-panel'),stage:rect('.pin-stage'),
     dock:rect('.arctic-dock'),
     fonts:[...document.fonts].map(font=>({family:font.family,status:font.status})),
    };
   });
   assert.ok(metrics.document.width<=viewport.width+1,name+' has horizontal overflow at '+viewport.width);
   const filename=name+'-'+viewport.width+'x'+viewport.height+'.png';
   await page.screenshot({path:path.join(visualDir,filename),fullPage:false,animations:'disabled'});
   if([1440,390].includes(viewport.width)){
    await page.screenshot({path:path.join(visualDir,name+'-full-'+viewport.width+'x'+viewport.height+'.png'),fullPage:true,animations:'disabled'});
   }
   measurements.push({name,route,filename,...metrics});
   console.log('Visual evidence: '+filename+'; document width '+metrics.document.width);
   if(name==='today' && [1440,390].includes(viewport.width)){
    assert.ok(metrics.stage && metrics.stage.height>0,'Class timeline must be rendered');
    const pins=page.locator('.panorama .class-pin');
    for(let i=0;i<Math.min(2,await pins.count());i++){
     await pins.nth(i).click();
     const detail=page.getByRole('dialog').filter({has:page.getByRole('button',{name:'Close class details'})});
     await detail.waitFor({state:'visible'});
     await detail.locator('.class-forest-photo').evaluate(async image=>{await image.decode();if(!image.naturalWidth)throw Error('Class forest failed to decode');});
     await page.screenshot({path:path.join(visualDir,'today-class-'+(i+1)+'-'+viewport.width+'x'+viewport.height+'.png'),fullPage:false,animations:'disabled'});
     await detail.getByRole('button',{name:'Close class details'}).click();
     await detail.waitFor({state:'hidden'});
    }
   }
  }
 }
 assert.deepEqual(outbound,[],'Visual evidence must remain on the local synthetic origin');
 assert.deepEqual(browserErrors,[],'Visual capture browser runtime errors');
 fs.writeFileSync(path.join(visualDir,'measurements.json'),JSON.stringify({
  revision:process.env.GITHUB_SHA||null,
  mode:'synthetic-v1',browser:'Chromium',reducedMotion:true,
  note:'Synthetic data and safety banner differ from private reference; screenshots are not a pixel-diff verdict.',
  measurements,
 },null,2));
 await browser.close();browser=undefined;await stop();
 console.log('PASS: Chromium navigation across 13 routes, switch interaction and upload probe made zero external requests, no geolocation/push/session transport, and no runtime errors.');
 const blocked=await start({...demoEnv,CRYSTRACK_PREVIEW_MODE:''});
 for(const route of ['/','/api/profile','/api/auth/callback?code=fake','/_next/static/synthetic.js']) assert.equal((await fetch(blocked+route)).status,503,route);
 await stop();
 console.log('PASS: missing runtime demo flag fails closed, including API, callback and static assets.');
 fs.writeFileSync(path.join(artifactDir,'result.json'),JSON.stringify({routes,apiWriters:apiWriterInventory().length,externalRequests:outbound,offlineStorageActivations:signals.reduce((n,s)=>n+s.offlineStorage,0),offlineLockRequests:signals.reduce((n,s)=>n+s.offlineLocks,0),clientArtifactMarkersAbsent:markers.length,blockedMode:'passed',browserErrors},null,2));
} finally {if(browser)await browser.close();await stop();}
