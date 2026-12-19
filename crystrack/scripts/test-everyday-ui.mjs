/** Real local Chromium UI with intercepted synthetic writes; never a live account. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { sortDump } from './dump-evaluation-runtime.mjs';
import { dumpProposalRow } from '../src/lib/dump-proposal-row.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const origin = new URL(process.argv[2] || 'http://127.0.0.1:3086').origin;
if (new URL(origin).hostname !== '127.0.0.1') throw Error('Only a loopback synthetic Preview is supported.');
const out = path.join(root, '.preview-test/everyday');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CRYSTRACK_CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ timezoneId: 'Africa/Lagos', reducedMotion: 'reduce' });
const writes = [], errors = [], outbound = [], checks = [];
let pending = [];
await context.route('**/*', async route => {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== origin) { outbound.push(url.origin + url.pathname); return route.abort(); }
  const body = () => request.postDataJSON();
  const json = value => route.fulfill({ contentType: 'application/json', body: JSON.stringify(value) });
  if (url.pathname === '/api/finance/entries' && request.method() === 'POST') {
    writes.push({ path: url.pathname, body: body() });
    return json({ id: randomUUID() });
  }
  if (url.pathname === '/api/preferences' && request.method() === 'PUT') {
    const input = body(); writes.push({ path: url.pathname, body: input });
    return json({ default_reminder_channels: input.defaultReminderChannels, notification_policy: input.notificationPolicy,
      dnd_enabled: input.dndEnabled, dnd_start_time: input.dndStart, dnd_end_time: input.dndEnd });
  }
  if (url.pathname === '/api/dumps') {
    if (request.method() === 'GET') return json({ items: pending, watchlist: [] });
    if (request.method() === 'POST') {
      writes.push({ path: url.pathname, body: body() });
      pending = sortDump(body().text, new Date('2026-12-19T23:30:00Z'), [], { timezone: 'Africa/Lagos' })
        .map((proposal, position) => ({ ...dumpProposalRow(proposal), id: randomUUID(), position, created_at: new Date().toISOString() }));
      return json({ items: pending });
    }
  }
  if (url.pathname === '/api/dumps/cancel' && request.method() === 'POST') {
    writes.push({ path: url.pathname, body: body() }); pending = []; return json({ cancelled: true });
  }
  return route.continue();
});
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(20_000);
async function fits() {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Page overflows horizontally');
}
try {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 850 });
    await page.goto(origin + '/finance');
    await page.getByText('Synthetic read-only demo', { exact: false }).first().waitFor();
    await page.getByRole('heading', { name: 'Money, counted.' }).waitFor();
    // The actual server still denies writes. Only browser fixtures below reply.
    assert.equal((await page.request.post(origin + '/api/finance/entries', { data: {} })).status(), 403);
    await page.getByRole('button', { name: 'Spent', exact: true }).click();
    const amount = page.locator('#wealth-entry-amount');
    await amount.waitFor();
    const group = page.getByRole('group', { name: 'Quick amounts' });
    assert.equal(await group.getByRole('button').count(), 4);
    const positions = await group.getByRole('button').evaluateAll(buttons => buttons.map(button => {
      const r = button.getBoundingClientRect(); return { top: r.top, right: r.right, height: r.height };
    }));
    assert.ok(positions.every(item => Math.abs(item.top - positions[0].top) <= 1 && item.right <= width && item.height >= 40), 'Four shortcuts must fit one tappable row');
    const before = writes.length;
    await group.getByRole('button', { name: 'Set amount to NGN 1000', exact: true }).click();
    assert.equal(await amount.inputValue(), '1000');
    assert.equal(writes.length, before, 'An amount shortcut submitted the form');
    await page.getByRole('combobox', { name: 'Amount currency', exact: true }).selectOption('USD');
    assert.equal(await amount.inputValue(), '');
    assert.deepEqual(await group.getByRole('button').allTextContents(), ['$5', '$10', '$20', '$50']);
    await group.getByRole('button', { name: 'Set amount to USD 10', exact: true }).click();
    await amount.fill('12.50');
    const form = page.locator('form').filter({ has: amount });
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Review and confirm the dollar conversion before saving.', { exact: true }).waitFor();
    assert.equal(writes.length, before);
    await form.getByRole('checkbox', { name: /Record ₦19,375/ }).check();
    await fits();
    await page.screenshot({ path: path.join(out, `wealth-input-${width}.png`), fullPage: false });
    const save = form.getByRole('button', { name: 'Save', exact: true });
    await save.scrollIntoViewIfNeeded();
    assert.equal(await save.evaluate(button => {
      const r = button.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight
        && button.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
    }), true, 'The mobile navigation must not cover Save');
    await save.click();
    await amount.waitFor({ state: 'hidden' });
    const saved = writes.at(-1).body;
    assert.equal(saved.amount, '19375.00');
    assert.equal(saved.sourceMoney.currency, 'USD');
    assert.equal(saved.sourceMoney.amount, '12.50');
    assert.equal(saved.sourceMoney.rate, '1550');
    checks.push({ width, fourShortcutsOneRow: true, shortcutDoesNotSave: true, explicitDollarConfirmation: true, sourceAmountPreserved: true });
    console.log(`PASS ${width}px currency form, four shortcuts and explicit USD confirmation`);
  }
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(origin + '/settings');
  await page.getByRole('button', { name: 'Manage', exact: true }).first().click();
  const reminders = page.getByRole('dialog', { name: 'Reminders', exact: true });
  await reminders.waitFor();
  const channels = reminders.getByRole('combobox', { name: 'Reminder channel' });
  assert.equal(await channels.inputValue(), 'off');
  assert.equal(await channels.locator('option').count(), 4);
  await channels.selectOption('telegram');
  await reminders.getByRole('checkbox', { name: 'Quiet hours', exact: true }).check();
  await reminders.getByLabel('Quiet hours start').fill('22:00');
  await reminders.getByLabel('Quiet hours end').fill('07:00');
  await reminders.getByRole('button', { name: 'Save reminder settings' }).click();
  await reminders.getByText('Reminder settings saved', { exact: true }).waitFor();
  const prefs = writes.at(-1).body;
  assert.deepEqual(prefs.defaultReminderChannels, ['telegram']);
  assert.equal(prefs.notificationPolicy.enabled, true);
  assert.equal(prefs.dndEnabled, true);
  await fits();
  await page.screenshot({ path: path.join(out, 'quiet-reminders-390.png'), fullPage: false });
  console.log('PASS mobile reminder choices, saved quiet hours and default Off');
  checks.push({ quietReminderSettings: true });

  await page.goto(origin + '/');
  await page.getByText('Synthetic read-only demo', { exact: false }).first().waitFor();
  await page.locator('#arctic-dump-trigger').click();
  const composer = page.getByRole('dialog', { name: 'Dump it here.', exact: true });
  await composer.getByRole('textbox', { name: 'Dump it here.', exact: true }).fill('aid 1,600 for data and 900 for lunch.');
  const beforeDump = writes.length;
  await composer.getByRole('button', { name: 'Check my reading', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Check before saving', exact: true });
  await review.waitFor();
  assert.equal(await review.locator('.proto-dump-card').count(), 2);
  assert.equal(await review.getByText('Original: aid 1,600 for data', { exact: true }).isVisible(), true);
  assert.equal(await review.locator('p').filter({ hasText: /^Read "aid" as "paid"/ }).first().isVisible(), true);
  assert.deepEqual(await review.locator('input[id^="dump-amount-"]').evaluateAll(inputs => inputs.map(input => input.value)), ['1600', '900']);
  assert.deepEqual(writes.slice(beforeDump).map(item => item.path), ['/api/dumps']);
  await fits();
  await page.screenshot({ path: path.join(out, 'dump-reading-390.png'), fullPage: false });
  await review.getByRole('button', { name: 'Cancel dump and close' }).click();
  await review.waitFor({ state: 'hidden' });
  assert.equal(writes.at(-1).path, '/api/dumps/cancel');
  console.log('PASS exact typo example, both expense amounts, visible original/correction and cancel');
  checks.push({ originalTypoVisible: true, expenseAmounts: [1600, 900], noAutomaticFiling: true, cancelAcknowledged: true });
  assert.deepEqual(errors, [], 'Browser runtime errors');
  assert.deepEqual(outbound, [], 'External browser requests');
  fs.writeFileSync(path.join(out, 'ui-results.json'), JSON.stringify({ checks, browserErrors: errors, outbound, realWrites: false, limitations: 'Real rendered UI; writes intercepted as synthetic fixtures. SQL covered separately. No real push permission or delivery.' }, null, 2) + '\n');
} catch (error) {
  fs.writeFileSync(path.join(out, 'ui-failure.json'), JSON.stringify({ error: error.message, browserErrors: errors, text: await page.locator('body').innerText() }, null, 2));
  await page.screenshot({ path: path.join(out, 'ui-failure.png'), fullPage: false });
  throw error;
} finally { await context.close(); await browser.close(); }
