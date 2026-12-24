import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('overdue goals are closed and cannot be checked in', () => {
  const page = read('src/app/goals/page.tsx');
  const route = read('src/app/api/goals/[id]/checkins/route.ts');

  assert.match(page, /goalIsOverdue/);
  assert.match(page, /Deadline passed/);
  assert.match(page, /disabled=\{overdue\|\|!state\.available\}/);
  assert.match(route, /Goal deadline has passed; check-ins are closed/);
});

test('overdue assignments remain completable', () => {
  const page = read('src/app/assignments/page.tsx');
  const complete = read('src/app/api/assignments/[id]/complete/route.ts');

  assert.match(page, /const overdue = assignment\.computed_status === 'overdue'/);
  assert.match(page, /!finished&&<button[^>]*disabled=\{Boolean\(busy\)\}[^>]*onClick=\{\(\)=>void complete\(assignment\)\}/);
  assert.match(page, /aria-label=\{overdue\?`Finish Late: \$\{assignment.title\}`:`Complete \$\{assignment.title\}`\}/);
  assert.match(page, /Finish Late/);
  assert.match(complete, /mutateAssignment\(request, 'complete'/);
});

test('task retirement preserves history; goal and assignment delete routes remain owner scoped', () => {
  const routes = [
    read('src/app/api/goals/[id]/route.ts'),

  ];

  for (const route of routes) {
    assert.match(route, /export async function DELETE/);
    assert.match(route, /\.eq\('user_id', user\.id\)/);
    assert.match(route, /\.from\('reminders'\)/);
  }

  assert.match(read('src/app/api/assignments/[id]/route.ts'), /mutateAssignment\(request, 'delete'/);
  assert.match(read('src/db/migrations/0016_assignment_lifecycle.sql'), /DELETE FROM public.reminders WHERE user_id=u/);
  assert.match(read('src/app/api/tasks/[taskId]/route.ts'), /rpc\('daily_retire_routine'/);
  assert.match(read('src/app/tasks/page.tsx'), /completion history stays available/);
  for (const page of ['goals','assignments']) {
    const source = read(`src/app/${page}/page.tsx`);
    assert.match(source, /<ConfirmRemoval title=\{`Delete \$\{removing\.title\}\?`\}/);
    assert.match(source, /description="This permanently removes/);
  }
  assert.match(read('src/components/shared/arctic-dialog.tsx'), /Delete permanently/);
});
