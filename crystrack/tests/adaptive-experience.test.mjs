import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = process.cwd();
const read = (path) => readFileSync(join(root, path), 'utf8');

test('Arctic shell navigation follows the approved information architecture', () => {
  const nav = read('src/components/navigation/nav-items.tsx');
  for (const label of ['Today', 'Tasks', 'Assignments', 'Goals', 'Calendar', 'Wealth', 'History', 'Settings']) assert.match(nav, new RegExp(`label: '${label}'`));
  assert.doesNotMatch(nav, /label: '(Plan|Insights|AI)'/);
  // Arctic v2: compact left rail + mobile dock replace the top navigation.
  const layout = read('src/components/layout/app-layout.tsx');
  assert.match(layout, /<ArcticShell>/);
  assert.doesNotMatch(layout, /<TopNavigation/);
  assert.match(layout, /function AuthEnvironment/);
  assert.ok(layout.includes('/arctic/forest.webp'));
  assert.ok(layout.includes('auth-environment__image'));
  assert.doesNotMatch(layout, /EnvironmentBackground/); // auth uses the approved Arctic forest photograph
  const shell = read('src/components/layout/arctic-shell.tsx');
  assert.match(shell, /<nav className=\{`arctic-rail\$\{tourRail \? ' is-touring' : ''\}`\} aria-label="Main navigation"/);
  assert.match(shell, /className="arctic-dock" aria-label="Mobile navigation"/);
  assert.match(shell, /navItems\.map/);
  assert.match(shell, /aria-current=\{active \? 'page' : undefined\}/);
});

test('environment keeps local scenes while live weather and location services remain enabled', () => {
  const environment = read('src/lib/environment.ts');
  assert.match(environment, /api\.open-meteo\.com\/v1\/forecast/);
  assert.match(environment, /reverse-geocode-client|bigdatacloud/i);
  assert.match(environment, /export async function loadEnvironment/);
  assert.match(environment, /fallbackEnvironment\(\)/);
  for (const phase of ['morning', 'day', 'golden', 'evening', 'night']) assert.match(environment, new RegExp(`'${phase}'`));
  for (const minute of [0,300,390,540,750,960,1110,1230]) assert.match(environment, new RegExp(`slotStartMinute: ${minute}`));
  assert.doesNotMatch(environment, /\/api\/backgrounds\//);
  const theme = read('src/lib/theme.ts');
  for (const color of ['#0B2A3D', '#104E6F', '#1E7EA0', '#4DB6D6', '#A9E4F7', '#E6F8FF']) assert.match(theme, new RegExp(color));
  assert.doesNotMatch(theme, /#(?:2bff9e|b6ff5e|4ade80|48d7d0|4fd1c5)/i);
});

test('glass surfaces remain over the prototype aurora scene', () => {
  const css = read('src/app/globals.css');
  const renderer = read('src/components/layout/environment-background.tsx');
  assert.match(css, /\.crys-glass-card/);
  assert.match(css, /backdrop-filter: none/);
  assert.doesNotMatch(css, /backdrop-filter: blur/);
  assert.match(css, /--theme-glass-tint/);
  assert.match(renderer, /AuroraScene/);
});

test('task accountability distinguishes completed, missed and skipped', () => {
  const migration = read('src/db/migrations/0002_adaptive_experience.sql');
  assert.match(migration, /task_status ADD VALUE IF NOT EXISTS 'skipped'/);
  assert.match(migration, /activity_type ADD VALUE IF NOT EXISTS 'task_skipped'/);
  assert.ok(existsSync(join(root, 'src/app/api/tasks/[taskId]/occurrences/[date]/skip/route.ts')));
});

test('reminders remain server-dispatched with delivery safeguards', () => {
  const dispatcher = read('src/app/api/reminders/dispatch/route.ts');
  assert.match(dispatcher, /CRON_SECRET/);
  assert.match(dispatcher, /deliveryKey/);
  assert.match(dispatcher, /MAX_DELIVERY_ATTEMPTS/);
  const sw = read('public/sw.js');
  // Push shares the worker without changing network-first or /api/ rules.
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /pushDisplayAllowed/);
  assert.match(sw, /renotify: false/);
  assert.match(sw, /NETWORK-FIRST/);
  assert.match(sw, /startsWith\('\/api\/'\)\) return/);
});

test('goal intelligence remains intact', () => {
  const provider = read('src/lib/ai/goal-openrouter.ts');
  assert.match(provider, /json_schema/);
  assert.match(provider, /insufficient_evidence/);
  const analyzer = read('src/lib/goals/analyze-goal.ts');
  assert.match(analyzer, /numericProgress/);
});

test('PWA and production configuration remain present', () => {
  assert.ok(existsSync(join(root, 'src/app/manifest.ts')));
  assert.ok(existsSync(join(root, 'public/sw.js')));
  assert.ok(existsSync(join(root, 'postcss.config.js')));
});

test('Arctic greeting: Today heading plus local-clock profile greeting, not solar phase', () => {
  const dashboard = read('src/app/page.tsx');
  // Prompt v2 branded wording on Today itself.
  assert.match(dashboard, /<p className="greeting">Today, as it is\.<\/p>/);
  assert.doesNotMatch(dashboard, /greetingForPhase\(environment\.phase\)/);
  // The time-of-day greeting lives in the shell profile chip and follows
  // the local clock, never the solar/environment phase.
  const shell = read('src/components/layout/arctic-shell.tsx');
  assert.match(shell, /environment\.localTime/);
  assert.match(shell, /localHour < 12 \? 'Good morning'/);
  assert.match(shell, /localHour < 17 \? 'Good afternoon' : 'Good evening'/);
  assert.doesNotMatch(shell, /greetingForPhase|environment\.phase/);
});
