import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sortDump } from '../scripts/dump-evaluation-runtime.mjs';
import { dumpProposalRow } from '../src/lib/dump-proposal-row.ts';

const now = new Date('2026-12-16T23:30:00Z');
const options = { timezone: 'Africa/Lagos' };
const rows = readFileSync(new URL('./fixtures/dump-intelligence-v3-development-seed.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map(JSON.parse).filter(r => r.expected.items.some(i => 'counterparty' in i));

for (const { id, input, captureAt, timezone, expected } of rows) {
  const [label] = expected.items;
  const [c] = sortDump(input, new Date(captureAt), [], { timezone });
  test('party ' + id, () => assert.equal(c.counterparty, label.counterparty));
  if (label.debtKind) test('kind ' + id, () => assert.equal(c.debtKind, label.debtKind));
  test('binding ' + id, () => {
    assert.equal(c.amount, Number(label.amount));
    assert.equal(c.currency, label.currency);
    assert.equal(c.counterparty, label.counterparty);
    if (label.debtKind) assert.equal(c.debtKind, label.debtKind);
    if ('eventDate' in label) assert.equal(c.date, label.eventDate);
    if (label.dateCertainty) assert.equal(c.dateCertainty, label.dateCertainty);
    if (label.type === 'receivable_repayment') assert.equal(c.date, null);
    assert.equal(c.relation?.event, label.type);
    assert.equal(c.relation.cashMovement, label.cashMovement ?? (label.type === 'liability_repayment' ? 'out' : 'in'));
    assert.equal(c.needsReview, expected.status === 'review');
    if (c.needsReview) assert.ok(c.question);
    if (label.type.endsWith('_repayment')) {
      assert.equal(c.type, 'note');
      assert.equal(dumpProposalRow(c).extracted.requiresLinkedDebt, true);
    } else assert.equal(c.type, 'debt');
  });
}

for (const [input, event, actor, recipient, kind, movement] of [
  ['Daniel owes me 10k', 'debt_existing', 'Daniel', null, 'receivable', 'none'],
  ['I owe Daniel 10k', 'debt_existing', 'self', null, 'liability', 'none'],
  ['Daniel lent me 10k', 'borrow', 'Daniel', 'self', 'liability', 'in'],
  ['I lent Daniel 10k', 'lend', 'self', 'Daniel', 'receivable', 'out'],
  ['I repaid Daniel 10k', 'liability_repayment', 'self', 'Daniel', 'liability', 'out'],
  ['Daniel repaid me 10k', 'receivable_repayment', 'Daniel', 'self', 'receivable', 'in'],
  ['Daniel borrowed ₦10,000 from me', 'lend', 'Daniel', 'Daniel', 'receivable', 'out'],
]) {
  const [c] = sortDump(input, now, [], options);
  test('roles ' + input, () => {
    assert.deepEqual([c.counterparty, c.debtKind, c.amount, c.currency], ['Daniel', kind, 10000, 'NGN']);
    assert.deepEqual(c.relation, { event, actor, recipient, cashMovement: movement });
    const repayment = event.endsWith('_repayment');
    assert.equal(c.type, repayment ? 'note' : 'debt');
    assert.equal(c.needsReview, repayment);
    const row = dumpProposalRow(c);
    assert.equal(row.extracted.requiresLinkedDebt, repayment);
    assert.equal(row.extracted.debtMovement, undefined);
    if (repayment) assert.match(row.extracted.question, /Wealth/);
  });
}

test('guard a denied loan even against a contrary correction', () => {
  const input = "Daniel didn't lend me 10k";
  const [c] = sortDump(input, now, [{ rawSegment: input, proposedType: 'note', correctedType: 'debt' }], options);
  assert.equal(c.type, 'note');
  assert.ok(c.question && c.needsReview);
  assert.equal(c.relation, undefined);
});
