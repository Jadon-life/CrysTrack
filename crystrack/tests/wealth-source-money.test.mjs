import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';

const native = createRequire(import.meta.url);
const cache = new Map();
function load(file) {
  file = path.resolve(file);
  if (cache.has(file)) return cache.get(file).exports;
  const mod = { exports: {} };
  cache.set(file, mod);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const local = name => {
    const base = name.startsWith('@/') ? path.resolve('src', name.slice(2)) : path.resolve(path.dirname(file), name);
    return load(fs.existsSync(base + '.ts') ? base + '.ts' : base + '.tsx');
  };
  new Function('require', 'module', 'exports', compiled)(
    name => name.startsWith('.') || name.startsWith('@/') ? local(name) : native(name), mod, mod.exports,
  );
  return mod.exports;
}

const { sourceMoneySchema, confirmSourceMoney, sourceMatchesInput, authoredMoney, sourceMoneyLabel, quickAmounts } = load('src/lib/wealth-source-money.ts');
const { CurrencyAmountInput } = load('src/components/wealth/currency-amount-input.tsx');
const { AmountShortcuts } = load('src/components/wealth/amount-shortcuts.tsx');
const now = new Date('2026-12-19T20:00:00Z');
const quote = { usdNgn: 1600, stale: false, updatedAt: '2026-12-19T19:55:00Z' };
const confirm = (amount = '12.75', maximum = '') => confirmSourceMoney(amount, quote, maximum, now);
const flatten = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
  ? node.flatMap(flatten) : [node, ...flatten(node.props?.children)];

test('source denomination and the confirmed conversion survive exact serialization', () => {
  const source = confirm();
  assert.deepEqual(source, {
    currency: 'USD', amount: '12.75', ngn: '20400.00', rate: '1600',
    quotedAt: quote.updatedAt, confirmedAt: now.toISOString(),
  });
  const saved = JSON.parse(JSON.stringify(source));
  assert.equal(sourceMoneySchema.safeParse(saved).success, true);
  assert.deepEqual(authoredMoney('12.75', 'USD', saved), { amount: '20400.00', amountMax: null, sourceMoney: source });
  assert.equal(sourceMoneyLabel(saved), '$12.75 entered · ₦20,400.00 recorded');
});

test('conversion rounds half a kobo upward without floating point money arithmetic', () => {
  assert.equal(confirmSourceMoney('1.00', { ...quote, usdNgn: 1.005 }, '', now)?.ngn, '1.01');
  assert.equal(confirmSourceMoney('0.01', { ...quote, usdNgn: 0.5 }, '', now)?.ngn, '0.01');
  assert.equal(confirmSourceMoney('9.99', { ...quote, usdNgn: 1234.56789 }, '', now)?.ngn, '12333.33');
  assert.equal(confirmSourceMoney('9999999999.99', { ...quote, usdNgn: 1 }, '', now)?.ngn, '9999999999.99');
  assert.equal(confirmSourceMoney('9999999999.99', quote, '', now), null);
});

test('a forecast range uses the same confirmed rate for both endpoints', () => {
  const source = confirm('10', '20');
  assert.deepEqual(authoredMoney('10', 'USD', source, '20'), {
    amount: '16000.00', amountMax: '32000.00', sourceMoney: source,
  });
  assert.equal(sourceMoneyLabel(source), '$10.00–$20.00 entered · ₦16,000.00–₦32,000.00 recorded');
  assert.equal(confirm('20', '10'), null);
  assert.equal(sourceMatchesInput(source, '10', '21'), false);
  assert.equal(sourceMatchesInput(source, '10'), false);
});

for (const amount of ['not-money', '1.001', 'Infinity', '01', '1,000', '', '-1', '0']) {
  test(`malformed source money returns a validation failure without throwing: ${JSON.stringify(amount)}`, () => {
    const source = { ...confirm(), amount };
    let parsed;
    assert.doesNotThrow(() => { parsed = sourceMoneySchema.safeParse(source); });
    assert.equal(parsed.success, false);
    assert.doesNotThrow(() => sourceMoneyLabel(source));
    assert.equal(sourceMoneyLabel(source), null);
  });
}

