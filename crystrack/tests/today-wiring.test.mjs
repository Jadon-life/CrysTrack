import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Today shows the approved short next-move list, full Tasks door, and unchanged task writes/undo',()=>{
 const src=fs.readFileSync('src/app/page.tsx','utf8');
 const tasks=fs.readFileSync('src/app/tasks/page.tsx','utf8');
 assert.match(src,/todayTasks\.slice\(0,\s*3\)/);
 assert.match(src,/<Link href="\/tasks"/);
 assert.match(tasks,/listedTasks\.map/);
 assert.doesNotMatch(tasks,/listedTasks\.slice/);
 assert.match(src,/changeTask\(task, 'toggle'\)/);
 assert.match(src,/occurrences\/\$\{date\}\/\$\{action\}/);
 assert.match(src,/undoLastTaskAction/);
 assert.match(src,/const progress = summarizeToday\(tasks\)/);
 assert.match(src,/role="progressbar"/);
 assert.match(src,/aria-pressed/);
 assert.match(tasks,/occurrences\/\$\{schedulingDay\}\/skip/);
 assert.match(tasks,/toggleTaskSkip\(focusTask\.id\)/);
});
test('Today retains real timezone, assignments and wealth data without legacy dashboards',()=>{
 const src=fs.readFileSync('src/app/page.tsx','utf8');
 assert.match(src,/fetcher\('\/api\/profile'\)/);
 assert.match(src,/dayInTimezone\(timezone\)/);
 assert.match(src,/dueSoonAssignments\(assignments\)/);
 assert.match(src,/<Link href="\/assignments"/);
 assert.match(src,/fetcher\('\/api\/wealth'\)/);
 assert.doesNotMatch(src,/<(?:TodayStreak|DomainInsightCard|MiniCalendar|CalmDisclosure)\b/);
 assert.doesNotMatch(src,/👋/);
});
