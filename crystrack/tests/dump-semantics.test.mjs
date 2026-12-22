import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url),
  cache = new Map();
function load(f) {
  f = path.resolve(f);
  if (cache.has(f)) return cache.get(f).exports;
  const mod = { exports: {} };
  cache.set(f, mod);
  new Function(
    'require',
    'module',
    'exports',
    ts.transpileModule(fs.readFileSync(f, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )(
    (n) => (n.startsWith('.') ? load(path.resolve(path.dirname(f), n + '.ts')) : native(n)),
    mod,
    mod.exports,
  );
  return mod.exports;
}
const {interpret,filingError}=load('src/lib/dump/decide.ts');
const {sortDump}=load('src/lib/dump-sorter.ts');
const read=name=>fs.readFileSync('tests/fixtures/'+name+'.jsonl','utf8').trim().split('\n').map(JSON.parse);
const pilot=read('dump-development'), history=read('dump-intelligence-v3-development-seed');
const now=new Date('2026-12-21T08:00Z');
for(const weights of ['dump-model-live','dump-model']){
 const opts={model:load('src/lib/'+weights+'.ts').default,timezone:'Africa/Lagos'};
 const parse=(text,at=now,mem=[])=>interpret(text,at,mem,opts);
 test(weights+' development comparison',()=>{
  const inputs=[...pilot,...history].map(r=>[r.input??r.canonicalInput,new Date(r.captureAt??r.semantic.temporalAnchor.captureTimestamp??'2026-12-16T23:30Z')]);
  const baseline=inputs.map(([t,d])=>sortDump(t,d,[],opts));
  const actual=inputs.map(([t,d],i)=>parse(t,i<pilot.length && !pilot[i].semantic.temporalAnchor.captureTimestamp ? null : d));
  if(process.env.DUMP_EVIDENCE_DIR){
   const file=path.join(process.env.DUMP_EVIDENCE_DIR,weights+'.jsonl');
   fs.writeFileSync(file,inputs.map(([input],i)=>JSON.stringify({
    input,expected:(pilot[i]??history[i-pilot.length]).expected,before:baseline[i],after:actual[i],
   })).join('\n')+'\n');
  }
  const types=a=>a.map(p=>p.type).join(',');
  for(const set of [baseline,actual.map(r=>r.cards)]){
   const h=set.slice(11);
   console.log(weights,'pilot ordered',pilot.filter((r,i)=>types(set[i])===types(r.expected.records)).length,
    'historical literal ordered',history.filter((r,i)=>types(h[i])===types(r.expected.items)).length,
    'count',history.filter((r,i)=>h[i].length===r.expected.items.length).length);
  }
  assert.equal(actual[1].cards[0].date,null);
  assert.equal(actual[2].cards[1].amount,5000);
  assert.equal(actual[3].cards[0].semantic.frame.speaker,'My friend');
  assert.equal(actual[3].cards[0].amount,null);
  assert.equal(actual[4].cards[0].amount,800);
  assert.equal(actual[5].cards[0].counterparty,null);
  assert.equal(actual[5].cards[0].semantic.frame.recipient,'owner');
  assert.deepEqual(actual[6].cards.map(p=>[p.semantic.role,p.amount]),[['obligation',3500],['installment',3500]]);
  assert.deepEqual(actual[7].cards.map(p=>p.amount),[30000,1500]);
  assert.equal(actual[8].cards[0].date,null);
  assert.equal(actual[9].cards[0].semantic.role,'repayment');
  assert.equal(actual[10].cards[0].amount,null);
  const seed=n=>actual[pilot.length+n-1].cards[0];
  assert.equal(seed(1).type,'expense');
  assert.equal(seed(8).semantic.role,'refund');
  assert.equal(seed(8).semantic.disposition,'blocked');
  assert.equal(seed(25).frequency,'one_off');
  assert.equal(seed(25).direction,'expense');
  for(const index of [16,75]){
    const risky=actual[pilot.length+index-1].cards.filter(x=>x.amount!=null);
    assert.ok(risky.length && risky.every(x=>x.semantic.disposition==='blocked'));
    if(index===16) assert.deepEqual(risky.map(x=>x.semantic.role),['money_movement']);
    else assert.ok(risky.every(x=>x.type==='expense'));
  }
  const errors=[];
  pilot.forEach((r,i)=>{
   const {cards,decision,frames}=actual[i];
   const got=cards.map(x=>[x.type,x.semantic.disposition]);
   const want=r.expected.records.map(x=>[x.type,x.disposition]);
   if(JSON.stringify(got)!==JSON.stringify(want)||decision!==r.expected.decision)
     errors.push([r.scenarioId,got,want,frames.map(f=>[f.raw,f.actor]),cards.map(p=>p.question)]);
  });
  assert.deepEqual(errors,[]);
 });
 test(weights+' boundaries',()=>{
  const first=t=>parse(t).cards[0];
  assert.equal(first('I need to learn web dev.').type,'goal');
  assert.equal(first('Study HTML for one hour tonight.').type,'task');
  assert.equal(first('Study for my exam tonight.').type,'task');
  assert.equal(first('MTH101 test tomorrow.').type,'assignment');
  assert.equal(first('Test my website tonight.').type,'task');
  assert.equal(first('Finish my CSS assignment by Friday.').type,'assignment');
  assert.equal(first('PHY101 test might be next Friday').dateCertainty,'tentative');
  assert.equal(first('I need to have a Maths textbook by 7th of next month').date,'2027-01-07');
  assert.equal(first('I borrowed 10k from Daniel').debtKind,'liability');
  assert.equal(first('I lent Daniel 10k').debtKind,'receivable');
  assert.equal(first('Daniel lent me 10k').debtKind,'liability');
  assert.equal(first('Daniel repaid me 10k').semantic.disposition,'blocked');
  assert.equal(first('I repaid Daniel 10k').semantic.role,'repayment');
  assert.equal(parse("I didn't buy food").decision,'no_action');
  assert.equal(parse('I plan to spend 3k tomorrow').cards[0].semantic.disposition,'blocked');
  const text='I paid ₦1,200.50 for rice and $12 for a book';
  const {cards,frames}=parse(text);
  assert.deepEqual(cards.map(x=>[x.amount,x.currency]),[[1200.5,'NGN'],[12,'USD']]);
  for(const f of frames) assert.equal(text.slice(f.start,f.end),f.raw);
  assert.equal(cards[1].semantic.disposition,'blocked');
  assert.equal(parse('Submit CSC 101 assignment tomorrow',new Date('2026-12-31T23:30Z')).cards[0].date,'2027-01-02');
  assert.equal(first('I paid NGN 500 for data and NGN 800 for rice').amount,500);
  assert.equal(first('I owe Daniel 10k').semantic.role,'balance');
  assert.equal(first('I repaid Daniel 10k').counterparty,'Daniel');
  assert.equal(first('Daniel owes me 10k').debtKind,'receivable');
  const quote='Ada said “I paid 5k, then bought a hat.”';
  assert.equal(parse(quote,now,[{rawSegment:quote,proposedType:'note',correctedType:'expense'}]).cards[0].type,'note');
  assert.equal(parse('Call Ada and I repaid John 2k').decision,'partial_review');
  assert.equal(first('Read Things Fall Apart tonight.').type,'task');
  assert.equal(parse('Ada said I paid 5k.').cards[0].type,'note');
  const sister=parse('My sister will submit her assignment Friday.').cards[0];
  assert.equal(sister.type,'note');
  assert.equal(sister.semantic.frame.actor,'My sister');
  assert.equal(first('Remind me to call my sister.').type,'task');
  assert.equal(filingError(sister,{correctedType:'assignment'}).includes('another person'),true);
 });
 if(process.env.DUMP_BENCH) test(weights+' warm latency',()=>{
  const sample=history.map(r=>r.input);
  const functions=[t=>sortDump(t,now,[],opts),t=>parse(t)];
  const timings=[[],[]];
  for(const fn of functions) sample.forEach(fn);
  // Alternate order to limit drift in shared CPU availability.
  for(let i=0;i<8;i++)for(const t of sample)for(const index of (i%2?[1,0]:[0,1])){
    const start=performance.now();
    functions[index](t);
    timings[index].push(performance.now()-start);
  }
  for(const ms of timings){
   ms.sort((a,b)=>a-b);
   console.log('median/p95 ms',ms[336],ms[638]);
  }
 });
}

test('synthetic owner-scoped confirmation, cancellation and retry',async()=>{
 const id=crypto.randomUUID();
 let owner='A';
 let moneyRecord=null;
 const raw='I paid NGN 800 for transport';
 const semantic=interpret(raw,now).cards[0].semantic;
 const item={id,user_id:'A',status:'proposed',raw_segment:raw,proposed_type:'expense',amount:800,currency:'NGN',
  dump_id:'parent',position:0,title:'Fare',extracted:{semantic:{...semantic,model:'candidate-r24-2026-12'}},created_record_type:null};
 const writes=[];
 const client={auth:{getUser:async()=>({data:{user:{id:owner}}})},from(table){
  const row=table==='dumps'?{id:'parent',user_id:'A',raw_text:raw}:table==='money_entries'?(moneyRecord??{id:null}):item;
  let patch,ok=true;
  const exec=()=>{if(ok&&patch)Object.assign(row,patch);return {data:ok?{...row}:null,error:null}};
  return {select(){return this},eq(k,v){ok=ok&&row[k]===v;return this},is(k,v){return this.eq(k,v)},
   in(k,a){ok=ok&&a.includes(row[k]);return this},update(p){patch=p;return this},
   maybeSingle:()=>ok?exec():{data:null,error:null},single:()=>ok?exec():{data:null,error:null},upsert(data){
    writes.push({table,data}); if(table==='money_entries'&&!moneyRecord)moneyRecord={...data};return {error:null};},
   insert(){return {error:null}}};
 }};
 const mod={};
 const source=fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts','utf8');
 new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:1,target:8}}).outputText)(
  n=>n==='@/lib/supabase/server'?{createClient:async()=>client}:n.startsWith('@/')?load('src/'+n.slice(2)+'.ts'):native(n),mod);
 const post=async(body={action:'confirm'})=>(await mod.POST({json:async()=>body},{params:{id}})).status;
 owner='B';
 assert.equal(await post(),404);
 owner='A';
 assert.equal(await post({}),400);
 assert.equal(await post({action:'confirm',correctedType:'debt'}),409);
 item.created_record_type='filing-failed-before-write';
 assert.equal(await post({action:'confirm',amount:801}),200);
 assert.equal(moneyRecord.amount,801);
 assert.equal(item.amount,801);
 assert.equal(await post({action:'confirm',amount:801}),200);
 assert.equal(writes.length,1);
 item.status='proposed'; item.created_record_type='filing-interrupted'; moneyRecord={id,user_id:'A',source:'dump',type:'expense',amount:801};
 assert.equal(await post({action:'confirm',amount:801}),200);
 assert.equal(writes.length,1);
 moneyRecord=null; item.status='proposed'; item.amount=800; item.created_record_type=null;
 assert.equal(await post({action:'dismiss'}),200);
 assert.equal(await post(),409);
 assert.equal(writes.length,1);
 item.status='proposed';
 item.created_record_type='filing-other-request';
 assert.equal(await post(),200);
 assert.equal(await post({action:'dismiss'}),409);
 assert.equal(writes.length,2);
 item.status='proposed'; item.created_record_type='filing-stale'; moneyRecord=null;
 assert.deepEqual(await Promise.all([post(),post()]),[200,200]);
 assert.equal(moneyRecord.id,id);
 assert.equal(writes.filter(x=>x.data.id===id).length,4);
});