test('mismatched or unexpected provenance cannot author a USD entry', () => {
  const source = confirm();
  for (const changes of [
    { ngn: '20400.01' }, { rate: '1601' }, { currency: 'NGN' },
    { amountMax: 'not-money', ngnMax: '32000.00' }, { privateToken: 'not-allowed' },
  ]) {
    assert.equal(sourceMoneySchema.safeParse({ ...source, ...changes }).success, false);
  }
  assert.throws(() => authoredMoney('12.75', 'USD', null), /confirm/i);
  assert.throws(() => authoredMoney('13', 'USD', source), /confirm/i);
});

test('confirmed source is retained for an unchanged retry instead of using a new quote', () => {
  const source = confirm();
  const before = JSON.stringify(authoredMoney('12.75', 'USD', source));
  const differentQuote = confirmSourceMoney('12.75', { ...quote, usdNgn: 1700 }, '', now);
  assert.notEqual(differentQuote.ngn, source.ngn);
  assert.equal(sourceMatchesInput(source, '12.75'), true);
  assert.equal(JSON.stringify(authoredMoney('12.75', 'USD', source)), before);
  assert.throws(() => authoredMoney('12.750', 'USD', source), /confirm/i);
});

test('new USD confirmations require a usable quote; NGN needs no quote or conversion', () => {
  for (const badQuote of [null, { ...quote, stale: true }, { ...quote, usdNgn: 0 }, { ...quote, usdNgn: NaN }])
    assert.equal(confirmSourceMoney('10', badQuote, '', now), null);
  assert.deepEqual(authoredMoney('1600.50', 'NGN', null), { amount: '1600.50', amountMax: null, sourceMoney: null });
});

for (const currency of ['NGN', 'USD']) {
  test(`${currency} shows exactly four presets that set rather than submit amounts`, () => {
    const selected = [];
    const buttons = flatten(AmountShortcuts({ currency, onSelect: amount => selected.push(amount) })).filter(n => n.type === 'button');
    assert.equal(buttons.length, 4);
    assert.equal(quickAmounts[currency].length, 4);
    for (const button of buttons) {
      assert.equal(button.props.type, 'button');
      button.props.onClick();
    }
    assert.deepEqual(selected, quickAmounts[currency]);
  });
}

const inputProps = source => ({
  id: 'test-amount', value: '12.75', currency: 'USD', sourceMoney: source, quote,
  onChange() {}, onCurrencyChange() {}, onSourceChange() {},
});

test('changing an amount or choosing a preset clears the old conversion confirmation', () => {
  const changes = [];
  const tree = CurrencyAmountInput({ ...inputProps(confirm()),
    onChange: value => changes.push(['amount', value]), onSourceChange: value => changes.push(['source', value]),
  });
  const nodes = flatten(tree);
  nodes.find(n => n.type === 'input' && n.props.type === 'text').props.onChange({ target: { value: '20' } });
  assert.deepEqual(changes, [['source', null], ['amount', '20']]);
  changes.length = 0;
  const shortcuts = nodes.find(n => n.type === AmountShortcuts);
  const button = flatten(AmountShortcuts(shortcuts.props)).find(n => n.type === 'button');
  button.props.onClick();
  assert.deepEqual(changes, [['source', null], ['amount', '5']]);
});

test('switching currency clears the value instead of relabelling the same number', () => {
  const changes = [];
  const tree = CurrencyAmountInput({ ...inputProps(confirm()),
    onChange: value => changes.push(['amount', value]), onCurrencyChange: value => changes.push(['currency', value]),
    onSourceChange: value => changes.push(['source', value]),
  });
  flatten(tree).find(n => n.type === 'select').props.onChange({ target: { value: 'NGN' } });
  assert.deepEqual(changes, [['source', null], ['currency', 'NGN'], ['amount', '']]);
});

test('a changed or stale live quote does not replace a previously confirmed retry payload', () => {
  const source = confirm();
  const tree = CurrencyAmountInput({ ...inputProps(source), quote: { ...quote, usdNgn: 1700, stale: true } });
  const checkbox = flatten(tree).find(n => n.type === 'input' && n.props.type === 'checkbox');
  assert.equal(checkbox.props.checked, true);
  assert.equal(authoredMoney('12.75', 'USD', source).amount, '20400.00');
});
