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
const { sortDump, extractAmount, extractCourseCode } = load('src/lib/dump-sorter.ts');
// Fixed "now": Saturday 2026-12-12 (UTC) for deterministic dates.
const now = new Date('2026-12-12T08:00:00Z');

test('multi-item Nigerian dump splits and sorts each piece', () => {
  const items = sortDump(
    'PHY 101 test next week, spent 2k printing, mum sent 20k, read vectors tonight, transport don cost',
    now,
  );
  assert.equal(items.length, 5);
  assert.equal(items[0].type, 'assignment');
  assert.equal(items[0].courseCode, 'PHY 101');
  assert.equal(items[0].dateCertainty, 'tentative'); // "next week" is approx, Nigeria-style
  assert.equal(items[1].type, 'expense');
  assert.equal(items[1].amount, 2000);
  assert.equal(items[2].type, 'income');
  assert.equal(items[2].amount, 20000);
  assert.equal(items[3].type, 'task');
  assert.equal(items[3].date, '2026-12-12');
  assert.equal(items[3].dateCertainty, 'confirmed');
});

test('impromptu/unknown test date is never invented', () => {
  const [item] = sortDump('MTH 101 test might be impromptu, date not sure', now);
  assert.equal(item.type, 'assignment');
  assert.equal(item.date, null);
  assert.equal(item.dateCertainty, 'tentative');
  assert.ok(item.reasons.some((r) => r.includes('not invented')));
});

test('amounts: k notation, naira sign, commas protected in splitting', () => {
  assert.equal(extractAmount('spent 1.5k on data'), 1500);
  assert.equal(extractAmount('paid ₦3,500 for handout'), 3500);
  const items = sortDump('spent ₦2,000 on food, allowance received 50000 naira', now);
  assert.equal(items.length, 2);
  assert.equal(items[0].amount, 2000);
  assert.equal(items[1].type, 'income');
  assert.equal(items[1].amount, 50000);
});

test('course codes normalised; daily-life dump without school still sorts', () => {
  assert.equal(extractCourseCode('lag-cpe 115 assignment due monday'), 'CPE 115');
  const items = sortDump('call mum tomorrow, goal save up 100k by december, bought recharge 500 naira', now);
  assert.equal(items[0].type, 'task');
  assert.equal(items[0].date, '2026-12-13');
  assert.equal(items[1].type, 'goal');
  assert.equal(items[2].type, 'expense');
});

test('low-signal text becomes a review note, not a confident record', () => {
  const [item] = sortDump('that thing we discussed', now);
  assert.equal(item.type, 'note');
  assert.equal(item.needsReview, true);
  assert.ok(item.confidence < 0.8);
});

test('migration 0026 keeps raw text, certainty, RLS and idempotency', () => {
  const sql = fs.readFileSync('src/db/migrations/0026_dump_brain.sql', 'utf8');
  for (const needle of [
    'CREATE TABLE public.dumps',
    'CREATE TABLE public.dump_items',
    'CREATE TABLE public.dump_corrections',
    'date_certainty',
    'idempotency_key',
    'ENABLE ROW LEVEL SECURITY',
    'auth.uid() = user_id',
    'FILE ONLY',
  ]) {
    assert.ok(sql.includes(needle), `migration missing: ${needle}`);
  }
});

