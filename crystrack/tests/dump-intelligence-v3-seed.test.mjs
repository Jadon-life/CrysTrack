import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const rows = readFileSync(new URL('./fixtures/dump-intelligence-v3-development-seed.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line));

test('V3 semantic seed is a distinct, versioned development fixture, not a held-out score', () => {
  assert.equal(rows.length, 84);
  for (const field of ['id', 'family', 'input']) {
    assert.equal(new Set(rows.map(row => row[field].trim().toLowerCase())).size, rows.length, field);
  }
  const counts = { propose: 0, review: 0, partial_review: 0, no_action: 0 };
  for (const row of rows) {
    assert.equal(row.split, 'development-seed');
    assert.equal(row.timezone, 'Africa/Lagos');
    assert.equal(row.captureAt, '2026-12-16T23:30:00Z');
    assert.ok(Object.hasOwn(counts, row.expected.status), row.id);
    counts[row.expected.status]++;
    assert.ok(Array.isArray(row.expected.items), row.id);
    if (row.expected.status === 'no_action') assert.equal(row.expected.items.length, 0, row.id);
    if (row.expected.status !== 'propose') assert.ok(row.expected.reason, row.id);
    for (const item of row.expected.items) {
      assert.equal(typeof item.type, 'string', row.id);
      for (const field of ['amount', 'amountMin', 'amountMax']) {
        if (item[field] != null) assert.match(item[field], /^\d+\.\d{2}$/, row.id);
      }
      if (item.dateCertainty === 'confirmed') assert.match(item.eventDate, /^\d{4}-\d{2}-\d{2}$/, row.id);
      if (item.dateCertainty === 'tentative') assert.equal(item.eventDate, null, row.id);
    }
  }
  assert.deepEqual(counts, { propose: 47, review: 31, partial_review: 3, no_action: 3 });
});
