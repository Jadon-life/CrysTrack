import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url), cache = new Map();
function load(f) {
  f = path.resolve(f);
  if (cache.has(f)) return cache.get(f).exports;
  const mod = { exports: {} };
  cache.set(f, mod);
  new Function('require', 'module', 'exports',
    ts.transpileModule(fs.readFileSync(f, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText)(
    (n) => (n.startsWith('@/') ? load(path.resolve('src', n.slice(2) + '.ts'))
      : n.startsWith('.') ? load(path.resolve(path.dirname(f), n + '.ts')) : native(n)),
    mod, mod.exports);
  return mod.exports;
}
const { sortDump } = load('src/lib/dump-sorter.ts');
const { interpret, filingError } = load('src/lib/dump/decide.ts');
const { buildWealthReport } = load('src/lib/wealth-report.ts');
const { summarizeWealth } = load('src/lib/wealth.ts');
const now = new Date('2026-12-12T08:00:00Z'); // Saturday
const confirm = fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts', 'utf8');

test('bill dumps: recurring obligation, paid bill stays expense', () => {
  const netflix = sortDump('netflix subscription 5k monthly', now)[0];
  assert.equal(netflix.type, 'bill'); assert.equal(netflix.amount, 5000);
  assert.equal(netflix.frequency, 'monthly'); assert.equal(netflix.wealthCategory, 'Subscriptions');
  const rent = sortDump('hostel rent 150k yearly due january', now)[0];
  assert.equal(rent.type, 'bill'); assert.equal(rent.frequency, 'yearly');
  assert.equal(rent.wealthCategory, 'Housing'); assert.equal(rent.date, '2027-01-01');
  const nepa = sortDump('NEPA bill 8k every month on the 5th', now)[0];
  assert.equal(nepa.type, 'bill'); assert.equal(nepa.date, '2027-01-05');
  assert.equal(sortDump('paid NEPA bill 8k yesterday', now)[0].type, 'expense');
  assert.equal(sortDump('data subscription renews 3500 monthly', now)[0].amount, 3500);
});

test('budget dumps: a limit, not spending', () => {
  const food = sortDump('food budget 40k this month', now)[0];
  assert.equal(food.type, 'budget'); assert.equal(food.amount, 40000);
  assert.equal(food.wealthCategory, 'Food');
  assert.equal(sortDump('limit transport spending to 10k monthly', now)[0].type, 'budget');
  assert.equal(sortDump('budget for food is 30000', now)[0].amount, 30000);
  assert.equal(sortDump('spent 2k on food', now)[0].type, 'expense');
});

test('expected dumps: not landed yet, direction kept', () => {
  const mum = sortDump('mum will send me 20k next week', now)[0];
  assert.equal(mum.type, 'expected'); assert.equal(mum.direction, 'income');
  assert.equal(mum.amount, 20000); assert.equal(mum.date, '2026-12-19');
  const fees = sortDump('will pay school fees 80k next month', now)[0];
  assert.equal(fees.type, 'expected'); assert.equal(fees.direction, 'expense');
  const allowance = sortDump('expecting 50k allowance end of month', now)[0];
  assert.equal(allowance.type, 'expected'); assert.equal(allowance.date, '2026-12-31');
  assert.equal(sortDump('allowance received 50k', now)[0].type, 'income');
  const noAmount = sortDump('expecting money soon', now)[0];
  assert.equal(noAmount.type, 'expected'); assert.equal(noAmount.needsReview, true);
});

test('debt dumps: owe/owed with counterparty, repaid stays expense', () => {
  const owe = sortDump('I owe Tunde 5k', now)[0];
  assert.equal(owe.type, 'debt'); assert.equal(owe.debtKind, 'liability');
  assert.equal(owe.counterparty, 'Tunde'); assert.equal(owe.amount, 5000);
  const owed = sortDump('Tunde owes me 5k', now)[0];
  assert.equal(owed.debtKind, 'receivable'); assert.equal(owed.counterparty, 'Tunde');
  assert.equal(sortDump('borrowed 5k from my friend', now)[0].counterparty, 'Friend');
  assert.equal(sortDump('lent my roommate 3k', now)[0].debtKind, 'receivable');
  assert.equal(sortDump('repaid the 5k i borrowed', now)[0].type, 'expense');
  assert.equal(sortDump('he paid me back 5k', now)[0].type, 'income');
  const anonymous = sortDump('owe 2k', now)[0];
  assert.equal(anonymous.type, 'debt'); assert.equal(anonymous.counterparty, null);
  assert.equal(anonymous.needsReview, true);
  const card = interpret('I owe Tunde 5k', now).cards[0];
  const chosen = { correctedType: 'debt', debtKind: 'liability', counterparty: 'Tunde', amount: 5000 };
  assert.match(filingError(card, chosen), /must not create another loan/i);
  assert.equal(filingError(card, { ...chosen, debtMovement: 'existing' }), null);
  assert.match(filingError(interpret('I borrowed 5k from Tunde', now).cards[0], {
    ...chosen, debtMovement: 'existing',
  }), /single cash movement/i);
  assert.equal(filingError(interpret('I borrowed 5k from Tunde', now).cards[0], {
    ...chosen, debtMovement: 'new',
  }), null);
  assert.match(filingError(interpret('I repaid Tunde 5k', now).cards[0], {
    ...chosen, debtMovement: 'existing',
  }), /Match the existing debt/i);
});

test('confirm maps new types to existing wealth tables/RPCs idempotently', () => {
  const filing = fs.readFileSync('src/db/migrations/0045_dump_transactional_filing.sql', 'utf8');
  assert.match(confirm, /rpc\('dump_item_file'/);
  assert.match(filing, /wealth_bill_mutate/);
  assert.match(filing, /wealth_budget_mutate/);
  assert.match(filing, /INSERT INTO public\.wealth_expected_flows/);
  assert.match(filing, /INSERT INTO public\.wealth_debts/);
  assert.match(filing, /INSERT INTO public\.money_entries\(id,user_id,type,flow_kind,amount,date,source,category,note,debt_id\)/);
  assert.match(filing, /without adding a cash movement/);
  assert.match(filing, /debtMovement/);
  assert.match(filing, /CREATE OR REPLACE FUNCTION public\.dump_item_file/);
  assert.match(filing, /PRIMARY KEY \(user_id, item_id, transition\)/);
  assert.match(filing, /original\.created_record_type LIKE 'filing-%'/);
  assert.match(filing, /SELECT 1 FROM public\.money_entries WHERE id=p_id AND user_id=owner_id/);
  assert.match(filing, /earlier interrupted filing has a destination/);
  const dumps = fs.readFileSync('src/app/api/dumps/route.ts', 'utf8');
  assert.match(dumps, /frequency: p\.frequency/);
  assert.match(dumps, /view.*history|history/);
});

test('popup cards differentiate new types; inbox/history surface exists', () => {
  const box = fs.readFileSync('src/components/dump/dump-box.tsx', 'utf8');
  for (const needle of ["'bill'", "'budget'", "'expected'", "'debt'", 'Dump inbox', 'view=history', 'Who is this debt with', 'Existing obligation · no new cash']) {
    assert.ok(box.includes(needle), `dump-box missing ${needle}`);
  }
});

test('bills due by month-end reduce safe-to-spend (exact report)', () => {
  const uid = '00000000-0000-4000-8000-000000000001';
  let seq = 100;
  const id = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const snap = (billOccurrences) => ({
    timezone: 'Africa/Lagos', today: '2026-10-19', count: 1,
    buckets: [{ month: '2026-10', kind: 'income', category: 'Other', amount: '100.00', count: 1 }],
    entries: [{ id: id(), user_id: uid, type: 'income', flow_kind: 'income', amount: '100.00', date: '2026-10-01T00:00:00Z', source: null, category: null }],
    targets: [], debts: [], expectedFlows: [], billOccurrences,
  });
  const occ = (due_day, amount, status = 'pending', bill_status = 'active') => ({
    id: id(), user_id: uid, bill_id: id(), due_day, expected_amount: amount, status, bill_status,
  });
  const none = buildWealthReport(snap([]), uid);
  assert.equal(none.summary.safeToSpend, '100.00');
  assert.equal(none.summary.billsDueThisMonth, '0.00');
  const withBills = buildWealthReport(snap([
    occ('2026-10-25', '30.00'),            // due this month: counts
    occ('2026-09-25', '10.00'),            // overdue: counts
    occ('2026-11-05', '50.00'),            // next month: not yet
    occ('2026-10-20', '5.00', 'paid'),     // paid already in ledger
    occ('2026-10-21', '7.00', 'pending', 'paused'),
  ]), uid);
  assert.equal(withBills.summary.billsDueThisMonth, '40.00');
  assert.equal(withBills.summary.safeToSpend, '60.00');
  assert.equal(withBills.summary.projectedMonthEndLow, '60.00');
});

test('bills reduce safe-to-spend in summarizeWealth too', () => {
  const s = summarizeWealth(
    [{ type: 'income', amount: 100, date: '2026-10-01T12:00:00Z' }], [], [],
    new Date('2026-10-19T12:00:00Z'),
    [{ due_day: '2026-10-25', expected_amount: 30, status: 'pending' },
     { due_day: '2026-11-05', expected_amount: 50, status: 'pending' }],
  );
  assert.equal(s.billsDueThisMonth, 30);
  assert.equal(s.safeToSpend, 70);
});

test('Financial/tentative feed remains available; approved Calendar shows only firm study and task plans', () => {
  const feed = fs.readFileSync('src/app/api/calendar/feed/route.ts', 'utf8');
  for (const needle of ['wealth_bill_occurrences', 'wealth_expected_flows', "date_certainty', 'tentative'", 'available']) {
    assert.ok(feed.includes(needle), `feed missing ${needle}`);
  }
  const page = fs.readFileSync('src/app/calendar/page.tsx', 'utf8');
  for (const needle of ['/api/courses','classesForWeekday(weekday,timetable,courses)','calendar-dots','agenda-counts']) {
    assert.ok(page.includes(needle), `calendar missing ${needle}`);
  }
  assert.doesNotMatch(page,/Tentative \(not confirmed\)|Bills due|Expected money/);
});

test('migration 0028: courses, timetable, pointers, dump types, RLS, file only', () => {
  const sql = fs.readFileSync('src/db/migrations/0028_courses.sql', 'utf8');
  for (const needle of [
    'CREATE TABLE public.courses', 'CREATE TABLE public.timetable_entries',
    'CREATE TABLE public.material_pointers', 'ENABLE ROW LEVEL SECURITY',
    'auth.uid() = user_id', 'FILE ONLY', "'bill','budget','expected','debt'",
  ]) assert.ok(sql.includes(needle), `0028 missing ${needle}`);
  const api = fs.readFileSync('src/app/api/courses/route.ts', 'utf8');
  assert.match(api, /migration 0028/);
});

test('demo carries new dump types, calendar feed and courses', () => {
  const demo = fs.readFileSync('src/lib/preview/data.ts', 'utf8');
  for (const needle of ["proposed_type:'bill'", "proposed_type:'budget'", "proposed_type:'expected'", "proposed_type:'debt'", '/api/calendar/feed', '/api/courses', 'view']) {
    assert.ok(demo.includes(needle), `demo missing ${needle}`);
  }
});
