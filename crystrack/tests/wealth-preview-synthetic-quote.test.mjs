import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('synthetic Wealth can demonstrate the currency toggle without external rate provider', () => {
  const hook = fs.readFileSync('src/lib/wealth-currency.ts', 'utf8');
  const ui = fs.readFileSync('src/app/finance/page.tsx', 'utf8');
  assert.match(hook, /if \(isRestrictedPreview\(\)\) \{/);
  const start = hook.indexOf('if (isRestrictedPreview())');
  const end = hook.indexOf('const storedCurrency', start);
  const preview = hook.slice(start, end);
  assert.match(preview, /usdNgn: 1550/);
  assert.match(preview, /Synthetic demonstration/);
  assert.match(preview, /setRate\(/);
  assert.doesNotMatch(preview, /fetch\(|localStorage|setItem\(/);
  assert.match(ui, /Synthetic demonstration: the USD preview uses a fixed demo rate of ₦1,550 per \$1/);
  assert.match(ui, /not a real or tradeable exchange rate/);
  assert.match(ui, /rate\?\.stale/);
  assert.match(ui, /USD conversion unavailable; NGN ledger remains intact/);
  assert.doesNotMatch(ui, /WealthCurrencyConverter/);
});
