import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { assertTarget, localSql, readLocalKeys, ROOT } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
const admin = createClient(keys.NEXT_PUBLIC_SUPABASE_URL, keys.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const origin = 'http://127.0.0.1:3000';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForApp(server, timeoutMs = 60000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (server.exitCode !== null) throw new Error('Local Next server exited before becoming ready');
    try {
      const response = await fetch(origin + '/auth');
      if (response.ok) return;
    } catch { /* Wait for the loopback server. */ }
    await delay(250);
  }
  throw new Error('Local Next server did not become ready');
}

function applyLocalMigration(path) {
  assertTarget();
  const sql = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  localSql('SET search_path=public,extensions;\n' + sql);
}

test('signed-in browser confirms a timed Dump task through the real API and PostgreSQL 17', { timeout: 120000 }, async () => {
  assertTarget();

  // The preceding owner-lock rehearsal installs this historical Wealth fixture
  // in the disposable local database. Never point this test at a hosted URL.
  const wealthReady = localSql(
    "SELECT (to_regprocedure('public.wealth_guard()') IS NOT NULL AND " +
    "EXISTS(SELECT FROM pg_trigger WHERE tgname='wealth_ledger_guard' " +
    "AND tgrelid='public.money_entries'::regclass AND NOT tgisinternal))"
  );
  assert.equal(wealthReady, 't', 'Run the isolated Wealth fixture before the signed-in Dump test');

  if (localSql("SELECT to_regprocedure('public.dump_item_file(uuid,jsonb)') IS NOT NULL") !== 't') {
    applyLocalMigration('../src/db/migrations/0045_dump_transactional_filing.sql');
  }
  const clockColumns = Number(localSql(
    "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' " +
    "AND table_name='recurring_tasks' AND column_name IN ('task_at','task_timezone')"
  ));
  if (clockColumns === 0) applyLocalMigration('../src/db/migrations/0049_dump_clocks.sql');
  assert.equal(Number(localSql(
    "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' " +
    "AND table_name='recurring_tasks' AND column_name IN ('task_at','task_timezone')"
  )), 2, 'The local test database must have both timed-task columns');

  const email = 'dump-clock-' + randomUUID() + '@example.invalid';
  const password = 'CrysTrack-' + randomUUID() + '!Aa9';
  let userId = null;
  let server = null;
  let browser = null;

  try {
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    userId = created.data.user.id;

    localSql(
      "INSERT INTO public.profiles(user_id,timezone,scheduling_timezone) VALUES('" + userId +
      "','Africa/Lagos','Africa/Lagos') ON CONFLICT (user_id) DO UPDATE SET " +
      "timezone=excluded.timezone,scheduling_timezone=excluded.scheduling_timezone"
    );

    // Start the app through the guarded local-only launcher. It replaces any
    // inherited hosted Supabase values with the verified loopback credentials.
    server = spawn(process.execPath, ['scripts/local-supabase.mjs', 'dev'], {
      cwd: ROOT, env: process.env, stdio: 'ignore',
    });
    await waitForApp(server);

    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CRYSTRACK_CHROMIUM_PATH || undefined,
      args: ['--no-sandbox'],
    });
    const page = await browser.newPage();
    await page.goto(origin + '/auth', { waitUntil: 'domcontentloaded' });
    await page.locator('#crys-auth-email').fill(email);
    await page.locator('#crys-auth-password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/', { timeout: 25000 });
    await page.locator('#dump-box-input').waitFor({ state: 'visible' });

    // Use the signed-in browser session to create the Dump through the real
    // API, with a deterministic capture anchor for the relative Sunday date.
    const dumpResult = await page.evaluate(async (payload) => {
      const response = await fetch('/api/dumps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, {
      text: 'I must finish writing by Sunday 11pm',
      capturedAt: '2026-12-21T12:00:00Z',
      timezone: 'Africa/Lagos',
    });
    assert.equal(dumpResult.status, 201, JSON.stringify(dumpResult.body));
    const dumpBody = dumpResult.body;

    // Reload through the application so its normal pending-review loader
    // reconstructs the card from the database before the user confirms it.
    await page.reload({ waitUntil: 'domcontentloaded' });
    const pendingReview = page.getByRole('button', { name: /1 sorted item waiting/ });
    await pendingReview.waitFor({ state: 'visible' });
    await pendingReview.click();
    assert.equal(dumpBody.items.length, 1);
    const item = dumpBody.items[0];
    assert.equal(item.proposed_type, 'task');
    assert.equal(item.title, 'Finish Writing');
    assert.equal(item.event_date, '2026-12-27');
    assert.equal(item.extracted.dateRole, 'deadline');
    assert.equal(item.extracted.semantic.temporal.clockTime, '23:00');
    assert.equal(item.extracted.semantic.timezone, 'Africa/Lagos');

    const card = page.locator('li.proto-dump-card').first();
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.locator('input[id^="dump-title-"]').inputValue(), 'Finish Writing');
    assert.equal(await card.locator('input[type="date"]').inputValue(), '2026-12-27');
    assert.equal(await card.locator('select[aria-label^="Date meaning"]').inputValue(), 'deadline');
    assert.match(await card.innerText(), /23:00 Africa\/Lagos/);

    const confirmResponsePromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/dumps/items/' + item.id + '/confirm' &&
      response.request().method() === 'POST'
    );
    await card.getByRole('button', { name: 'Confirm Finish Writing' }).click();
    const confirmResponse = await confirmResponsePromise;
    assert.equal(confirmResponse.status(), 200, await confirmResponse.text());
    const confirmation = await confirmResponse.json();
    assert.equal(confirmation.item.status, 'confirmed');

    await page.goto(origin + '/tasks', { waitUntil: 'domcontentloaded' });
    await page.getByText('Finish Writing', { exact: true }).first().waitFor({ state: 'visible' });
    const taskResponse = await page.evaluate(async () => {
      const response = await fetch('/api/tasks');
      return { status: response.status, body: await response.json() };
    });
    assert.equal(taskResponse.status, 200);
    const task = taskResponse.body.find((row) => row.id === item.id);
    assert.ok(task, 'Confirmed Dump task must be returned by the signed-in Tasks API');
    assert.equal(task.task_date, '2026-12-27');
    assert.equal(task.task_date_role, 'deadline');
    assert.equal(task.task_timezone, 'Africa/Lagos');
    assert.equal(task.preferred_time, null);
    assert.equal(new Date(task.task_at).toISOString(), '2026-12-27T22:00:00.000Z');
    assert.match(task.due_label, /23:00 Africa\/Lagos/);
    await page.getByText(/23:00 Africa\/Lagos/).first().waitFor({ state: 'visible' });

    const persisted = JSON.parse(localSql(
      "SELECT json_build_object(" +
      "'task_date',task_date::text,'date_role',task_date_role,'timezone',task_timezone," +
      "'utc_time',to_char(task_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')," +
      "'preferred_time',preferred_time)::text FROM public.recurring_tasks " +
      "WHERE id='" + item.id + "' AND user_id='" + userId + "'"
    ));
    assert.deepEqual(persisted, {
      task_date: '2026-12-27',
      date_role: 'deadline',
      timezone: 'Africa/Lagos',
      utc_time: '2026-12-27 22:00:00',
      preferred_time: null,
    });
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => server.once('exit', resolve)),
        delay(5000),
      ]);
      if (server.exitCode === null) server.kill('SIGKILL');
    }
    if (userId) {
      // This is a disposable local-only test identity. Remove it through the
      // isolated PostgreSQL fixture so Auth admin cleanup hooks cannot mask
      // a successful browser-to-database assertion.
      localSql("DELETE FROM auth.users WHERE id='" + userId + "'");
      assert.equal(localSql("SELECT EXISTS(SELECT FROM auth.users WHERE id='" + userId + "')"), 'f');
    }
  }
});
