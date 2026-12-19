import test from 'node:test';
import assert from 'node:assert/strict';
import { sortDump } from '../scripts/dump-evaluation-runtime.mjs';
import { dumpProposalRow } from '../src/lib/dump-proposal-row.ts';

// Original capture is Sunday 20 December in Lagos, Saturday in UTC.
const now = new Date('2026-12-19T23:30:00Z');
const options = { timezone: 'Africa/Lagos' };
const read = text => sortDump(text, now, [], options);

for (const verb of ['paid', 'aid', 'piad', 'spnet']) {
  test(`two ordinary purchases retain both local amounts: ${verb}`, () => {
    const input = `${verb} 1,600 for data and 900 for lunch.`;
    const cards = read(input);
    assert.deepEqual(cards.map(c => [c.type, c.amount, c.currency, c.title, c.needsReview]), [
      ['expense', 1600, 'NGN', 'Data', false],
      ['expense', 900, 'NGN', 'Lunch', false],
    ]);
    assert.deepEqual(cards.map(c => c.raw), [`${verb} 1,600 for data`, '900 for lunch']);
    assert.equal(cards[0].reasons.some(r => r.startsWith('Read "')), verb !== 'paid');
    assert.equal(dumpProposalRow(cards[0]).raw_segment, `${verb} 1,600 for data`);
  });
}

test('a shared spending unit and each explicit override stay separate', () => {
  const cards = read('Paid $12.50 for data and 3.25 for lunch and ₦900 for transport');
  assert.deepEqual(cards.map(c => [c.amount, c.currency]), [[12.5, 'USD'], [3.25, 'USD'], [900, 'NGN']]);
  assert.ok(cards.slice(0, 2).every(c => c.needsReview)); // Existing currency confirmation.
  assert.deepEqual(read('Paid ₦10 for data and 90 for lunch').map(c => c.amount), [10, 90]);
});

for (const input of ['Aid the students tomorrow', 'Financial aid 1,600 for lunch', 'Padi sent me ₦800', 'AID101 quiz tomorrow', 'Note: aid 1,600 for data']) {
  test(`valid words and names are not autocorrected: ${input}`, () => {
    const [card] = read(input);
    assert.equal(card.raw, input);
    assert.ok(!card.reasons.some(r => r.startsWith('Read "')));
  });
}

for (const input of ["I didn't padi ₦800 for food", 'I did not piad ₦800 for food', 'I never spnet ₦800 for food']) {
  test(`a typo never cancels explicit negation: ${input}`, () => {
    const [card] = sortDump(input, now, [{ rawSegment: input, proposedType: 'note', correctedType: 'expense' }], options);
    assert.equal(card.type, 'note');
    assert.equal(card.amount, 800);
    assert.equal(card.raw, input);
    assert.ok(card.question && card.needsReview);
  });
}

test('negated spending scope also protects an omitted second verb', () => {
  const cards = read("I didn't piad 1,600 for data and 900 for lunch");
  assert.deepEqual(cards.map(c => c.amount), [1600, 900]);
  assert.ok(cards.every(c => c.type === 'note' && c.needsReview && c.question));
});

test('an obvious receipt typo keeps its original amount, currency and name', () => {
  const [card] = read('I recieved $12.75 from Ade');
  assert.equal(card.type, 'income');
  assert.equal(card.amount, 12.75);
  assert.equal(card.currency, 'USD');
  assert.equal(card.raw, 'I recieved $12.75 from Ade');
  assert.match(card.title, /Ade/);
});

test('gave him back is a linked-debt review, never new income', () => {
  const cards = read('Borrowed ₦15,000 from Sam and gave him back ₦2,000.');
  assert.equal(cards.length, 2);
  assert.deepEqual([cards[0].type, cards[0].amount, cards[0].counterparty], ['debt', 15000, 'Sam']);
  const repayment = cards[1];
  assert.equal(repayment.type, 'note');
  assert.equal(repayment.amount, 2000);
  assert.equal(repayment.relation.event, 'liability_repayment');
  assert.equal(repayment.relation.cashMovement, 'out');
  assert.equal(repayment.counterparty, null); // Do not guess a pronoun's identity.
  assert.ok(repayment.needsReview);
  assert.match(repayment.question, /original debt in Wealth/);
  assert.equal(dumpProposalRow(repayment).extracted.requiresLinkedDebt, true);
  assert.equal(read('I gave him back 2000')[0].amount, 2000);
});

for (const [input, date, title] of [
  ['ENG101 assignment due Tuesday 22 December', '2026-12-22', 'ENG 101 Assignment'],
  ['ENG101 assignment due 22nd December', '2026-12-22', 'ENG 101 Assignment'],
  ['CHM101 test on 23 December', '2026-12-23', 'CHM 101 Test'],
  ['CHM101 test on December 23', '2026-12-23', 'CHM 101 Test'],
  ['Call Ada on 2 January', '2027-01-02', 'Call Ada'],
]) {
  test(`ordinary day/month dates resolve from the capture: ${input}`, () => {
    const [card] = read(input);
    assert.equal(card.date, date);
    assert.equal(card.dateCertainty, 'confirmed');
    assert.equal(card.needsReview, false);
    assert.equal(card.title, title);
    assert.equal(card.raw, input);
    assert.ok(card.reasons.some(r => /year \d{4} follows/.test(r)));
  });
}

test('month-only, invalid and contradictory dates still need review', () => {
  for (const input of ['CHM101 test in December', 'CHM101 test on 31 February', 'CHM101 test on Monday 23 December', 'CHM101 test might be on 23 December']) {
    const [card] = read(input);
    assert.equal(card.date, null, input);
    assert.ok(card.needsReview && card.question, input);
  }
});

test('everyday email and print actions retain a simple date dependency', () => {
  const cards = read('Email adviser tomorrow then print clearance form two days later.');
  assert.deepEqual(cards.map(c => [c.type, c.date, c.title, c.needsReview]), [
    ['task', '2026-12-21', 'Email Adviser', false],
    ['task', '2026-12-23', 'Print Clearance Form', false],
  ]);
});

test('a spending fragment without an amount cannot be marked sure', () => {
  const [card] = read('Paid for lunch');
  assert.equal(card.amount, null);
  assert.equal(card.needsReview, true);
});

test('returning an object does not require linking a financial debt', () => {
  const [card] = read('I gave my assignment back');
  assert.equal(dumpProposalRow(card).extracted.requiresLinkedDebt, false);
});
