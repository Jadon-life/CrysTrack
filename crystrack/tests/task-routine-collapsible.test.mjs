import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source=fs.readFileSync('src/app/tasks/page.tsx','utf8');

test('The approved Tasks door is one focus workspace, not a second routine dashboard',()=>{
 assert.match(source,/aria-label="Task in focus"/);
 assert.match(source,/aria-label="Your tasks"/);
 assert.match(source,/aria-label="Filter tasks"/);
 for(const label of ['All','Open','Watchlist','Done'])assert.ok(source.includes(label));
 assert.doesNotMatch(source,/<TaskWeekGrid|<DomainInsightCard|All routines|routine-readable-section/);
 assert.match(source,/listedTasks\.map/);
 assert.doesNotMatch(source,/listedTasks\.slice/);
});
test('Task focus, creation, completion, skipping and archive stay connected to real records',()=>{
 assert.match(source,/setFocusId\(task\.id\)/);
 assert.match(source,/setArchiveTarget\(task\)/);
 assert.match(source,/\/api\/tasks\/\$\{archiveTarget\.id\}\/archive/);
 assert.match(source,/await post\('\/api\/tasks'/);
 assert.match(source,/await loadTasks\(\)/);
 assert.match(source,/toggleTaskCompletion\(task\.id\)/);
 assert.match(source,/toggleTaskSkip\(focusTask\.id\)/);
 assert.match(source,/expectedRevision:task\?\.daily_revision/);
 assert.match(source,/disabled=\{\(!task\.scheduled_today && !task\.can_complete_dated\) \|\| task\.today_status==='skipped'\}/);
 assert.match(source,/aria-pressed=\{task\.today_status==='completed'\}/);
 assert.match(source,/fetcher\('\/api\/daily-records\/context'\)/);
});
