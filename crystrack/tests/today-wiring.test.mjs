import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Today toggle/undo wiring intact; skip API still wired in Tasks; full list kept', () => {
  const src = fs.readFileSync('src/app/page.tsx', 'utf8');
  assert.doesNotMatch(src, /todayTasks\.slice\(0,\s*7\)/);
  assert.match(src, /todayGroups\.map/); // full grouped list in the disclosure
  assert.match(src, /changeTask\(task, 'toggle'\)/);
  assert.match(src, /occurrences\/\$\{date\}\/\$\{action\}/); // toggle/skip endpoint shape
  assert.match(src, /undoLastTaskAction/);
  assert.match(src, /const progress = summarizeToday\(tasks\)/);
  assert.match(src, /role="progressbar"/);
  assert.match(src, /aria-pressed/);
  // Arctic v2 Today has no skip button; the skip action itself must remain
  // wired where it now lives (Tasks page + week grid), not silently lost.
  const tasks = fs.readFileSync('src/app/tasks/page.tsx', 'utf8');
  assert.match(tasks, /occurrences\/\$\{schedulingDay\}\/skip/);
  assert.match(tasks, /toggleTaskSkip\(task\.id\)/);
});

test('Today obtains profile timezone and keeps finance APIs unchanged', () => {
  const src = fs.readFileSync('src/app/page.tsx', 'utf8');
  assert.match(src, /fetcher\('\/api\/profile'\)/);
  assert.match(src, /dayInTimezone\(timezone\)/);
  assert.match(src, /dueSoonAssignments\(assignments\)/);
  // Arctic composition links out to the real sections instead of the old
  // summary-card hrefs; reminders live in the assignments disclosure.
  assert.match(src, /<Link href="\/tasks"/);
  assert.match(src, /<Link href="\/history"/);
  assert.match(src, /fetcher\('\/api\/reminders\?limit=6'\)/);
  assert.match(src, /title="Assignments & reminders"/);
  assert.doesNotMatch(src, /👋/);
});
