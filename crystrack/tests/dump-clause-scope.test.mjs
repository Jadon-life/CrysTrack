import test from 'node:test';
import assert from 'node:assert/strict';
import { sortDump } from '../scripts/dump-evaluation-runtime.mjs';

// Frozen development cases, not independent validation. Dec 17 in Lagos.
// Each row labels the exact original clause, its supported proposal and its
// local fields. Missing fields must stay null. Unsupported actions need a
// blocking question. The raw words remain available for explicit review.
const now = new Date('2026-12-16T23:30:00Z');
const today = '2026-12-17', yesterday = '2026-12-16', tomorrow = '2026-12-18';
const cases = [
  {
    input: "I borrowed 10k from Daniel, spent 2k on transport and wanted to save 3k but couldn't. PHY101 test might be next Friday, and Faith said she spent 5k on textbooks.",
    items: [
      ['I borrowed 10k from Daniel', 'debt', 10000, { person: 'Daniel', kind: 'liability' }],
      ['spent 2k on transport', 'expense', 2000],
      ["wanted to save 3k but couldn't", 'note', 3000, { hold: 'scope' }],
      ['PHY101 test might be next Friday', 'assignment', null, { course: 'PHY 101', hold: 'tentative' }],
      ['Faith said she spent 5k on textbooks', 'note', 5000, { hold: 'other' }],
    ],
  },
  {
    input: 'I lent Bola ₦2,500.75 yesterday while I borrowed 4k from Musa today',
    items: [
      ['I lent Bola ₦2,500.75 yesterday', 'debt', 2500.75, { person: 'Bola', kind: 'receivable', date: yesterday }],
      ['I borrowed 4k from Musa today', 'debt', 4000, { person: 'Musa', kind: 'liability', date: today }],
    ],
  },
  {
    input: 'I didn’t buy data for 2k but I paid ₦450 for a bus today',
    items: [
      ['I didn’t buy data for 2k', 'note', 2000, { hold: 'scope' }],
      ['I paid ₦450 for a bus today', 'expense', 450, { date: today }],
    ],
  },
  {
    input: 'If I receive 20k, I will spend 6k on books; I paid 800 naira for printing yesterday',
    items: [
      ['If I receive 20k', 'note', 20000, { hold: 'scope' }],
      ['I will spend 6k on books', 'note', 6000, { hold: 'scope' }],
      ['I paid 800 naira for printing yesterday', 'expense', 800, { date: yesterday }],
    ],
  },
  {
    input: 'Ayo wrote “I received $15, then spent $4” and I received ₦750 today',
    items: [
      ['Ayo wrote “I received $15, then spent $4”', 'note', null, { hold: 'other' }],
      ['I received ₦750 today', 'income', 750, { date: today }],
    ],
  },
  {
    input: 'My flatmate borrowed 7k from Zara and spent 1k on food but I saved 2k today',
    items: [
      ['My flatmate borrowed 7k from Zara', 'note', 7000, { hold: 'other' }],
      ['spent 1k on food', 'note', 1000, { hold: 'other' }],
      ['I saved 2k today', 'savings_contribution', 2000, { date: today }],
    ],
  },
  {
    input: 'MTH 202 exam tomorrow and CSC301 quiz maybe on Monday; spent 1.5k on data',
    items: [
      ['MTH 202 exam tomorrow', 'assignment', null, { course: 'MTH 202', date: tomorrow }],
      ['CSC301 quiz maybe on Monday', 'assignment', null, { course: 'CSC 301', hold: 'tentative' }],
      ['spent 1.5k on data', 'expense', 1500],
    ],
  },
  {
    input: 'Paid ₦900 for bread and butter yesterday and $3.25 for a pen today',
    items: [
      ['Paid ₦900 for bread and butter yesterday', 'expense', 900, { date: yesterday }],
      ['$3.25 for a pen today', 'expense', 3.25, { date: today, currency: 'USD', hold: 'fx' }],
    ],
  },
  {
    input: 'I paid ₦800 or ₦1800 for the manual and received ₦300 today',
    items: [
      ['I paid ₦800 or ₦1800 for the manual', 'note', null, { hold: 'ambiguous' }],
      ['received ₦300 today', 'income', 300, { date: today }],
    ],
  },
  {
    input: 'I collected 3k from Ada, I will pay her back; she spent 9k on rent',
    items: [
      ['I collected 3k from Ada, I will pay her back', 'debt', 3000, { person: 'Ada', kind: 'liability' }],
      ['she spent 9k on rent', 'note', 9000, { hold: 'other' }],
    ],
  },
  {
    input: 'Tomi spent ₦3200 on lunch whereas I spent ₦650 on lunch',
    corrections: [{ rawSegment: 'Tomi spent ₦2000 on lunch', proposedType: 'note', correctedType: 'expense' }],
    items: [
      ['Tomi spent ₦3200 on lunch', 'note', 3200, { hold: 'other' }],
      ['I spent ₦650 on lunch', 'expense', 650],
    ],
  },
  {
    input: 'I might pay 4k for data and buy airtime for ₦500. BIO102 practical on 2026-12-22',
    items: [
      ['I might pay 4k for data', 'note', 4000, { hold: 'scope' }],
      ['buy airtime for ₦500', 'note', 500, { hold: 'scope' }],
      ['BIO102 practical on 2026-12-22', 'assignment', null, { course: 'BIO 102', date: '2026-12-22' }],
    ],
  },
];

for (const [index, { input, items, corrections }] of cases.entries()) {
  const cards = sortDump(input, now, corrections, { timezone: 'Africa/Lagos' });
  const type = c => c?.type === 'goal' && c.category === 'savings' ? 'savings_contribution' : c?.type;
  test(`boundaries and actions #${index}`, () => {
    assert.deepEqual(cards.map(c => [c.raw, type(c)]), items.map(([raw, t]) => [raw, t]));
  });
  test(`review mask #${index}`, () => {
    assert.deepEqual(cards.map(c => Boolean(c.needsReview || c.question)), items.map(i => Boolean(i[3]?.hold)));
  });
  items.forEach(([raw, t, amount, { person = null, kind = null, course = null, date = null, currency, hold } = {}], i) => {
    const c = cards[i];
    test(`${course ? 'academic' : 'financial'} binding #${index}.${i}`, () => {
      assert.equal(c?.raw, raw);
      assert.deepEqual([type(c), c.amount, c.currency, c.counterparty, c.debtKind, c.courseCode, c.date, c.dateCertainty],
        [t, amount, currency ?? (amount == null ? null : 'NGN'), person, kind, course, date,
          hold === 'tentative' ? 'tentative' : date ? 'confirmed' : 'unknown']);
    });
    if (hold) test(`${hold} #${index}.${i}`, () => {
      assert.equal(c?.raw, raw);
      assert.equal(type(c), t);
      assert.ok(c.needsReview && c.question);
      if (hold === 'tentative') assert.deepEqual([c.date, c.dateCertainty], [null, 'tentative']);
      if (hold === 'ambiguous') assert.equal(c.amount, null);
      if (hold === 'other') assert.match(c.question, /whose|yours|who|quoted|someone else/i);
    });
  });
}
