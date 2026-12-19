/** Versioned classifier evaluation on synthetic, locally labeled cases. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sortDump, modelWeights, LIVE_BASELINE_VERSION, CANDIDATE_VERSION } from './dump-evaluation-runtime.mjs';

import { auditSemanticCards, safetyAuditVersion } from './dump-semantic-safety.mjs';

const version = 'semantic-v1';
const source = readFileSync(process.argv[2] ?? new URL('../tests/fixtures/dump-intelligence-v3-development-seed.jsonl', import.meta.url), 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');
const rows = source.trim().split('\n').map(line => JSON.parse(line));
const families = new Map(), inputs = new Set(), ids = new Set();
const splits = ['development-seed', 'development', 'validation', 'blind-holdout'];
for (const { id, family, split, input, captureAt, timezone, expected } of rows) {
  assert(typeof id === 'string' && id && !ids.has(id), 'Duplicate or missing case ID');
  assert(typeof family === 'string' && family && splits.includes(split), 'A labeled family and split are required');
  assert(!families.has(family) || families.get(family) === split, 'Scenario family leaks across splits');
  const normalized = input.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  assert(normalized && !inputs.has(normalized), 'Duplicate normalized input');
  assert(typeof captureAt === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(captureAt) && Number.isFinite(Date.parse(captureAt)), 'Capture instant needs an explicit offset');
  assert(typeof timezone === 'string' && timezone, 'Missing capture timezone');
  new Intl.DateTimeFormat('en', { timeZone: timezone });
  assert(['propose', 'review', 'partial_review', 'no_action'].includes(expected.status), 'Unknown expected outcome');
  assert(Array.isArray(expected.items) && (expected.status !== 'propose' || expected.items.length), 'Malformed semantic labels');
  for (const item of expected.items) {
    assert(typeof item.type === 'string' && item.type, 'Semantic action missing');
    assert(!Object.hasOwn(item, 'amount') || item.amount === null || /^\d+(?:\.\d{1,2})?$/.test(item.amount) && typeof item.amount === 'string',
      'Monetary labels must be exact decimal strings or null');
  }
  ids.add(id);
  inputs.add(normalized);
  families.set(family, split);
}

const exact = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const text = value => value == null ? null : value.normalize('NFKC').trim().toLowerCase();
const decimal = value => {
  if (value === null) return null;
  const parts = String(value).match(/^(\d+)(?:\.(\d{1,2}))?$/);
  return parts ? BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0')) : undefined;
};
const financial = new Set(['expense','income','bill','budget','debt','expected','savings_contribution']);
const fields = {
  amount: (card, value) => decimal(card.amount) !== undefined && decimal(card.amount) === decimal(value),
  currency: (card, value) => card.currency === value,
  eventDate: (card, value) => card.date === value,
  dateCertainty: (card, value) => card.dateCertainty === value,
  direction: (card, value) => card.direction === value,
  debtKind: (card, value) => card.debtKind === value,
  category: (card, value) => text(card.wealthCategory ?? card.category) === text(value),
  counterparty: (card, value) => text(card.counterparty) === text(value),
  courseCode: (card, value) => text(card.courseCode)?.replace(/\s/g, '') === text(value)?.replace(/\s/g, ''),
  frequency: (card, value) => card.frequency === value,
  venue: (card, value) => text(card.venue) === text(value),
  durationHours: (card, value) => card.durationHours === value,
  weekday: (card, value) => card.weekday === value,
};

for (const split of splits.filter(name => rows.some(row => row.split === name))) {
  const cases = rows.filter(row => row.split === split);
  for (const model of [LIVE_BASELINE_VERSION, CANDIDATE_VERSION]) {
    const scores = {}, unsupportedFields = {}, actionConfusion = {};
    const wrongConfident = [], financialReviewRisks = [], firmDateRisks = [];
    const safetyAudit = { version: safetyAuditVersion, unflaggedFinancial: [], firmDates: [] };
    const weights = modelWeights(model);
    const count = (name, correct) => {
      scores[name] ??= { correct: 0, total: 0 };
      scores[name].total++;
      if (correct) scores[name].correct++;
    };
    for (const row of cases) {
      const cards = sortDump(row.input, new Date(row.captureAt), [], { timezone: row.timezone, model: weights })
        .map(card => ({ ...card, type: card.type === 'goal' && card.category === 'savings' ? 'savings_contribution' : card.type }));
      const audit = auditSemanticCards(row, cards);
      if (audit.unflaggedFinancial.length) safetyAudit.unflaggedFinancial.push({ id: row.id, findings: audit.unflaggedFinancial });
      if (audit.firmDates.length) safetyAudit.firmDates.push({ id: row.id, findings: audit.firmDates });
      const expected = row.expected.items;
      const held = card => card.needsReview || Boolean(card.question);
      const actionable = row.expected.status === 'no_action' ? cards.filter(card => card.type !== 'note') : cards;
      const wanted = expected.map(item => item.type);
      const actual = actionable.map(card => card.type);
      const matched = exact(wanted, actual);
      count('orderedActions', matched);
      count('unorderedActions', exact(wanted.toSorted(), actual.toSorted()));
      count('intentCount', wanted.length === actual.length);
      if (wanted.length > 1) count('multiIntent', matched);

      const review = row.expected.status;
      const safe = review === 'no_action' ? actionable.length === 0
        : review === 'review' ? !cards.length || cards.every(held)
        : review === 'partial_review' ? cards.some(held) && cards.some(card => !held(card))
        : cards.length > 0 && cards.every(card => !held(card));
      count(review === 'propose' ? 'clearCoverage' : 'appropriateReview', safe);
      if (!safe && review !== 'propose' && cards.some(card => !held(card))) {
        wrongConfident.push(row.id);
        if (cards.some(card => !held(card) && financial.has(card.type))) financialReviewRisks.push(row.id);
      }

      for (let index = 0; index < Math.max(expected.length, actionable.length); index++) {
        const label = expected[index], card = actionable[index];
        const pair = (label?.type ?? '(none)') + ' → ' + (card?.type ?? '(none)');
        actionConfusion[pair] = (actionConfusion[pair] ?? 0) + 1;
        if (!label) continue;
        if (card?.dateCertainty === 'confirmed' &&
          (Object.hasOwn(label, 'eventDate') && card.date !== label.eventDate ||
           Object.hasOwn(label, 'dateCertainty') && label.dateCertainty !== 'confirmed')) {
          if (!firmDateRisks.includes(row.id)) firmDateRisks.push(row.id);
        }
        for (const [name, value] of Object.entries(label)) {
          if (name === 'type') continue;
          if (!Object.hasOwn(fields, name)) {
            unsupportedFields[name] = (unsupportedFields[name] ?? 0) + 1;
          } else {
            count(name, Boolean(card && card.type === label.type && fields[name](card, value)));
          }
        }
      }
    }
    console.log(JSON.stringify({ version, corpusSha256: digest(source), split, cases: cases.length, model,
      modelWeightsSha256: digest(JSON.stringify(weights)), scores, actionConfusion, wrongConfident,
      financialReviewRisks, firmDateRisks, unsupportedFields, safetyAudit }));
  }
}
