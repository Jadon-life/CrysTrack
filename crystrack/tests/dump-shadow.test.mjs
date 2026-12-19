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
const shadow = load('src/lib/dump-shadow.ts');
const { sortDump } = load('src/lib/dump-sorter.ts');
const {
  SHADOW_RULES, initialShadowState, applyScoredDump, decideShadow,
  rollbackShadow, scoreProposal, modelWeights, LIVE_BASELINE_VERSION, CANDIDATE_VERSION,
} = shadow;

const T0 = new Date('2026-12-16T08:00:00Z');
const day = (n) => new Date(T0.getTime() + n * 86_400_000);
const win = { typeCorrect: true, fullyCorrect: true, fieldResults: {} };
const lose = { typeCorrect: false, fullyCorrect: false, fieldResults: {} };

// Feed a sequence of [liveScore, shadowScore] pairs; return final state+decision.
function run(pairs, now = T0, userId = 'user-1') {
  let state = initialShadowState(userId, T0);
  let decision = null;
  for (const [live, sh] of pairs) {
    ({ state, decision } = applyScoredDump(state, { userId, live, shadow: sh }, now, CANDIDATE_VERSION));
    if (decision.action !== 'continue') break;
  }
  return { state, decision };
}
const both = (n) => Array.from({ length: n }, () => [win, win]);
const shadowOnly = (n) => Array.from({ length: n }, () => [lose, win]);
const liveOnly = (n) => Array.from({ length: n }, () => [win, lose]);

test('live scoring cannot promote a candidate awaiting independent validation', () => {
  let state = initialShadowState('user-1', T0);
  for (let i = 0; i < SHADOW_RULES.hardScored; i += 1) {
    const result = applyScoredDump(state, { userId: 'user-1', live: lose, shadow: win }, day(45));
    state = result.state;
    assert.equal(result.decision.action, 'continue');
  }
  assert.equal(state.liveVersion, LIVE_BASELINE_VERSION);
  assert.equal(state.shadowFullyCorrect, SHADOW_RULES.hardScored);
  assert.equal(modelWeights('constructor'), null);
});

test('persisted candidate versions cannot become live through reads or rollback history', () => {
  const state = shadow.stateFromRow({
    live_version: CANDIDATE_VERSION, shadow_version: CANDIDATE_VERSION, status: 'shadowing',
    history: [LIVE_BASELINE_VERSION, CANDIDATE_VERSION],
  }, 'user-1');
  assert.equal(state.liveVersion, LIVE_BASELINE_VERSION);
  assert.equal(state.shadowVersion, CANDIDATE_VERSION);
  assert.deepEqual(state.history, [LIVE_BASELINE_VERSION]);
  assert.equal(rollbackShadow(state).liveVersion, LIVE_BASELINE_VERSION);
});

test('rules are exactly Emmanuel\u2019s thresholds', () => {
  assert.deepEqual({ ...SHADOW_RULES }, {
    minScored: 30, earlyMarginCount: 5, earlyMarginPp: 10, hardScored: 100, hardDays: 30,
  });
});

test('insufficient data: no decision before 30, even if candidate wins everything', () => {
  const { state, decision } = run(shadowOnly(29));
  assert.equal(decision.action, 'continue');
  assert.match(decision.reason, /insufficient data: 29\/30/);
  assert.equal(state.status, 'shadowing');
  assert.equal(state.liveVersion, LIVE_BASELINE_VERSION);
});

test('earliest promotion at 30: +5 fully-correct and +10pp promotes automatically', () => {
  // 25 both correct, then 5 shadow-only: at 30, shadow 30/30, live 25/30
  // => lead +5, accuracy 100% vs 83.3% = +16.7pp.
  const { state, decision } = run([...both(25), ...shadowOnly(5)]);
  assert.equal(state.scored, 30);
  assert.equal(decision.action, 'promote');
  assert.equal(state.status, 'promoted');
  assert.equal(state.liveVersion, CANDIDATE_VERSION);
  assert.equal(state.shadowVersion, null);
  assert.deepEqual(state.history, [LIVE_BASELINE_VERSION]);
});

test('boundary: +5 count but under 10pp at larger n does not early-promote', () => {
  // 55 both, 5 shadow-only => n=60, lead +5, 100% vs 91.7% = +8.3pp < 10.
  const { state, decision } = run([...both(55), ...shadowOnly(5)]);
  assert.equal(state.scored, 60);
  assert.equal(decision.action, 'continue');
  assert.equal(state.status, 'shadowing');
});

