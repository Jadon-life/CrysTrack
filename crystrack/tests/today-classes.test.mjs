import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const compile = (path) => {
  const fixtureModule = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(() => { throw new Error('no deps'); }, fixtureModule, fixtureModule.exports);
  return fixtureModule.exports;
};
const { detailedClassesForWeekday } = compile('src/lib/calendar-classes.ts');
const courses = [
  { id: 'get103', code: 'LAG-GET103', title: 'Engineering Applied Mathematics' },
  { id: 'mth', code: 'MTH101', title: 'Elementary Mathematics I' },
  { id: 'cpe119', code: 'LAG-CPE119', title: 'Fundamentals of Data Structures I' },
  { id: 'cpe117', code: 'LAG-CPE117', title: 'Introduction to Electronic Components' },
];
const timetable = [
  { id: '4', course_id: 'cpe117', weekday: 2, start_time: '17:00:00', end_time: '18:00:00', venue: 'RM 256', kind: 'lecture' },
  { id: '2', course_id: 'mth', weekday: 2, start_time: '14:00:00', end_time: '16:00:00', venue: 'DLI A1/A2/B Hall', kind: 'lecture' },
  { id: 'mon', course_id: 'mth', weekday: 1, start_time: '11:00:00', end_time: '12:00:00', venue: 'DLI A1/A2/B Hall', kind: 'lecture' },
  { id: '1', course_id: 'get103', weekday: 2, start_time: '08:00:00', end_time: '10:00:00', venue: 'JB/RB', kind: 'lecture' },
  { id: '3', course_id: 'cpe119', weekday: 2, start_time: '15:00:00', end_time: '17:00:00', venue: 'RM 256', kind: 'lecture' },
];

test('Today classes filter the current weekday and sort by start time', () => {
  const classes = detailedClassesForWeekday(2, timetable, courses, 13 * 60 + 16);
  assert.deepEqual(classes.map(({ course }) => course.code), ['LAG-GET103', 'MTH101', 'LAG-CPE119', 'LAG-CPE117']);
  assert.deepEqual(classes.map(({ status }) => status), ['done', 'next', 'later', 'later']);
  assert.equal(detailedClassesForWeekday(0, timetable, courses, 600).length, 0);
});

test('Today classes highlight a current class before the next class', () => {
  const classes = detailedClassesForWeekday(2, timetable, courses, 15 * 60 + 30);
  assert.deepEqual(classes.map(({ status }) => status), ['done', 'current', 'current', 'later']);
});

test('Arctic Today: header dump command, class pins, then Life overview (saved timezone)', () => {
  const page = fs.readFileSync('src/app/page.tsx', 'utf8');
  const card = fs.readFileSync('src/components/dashboard/today-classes.tsx', 'utf8');
  const shell = fs.readFileSync('src/components/layout/arctic-shell.tsx', 'utf8');
  // Dump moved to the shell header command (prompt v2); Today itself is
  // greeting/date, class pins over the forest stage, Life overview, lower
  // panels. No redundant Next Class card or AI dashboard.
  assert.match(shell, /<DumpBox variant="command" compactOpen=\{compactDump\}/);
  assert.doesNotMatch(page, /<DumpBox/);
  assert.match(page, /dynamic\(\(\) => import\('@\/components\/dashboard\/today-classes'\)/);
  assert.ok(page.indexOf('<TodayClasses') < page.indexOf('aria-label="Life overview"'));
  assert.ok(page.indexOf('aria-label="Life overview"') < page.lastIndexOf('className="today-lower"'));
  assert.doesNotMatch(page, /<DomainInsightCard/);
  assert.match(page, /dayContext\?\.timezone \|\| environment\.timezone/);
  assert.match(card, /fetcher\('\/api\/courses'\)/);
  assert.match(card, /const day = dayInTimezone\(timezone, now\)/);
  assert.match(card, /const weekday = day\.weekday/);
  assert.match(card, /detailedClassesForWeekday\(weekday, timetable, courses/);
  assert.match(card, /No classes today\. Tap a class\. Make it yours\./);
  assert.match(card, /course\?\.code/);
  assert.match(card, /course\?\.title/);
  assert.match(card, /entry\.venue/);
  assert.match(card, /entry\.kind/);
});
