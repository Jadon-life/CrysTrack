import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync('src/app/finance/page.tsx', 'utf8');
const at = (needle) => {
  const index = page.indexOf(needle);
  assert.notEqual(index, -1, `missing: ${needle}`);
  return index;
};

test('Wealth opens with Available balance, Safe to spend and Saved separately', () => {
  // Match the approved HTML and verify the actual amount attached to each label.
  const panel = page.slice(at('aria-label="Available balance"'), at('>Money moved</h2>'));
  const available = panel.indexOf('>Available balance</p>');
  const safe = panel.indexOf('>Safe to spend</span>');
  const saved = panel.indexOf('>Saved separately</span>');
  assert.ok(available >= 0 && available < safe && safe < saved);
  assert.match(panel.slice(available, safe), /<MoneyAmount amount=\{summary\.availableBalance\b/);
  assert.match(panel.slice(safe, saved), /money\(summary\.safeToSpend\b/);
  assert.match(panel.slice(saved), /money\(summary\.savedBalance\b/);
  assert.ok(at('aria-label="Available balance"') < at('>The weekly record</h2>'));
});

test('quick actions preset the existing entry writer', () => {
  assert.match(page, /onClick=\{\(\) => openEntry\('income'\)\}[^>]*>.*Add money/);
  assert.match(page, /onClick=\{\(\) => openEntry\('expense'\)\}[^>]*>.*Spent/);
  assert.match(page, /onClick=\{\(\) => openEntry\('saving'\)\}[^>]*>.*Save/);
  // Same API and payload path as before the redesign.
  assert.match(page, /post\('\/api\/finance\/entries'/);
  assert.match(page, /fetcher\('\/api\/wealth'/);
});

test('Wealth has only the approved four main panels, with contextual access to obligations',()=>{
 const commitments=at('<Dialog.Root open={commitmentsOpen}');
 for(const section of ['>The weekly record</h2>','>Savings goals</h2>'])assert.ok(at(section)<commitments);
 for(const section of ['>Bills coming</h2>','>Debts</h2>','title="Expected money"'])assert.ok(at(section)>commitments);
 assert.doesNotMatch(page,/<MonthlyBudgets|<CsvTools|title="More"|Spending insights & forecast/);
 assert.match(page,/<RecurringBills currency=\{currency\} rate=\{rate\} ledgerRevision=\{ledgerRevision\} onChange=\{load\} \/>/);
 assert.match(page,/saveCommitment\('debt_repay', patch, '\/api\/wealth\/debts'/);
 assert.match(page,/saveCommitment\('expected_confirm', patch, '\/api\/wealth\/expected'/);
});

test('no tab view hides the overview any more', () => {
  assert.doesNotMatch(page, /wealthView/);
  assert.doesNotMatch(page, /aria-label="Wealth views"/);
});
