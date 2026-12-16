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
const { classesForWeekday, timetableByWeekday } = compile('src/lib/calendar-classes.ts');
const courses = [
  { id: 'mth', code: 'MTH101', title: 'Elementary Mathematics I' },
  { id: 'get', code: 'GET101', title: 'Engineer in Society' },
  { id: 'cpe', code: 'LAG-CPE119', title: 'Fundamentals of Data Structures I' },
];
const timetable = [
  { id: '3', course_id: 'cpe', weekday: 2, start_time: '15:00:00', end_time: '17:00:00', venue: 'RM 256' },
  { id: '1', course_id: 'get', weekday: 1, start_time: '10:00:00', end_time: '11:00:00', venue: 'ELT' },
  { id: '2', course_id: 'mth', weekday: 2, start_time: '14:00:00', end_time: '16:00:00', venue: 'DLI A1/A2/B Hall' },
];

test('recurring classes repeat by weekday and sort by start time with venue', () => {
  assert.deepEqual(classesForWeekday(2, timetable, courses).map((event) => event.title), [
    '14:00–16:00 · MTH101 · DLI A1/A2/B Hall',
    '15:00–17:00 · LAG-CPE119 · RM 256',
  ]);
  assert.equal(classesForWeekday(0, timetable, courses).length, 0);
});

test('weekly layout is Monday first and entries are time ordered', () => {
  const days = timetableByWeekday(timetable);
  assert.deepEqual(days.map((day) => day.name), ['Monday', 'Tuesday']);
  assert.deepEqual(days[1].entries.map((entry) => entry.id), ['2', '3']);
});

test('calendar reads courses and panel is display-only with timetable before courses', () => {
  const page = fs.readFileSync('src/app/calendar/page.tsx', 'utf8');
  const panel = fs.readFileSync('src/components/courses/courses-panel.tsx', 'utf8');
  assert.match(page, /fetcher\('\/api\/courses'\)/);
  assert.match(page, /classesForWeekday\(weekday,\s*timetable,\s*courses\)/);
  assert.match(page, /selectedClasses=detailedClassesForWeekday/);
  assert.match(page, /className="agenda-class"/);
  assert.match(page, /className="calendar-dots"/);
  assert.ok(panel.indexOf('Weekly timetable') < panel.indexOf('>Courses</h3>'));
  assert.doesNotMatch(panel, /<form|<input|<select|post\(|Add course|Timetable slot saved|Material pointer saved/);
});
