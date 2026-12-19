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
  await accept(await post(recovery, '/api/wealth/debts', { ...createDebt, amount: '23.46' }), 409);
  await accept(await post(candidate, '/api/wealth/debts', { ...repayment, amount: '3.22' }, 'PATCH'), 409);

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

  function seedLegacy(text) {
    const dump = randomUUID(), item = randomUUID(), requestId = randomUUID();
    localSql(`INSERT INTO public.dumps(id,user_id,raw_text,source,idempotency_key,captured_at,capture_timezone)
      VALUES ('${dump}','${owner}','${text}','manual_dump','${requestId}','${capture.capturedAt}','Africa/Lagos');
      INSERT INTO public.dump_items(id,dump_id,user_id,position,raw_segment,proposed_type,title,amount,confidence)
      VALUES ('${item}','${dump}','${owner}',0,'${text}','income','Legacy guess',999,0.9);`);
    return { dump, item, requestId };
  }
  const { dump: legacyDump, item: legacyItem, requestId } = seedLegacy(capture.text);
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

  const other = createClient(local.origin, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const foreign = await other.auth.signUp({ email: `recovery-other-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!' });
  assert.equal(foreign.error, null);
  const foreignDebt = await other.from('wealth_debts').select('id').eq('id', debt.id);
  assert.equal(foreignDebt.error, null);
  assert.deepEqual(foreignDebt.data, []);
  const foreignFiling = await other.rpc('dump_item_file', { p_id: legacyItem,
    p_input: { action: 'confirm', reviewVersion: recheck.item.legacy_review_version } });
  assert.equal(foreignFiling.error?.code, 'PT404');
  const foreignExport = await other.rpc('account_export_snapshot_v2', { p_categories: ['wealth', 'dump'] });
  assert.equal(foreignExport.error, null);
  assert.equal(foreignExport.data.owner, foreign.data.user.id);
  assert.ok(Object.values(foreignExport.data.data).every(rows => rows.length === 0));

  const assignment = seedLegacy('MTH 102 quiz next week');
  const assignmentReview = await accept(await post(candidate, `/api/dumps/items/${assignment.item}/reclassify`, {}), 200);
  assert.equal(assignmentReview.item.proposed_type, 'assignment');
  const assignmentRoute = `/api/dumps/items/${assignment.item}/confirm`;
  const awaitingDate = await accept(await post(candidate, assignmentRoute, {
    action: 'confirm', reviewVersion: assignmentReview.item.legacy_review_version,
  }), 200);
  assert.equal(awaitingDate.item.created_record_type, 'dump_item_watchlist');
  await candidate.goto(new URL('/assignments?view=watchlist', origins[0]).href);
  await candidate.getByRole('button', { name: `Set a firm date for ${assignmentReview.item.title}`, exact: true }).click();
  await candidate.getByLabel('Firm date', { exact: true }).fill('2027-01-21');
  const promoted = candidate.waitForResponse(response => new URL(response.url()).pathname === assignmentRoute
    && response.request().method() === 'POST');
  await candidate.getByRole('button', { name: 'Save date', exact: true }).click();
  const promotion = await accept(await promoted, 200);
  assert.equal(promotion.item.created_record_type, 'assignment');
  assert.equal(localSql(`SELECT count(*) FROM public.assignments WHERE id='${assignment.item}' AND user_id='${owner}'`), '1');
  console.log('PASS: signed-in candidate → recovery → candidate; exact totals, replay-safe debt/repayment/Dump, legacy Watchlist promotion, owner isolation, cross-version export and revoked direct savings writes');
} finally {
  await browser.close();
}
