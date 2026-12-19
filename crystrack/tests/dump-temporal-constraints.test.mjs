import test from 'node:test';
import assert from 'node:assert/strict';
import { sortDump } from '../scripts/dump-evaluation-runtime.mjs';

// Thursday in Lagos, still Wednesday in UTC. The capture instant is fixed.
const capture = new Date('2026-12-16T23:30:00Z');
const cases = [
  ['MTH101 test on Monday next week', ['2026-12-21']],
  ['Exam between 2027-01-03 and 2027-01-06', [null]],
  ['Submit report in February', [null]],
  ['Call mum maybe tomorrow', [null]],
  ['Submit report two days after 2028-02-28', ['2028-03-01']],
  ['Call Ada tomorrow then submit report 3 days later', ['2026-12-18', '2026-12-21']],
  ['PHY101 test tomorrow on 2026-12-19', [null]],
  ['Exam tomorrow has been cancelled', [null], 'note'],
];
for (const [input, dates, type] of cases) {
  test(input, () => {
    const cards = sortDump(input, capture, [], { timezone: 'Africa/Lagos' });
    assert.equal(cards.length, dates.length);
    if (type) assert.equal(cards[0].type, type);
    for (const [i, date] of dates.entries()) {
      const c = cards[i];
      assert.equal(c.date, date);
      assert.equal(c.dateCertainty, date ? 'confirmed' : 'tentative');
      if (!date) {
        assert.equal(c.raw, input);
        assert.ok(c.needsReview && c.question);
      } else assert.equal(c.question, null);
    }
  });
}
