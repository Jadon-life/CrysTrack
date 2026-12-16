import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.cwd(); const read = (path) => readFileSync(join(root, path), 'utf8');

test('Arctic Today contains the single overview and three approved lower panels',()=>{
 const dashboard=read('src/app/page.tsx');
 for(const marker of ['Life overview','Your next move','Your momentum','This week'])assert.ok(dashboard.includes(marker));
 assert.doesNotMatch(dashboard,/Wealth Overview|Daily reminder|<TodayStreak|<DomainInsightCard|<CalmDisclosure|<MiniCalendar/);
 assert.match(dashboard,/todayTasks\.slice\(0, 3\)/);
 assert.match(dashboard,/changeTask\(task, 'toggle'\)/);
 assert.doesNotMatch(dashboard,/dashboard-bottom-rail/);
});

test('previous CrysTrack logo remains restored', () => {
  const navigation = read('src/components/navigation/top-navigation.tsx');
  assert.match(navigation, /Diamond/);
  assert.match(navigation, /topnav-brandmark/);
});

test('prototype background uses aurora scene while environment pool remains', () => {
  const environment = read('src/lib/environment.ts');
  assert.match(environment, /ENVIRONMENT_BACKGROUND_POOL/);
  assert.match(environment, /slotStartMinute: 1230/);
  const component = read('src/components/layout/environment-background.tsx');
  assert.match(component, /AuroraScene/);
  assert.match(component, /three-scene/);
  assert.doesNotMatch(component, /new Image\(|setInterval/);
});

test('Task focus and list use the Arctic composition rather than the former routine dashboard',()=>{
 const tasks=read('src/app/tasks/page.tsx');
 const css=read('src/app/arctic-v2.css');
 assert.match(tasks,/arctic-task-focus/);
 assert.match(tasks,/arctic-task-list/);
 assert.match(css,/\.arctic-task-focus/);
 assert.doesNotMatch(tasks,/routine-readable-section|<TaskWeekGrid/);
});

test('Wealth backend remains real, not hardcoded', () => {
  const dashboard = read('src/app/page.tsx');
  assert.match(dashboard, /fetcher\('\/api\/wealth'\)/);
  assert.match(dashboard, /wealthSummary\.safeToSpend/);
  assert.doesNotMatch(dashboard, /availableBalance:\s*0/);
});
