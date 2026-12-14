import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync('src/app/finance/page.tsx', 'utf8');
const at = (needle) => {
  const index = page.indexOf(needle);
  assert.notEqual(index, -1, `missing: ${needle}`);
  return index;
};

test('Wealth opens with Money available, Safe to spend and Saved', () => {
  assert.ok(at("label: 'Money available'") < at("label: 'Safe to spend'"));
  assert.ok(at("label: 'Safe to spend'") < at("label: 'Saved'"));
  assert.match(page, /label: 'Money available', value: summary\?\.availableBalance/);
  assert.match(page, /label: 'Safe to spend', value: summary\?\.safeToSpend/);
  assert.match(page, /label: 'Saved', value: summary\?\.savedBalance/);
  // Headline numbers render before any detail section.
  assert.ok(at('aria-label="Your money"') < at('>Recent</h2>'));
});

test('quick actions preset the existing entry writer', () => {
  assert.match(page, /onClick=\{\(\) => openEntry\('income'\)\}[^>]*>.*Add money/);
  assert.match(page, /onClick=\{\(\) => openEntry\('expense'\)\}[^>]*>.*Spent/);
  assert.match(page, /onClick=\{\(\) => openEntry\('saving'\)\}[^>]*>.*Save/);
  // Same API and payload path as before the redesign.
  assert.match(page, /post\('\/api\/finance\/entries'/);
  assert.match(page, /fetcher\('\/api\/wealth'/);
});

test('clean sections come before advanced tools under More', () => {
  const more = at('title="More"');
  for (const section of ['>Recent</h2>', '>Savings goals</h2>', '>Bills coming</h2>', '>Debts</h2>']) {
    assert.ok(at(section) < more, `${section} should be visible before More`);
  }
  for (const advanced of ['title="Budgets"', 'title="CSV tools"', 'title="Expected money"', 'title="Spending insights & forecast"', 'title="Balance details"']) {
    assert.ok(at(advanced) > more, `${advanced} should live under More`);
  }
  assert.match(page, /<MonthlyBudgets currency=\{currency\} rate=\{rate\} ledgerRevision=\{ledgerRevision\} \/>/);
  assert.match(page, /<CsvTools onChange=\{load\} \/>/);
  assert.match(page, /<RecurringBills currency=\{currency\} rate=\{rate\} ledgerRevision=\{ledgerRevision\} onChange=\{load\} \/>/);
});

test('no tab view hides the overview any more', () => {
  assert.doesNotMatch(page, /wealthView/);
  assert.doesNotMatch(page, /aria-label="Wealth views"/);
});
