/** Signed-in synthetic regression against a guarded normal build and local Supabase. */
import assert from 'node:assert/strict';
import { waitForBrowserCondition } from './wait-for-browser-condition.mjs';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
import { localSql, readLocalKeys } from './local-supabase.mjs';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3013');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
const health = await fetch(new URL('/api/health', origin));
assert.equal(health.status, 200);
assert.equal(health.headers.get('x-crystrack-preview'), null);
assert.equal((await health.json()).checks.supabaseAuth.ok, true);

const local = readLocalKeys();
const supabaseOrigin = new URL(local.NEXT_PUBLIC_SUPABASE_URL).origin;
const executablePath = process.env.CRYSTRACK_CHROMIUM_PATH;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const ownContext = async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Africa/Lagos' });
  await context.route('**/*', route => [origin.origin, supabaseOrigin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const email = `arctic-${randomUUID()}@example.invalid`;
  const password = randomUUID() + 'aA1!';
  const client = createClient(local.NEXT_PUBLIC_SUPABASE_URL, local.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const signup = await client.auth.signUp({ email, password });
  assert.equal(signup.error, null);
  assert.ok(signup.data.user && signup.data.session);
  // Confirm the app itself can start a session and set authenticated browser cookies.
  const page = await context.newPage();
  await page.goto(new URL('/auth', origin).href);
  await page.getByLabel('Email address', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(origin.href);
  await page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
  return { page, client, owner: signup.data.user.id, email, password };
};
const json = async (response, status = 200) => {
  assert.equal(response.status(), status, new URL(response.url()).pathname);
  return response.json();
};
const get = (account, route) => account.page.request.get(new URL(route, origin).href).then(response => json(response));
const post = (account, route, data, status = 200) =>
  account.page.request.post(new URL(route, origin).href, { data }).then(response => json(response, status));
const dump = (account, text) => post(account, '/api/dumps', { text, idempotencyKey: randomUUID() }, 201);
const file = (account, id, data, status) => post(account, `/api/dumps/items/${id}/confirm`, data, status);
const empty = async (account) => {
  assert.deepEqual((await get(account, '/api/courses')).timetable, []);
  assert.deepEqual(await get(account, '/api/tasks'), []);
  assert.deepEqual(await get(account, '/api/assignments'), []);
  assert.deepEqual(await get(account, '/api/goals'), []);
  assert.equal((await get(account, '/api/wealth')).reporting.ledgerCount, 0);
  assert.deepEqual((await get(account, '/api/dumps')).watchlist, []);
};

try {
  const a = await ownContext();
  const b = await ownContext();
  await empty(a);
  await empty(b);

  // Exercise the actual browser command and review dialog first.
  await a.page.getByRole('textbox', { name: 'Dump it here.', exact: true }).fill('I collected 3k from Dara');
  const created = a.page.waitForResponse(response => new URL(response.url()).pathname === '/api/dumps' && response.request().method() === 'POST');
  await a.page.getByRole('button', { name: 'Check my reading', exact: true }).click();
  const review = await json(await created, 201);
  const item = review.items[0];
  assert.ok(item.extracted.question);
  assert.equal(Number(item.amount), 3000);
  assert.equal(item.extracted.counterparty, 'Dara');
  assert.equal(Object.hasOwn(item.extracted, 'shadow'), false);
  const dialog = a.page.getByRole('dialog', { name: 'Check before saving' });
  await dialog.waitFor();
  const wealth = await get(a, '/api/wealth');
  assert.equal(wealth.reporting.ledgerCount, 0);
  assert.deepEqual(wealth.debts, []);
  assert.ok((await file(a, item.id, { action: 'confirm' }, 400)).error);
  const filed = await file(a, item.id, { action: 'confirm', correctedType: 'debt', debtKind: 'liability', debtMovement: 'existing' });
  assert.match(filed.learned, /Learned/i);
  const debt = (await get(a, '/api/wealth')).debts;
  assert.equal(debt.length, 1);
  assert.equal(debt[0].kind, 'liability');
  assert.equal(debt[0].original_amount, '3000.00');

  const nextText = 'I collected 4k from Kemi';
  const learned = (await dump(a, nextText)).items[0];
  assert.equal(learned.proposed_type, 'debt');
  assert.equal(Number(learned.amount), 4000);
  assert.equal(learned.extracted.counterparty, 'Kemi');
  assert.ok(!learned.extracted.question);
  const outsider = (await dump(b, nextText)).items[0];
  assert.ok(outsider.extracted.question);
  await file(a, learned.id, { action: 'dismiss' });
  assert.equal((await get(a, '/api/wealth')).debts.length, 1);

  const cases = await dump(a, 'borrowed transport money, 4 hundred. read vectors for 4h tonight. PHY 101 test next week. saved 5k today');
  assert.equal(cases.items.length, 4);
  const borrowed = cases.items.find(row => row.proposed_type === 'debt');
  const reading = cases.items.find(row => row.proposed_type === 'task');
  const assignment = cases.items.find(row => row.proposed_type === 'assignment');
  const saving = cases.items.find(row => Number(row.amount) === 5000);
  assert.equal(Number(borrowed.amount), 400);
  assert.equal(reading.extracted.durationHours, 4);
  assert.equal(reading.amount, null);
  assert.equal(assignment.date_certainty, 'tentative');
  assert.ok(assignment.event_date);
  assert.notEqual(saving.proposed_type, 'expense');
  const tentative = await file(a, assignment.id, { action: 'confirm' });
  assert.equal(tentative.item.created_record_type, 'dump_item_watchlist');
  assert.equal((await get(a, '/api/assignments')).some(row => row.id === assignment.id), false);
  assert.equal((await get(a, '/api/calendar/feed')).tentative.some(row => row.id === assignment.id), false);
  const undated = (await dump(a, 'MTH 102 quiz, date not announced')).items[0];
  assert.equal(undated.proposed_type, 'assignment');
  assert.equal(undated.event_date, null);
  await file(a, undated.id, { action: 'confirm' });
  const watchlist = (await get(a, '/api/dumps')).watchlist;
  assert.equal(watchlist.length, 2);
  assert.equal(watchlist.find(row => row.id === undated.id).event_date, null);
  await a.page.goto(new URL('/assignments', origin).href);
  await a.page.getByRole('button', { name: /^Watchlist\s*2$/ }).click();
  const row = a.page.getByRole('listitem').filter({ has: a.page.getByRole('heading', { name: undated.title, exact: true }) });
  await row.getByRole('button', { name: /^Set a firm date/ }).click();
  await row.getByLabel('Firm date').fill('2090-01-15');
  await row.getByRole('button', { name: 'Save date', exact: true }).click();
  await a.page.getByText('Firm date added to your calendar.', { exact: true }).waitFor();
  const stored = (await get(a, '/api/assignments')).find(assignment => assignment.id === undated.id);
  assert.equal(stored.deadline.slice(0, 10), '2090-01-15');
  const remaining = (await get(a, '/api/dumps')).watchlist;
  assert.deepEqual(remaining.map(row => row.id), [assignment.id]);
  assert.equal((await file(a, undated.id, { action: 'confirm', eventDate: '2090-01-15', dateCertainty: 'confirmed' })).replayed, true);

  await a.page.goto(origin.href);
  await a.page.reload();
  await a.page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
  assert.equal((await get(a, '/api/wealth')).debts.length, 1);
  await empty(b);
  const scores = await a.client.from('dump_shadow_scores').select('id');
  assert.equal(scores.error, null);
  assert.ok(scores.data.length > 0);
  assert.deepEqual((await b.client.from('dump_shadow_scores').select('id').eq('user_id', a.owner)).data, []);
  console.log('PASS: authenticated Arctic review, ambiguity, owner-only learning, dismissal, language, Watchlist, shadow scoring, reload and fresh-account isolation.');

  const captured = await a.page.request.post(new URL('/api/dumps', origin).href, { data: {
    text: 'Submit CSC 312 lab report tomorrow', timezone: 'Africa/Lagos',
    capturedAt: '2026-11-12T22:30:00.000Z', idempotencyKey: randomUUID(),
  } });
  assert.equal(captured.status(), 201);
  assert.equal((await captured.json()).items[0].event_date, '2026-11-13');

  await a.page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await a.page.reload();
  await a.page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
  await waitForBrowserCondition(a.page, async () => Boolean(await caches.match('/')), 'Signed-in Today was never cached');
  await a.page.context().setOffline(true);
  await a.page.reload();
  await a.page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
  assert.equal(await a.page.evaluate(() => fetch('/api/dumps').then(() => false, () => true)), true);
  await a.page.context().setOffline(false);
  console.log('PASS: the authenticated Today shell reloads during disconnection, and Dump relative dates use the captured Lagos day.');

  const { day } = await get(a, '/api/daily-records/context');
  const course = randomUUID(), timetable = randomUUID();
  const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
  localSql(`INSERT INTO public.courses(id,user_id,code,title)
    VALUES ('${course}','${a.owner}','DEMO-A','Synthetic offline testing');
    INSERT INTO public.timetable_entries(id,user_id,course_id,weekday,start_time)
    VALUES ('${timetable}','${a.owner}','${course}',${weekday},'12:00');`);
  await a.page.reload();
  await a.page.getByRole('button', { name: /^DEMO-A,/ }).click();
  const mark = a.page.getByRole('button', { name: 'Mark attended', exact: true });
  await mark.and(a.page.locator(':enabled')).waitFor();
  await a.page.context().setOffline(true);
  await mark.click();
  await a.page.getByRole('status').filter({ hasText: 'Waiting to sync' }).waitFor();
  await a.page.context().setOffline(false);
  await waitForBrowserCondition(a.page, async ({ day, timetable }) => {
    const response = await fetch('/api/attendance?day=' + day);
    if (!response.ok) return false;
    return (await response.json()).records.some(row => row.timetable_id === timetable && row.attended);
  }, 'Attendance never reached the owner’s account', { day, timetable });
  assert.deepEqual((await get(b, '/api/attendance?day=' + day)).records, []);
  await a.page.goto(new URL('/history', origin).href);
  await a.page.getByRole('button', { name: 'Study', exact: true }).click();
  await a.page.getByText('Attended DEMO-A', { exact: true }).waitFor();
  console.log('PASS: an offline class mark is queued, then reaches Supabase and History on reconnect, with no disclosure to a second account.');

  const financeIntent = { amount: '1.001', flowKind: 'expense', requestId: randomUUID(), date: '2026-11-12T22:30:00.000Z' };
  const boundRequests = [
    ['/api/finance/entries', { ...financeIntent, amount: '1.01' }],
    ['/api/dumps', { text: 'Synthetic offline item', idempotencyKey: randomUUID() }],
    ['/api/attendance', { day, timetableId: timetable, attended: false, revision: 1, requestId: randomUUID() }],
    [`/api/tasks/${randomUUID()}/occurrences/${day}/toggle`, { desiredStatus: 'completed', expectedRevision: 1, requestId: randomUUID() }],
  ];
  for (const [route, data] of boundRequests) {
    const response = await b.page.request.post(new URL(route, origin).href, {
      data, headers: { 'X-CrysTrack-Offline-Owner': a.owner },
    });
    await json(response, 403);
  }
  // Restore a synthetic rejection into the genuine IndexedDB store and
  // complete the recovery through the signed-in UI and real finance RPC.
  await a.page.evaluate(async ({ owner, body }) => {
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('crystrack-offline-first-v1', 2);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('outbox', 'readwrite');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.objectStore('outbox').put({ id: crypto.randomUUID(), owner, kind: 'finance-entry', method: 'POST',
          url: '/api/finance/entries', body, coalesceKey: null, createdAt: Date.now(), attempts: 1,
          attempted: true, nextAttemptAt: 0, failure: 'rejected' });
      };
    });
    dispatchEvent(new Event('crystrack-outbox-changed'));
  }, { owner: a.owner, body: financeIntent });
  const reviewButton = a.page.getByRole('button', { name: /1 unsynced change needs review/ });
  const recovery = a.page.getByRole('dialog', { name: 'Review offline captures' });
  await reviewButton.focus();
  await reviewButton.press('Enter');
  await recovery.waitFor();
  assert.equal(await recovery.evaluate(dialog => dialog.contains(document.activeElement)), true);
  await a.page.keyboard.press('Escape');
  await recovery.waitFor({ state: 'hidden' });
  assert.equal(await reviewButton.evaluate(button => button === document.activeElement), true);
  await reviewButton.press('Enter');
  await recovery.getByRole('textbox', { name: 'Amount (NGN)' }).fill('1.01');
  const retry = a.page.waitForResponse(response => new URL(response.url()).pathname === '/api/finance/entries' && response.request().method() === 'POST');
  await recovery.getByRole('button', { name: 'Retry', exact: true }).click();
  assert.equal((await retry).status(), 201);
  // Read the committed record through the owner's Supabase session. Response
  // bodies for intercepted fetches are not reliably retained by Chromium.
  const { data: recovered, error: recoveryError } = await a.client.from('money_entries')
    .select('id,date,amount').eq('id', financeIntent.requestId).single();
  assert.equal(recoveryError, null);
  assert.equal(recovered.id, financeIntent.requestId);
  assert.equal(Date.parse(recovered.date), Date.parse(financeIntent.date));
  assert.equal(Number(recovered.amount), 1.01);
  assert.deepEqual((await b.client.from('money_entries').select('id').eq('id', recovered.id)).data, []);
  console.log('PASS: four offline API writers reject a mismatched session, and keyboard recovery opens, closes and corrects a rejected finance capture.');

  const expectedRequest = { requestId: randomUUID(), direction: 'expense', title: 'Synthetic forecast',
    amountMin: '0.50', amountMax: '1.00', frequency: 'one_off' };
  const estimate = await post(a, '/api/wealth/expected', expectedRequest, 201);
  assert.equal((await post(a, '/api/wealth/expected', expectedRequest)).id, estimate.id);
  const actual = { requestId: randomUUID(), flowId: estimate.id, action: 'confirm', actualAmount: '1.05' };
  await json(await a.page.request.patch(new URL('/api/wealth/expected', origin).href, { data: actual }));
  await json(await a.page.request.patch(new URL('/api/wealth/expected', origin).href, { data: actual }));
  await json(await b.page.request.patch(new URL('/api/wealth/expected', origin).href, { data: actual }), 404);
  const expectedLedger = await a.client.from('money_entries').select('amount').eq('expected_flow_id', estimate.id);
  assert.equal(expectedLedger.error, null);
  assert.deepEqual(expectedLedger.data.map(row => Number(row.amount)), [1.05]);
  const [savingPlan] = (await dump(a, 'Save 5k for rent')).items;
  assert.equal(savingPlan.proposed_type, 'goal');
  assert.notEqual(savingPlan.extracted.category, 'savings');
  assert.equal((await file(a, savingPlan.id, { action: 'confirm' })).item.created_record_type, 'goal');
  assert.deepEqual((await a.client.from('money_entries').select('id').eq('id', savingPlan.id)).data, []);

  // Seed a rejected capture, enroll protection through Settings, then
  // switch accounts in the same Chromium profile and recover as its owner.
  const protectedIntent = { ...financeIntent, requestId: randomUUID() };
  await a.page.evaluate(async ({ owner, body }) => {
    const database = await new Promise((resolve, reject) => {
      const open = indexedDB.open('crystrack-offline-first-v1', 2);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = database.transaction('outbox', 'readwrite');
        tx.oncomplete = resolve;
        tx.onerror = reject;
        tx.objectStore('outbox').put({ id: crypto.randomUUID(), owner, kind: 'finance-entry', method: 'POST',
          url: '/api/finance/entries', body, coalesceKey: null, createdAt: Date.now(), attempts: 1,
          attempted: true, nextAttemptAt: 0, failure: 'rejected' });
      });
    } finally { database.close(); }
  }, { owner: a.owner, body: protectedIntent });
  const settingsPrivacy = async () => {
    await a.page.goto(new URL('/settings', origin).href);
    await a.page.getByRole('button', { name: 'Privacy & Data', exact: true }).click();
  };
  const switchTo = async account => {
    await a.page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await a.page.waitForURL('**/auth');
    await a.page.getByLabel('Email address', { exact: true }).fill(account.email);
    await a.page.getByLabel('Password', { exact: true }).fill(account.password);
    await a.page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await a.page.waitForURL(origin.href);
    await a.page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
  };
  await settingsPrivacy();
  const passphrase = 'synthetic browser passphrase';
  await a.page.getByLabel('Offline device passphrase').fill(passphrase);
  await a.page.getByRole('button', { name: 'Encrypt device copy' }).click();
  await a.page.getByRole('button', { name: 'Lock device copy' }).waitFor();
  await a.page.getByRole('button', { name: 'Close settings' }).click();
  await switchTo(b);
  assert.equal(await a.page.getByRole('link', { name: 'Unlock offline changes in Settings' }).count(), 0);
  await a.page.goto(new URL('/settings', origin).href);
  await switchTo(a);
  await a.page.getByRole('link', { name: 'Unlock offline changes in Settings' }).waitFor();
  await settingsPrivacy();
  await a.page.getByLabel('Offline device passphrase').fill(passphrase);
  await a.page.getByRole('button', { name: 'Unlock device copy' }).click();
  await a.page.getByRole('button', { name: 'Lock device copy' }).waitFor();
  await a.page.getByRole('button', { name: 'Close settings' }).click();
  await a.page.getByRole('button', { name: /1 unsynced change needs review/ }).click();
  await recovery.getByRole('textbox', { name: 'Amount (NGN)' }).fill('1.02');
  const resumed = a.page.waitForResponse(response => new URL(response.url()).pathname === '/api/finance/entries' && response.request().method() === 'POST');
  await recovery.getByRole('button', { name: 'Retry', exact: true }).click();
  assert.equal((await resumed).status(), 201);
  assert.equal(Number((await a.client.from('money_entries').select('amount').eq('id', protectedIntent.requestId).single()).data.amount), 1.02);
  console.log('PASS: forecast APIs use stable receipts and enrolled captures survive real logout and account switching before owner-only recovery.');
} finally {
  await browser.close();
}
