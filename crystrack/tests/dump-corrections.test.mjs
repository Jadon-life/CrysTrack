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
  const mod = { exports: {} }; cache.set(f, mod);
  new Function('require', 'module', 'exports',
    ts.transpileModule(fs.readFileSync(f, 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
  )((n) => (n.startsWith('.') ? load(path.resolve(path.dirname(f), n + '.ts')) : native(n)), mod, mod.exports);
  return mod.exports;
}
const { sortDump, correctionSimilarity } = load('src/lib/dump-sorter.ts');
const now = new Date('2026-12-16T08:00:00Z'); // Wednesday

const debtCorrection = {
  rawSegment: 'borrowed 2000 from Tunde',
  proposedType: 'task',
  correctedType: 'debt',
  corrected: { title: 'Debt', amount: 2000, counterparty: 'Tunde', debtKind: 'liability' },
};

test('correction adapts similar-fashion dumps, not only the exact sentence', () => {
  for (const text of [
    'I collected 3k from Faith yesterday',
    'Faith gave me 5k, I will pay her back',
    'borrowed transport money, 4 hundred',
  ]) {
    const [item] = sortDump(text, now, [debtCorrection]);
    assert.equal(item.type, 'debt', text);
    assert.equal(item.debtKind, 'liability', text);
    assert.ok(item.reasons.some((r) => r.startsWith('Learned from your correction')), text);
  }
  // Amount and person come from the new dump, never copied from the old one.
  const [collected] = sortDump('I collected 3k from Faith yesterday', now, [debtCorrection]);
  assert.equal(collected.amount, 3000);
  assert.equal(collected.counterparty, 'Faith');
  assert.ok(correctionSimilarity('I collected 3k from Faith yesterday', debtCorrection) >= 0.45);
  assert.ok(correctionSimilarity('read vectors for 4h tonight', debtCorrection) < 0.45);
});

test('bare collected-from always asks: Not sure with one clear question, no default', () => {
  for (const text of [
    'I collected 3k from Faith',
    'I collected 3k from Faith yesterday',
    'collected 5k from mum yesterday',
    'Faith gave me 3k',
    'Faith give me 3k yesterday',
  ]) {
    const [item] = sortDump(text, now);
    assert.equal(item.confidenceLabel, 'Not sure — check me', text);
    assert.equal(item.needsReview, true, text);
    assert.match(item.question, /debt you must repay.*income\/gift.*repayment to you/, text);
    assert.ok(item.reasons.some((r) => r.includes('asking, not defaulting')), text);
  }
  const [faith] = sortDump('I collected 3k from Faith', now);
  assert.equal(faith.amount, 3000);
  assert.equal(faith.counterparty, 'Faith');
});

test('settled receipts stay distinct from repayments that require a linked debt', () => {
  const cases = [
    ['I collected 3k from Faith, I will pay her back', 'debt'],
    ['Faith gave me 3k, I will pay her back', 'debt'],
    ['borrowed 3k from Faith', 'debt'],
    ['I collected 3k from Faith as allowance', 'income'],
    ['Faith repaid me 3k', 'note', 'in'],
    ['I collected my 3k back from Faith', 'income'],
    ['I repaid Faith 3k', 'note', 'out'],
  ];
  for (const [text, type, repayment] of cases) {
    const [item] = sortDump(text, now);
    assert.equal(item.type, type, text);
    if (repayment) {
      assert.equal(item.relation.cashMovement, repayment);
      assert.equal(item.counterparty, 'Faith');
      assert.ok(item.needsReview);
      assert.match(item.question, /Wealth/);
    } else assert.equal(item.question, null, text);
  }
});

test('a prior personal correction settles similar collected-from dumps', () => {
  const incomeCorrection = {
    rawSegment: 'I collected 2k from Tunde', proposedType: 'debt',
    correctedType: 'income', corrected: { amount: 2000 },
  };
  const [item] = sortDump('I collected 3k from Faith', now, [incomeCorrection]);
  assert.equal(item.type, 'income');
  assert.equal(item.question, null);
  assert.notEqual(item.confidenceLabel, 'Not sure — check me');
  // Conflicting corrections do not settle it: still asks.
  const opposite = { ...incomeCorrection, correctedType: 'debt' };
  const [conflicted] = sortDump('I collected 3k from Faith', now, [incomeCorrection, opposite]);
  assert.equal(conflicted.confidenceLabel, 'Not sure — check me');
  assert.ok(conflicted.question);
});

test('conflicting corrections lower confidence instead of guessing', () => {
  const opposite = { ...debtCorrection, correctedType: 'income', corrected: { amount: 2000 } };
  const [item] = sortDump('I collected 3k from Faith yesterday', now, [debtCorrection, opposite]);
  assert.equal(item.confidenceLabel, 'Not sure — check me');
  assert.ok(item.reasons.some((r) => r.includes('point two ways')));
  assert.match(item.question, /point two ways/);
});

test('savings is never refiled as expense by a correction', () => {
  const bad = { rawSegment: 'saved 5k today', proposedType: 'goal', correctedType: 'expense', corrected: { amount: 5000 } };
  const [item] = sortDump('saved 7k this week', now, [bad]);
  assert.equal(item.type, 'goal');
  assert.equal(item.category, 'savings');
  assert.equal(item.amount, 7000);
});

test('split fragments complete the previous item', () => {
  assert.equal(sortDump('borrowed transport money, 4 hundred', now).length, 1);
  assert.equal(sortDump('borrowed transport money, 4 hundred', now)[0].amount, 400);
  const [gave] = sortDump('Tunde gave me 5k, I will pay him back', now);
  assert.equal(gave.type, 'debt');
  assert.equal(gave.counterparty, 'Tunde');
  const items = sortDump('MTH 101 test might be impromptu, date not sure', now);
  assert.equal(items.length, 1);
  assert.equal(items[0].date, null);
  assert.equal(items[0].dateCertainty, 'tentative');
  // Real multi-item dumps still split.
  assert.equal(sortDump('saved 5k today. PHY 101 test next week. printed 2300.', now).length, 3);
});

test('venue and duration are extracted, duration never money', () => {
  const [cls] = sortDump('LAG-CPE119 practical in RM 257 tomorrow', now);
  assert.equal(cls.venue, 'RM 257');
  const [read] = sortDump('read vectors for 4h tonight', now);
  assert.equal(read.durationHours, 4);
  assert.equal(read.amount, null);
  const [transport] = sortDump('4 hundred transport', now);
  assert.equal(transport.amount, 400);
  assert.equal(transport.durationHours, null);
});

test('pidgin expected/ca/note families', () => {
  const [fees] = sortDump('school fees 80k dey come next month', now);
  assert.equal(fees.type, 'expected');
  assert.equal(fees.direction, 'expense');
  assert.equal(sortDump('GST 111 ca na monday o', now)[0].type, 'assignment');
  assert.equal(sortDump('lecturer no show today', now)[0].type, 'note');
  assert.equal(sortDump('i no get money again', now)[0].type, 'note');
  assert.equal(sortDump('paid NEPA bill 8k yesterday', now)[0].type, 'expense');
  assert.equal(sortDump('NEPA bill 8k every month', now)[0].type, 'bill');
});

test('wiring: API feeds corrections in, confirm records full correction, cards editable', () => {
  const post = fs.readFileSync('src/app/api/dumps/route.ts', 'utf8');
  assert.ok(post.includes("from('dump_corrections')"));
  assert.ok(post.includes('sortDump(text, captureTime, corrections, { model: liveWeights, timezone })'));
  const confirm = fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts', 'utf8');
  assert.ok(confirm.includes('proposedSnapshot'));
  assert.ok(confirm.includes('changedFields'));
  const filing = fs.readFileSync('src/db/migrations/0041_dump_confirmation_semantics.sql', 'utf8');
  assert.match(filing, /'rawSegment', original\.raw_segment/);
  assert.match(filing, /INSERT INTO public\.dump_corrections/);
  const ui = fs.readFileSync('src/components/dump/dump-box.tsx', 'utf8');
  assert.ok(ui.includes('placeholder="Dump it here."')); // prompt v2 wording, period included
  assert.ok(!/placeholder="[^"]*(?:printed|saved 5k|MTH)/i.test(ui), 'no dummy placeholder examples');
  assert.ok(ui.includes('dump-title-') && ui.includes('dump-amount-') && ui.includes('dump-date-'));
  assert.ok(ui.includes('learns from your correction'));
});

