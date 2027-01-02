import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const {activityYear,habit,shift}=await import('data:text/javascript,'+encodeURIComponent(ts.transpileModule(
 fs.readFileSync('src/lib/activity.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText));
const today='2028-03-06';
function rows(states){
 return states.map((status,i)=>({date:shift(today,i-states.length+1),evidence:status==='unknown'?'incomplete':'verified',
   outcomes:status==='off'?[]:[{routineId:'a',status}]}));
}
test('Verified weekdays bridge weekends, skips pause and today stays open',()=>{
 const history=rows(['missed','completed','skipped','completed','off','off','pending']);
 const stats=habit(today,'a',history);
 assert.equal(stats.current,2);assert.equal(stats.best,2);assert.equal(stats.rate,67);
 assert.equal(habit(today,'a',rows(['completed','unknown','completed'])).current,1);
 assert.equal(habit(today,'a',rows(['completed','pending','pending'])).current,0);
});
test('Rolling year includes leap day, counts one effect per identity and preserves evidence gaps',()=>{
 const history=rows(['completed','off','off']);
 const check={id:'goal-1:week-1',kind:'check-ins',day:shift(today,-1)};
 const complete={day:today,id:'task-1',kind:'tasks'};
 const year=activityYear(today,history,[check,check,complete,complete]);
 assert.equal(year.days.length,365);
 assert.ok(year.days.some(d=>d.day==='2028-02-29'));
 assert.equal(year.total,3);assert.equal(year.current,3);assert.equal(year.best,3);
 assert.equal(year.days[0].verified,false);
 const reopened=activityYear(today,history,[check]);
 assert.equal(reopened.total,2);assert.equal(reopened.current,2);
 assert.equal(reopened.days.at(-1).verified,true);
});
