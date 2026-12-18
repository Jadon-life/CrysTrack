/** Both application builds must be running against the same guarded synthetic stack. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
import { localSql, readLocalKeys } from './local-supabase.mjs';

const origins = process.argv.slice(2).map(value => new URL(value));
assert.equal(origins.length, 2, 'Supply candidate and recovery loopback origins');
for (const origin of origins) {
  assert.equal(origin.protocol, 'http:');
  assert.equal(origin.hostname, '127.0.0.1');
  const health = await fetch(new URL('/api/health', origin));
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-crystrack-preview'), null);
}
assert.notEqual(origins[0].origin, origins[1].origin);
const keys = readLocalKeys();
const local = new URL(keys.NEXT_PUBLIC_SUPABASE_URL);
assert.equal(local.hostname, '127.0.0.1');
const client = createClient(local.origin, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
const email = `recovery-${randomUUID()}@example.invalid`, password = randomUUID() + 'aA1!';
const signup = await client.auth.signUp({ email, password });
assert.equal(signup.error, null);
const owner = signup.data.user.id;

const browser = await chromium.launch({ executablePath: process.env.CRYSTRACK_CHROMIUM_PATH });
const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Africa/Lagos', serviceWorkers: 'block' });
try {
  await context.route('**/*', route => [local.origin, ...origins.map(origin => origin.origin)].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  const pages = [];
  for (const origin of origins) {
    const page = await context.newPage();
    await page.goto(new URL('/auth', origin).href);
    // Loopback origins share cookies across ports. Both builds must accept the session.
    if (new URL(page.url()).pathname === '/auth') {
      await page.getByLabel('Email address', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    await page.waitForURL(origin.href);
    await page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
    pages.push(page);
  }
  const [candidate, recovery] = pages;
  const post = (page, route, data, method = 'POST') => page.request.fetch(new URL(route, page.url()).href, { method, data });
  const accept = async (response, status) => {
    assert.equal(response.status(), status, `${new URL(response.url()).pathname}: ${await response.text()}`);
    return response.json();
  };
  const createDebt = { requestId: randomUUID(), kind: 'liability', movement: 'existing',
    counterparty: 'Synthetic release rehearsal', amount: '23.45' };
  // Drop the response body after it commits, then retry against the pinned recovery build.
  const lostDebt = await post(candidate, '/api/wealth/debts', createDebt);
  assert.equal(lostDebt.status(), 201);
  await lostDebt.dispose();
  const debt = await accept(await post(recovery, '/api/wealth/debts', createDebt), 200);
  const repayment = { requestId: randomUUID(), debtId: debt.id, amount: '3.21' };
  const lostRepayment = await post(recovery, '/api/wealth/debts', repayment, 'PATCH');
  assert.equal(lostRepayment.status(), 200);
  await lostRepayment.dispose();
  await accept(await post(candidate, '/api/wealth/debts', repayment, 'PATCH'), 200);

  const capture = { idempotencyKey: randomUUID(), text: 'I paid NGN 12.34 for printing', source: 'manual_dump',
    capturedAt: '2026-01-10T23:30:00Z', timezone: 'Africa/Lagos' };
  const created = await accept(await post(recovery, '/api/dumps', capture), 201);
  const card = created.items.find(item => item.proposed_type === 'expense');
  assert.ok(card);
  const route = `/api/dumps/items/${card.id}/confirm`;
  const lostFiling = await post(candidate, route, { action: 'confirm', amount: 12.34 });
  if (lostFiling.status() !== 200) await accept(lostFiling, 200);
  await lostFiling.dispose();
  const filed = await accept(await post(recovery, route, { action: 'confirm', amount: 12.34 }), 200);
  assert.equal(filed.replayed, true);
  assert.equal((await accept(await post(candidate, '/api/dumps', capture), 200)).dump.id, created.dump.id);

  const legacyDump = randomUUID(), legacyItem = randomUUID(), requestId = randomUUID();
  localSql(`INSERT INTO public.dumps(id,user_id,raw_text,source,idempotency_key,captured_at,capture_timezone)
    VALUES ('${legacyDump}','${owner}','${capture.text}','manual_dump','${requestId}','${capture.capturedAt}','Africa/Lagos');
    INSERT INTO public.dump_items(id,dump_id,user_id,position,raw_segment,proposed_type,title,amount,confidence)
    VALUES ('${legacyItem}','${legacyDump}','${owner}',0,'${capture.text}','income','Legacy guess',999,0.9);`);
  const inbox = await accept(await candidate.request.get(new URL('/api/dumps', candidate.url()).href), 200);
  assert.equal(inbox.items.find(item => item.id === legacyItem)?.needsReclassification, true);
  const legacyReplay = await accept(await post(candidate, '/api/dumps', { ...capture, idempotencyKey: requestId }), 200);
  assert.equal(legacyReplay.dump.id, legacyDump);
  assert.equal(legacyReplay.items[0].needsReclassification, true);
  const recheck = await accept(await post(candidate, `/api/dumps/items/${legacyItem}/reclassify`, {}), 200);
  assert.equal(recheck.item.proposed_type, 'expense');
  assert.equal(recheck.item.status, 'needs_review');
  const legacyRoute = `/api/dumps/items/${legacyItem}/confirm`;
  await accept(await post(recovery, legacyRoute, { action: 'confirm', amount: 12.34 }), 409);
  await accept(await post(candidate, legacyRoute, { action: 'confirm', amount: 12.34, reviewVersion: recheck.item.legacy_review_version }), 200);

  assert.equal(localSql(`SELECT count(*),sum(amount) FROM public.money_entries WHERE user_id='${owner}'`), '3|27.89');
  assert.equal(localSql(`SELECT outstanding_amount FROM public.wealth_debts WHERE user_id='${owner}' AND id='${debt.id}'`), '20.24');
  assert.equal(localSql(`SELECT count(*) FROM public.money_entries WHERE user_id='${owner}' AND date='${capture.capturedAt}'`), '2');
  const exports = '/api/account/export';
  const wealthReview = { mode: 'review', categories: ['wealth'] };
  const oldExport = await accept(await post(recovery, exports, wealthReview), 200);
  assert.equal(oldExport.counts.money_entries.rows, 3);
  const newExport = await accept(await post(candidate, exports, {
    mode: 'download', categories: ['wealth', 'dump'], confirm: 'EXPORT_PRIVATE_INFORMATION',
  }), 200);
  assert.equal(newExport.manifest.owner, owner);
  assert.equal(newExport.data.dump_legacy_reviews[0].title, 'Legacy guess');
  assert.equal(newExport.data.money_entries.length, 3);
  assert.equal(newExport.data.wealth_commitment_receipts.length, 2);
  const directWrite = await client.from('money_entries').insert({
    id: randomUUID(), user_id: owner, type: 'saving', flow_kind: 'saving', amount: 1, date: capture.capturedAt,
  });
  assert.equal(directWrite.error?.code, '42501');
  console.log('PASS: signed-in candidate → recovery → candidate; exact totals, replay-safe debt/repayment/Dump, legacy review and revoked direct writes');
} finally {
  await browser.close();
}
