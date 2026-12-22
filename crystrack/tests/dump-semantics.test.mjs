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

function syntheticConfirm({raw,proposedType,createdRecordType=null,destinations={}}) {
 const id=crypto.randomUUID();
 const semantic=interpret(raw,now).cards[0].semantic;
 const item={id,user_id:'A',status:'proposed',raw_segment:raw,proposed_type:proposedType,amount:null,currency:null,
  dump_id:'parent',position:0,title:raw,extracted:{semantic:{...semantic,model:'candidate-r24-2026-12'}},created_record_type:createdRecordType};
 const parent={id:'parent',user_id:'A',raw_text:raw};
 const seededDestinations=Object.fromEntries(Object.entries(destinations).map(([table,row])=>[
  table,row?{...row,id:row.id??id,user_id:row.user_id??'A'}:null,
 ]));
 const writes=[], reads=[];
 const client={auth:{getUser:async()=>({data:{user:{id:'A'}}})},from(table){
  let filters=[], patch=null;
  const row=table==='dump_items'?item:table==='dumps'?parent:seededDestinations[table]??null;
  const matches=()=>!!row&&filters.every(([kind,key,value])=>kind==='like'
   ? String(row[key]??'').startsWith(value.replace(/%$/,''))
   : kind==='in'?value.includes(row[key])
   : kind==='is'?row[key]===value
   : row[key]===value);
  const exec=()=>{
   reads.push(table);
   if(!matches())return {data:null,error:null};
   if(patch)Object.assign(row,patch);
   return {data:{...row},error:null};
  };
  return {select(){return this},eq(k,v){filters.push(['eq',k,v]);return this},is(k,v){filters.push(['is',k,v]);return this},
   in(k,v){filters.push(['in',k,v]);return this},like(k,v){filters.push(['like',k,v]);return this},limit(){return this},
   update(p){patch=p;return this},maybeSingle:exec,single:exec,
   upsert(data){writes.push({table,data});return {error:null}},insert(data){writes.push({table,data});return {error:null}},
   then(resolve){resolve(exec())}};
 }};
 const mod={};
 const source=fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts','utf8');
 new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:1,target:8}}).outputText)(
  n=>n==='@/lib/supabase/server'?{createClient:async()=>client}:n.startsWith('@/')?load('src/'+n.slice(2)+'.ts'):native(n),mod);
 return {id,item,writes,reads,post:async(body={action:'confirm'})=>mod.POST({json:async()=>body},{params:{id}})};
}

test('active filing reservation is never replaced without proof of staleness',async()=>{
 const flow=syntheticConfirm({raw:'Call my sister',proposedType:'task',createdRecordType:'filing-original-request'});
 const result=await flow.post({action:'confirm',title:'Call my sister later'});
 assert.equal(result.status,409);
 assert.equal(flow.item.created_record_type,'filing-original-request');
 assert.equal(flow.writes.length,0);
 assert.ok(flow.reads.includes('money_entries'));
 assert.ok(flow.reads.includes('goals'));
 assert.ok(flow.reads.includes('assignments'));
 assert.ok(flow.reads.includes('recurring_tasks'));
 assert.ok(flow.reads.includes('notes'));
 assert.ok(flow.reads.includes('wealth_recurring_bills'));
 assert.ok(flow.reads.includes('wealth_expected_flows'));
 assert.ok(flow.reads.includes('wealth_debts'));
 assert.ok(flow.reads.includes('wealth_monthly_budgets'));
});

test('changed retry cannot file into another destination after a reserved write',async()=>{
 const flow=syntheticConfirm({raw:'Call my sister',proposedType:'task',createdRecordType:'filing-original-request',
  destinations:{recurring_tasks:{id:null},notes:null}});
 // The old task destination exists under the Dump UUID; changing the proposal
 // to a note must be rejected before a second destination write.
 flow.item.created_record_type='filing-original-request';
 const result=await flow.post({action:'confirm',correctedType:'note'});
 assert.equal(result.status,409);
 assert.match((await result.json()).error,/Existing destination: task/);
 assert.equal(flow.writes.length,0);
 assert.equal(flow.item.created_record_type,'filing-original-request');
});