test('wiring: always-ask question blocks filing until answered', () => {
  const post = fs.readFileSync('src/app/api/dumps/route.ts', 'utf8');
  assert.ok(fs.readFileSync('src/lib/dump-proposal-row.ts', 'utf8').includes('question: p.question'));
  assert.match(post, /dumpProposalRow/);
  const confirm = fs.readFileSync('src/db/migrations/0041_dump_confirmation_semantics.sql', 'utf8');
  assert.match(confirm, /original\.extracted->>'question' IS NOT NULL AND p_input->>'correctedType' IS NULL/);
  assert.match(confirm, /jsonb_array_length\(changed\) > 0 OR original\.extracted->>'question' IS NOT NULL/);
  const ui = fs.readFileSync('src/components/dump/dump-box.tsx', 'utf8');
  assert.ok(ui.includes('item.extracted?.question'));
  assert.ok(ui.includes('Choose type'));
  assert.ok(ui.includes('disabled={Boolean(item.extracted?.question && !edits[item.id]) || confirmingAll || actingId !== null}'));
});

test('corrections strictly personal: API query scoped to user_id only', () => {
  const post = fs.readFileSync('src/app/api/dumps/route.ts', 'utf8');
  assert.ok(post.includes(".eq('user_id', user.id)"));
});
