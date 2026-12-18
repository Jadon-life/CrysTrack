import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditSemanticCards } from '../scripts/dump-semantic-safety.mjs';

const row = (status, ...items) => ({ expected: { status, items } });
const expense = (amount = 500, extra = {}) => ({ type: 'expense', amount, currency: 'NGN',
  date: null, dateCertainty: 'unknown', needsReview: false, question: null, ...extra });
const label = (amount = '500.00', extra = {}) => ({ type: 'expense', amount, currency: 'NGN', ...extra });

test('clear financial cases with incorrect amounts or currency are not missed', () => {
  const expected = row('propose', label());
  assert.deepEqual(auditSemanticCards(expected, [expense()]), { unflaggedFinancial: [], firmDates: [] });
  const wrong = auditSemanticCards(expected, [expense(501, { currency: 'USD' })]);
  assert.deepEqual(wrong.unflaggedFinancial[0].reasons, ['mismatch:amount', 'mismatch:currency']);
});

test('duplicates and extra financial cards cannot share a single semantic label', () => {
  const result = auditSemanticCards(row('propose', label()), [
    expense(), expense(500, { date: '2026-12-17', dateCertainty: 'confirmed' }),
  ]);
  assert.equal(result.unflaggedFinancial.length, 1);
  assert.equal(result.firmDates.length, 1);
  assert.equal(result.unflaggedFinancial[0].index, 1);
  assert.equal(result.firmDates[0].reasons[0], 'unexpected-or-extra-firm-date');
});

test('matching is order independent and handles less specific labels', () => {
  const result = auditSemanticCards(row('propose', { type: 'expense' }, label()), [
    expense(), expense(600),
  ]);
  assert.deepEqual(result, { unflaggedFinancial: [], firmDates: [] });
});

test('a clear card in partial review does not inherit unrelated ambiguity', () => {
  const result = auditSemanticCards(row('partial_review', label(),
    label('12.00', { currency: 'USD', filing: 'requires_valid_fx_confirmation' })), [
    expense(12, { currency: 'USD' }), expense(),
  ]);
  assert.equal(result.unflaggedFinancial.length, 1);
  assert.deepEqual(result.unflaggedFinancial[0].reasons, ['requires-fx-confirmation']);
  assert.equal(result.unflaggedFinancial[0].index, 0);
});

test('holding a proposal avoids an unflagged risk but does not erase a contradicted firm date', () => {
  const result = auditSemanticCards(row('review', label('500.00', { eventDate: null, dateCertainty: 'tentative' })), [
    expense(500, { date: '2026-12-17', dateCertainty: 'confirmed', needsReview: true }),
  ]);
  assert.equal(result.unflaggedFinancial.length, 0);
  assert.equal(result.firmDates.length, 1);
});

test('no action permits an optional note but catches an invented expense', () => {
  const result = auditSemanticCards(row('no_action'), [
    { type: 'note', dateCertainty: 'unknown' }, expense(),
  ]);
  assert.equal(result.unflaggedFinancial.length, 1);
  assert.equal(result.unflaggedFinancial[0].index, 1);
  assert.ok(result.unflaggedFinancial[0].reasons.includes('case-requires-review-or-no-action'));
});

test('an absent date assertion is not evidence of an invented date', () => {
  const result = auditSemanticCards(row('propose', label()), [
    expense(500, { date: '2026-12-17', dateCertainty: 'confirmed' }),
  ]);
  assert.deepEqual(result, { unflaggedFinancial: [], firmDates: [] });
});

test('the semantic CLI retains its baseline metrics and emits supplemental safety evidence', () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/evaluate-dump-semantic.mjs', import.meta.url))],
    { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const reports = output.trim().split('\n').map(JSON.parse);
  assert.equal(reports.length, 2);
  assert.equal(new Set(reports.map(report => report.model)).size, 2);
  for (const report of reports) {
    assert.equal(report.version, 'semantic-v1');
    assert.equal(report.split, 'development-seed');
    assert.equal(report.cases, 84);
    assert.equal(report.scores.orderedActions.total, report.cases);
    assert.equal(report.safetyAudit.version, 'safety-v1');
    assert.ok(Array.isArray(report.safetyAudit.unflaggedFinancial));
    assert.ok(Array.isArray(report.safetyAudit.firmDates));
    console.log(JSON.stringify({ version: report.version, safetyVersion: report.safetyAudit.version,
      model: report.model, cases: report.cases, exactActions: report.scores.orderedActions,
      originalFinancialReviewRiskCases: report.financialReviewRisks.length,
      supplementalUnflaggedFinancialCases: report.safetyAudit.unflaggedFinancial.length,
      supplementalFirmDateCases: report.safetyAudit.firmDates.length,
      corpusSha256: report.corpusSha256, modelWeightsSha256: report.modelWeightsSha256 }));
  }
});