test('confirm route reuses item UUID for money (no double-count) and logs corrections', () => {
  const route = fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts', 'utf8');
  assert.match(route, /rpc\('dump_item_file', \{ p_id: id/);
  const filing = fs.readFileSync('src/db/migrations/0041_dump_confirmation_semantics.sql', 'utf8');
  assert.match(filing, /finance_entry_submit\(p_id, kind/);
  assert.match(filing, /INSERT INTO public\.dump_corrections/);
  assert.match(filing, /INSERT INTO crystrack_dump_filing\.receipts/);
  assert.match(filing, /no deadline invented/);
});

test('user correction 2026-12-12: cab about 4 hundred = ₦400 transport, approximate', () => {
  for (const text of ['I took a cab for about 4 hundred', 'I took a cab for about four hundred', 'I took a cab for about 4hundred']) {
    const [item] = sortDump(text, now);
    assert.equal(item.type, 'expense', text);
    assert.equal(item.category, 'transport', text);
    assert.equal(item.amount, 400, text);
    assert.equal(item.currency, 'NGN', text);
    assert.equal(item.amountApproximate, true, text);
    assert.equal(item.confidenceLabel, 'Sure', text);
    assert.ok(item.reasons.some((r) => r.includes('hundred word')), text);
  }
});

test('user correction: h suffix is always hours, never money', () => {
  for (const text of ['I took a cab for about 4h', 'keke fare 5H', 'bought airtime 2h', 'read vectors for 4h tonight', 'slept for 8h']) {
    const [item] = sortDump(text, now);
    assert.equal(item.amount, null, text);
    assert.ok(item.reasons.some((r) => r.includes('hours, not money')), text);
  }
  // Hundred word outside money context is not money either.
  assert.equal(sortDump('read four hundred pages tonight', now)[0].amount, null);
  // Hundred word with explicit currency works internationally.
  const usd = sortDump('paid four hundred dollars for the course', now)[0];
  assert.equal(usd.amount, 400);
  assert.equal(usd.currency, 'USD');
});

test('user training: printed about 2300 = ₦2,300 printing expense', () => {
  for (const text of ['I printed something about 2300', 'printed for about 2300']) {
    const [item] = sortDump(text, now);
    assert.equal(item.type, 'expense', text);
    assert.equal(item.category, 'printing', text);
    assert.equal(item.amount, 2300, text);
    assert.equal(item.amountApproximate, true, text);
  }
});

test('user training: submit application tomorrow = task confirmed', () => {
  const [item] = sortDump('I want to submit my application tomorrow', now);
  assert.equal(item.type, 'task');
  assert.equal(item.date, '2026-12-13');
  assert.equal(item.dateCertainty, 'confirmed');
  assert.equal(item.confidenceLabel, 'Sure');
});

test('Nigerian shorthand: hundred word, 1-3, 2-5, keke, data, sapa, aza, cash out', () => {
  assert.equal(sortDump('keke fare 5 hundred', now)[0].amount, 500);
  assert.equal(sortDump('spent 1-3 on food', now)[0].amount, 1300);
  assert.equal(sortDump('data for 2-5', now)[0].amount, 2500);
  assert.equal(sortDump('bought airtime two hundred', now)[0].amount, 200);
  const sapa = sortDump('sapa don hold me', now)[0];
  assert.equal(sapa.type, 'note');
  assert.equal(sortDump('send my aza to him', now)[0].type, 'note');
  const cash = sortDump('cashed out 5k', now)[0];
  assert.equal(cash.type, 'income');
  assert.equal(cash.amount, 5000);
});

test('ambiguity guard: duration 4h is not money', () => {
  const [item] = sortDump('read vectors for 4h tonight', now);
  assert.equal(item.type, 'task');
  assert.equal(item.amount, null);
  const [sleep] = sortDump('slept for 8h', now);
  assert.equal(sleep.amount, null);
});

test('international correct English: dollars, pounds, euros override NGN', () => {
  const lunch = sortDump('spent $20 on lunch', now)[0];
  assert.equal(lunch.type, 'expense');
  assert.equal(lunch.amount, 20);
  assert.equal(lunch.currency, 'USD');
  assert.equal(sortDump('paid 15 pounds for the train', now)[0].currency, 'GBP');
  assert.equal(sortDump('hotel cost €80', now)[0].currency, 'EUR');
  assert.equal(sortDump('received 200 dollars', now)[0].type, 'income');
});

test('confidence labels are plain words, reasons explain', () => {
  const [low] = sortDump('that thing we discussed', now);
  assert.equal(low.confidenceLabel, 'Not sure — check me');
  assert.ok(low.reasons.length > 0);
});

test('trained ML hybrid: pidgin phrasings rules alone missed', () => {
  assert.equal(sortDump('transport money na 2k today o', now)[0].type, 'expense');
  assert.equal(sortDump('alert enter 5k just now', now)[0].type, 'income');
  assert.equal(sortDump('make i read vectors this night', now)[0].type, 'task');
  assert.equal(sortDump('test dey come for PHY 101 next week', now)[0].type, 'assignment');
  assert.equal(sortDump('my target na first class', now)[0].type, 'goal');
  assert.equal(sortDump('light no dey since morning', now)[0].type, 'note');
});

test('savings is goal contribution, never expense (user flaw: saved 5k today)', () => {
  const saved = sortDump('saved 5k today', now)[0];
  assert.equal(saved.type, 'goal');
  assert.equal(saved.category, 'savings');
  assert.equal(saved.amount, 5000);
  assert.equal(sortDump('put aside 10k for fees', now)[0].type, 'goal');
  assert.equal(sortDump('ajo contribution 2k', now)[0].type, 'goal');
  assert.equal(sortDump('invested 20k in treasury bills', now)[0].type, 'goal');
  assert.equal(sortDump('save my work tonight', now)[0].type, 'task');
});

test('loan family: borrowed/lent are debts, refunded/withdrew in, repaid out', () => {
  assert.equal(sortDump('borrowed 5k from my friend', now)[0].type, 'debt');
  assert.equal(sortDump('refunded 2300 by the printing shop', now)[0].type, 'income');
  assert.equal(sortDump('withdrew 10k from my savings', now)[0].type, 'income');
  assert.equal(sortDump('he paid me back 5k', now)[0].relation.cashMovement, 'in');
  assert.equal(sortDump('lent my roommate 3k', now)[0].type, 'debt');
  assert.equal(sortDump('repaid the 5k i borrowed', now)[0].relation.cashMovement, 'out');
  assert.equal(sortDump('paid back 5k to my friend', now)[0].relation.cashMovement, 'out');
});

test('full stop separates items like comma/semicolon/newline', () => {
  const items = sortDump('saved 5k today. PHY 101 test next week. printed 2300.', now);
  assert.equal(items.length, 3);
  assert.equal(items[0].type, 'goal');
  assert.equal(items[0].amount, 5000);
  assert.equal(items[1].type, 'assignment');
  assert.equal(items[1].courseCode, 'PHY 101');
  assert.equal(items[1].dateCertainty, 'tentative');
  assert.equal(items[2].type, 'expense');
  assert.equal(items[2].amount, 2300);
  // Mixed separators, lowercase after full stop, no trailing stop.
  const mixed = sortDump('read vectors tonight. spent 2k printing, mum sent 20k; call dad tomorrow', now);
  assert.equal(mixed.length, 4);
  assert.deepEqual(mixed.map((i) => i.type), ['task', 'expense', 'income', 'task']);
});

test('protected dots never split: decimals, abbreviations, initials, files', () => {
  const dec = sortDump('spent 1.5k on data. saved ₦2,000.50 today', now);
  assert.equal(dec.length, 2);
  assert.equal(dec[0].amount, 1500);
  assert.equal(dec[1].amount, 2000.5);
  const abbr = sortDump('read e.g. vectors tonight. Dr. Bello said test tomorrow', now);
  assert.equal(abbr.length, 2);
  assert.ok(abbr[0].raw.includes('e.g.'));
  assert.ok(abbr[1].raw.includes('Dr. Bello'));
  const file = sortDump('download notes.pdf tonight. check unilag.edu.ng portal tomorrow', now);
  assert.equal(file.length, 2);
  assert.ok(file[0].raw.includes('notes.pdf'));
  assert.ok(file[1].raw.includes('unilag.edu.ng'));
});

test('natural connected sentences split only independent items', () => {
  const items = sortDump('read MTH 101 tonight and spent 2300 on food then call mum tomorrow', now);
  assert.deepEqual(items.map(i => i.type), ['task', 'expense', 'task']);
  assert.equal(items[0].courseCode, 'MTH 101');
  assert.equal(items[1].amount, 2300);
  assert.equal(items[2].date, '2026-12-13');
  assert.equal(sortDump('bought bread and butter for 2k', now).length, 1);
  assert.equal(sortDump('Tunde gave me 5k and I will pay him back', now).length, 1);
  assert.equal(sortDump('note: bring a calculator and read the instructions', now).length, 1);
});

test('food shorthand and real dates do not invent course codes or amounts', () => {
  const [food] = sortDump('food 500 yesterday', now);
  assert.equal(food.type, 'expense');
  assert.equal(food.amount, 500);
  assert.equal(food.courseCode, null);
  assert.equal(food.date, '2026-12-11');
  assert.equal(sortDump('read for 100 pages tonight', now)[0].amount, null);
  assert.equal(sortDump('MTH101 test 2026-12-21', now)[0].date, '2026-12-21');
  assert.equal(sortDump('MTH101 test 31/02/2027', now)[0].date, null);
  assert.equal(sortDump('MTH101 test 2027-02-30', now)[0].date, null);
  assert.equal(sortDump('call mum day after tomorrow', now)[0].date, '2026-12-14');
});

test('plans to save or buy are not completed money movements', () => {
  const [plan] = sortDump('I want to save 50k next month', now);
  assert.equal(plan.type, 'goal');
  assert.notEqual(plan.category, 'savings');
  const [imperative] = sortDump('Save 5k for rent', now);
  assert.equal(imperative.type, 'goal');
  assert.notEqual(imperative.category, 'savings');
  assert.equal(sortDump('saved 5k today', now)[0].category, 'savings');
  assert.equal(sortDump('I need to buy food for 2k tomorrow', now)[0].type, 'task');
  assert.equal(sortDump('bought food for 2k today', now)[0].type, 'expense');
});

test('comma and full-stop separators handle a mixed dump, with or without spaces', () => {
  const items = sortDump('read MTH 101 tonight.spent ₦2,500 on food,call mum tomorrow. bought data for 1.5k', now);
  assert.equal(items.length, 4);
  assert.deepEqual(items.map(i => i.type), ['task', 'expense', 'task', 'expense']);
  assert.equal(items[0].courseCode, 'MTH 101');
  assert.equal(items[1].amount, 2500);
  assert.equal(items[3].amount, 1500);
  const [money,task] = sortDump('spent ₦1,500,000.50 on food,read MTH 101', now);
  assert.equal(money.amount, 1500000.5);
  assert.equal(task.courseCode, 'MTH 101');
});

test('relative dump dates follow Nigeria local midnight, not UTC', () => {
  const instant = new Date('2026-12-16T23:59:00Z');
  const options = { timezone: 'Africa/Lagos' };
  const items = sortDump('Spent 12k today, call mum tomorrow, bought food for 500 yesterday', instant, [], options);
  assert.deepEqual(items.map(item => item.date), ['2026-12-17','2026-12-18','2026-12-16']);
  assert.equal(sortDump('Spent 12k today', new Date('2026-12-16T22:59:00Z'), [], options)[0].date, '2026-12-16');
  assert.equal(sortDump('Spent 12k today', instant, [], { timezone:'UTC' })[0].date, '2026-12-16');
  assert.equal(sortDump('MTH101 test 2026-12-21', instant, [], options)[0].date, '2026-12-21');
});
test('invalid capture zone falls back to the valid saved timezone', () => {
  const { resolveDumpTimezone } = load('src/lib/dump-sorter.ts');
  assert.equal(resolveDumpTimezone('Not/A_Zone', 'Africa/Lagos'), 'Africa/Lagos');
  assert.equal(resolveDumpTimezone(undefined, 'America/New_York'), 'America/New_York');
  assert.equal(resolveDumpTimezone(null), 'Africa/Lagos');
});

for (const [text, type, amount, review] of [
  ["I didn't pay the ₦8000 school fee after all", 'note', 8000, true],
  ['Salary of ₦45,000 hasn’t landed yet', 'note', 45000, true],
  ['I no pay 2k for transport', 'note', 2000, true],
  ['I never received $12.50', 'note', 12.5, true],
  ['I did not save ₦750 today', 'note', 750, true],
  ['If I paid ₦900 for lunch', 'note', 900, true],
  ['I might buy data for 1.5k', 'note', 1500, true],
  ['I would have spent ₦500 on food', 'note', 500, true],
  ["I plan to spend ₦3000 on data tomorrow, haven't bought it", 'expected', 3000, false],
  ['Pay ₦1500 departmental dues tomorrow', 'expected', 1500, true],
  ['I intend to spend ₦2,500.75 on transport', 'expected', 2500.75, false],
  ['I paid ₦800 for food but not transport', 'expense', 800, false],
  ['Salary of ₦45,000 was credited today', 'income', 45000, false],
  ['I spent ₦750 on data so I could study', 'expense', 750, false],
]) {
  test(`financial context: ${text}`, () => {
    const [card, ...extra] = sortDump(text, now);
    assert.equal(extra.length, 0);
    assert.equal(card.type, type);
    assert.equal(card.amount, amount);
    assert.equal(card.needsReview, review);
    if (review) assert.ok(card.question);
    if (type === 'expected') assert.equal(card.direction, 'expense');
    if (text.includes('tomorrow')) assert.equal(card.date, '2026-12-13');
    if (type === 'note') assert.notEqual(card.category, 'savings');
  });
}

test('financial context: past corrections cannot turn a denied payment into spending', () => {
  const [card] = sortDump('I did not pay 3k for printing', now, [{
    rawSegment: 'I did not pay 2k for printing', proposedType: 'note', correctedType: 'expense',
  }]);
  assert.equal(card.type, 'note');
  assert.equal(card.amount, 3000);
  assert.ok(card.question);
});
