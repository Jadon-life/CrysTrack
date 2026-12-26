import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { createRequire } from 'node:module';

test('cancel is scoped to authenticated owner, explicit item IDs and pending status', () => {
 const route=fs.readFileSync('src/app/api/dumps/cancel/route.ts','utf8');
 assert.match(route,/auth\.getUser\(\)/);
 assert.match(route,/if \(!user\)/);
 assert.ok(route.includes(".eq('user_id', user.id)"));
 assert.ok(route.includes(".in('id', itemIds)"));
 assert.ok(route.includes(".in('status', ['proposed', 'needs_review'])"));
 assert.ok(route.includes(".select('id,status')"));
 assert.ok(route.includes("finalStatus.get(id) !== 'dismissed'"));
 assert.match(route,/status: 'dismissed'/);
 assert.doesNotMatch(route,/dump_corrections|money_entries|dump_shadow_scores/);
 assert.match(route,/if \(error\) return NextResponse\.json/);
});
test('current review cancels only displayed items and waits for acknowledgement', () => {
 const ui=fs.readFileSync('src/components/dump/dump-box.tsx','utf8');
 assert.ok(ui.includes('await discard(reviewItems.map(item => item.id))'));
 assert.ok(ui.includes("data?.cancelled !== true"));
 assert.ok(ui.includes('removedIds.current.add(id)'));
 assert.ok(ui.includes('if (!open) void cancelReview()'));
 assert.ok(!ui.includes('Closing keeps unconfirmed items waiting'));
 const confirm=fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts','utf8');
 assert.ok(confirm.includes('This item was cancelled and cannot be filed.'));
});

test('bulk cancel verifies each final status and does not report confirmed items as cancelled',async()=>{
 const ids=[crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID()];
 const rows=new Map([
  [ids[0],{id:ids[0],user_id:'owner',status:'proposed',created_record_type:null}],
  [ids[1],{id:ids[1],user_id:'owner',status:'confirmed',created_record_type:'money_entry'}],
  [ids[2],{id:ids[2],user_id:'owner',status:'needs_review',created_record_type:null}],
 ]);
 const client={auth:{getUser:async()=>({data:{user:{id:'owner'}}})},from(table){
  assert.equal(table,'dump_items');
  const filters=[];let patch=null;
  const matches=row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='is'?row[key]===value:row[key]===value);
  const query={
   select(){return this},eq(k,v){filters.push(['eq',k,v]);return this},is(k,v){filters.push(['is',k,v]);return this},
   in(k,v){filters.push(['in',k,v]);return this},update(value){patch=value;return this},
   then(resolve){
    if(patch){for(const row of rows.values())if(matches(row))Object.assign(row,patch);return resolve({error:null});}
    return resolve({data:[...rows.values()].filter(matches).map(row=>({...row})),error:null});
   },
  };
  return query;
 }};
 const source=fs.readFileSync('src/app/api/dumps/cancel/route.ts','utf8');
 const mod={exports:{}};
 const next={NextResponse:{json:(body,options={})=>({status:options.status??200,body,headers:options.headers})}};
 new Function('require','module','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(
  name=>name==='next/server'?next:name==='@/lib/supabase/server'?{createClient:async()=>client}:createRequire(import.meta.url)(name),mod,mod.exports);
 const result=await mod.exports.POST({json:async()=>({itemIds:ids})});
 assert.equal(result.status,409);
 assert.notEqual(result.body.cancelled,true);
 assert.deepEqual(result.body.cancelledIds,[ids[0],ids[2]]);
 assert.deepEqual(result.body.notCancelledIds,[ids[1]]);
 assert.equal(rows.get(ids[1]).status,'confirmed');
});
