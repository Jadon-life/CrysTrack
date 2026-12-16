import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.cwd(); const read = (path) => readFileSync(join(root, path), 'utf8');

test('Arctic Today composition replaces September panels, real features kept below', () => {
  const dashboard = read('src/app/page.tsx');
  // Prompt v2: single Life overview + lower panels; September Wealth
  // Overview / Daily reminder panels are gone, the rest survive as
  // disclosures under the Arctic composition.
  for (const marker of ['Life overview','Your next move','Your momentum','This week',"Today&apos;s tasks",'Goal check-ins','Assignments & reminders','Recent activity','MiniCalendar']) assert.match(dashboard, new RegExp(marker));
  assert.doesNotMatch(dashboard, /Wealth Overview|Daily reminder/);
  assert.match(dashboard, /todayGroups\.map/);
  assert.match(dashboard, /changeTask\(task, 'toggle'\)/);
  assert.doesNotMatch(dashboard, /dashboard-bottom-rail/);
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

test('routine schedule area keeps dedicated readability treatment', () => {
  const tasks = read('src/app/tasks/page.tsx');
  const css = read('src/app/globals.css');
  assert.match(tasks, /routine-readable-section/);
  assert.match(css, /\.routine-readable-section/);
});

test('Wealth backend remains real, not hardcoded', () => {
  const dashboard = read('src/app/page.tsx');
  assert.match(dashboard, /fetcher\('\/api\/wealth'\)/);
  assert.match(dashboard, /wealthSummary\.availableBalance/);
  assert.doesNotMatch(dashboard, /availableBalance:\s*0/);
});