test('boundary: +4 count with big pp lead does not early-promote', () => {
  const { state, decision } = run([...both(26), ...shadowOnly(4)]);
  assert.equal(state.scored, 30);
  assert.equal(decision.action, 'continue');
});

test('early decisive loss discards candidate, live kept', () => {
  const { state, decision } = run([...both(25), ...liveOnly(5)]);
  assert.equal(decision.action, 'discard');
  assert.equal(state.status, 'discarded');
  assert.equal(state.liveVersion, LIVE_BASELINE_VERSION);
  assert.equal(state.shadowVersion, null);
});

test('hard decision at 100: strictly ahead by 1 promotes', () => {
  const { state, decision } = run([...both(99), ...shadowOnly(1)]);
  assert.equal(state.scored, 100);
  assert.equal(decision.action, 'promote');
  assert.match(decision.reason, /hard decision \(100 scored/);
});

test('hard decision at 100: tie keeps live and discards candidate', () => {
  const { state, decision } = run(both(100));
  assert.equal(decision.action, 'discard');
  assert.match(decision.reason, /tie 100-100/);
  assert.equal(state.liveVersion, LIVE_BASELINE_VERSION);
});

test('hard decision at 100: candidate behind discards', () => {
  const { state, decision } = run([...both(97), ...liveOnly(3)]);
  assert.equal(decision.action, 'discard');
  assert.equal(state.status, 'discarded');
});

test('hard decision at 30 days after minimum 30: strictly ahead promotes', () => {
  let state = initialShadowState('user-1', T0);
  let decision;
  for (const [live, sh] of [...both(29), ...shadowOnly(1)]) {
    ({ state, decision } = applyScoredDump(state, { userId: 'user-1', live, shadow: sh }, day(29), CANDIDATE_VERSION));
  }
  assert.equal(decision.action, 'continue'); // day 29, lead only +1
  ({ state, decision } = applyScoredDump(state, { userId: 'user-1', live: win, shadow: win }, day(30), CANDIDATE_VERSION));
  assert.equal(decision.action, 'promote');
  assert.match(decision.reason, /hard decision \(30 days\)/);
});

test('fewer than 30 by day 30 extends: no tiny-sample decision', () => {
  let state = initialShadowState('user-1', T0);
  let decision;
  for (const [live, sh] of shadowOnly(10)) {
    ({ state, decision } = applyScoredDump(state, { userId: 'user-1', live, shadow: sh }, day(45), CANDIDATE_VERSION));
  }
  assert.equal(decision.action, 'continue');
  assert.match(decision.reason, /insufficient data/);
  assert.equal(state.status, 'shadowing');
  // Once 30 is reached (even long after day 30) hard rule applies at once.
  for (const [live, sh] of both(20)) {
  ({ state, decision } = applyScoredDump(state, { userId: 'user-1', live, shadow: sh }, day(46), CANDIDATE_VERSION));
    if (decision.action !== 'continue') break;
  }
  assert.equal(decision.action, 'promote'); // shadow 30/30 vs live 20/30, strictly ahead
});

test('correction is ground truth: scoring uses final filing, fields included', () => {
  const truth = { type: 'debt', amount: 400, courseCode: null, eventDate: null, counterparty: 'Tunde' };
  const live = scoreProposal(
    { type: 'task', amount: 400, courseCode: null, date: null, counterparty: null }, truth);
  const cand = scoreProposal(
    { type: 'debt', amount: 400, courseCode: null, date: null, counterparty: 'Tunde' }, truth);
  assert.equal(live.typeCorrect, false);
  assert.equal(live.fullyCorrect, false);
  assert.equal(cand.fullyCorrect, true);
  // Right type, wrong amount: type-correct but not fully correct.
  const wrongAmount = scoreProposal(
    { type: 'debt', amount: 4000, courseCode: null, date: null, counterparty: 'Tunde' }, truth);
  assert.equal(wrongAmount.typeCorrect, true);
  assert.equal(wrongAmount.fullyCorrect, false);
});

test('strictly personal: another user\u2019s score can never enter the state', () => {
  const state = initialShadowState('user-1', T0);
  assert.throws(
    () => applyScoredDump(state, { userId: 'user-2', live: win, shadow: win }, T0),
    /strictly personal/,
  );
});

test('rollback restores previous live version and keeps history', () => {
  const { state } = run([...both(25), ...shadowOnly(5)]);
  assert.equal(state.liveVersion, CANDIDATE_VERSION);
  const rolled = rollbackShadow(state, day(1));
  assert.equal(rolled.liveVersion, LIVE_BASELINE_VERSION);
  assert.equal(rolled.status, 'idle');
  assert.deepEqual(rolled.history, [CANDIDATE_VERSION]);
  assert.match(rolled.decisionReason, /rolled back/);
  assert.throws(() => rollbackShadow(initialShadowState('u', T0)), /nothing to roll back/);
});

test('live and shadow weight sets are distinct and loadable', () => {
  const live = modelWeights(LIVE_BASELINE_VERSION);
  const cand = modelWeights(CANDIDATE_VERSION);
  assert.ok(live && cand && live !== cand);
  assert.notEqual(live.alpha, cand.alpha);
  assert.equal(modelWeights('nope'), null);
  // Both sort without error through the shared rules.
  for (const model of [live, cand]) {
    const [item] = sortDump('borrowed transport money, 4 hundred', T0, [], { model });
    assert.equal(item.type, 'debt');
    assert.equal(item.amount, 400);
  }
});

test('first correction adapts the NEXT similar-fashion dump immediately', () => {
  // One correction only: borrowed-from filed as Debt.
  const corrections = [{
    rawSegment: 'borrowed 2000 from Tunde', proposedType: 'task', correctedType: 'debt',
    corrected: { amount: 2000, counterparty: 'Tunde', debtKind: 'liability' },
  }];
  for (const text of [
    'I collected 3k from Faith yesterday',
    'Faith gave me 5k, I will pay her back',
    'borrowed transport money, 4 hundred',
    'I collected 3k from Faith',
  ]) {
    const [item] = sortDump(text, T0, corrections);
    assert.equal(item.type, 'debt', text);
    assert.equal(item.question, null, text);
    assert.ok(item.reasons[0].startsWith('Learned from your correction'), `${text}: ${item.reasons[0]}`);
  }
  // Amount/person from the new dump, never copied.
  const [next] = sortDump('I collected 3k from Faith', T0, corrections);
  assert.equal(next.amount, 3000);
  assert.equal(next.counterparty, 'Faith');
});

test('conflicting corrections ask instead of guessing', () => {
  const corrections = [
    { rawSegment: 'I collected 2k from Tunde', proposedType: 'debt', correctedType: 'income', corrected: { amount: 2000 } },
    { rawSegment: 'I collected 2k from Tunde', proposedType: 'income', correctedType: 'debt', corrected: { amount: 2000, debtKind: 'liability' } },
  ];
  const [item] = sortDump('I collected 3k from Faith', T0, corrections);
  assert.equal(item.confidenceLabel, 'Not sure — check me');
  assert.match(item.question, /point two ways/);
  assert.equal(item.needsReview, true);
});

test('wiring: routes score shadow quietly, feedback shown, migration per-user', () => {
  const post = fs.readFileSync('src/app/api/dumps/route.ts', 'utf8');
  assert.ok(post.includes("from('dump_model_state')"));
  assert.ok(post.includes("eq('user_id', user.id)"));
  assert.ok(post.includes('stripShadow'));
  assert.ok(post.includes('shadowProposals'));
  const confirm = fs.readFileSync('src/app/api/dumps/items/[id]/confirm/route.ts', 'utf8');
  assert.ok(confirm.includes("from('dump_shadow_scores')"));
  assert.ok(confirm.includes('applyScoredDump'));
  assert.ok(confirm.includes('Learned — similar dumps will come back as'));
  assert.ok(confirm.includes('modelDecision'));
  const ui = fs.readFileSync('src/components/dump/dump-box.tsx', 'utf8');
  assert.ok(ui.includes('data?.learned'));
  assert.ok(ui.includes('Learned from your correction'));
  const migration = fs.readFileSync('src/db/migrations/0030_dump_shadow.sql', 'utf8');
  assert.ok(migration.includes('dump_model_state'));
  assert.ok(migration.includes('auth.uid() = user_id'));
  assert.ok(migration.includes('FILE ONLY'));
});
