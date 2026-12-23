import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url),
  cache = new Map();
function load(f) {
  f = path.resolve(f);
  if (cache.has(f)) return cache.get(f).exports;
  const mod = { exports: {} };
  cache.set(f, mod);
  new Function(
    'require',
    'module',
    'exports',
    ts.transpileModule(fs.readFileSync(f, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )(
    (n) => (n.startsWith('.') ? load(path.resolve(path.dirname(f), n + '.ts')) : native(n)),
    mod,
    mod.exports,
  );
  return mod.exports;
}
const { sortDump } = load('src/lib/dump-sorter.ts');
// Fixed "now": Saturday 2026-12-12 (UTC) for deterministic dates.
const now = new Date('2026-12-12T08:00:00Z');
const one = (text) => sortDump(text, now)[0];

// Broader synthetic naming training set: [dump, type, clean title] plus
// optional metadata that must survive title cleaning (amount/course/date/
// frequency/weekday). Raw words are always preserved on item.raw.
const CASES = [
  // The reported example + habit-goal family.
  ['I want to workout daily', 'goal', 'Workout', { frequency: 'daily', date: null }],
  ['I want to work out every day', 'goal', 'Workout', { frequency: 'daily' }],
  ['workout daily', 'goal', 'Workout', { frequency: 'daily' }],
  ['goal: workout daily', 'goal', 'Workout', { frequency: 'daily' }],
  ['I want to exercise every morning', 'goal', 'Exercise', { frequency: 'daily' }],
  ['I aim to read 10 pages every day', 'goal', 'Read 10 Pages', { frequency: 'daily', amount: null }],
  ['I want to workout every Monday', 'goal', 'Workout', { frequency: 'weekly', weekday: 1, date: null }],
  ['I need to revise PHY 101 every week', 'goal', 'Revise PHY 101', { frequency: 'weekly', courseCode: 'PHY 101' }],
  // Owner direction 2026-12-16: named-weekday course reading is a recurring task.
  ['read MTH 101 every Monday', 'task', 'Read MTH 101', { frequency: 'weekly', weekday: 1, date: null, courseCode: 'MTH 101' }],
  ['study PHY 101 every Tuesday', 'task', 'Study PHY 101', { frequency: 'weekly', weekday: 2, date: null }],
  ['practice piano every Saturday', 'task', 'Practice Piano', { frequency: 'weekly', weekday: 6, date: null }],
  ['my goal is to get first class', 'goal', 'Get First Class', {}],
  ['I want to reach 90 percent in PHY 101', 'goal', 'Reach 90 Percent in PHY 101', { courseCode: 'PHY 101', amount: null }],
  // Tasks: filler stripped, action kept, date kept as metadata.
  ['I need to read vectors tonight', 'task', 'Read Vectors', { date: '2026-12-12' }],
  ['please remind me to call mum tomorrow', 'task', 'Call Mum', { date: '2026-12-13' }],
  ['remind me to submit my application tomorrow', 'task', 'Submit Application', { date: '2026-12-13' }],
  ['I want to submit my application tomorrow', 'task', 'Submit Application', { date: '2026-12-13' }],
  ['please download the GST 111 handout tonight', 'task', 'Download GST 111 Handout', { courseCode: 'GST 111', date: '2026-12-12' }],
  ['I need to buy a textbook for 15k', 'task', 'Buy Textbook', { amount: 15000 }],
  ['read vectors for 4h tonight', 'task', 'Read Vectors for 4h', { amount: null, date: '2026-12-12' }],
  ['make i read vectors this night', 'task', 'Read Vectors', { date: '2026-12-12' }],
  ['call mum tomorrow', 'task', 'Call Mum', { date: '2026-12-13' }],
  // Assignments: course + deadline survive, filler/verb trimmed.
  ['I want to do PHY 101 assignment before Friday', 'assignment', 'PHY 101 Assignment', { courseCode: 'PHY 101', date: '2026-12-18' }],
  ['PHY 101 test next week', 'assignment', 'PHY 101 Test', { courseCode: 'PHY 101', date: '2026-12-19', dateCertainty: 'tentative' }],
  ['I need to finish the MTH 101 homework by Monday', 'assignment', 'MTH 101 Homework', { courseCode: 'MTH 101', date: '2026-12-14' }],
  // Notes: explicit note marker wins, content is the title.
  ['note: lecturer said bring calculator', 'note', 'Lecturer Said Bring Calculator', {}],
  ['please remember that the library closes at 9', 'note', 'Library Closes at 9', {}],
  // Money: amount is metadata, title is the thing/action.
  ['spent 2k printing', 'expense', 'Printing', { amount: 2000, category: 'printing' }],
  ['I spent 2k on printing', 'expense', 'Printing', { amount: 2000 }],
  ['I took a cab for about 4 hundred', 'expense', 'Cab', { amount: 400, category: 'transport', amountApproximate: true }],
  ['paid back 5k to my friend', 'expense', 'Paid Back to Friend', { amount: 5000 }],
  ['mum sent 20k', 'income', 'Mum Sent', { amount: 20000 }],
  ['received 200 dollars', 'income', 'Income', { amount: 200, currency: 'USD' }],
  ['allowance received 50000 naira', 'income', 'Allowance Received', { amount: 50000 }],
  ['saved 5k today', 'goal', 'Savings', { amount: 5000, category: 'savings', date: '2026-12-12' }],
  ['put aside 10k for fees', 'goal', 'Savings for Fees', { amount: 10000, category: 'savings' }],
  ['ajo contribution 2k', 'goal', 'Ajo Contribution', { amount: 2000, category: 'savings' }],
  // Wealth planning: frequency/category survive, title stays concise.
  ['please pay the netflix subscription 5k monthly', 'bill', 'Netflix Subscription', { amount: 5000, frequency: 'monthly' }],
  ['netflix 5k monthly', 'bill', 'Netflix', { amount: 5000, frequency: 'monthly' }],
  ['remind me to pay rent 200k yearly', 'bill', 'Rent', { amount: 200000, frequency: 'yearly' }],
  ['hostel fees 150k yearly', 'bill', 'Hostel Fees', { amount: 150000, frequency: 'yearly' }],
  ['food budget 40k', 'budget', 'Food Budget', { amount: 40000 }],
  ['budget 40k for food monthly', 'budget', 'Budget for Food', { amount: 40000, frequency: 'monthly' }],
  ["don't spend more than 40k on food monthly", 'budget', 'Food Budget', { amount: 40000, frequency: 'monthly' }],
  ['mum will send 20k next week', 'expected', 'Mum Will Send', { amount: 20000, date: '2026-12-19' }],
  ['expecting 20k from mum', 'expected', 'Money from Mum', { amount: 20000 }],
  ['I owe Tunde 5k', 'debt', 'Owe Tunde', { amount: 5000, counterparty: 'Tunde' }],
  ['borrowed 5k from my friend', 'debt', 'Borrowed from Friend', { amount: 5000 }],
];

test('clean titles: broader synthetic naming set across every dump type', () => {
  for (const [text, type, title, meta] of CASES) {
    const item = one(text);
    assert.equal(item.type, type, text);
    assert.equal(item.title, title, text);
    assert.equal(item.raw, text, `raw words preserved: ${text}`);
    for (const [key, value] of Object.entries(meta)) {
      assert.equal(item[key], value, `${text} -> ${key}`);
    }
    assert.ok(!/^(i want to|i need to|please|remind me to)\b/i.test(item.title), `filler stripped: ${text}`);
  }
});

test('reported example: workout daily is a confident daily goal, not a vague note', () => {
  const item = one('I want to workout daily');
  assert.equal(item.type, 'goal');
  assert.equal(item.title, 'Workout');
  assert.equal(item.frequency, 'daily');
  assert.equal(item.confidenceLabel, 'Sure');
  assert.equal(item.needsReview, false);
  assert.ok(item.reasons.some((r) => r.includes('daily habit')));
  assert.ok(item.reasons.some((r) => r.includes('clean title: "Workout"')));
});

test('every-weekday is schedule metadata, never an invented one-off date', () => {
  const item = one('I want to workout every Monday');
  assert.equal(item.weekday, 1);
  assert.equal(item.date, null);
  assert.ok(item.reasons.some((r) => r.includes('no one-off date invented')));
});

test('confirm filing preserves frequency where the schema supports it', () => {
  const filing = fs.readFileSync('src/db/migrations/0045_dump_transactional_filing.sql', 'utf8');
  // Goals: checkin_config daily / weekly-on-named-day (migration 0002 column).
  assert.match(filing, /INSERT INTO public\.goals\([^)]*checkin_config\)/);
  assert.match(filing, /frequency = 'daily' THEN '\[\]'::jsonb/);
  assert.match(filing, /ELSE jsonb_build_array\(weekday\)/);
  // Tasks: task_schedules receives all seven days / the named weekday inside the receipt-guarded transaction.
  assert.match(filing, /frequency = 'daily' THEN ARRAY\[0,1,2,3,4,5,6\]/);
  assert.match(filing, /frequency = 'weekly' AND weekday IS NOT NULL THEN ARRAY\[weekday\]/);
  assert.match(filing, /INSERT INTO public\.task_schedules\(task_id,weekday\) SELECT p_id,d FROM unnest\(schedule_days\) d/);
  assert.match(filing, /PRIMARY KEY \(user_id, item_id, transition\)/);
  // Unsupported frequencies are kept as metadata, not dropped or invented.
  assert.match(filing, /'Repeats ' \|\| frequency \|\| ' — from a dump\.'/);
  // Weekday travels from sorter to stored extracted metadata.
  const dumps = fs.readFileSync('src/app/api/dumps/route.ts', 'utf8');
  assert.match(dumps, /frequency: p\.frequency, weekday: p\.weekday/);
  // Ownership scoping untouched (no security weakening).
  const confirm = fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts', 'utf8');
  assert.match(confirm, /\.eq\('user_id', user\.id\)/);
  assert.match(confirm, /rpc\('dump_item_file'/);
});

test('dump box placeholder is simple, no dummy example text', () => {
  const box = fs.readFileSync('src/components/dump/dump-box.tsx', 'utf8');
  assert.match(box, /placeholder="Dump it here\."/); // prompt v2 wording, period included
  assert.doesNotMatch(box, /placeholder="e\.g\./);
});

test('every-Monday course reading is a recurring task; daily workout stays a goal', () => {
  const read = one('read MTH 101 every Monday');
  assert.equal(read.type, 'task');
  assert.equal(read.frequency, 'weekly');
  assert.equal(read.weekday, 1);
  assert.equal(read.date, null);
  assert.ok(read.reasons.some((r) => r.includes('recurring Monday task')));
  for (const text of [
    'study PHY 101 every Tuesday',
    'revise GST 111 every Friday',
    'practice piano every Saturday',
    'attend church every Sunday',
    'read MTH 101 every week',
  ]) {
    const item = one(text);
    assert.equal(item.type, 'task', text);
    assert.equal(item.frequency, 'weekly', text);
    assert.equal(item.date, null, text);
  }
  // Habit intentions and explicit goals are not demoted to tasks.
  for (const text of [
    'I want to workout daily',
    'workout daily',
    'I want to workout every Monday',
    'I need to revise PHY 101 every week',
    'my goal is to read MTH 101 every Monday',
  ]) {
    assert.equal(one(text).type, 'goal', text);
  }
});
