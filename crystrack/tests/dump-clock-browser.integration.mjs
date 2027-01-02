import { verifyRecovery, verifyMoneyAndControls, verifyQuotes } from './reliability-recovery.mjs';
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

// Start with committed 0050 rows. Check transactional rollback of the DDL
// and compare the original rows again after the actual upgrade.
function rehearseUpgrade() {
  assertTarget();
  const owner=randomUUID(), target=randomUUID(), request=randomUUID();
  const session=`SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claims='{"sub":"${owner}","role":"authenticated"}';`;
  const args=`'${target}',800.25,'${request}'`;
  localSql(`BEGIN;
    INSERT INTO auth.users(id,email) VALUES ('${owner}','${owner}@example.invalid');
    ${session}
    INSERT INTO finance_targets(id,user_id,title,target_amount,current_amount)
      VALUES ('${target}',auth.uid(),'Pre-upgrade savings',5000,0);
    INSERT INTO money_entries(user_id,flow_kind,type,amount,date)
      VALUES(auth.uid(),'saving','saving',1000.25,now());
    SELECT allocate_general_savings(${args});
    COMMIT;`);
  const snapshot=()=>JSON.parse(localSql(`BEGIN; ${session}
    SELECT jsonb_build_array(
      (SELECT count(*) FROM money_entries WHERE user_id=auth.uid()),
      (SELECT sum(amount) FROM money_entries WHERE user_id=auth.uid()),
      (SELECT current_amount FROM finance_targets WHERE id='${target}'),
      (SELECT target_amount FROM finance_targets WHERE id='${target}'),
      (SELECT id FROM money_entries WHERE user_id=auth.uid()),
      (SELECT created_at FROM money_entries WHERE user_id=auth.uid()));
    COMMIT;`));
  const before=snapshot();
  assert.deepEqual(before.slice(0,4),[1,1000.25,800.25,5000]);
  const sql=['0051_active_savings_integrity','0052_commitment_retries'].map(name=>{
    const text=fs.readFileSync(new URL('../src/db/migrations/'+name+'.sql',import.meta.url),'utf8');
    assert.match(text,/^BEGIN;[\s\S]*COMMIT;\s*$/);
    return text.replace(/^BEGIN;/,'').replace(/COMMIT;\s*$/,'');
  });
  localSql('BEGIN; SET LOCAL search_path=public,extensions;\n'+sql.join('\n')+'\nROLLBACK;');
  assert.equal(localSql("SELECT to_regclass('public.wealth_commitment_receipts') IS NULL AND to_regclass('crystrack_overview.active_entries') IS NULL"),'t');
  assert.deepEqual(snapshot(),before);
  return ()=>{
    assert.deepEqual(snapshot(),before);
    for (const rpc of [`allocate_general_savings(${args})`,`submit_savings_allocation(${args},NULL)`]) {
      assert.equal(localSql(`BEGIN; ${session} SELECT ${rpc}->>'replayed'; COMMIT;`),'true');
    }
    assert.deepEqual(snapshot(),before);
    // An older client still uses the original allocation signature.
    localSql(`BEGIN; ${session} SELECT allocate_general_savings('${target}',200,gen_random_uuid()); COMMIT;`);
    assert.deepEqual(snapshot().slice(0,4),[1,1000.25,1000.25,5000]);
    console.log('PASS pre-upgrade money and goal, DDL rollback, old/new replay, legacy write');
  };
}

test('signed-in browser verifies timed Dump filing and single-count savings and account journeys through local Supabase', { timeout: 480000 }, async () => {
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

  if (localSql("SELECT to_regclass('public.savings_goal_allocation_requests') IS NOT NULL") !== 't') {
    applyLocalMigration('../src/db/migrations/0050_general_savings_allocation.sql');
  }
  assert.equal(localSql("SELECT to_regprocedure('public.allocate_general_savings(uuid,numeric,uuid)') IS NOT NULL"), 't');

  let checkUpgrade;
  if (localSql("SELECT to_regclass('crystrack_overview.active_entries') IS NULL") === 't') {
    checkUpgrade = rehearseUpgrade();
    applyLocalMigration('../src/db/migrations/0051_active_savings_integrity.sql');
  }
  if (localSql("SELECT to_regclass('public.wealth_commitment_receipts') IS NULL") === 't') {
    applyLocalMigration('../src/db/migrations/0052_commitment_retries.sql');
  }
  // The serial suites rehearse legacy consent. This separate product
  // stack must expose the current policy before testing the web client.
  if (localSql("SELECT position('2026-11-12-free-no-training-v2' in pg_get_functiondef('public.ai_privacy_state()'::regprocedure))>0") !== 't') {
    applyLocalMigration('../src/db/migrations/0025_free_ai_no_training_consent.sql');
  }
  applyLocalMigration('./wealth-integrity.sql');

  if (localSql("SELECT to_regprocedure('public.owner_capture_key()') IS NULL") === 't') {
    applyLocalMigration('../src/db/migrations/0053_offline_keys.sql');
  }
  if (localSql("SELECT to_regprocedure('public.submit_savings_allocation(uuid,numeric,uuid,jsonb)') IS NULL") === 't') {
    applyLocalMigration('../src/db/migrations/0054_allocation_receipts.sql');
  }
  if (localSql("SELECT to_regprocedure('public.reopen_assignment(uuid,integer)') IS NULL") === 't') {
    applyLocalMigration('../src/db/migrations/0055_record_lifecycle.sql');
  }
  if (localSql("SELECT to_regprocedure('public.wealth_bill_submit(text,uuid,integer,uuid,text,jsonb,jsonb)') IS NULL") === 't') {
    applyLocalMigration('../src/db/migrations/0056_wealth_source_quotes.sql');
  }
  assert.equal(localSql(`SELECT bool_and(c.relrowsecurity AND
      NOT has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AND
      NOT has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
    FROM pg_class c WHERE c.oid IN ('crystrack_overview.capture_keys'::regclass,
      'crystrack_overview.allocation_receipts'::regclass, 'crystrack_budgets.requests'::regclass,
      'crystrack_bills.requests'::regclass)`),'t');
  assert.equal(localSql("SELECT has_function_privilege('anon','public.owner_capture_key()','EXECUTE')"),'f');
  checkUpgrade?.();
  const email = 'dump-clock-' + randomUUID() + '@example.invalid';
  const password = 'CrysTrack-' + randomUUID() + '!Aa9';
  let userId = null;
  let server = null;
  let browser = null;

  try {
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    userId = created.data.user.id;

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
    const page = await browser.newPage({timezoneId:'Africa/Lagos'});
    const unauthenticated = await page.request.get(origin+'/api/tasks',{maxRedirects:0});
    assert.ok([401,403,307].includes(unauthenticated.status()));
    const interactive = () => page.locator('#ct-intro').waitFor({state:'hidden'});
    const capture = async name => {
      await interactive();
      await page.evaluate(()=>document.fonts.ready);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      fs.mkdirSync(ROOT+'/.preview-test/qa',{recursive:true});
      await page.screenshot({path:ROOT+'/.preview-test/qa/'+name+'.png',animations:'disabled'});
    };
    await page.goto(origin + '/auth', { waitUntil: 'domcontentloaded' });
    await page.locator('#crys-auth-email').fill(email);
    await page.locator('#crys-auth-password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/', { timeout: 25000 });
    await page.locator('#dump-box-input').waitFor({ state: 'visible' });

    await page.locator('.day-context').getByText('0 open tasks',{exact:true}).waitFor();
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
    await card.locator('.dump-edit summary').click();
    assert.equal(await card.locator('input[id^="dump-title-"]').inputValue(), 'Finish Writing');
    assert.equal(await card.locator('.moment-trigger').innerText(), 'Sun, 27 Dec 2026');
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

    await page.reload();
    await page.getByText(/23:00 Africa\/Lagos/).first().waitFor();
    await capture('desktop-tasks');
    // This account has a long generated email prefix. The desktop greeting
    // must not spill outside its pill or squeeze the circular avatar.
    assert.equal(await page.locator('.arctic-profile').evaluate(profile=>{
      const box=profile.getBoundingClientRect();
      const label=profile.querySelector('.profile-text').getBoundingClientRect();
      const avatar=profile.querySelector('.arctic-avatar').getBoundingClientRect();
      return label.height>0 && label.top>=box.top && label.bottom<=box.bottom && avatar.width===avatar.height;
    }),true);
    await page.goto(origin+'/');
    await page.locator('.day-context').getByText('1 open task',{exact:true}).waitFor();

    // A savings contribution is recorded once in the ledger. The database
    // trigger is the sole owner of finance_targets.current_amount and the
    // finance activity event; the HTTP route must not repeat either write.
    const goal = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, { title: 'Synthetic single-count goal', targetAmount: 10000 });
    assert.equal(goal.status, 201, JSON.stringify(goal.body));
    assert.ok(goal.body.id);

    const contributionPayload = {
      flowKind: 'saving',
      amount: 500,
      targetId: goal.body.id,
      source: 'Synthetic goal contribution',
      category: 'Savings',
      date: '2026-12-27T08:00:00.000Z',
      requestId: randomUUID(),
    };
    const contribution = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, contributionPayload);
    assert.equal(contribution.status, 201, JSON.stringify(contribution.body));
    assert.equal(contribution.body.target_id, goal.body.id);
    assert.equal(Number(contribution.body.amount), 500);

    const savingsSnapshot = () => JSON.parse(localSql(
      "SELECT json_build_object(" +
      "'currentAmount',t.current_amount," +
      "'entryCount',(SELECT count(*)::int FROM public.money_entries m WHERE m.user_id=t.user_id AND m.target_id=t.id AND m.flow_kind='saving')," +
      "'entryTotal',(SELECT coalesce(sum(m.amount),0) FROM public.money_entries m WHERE m.user_id=t.user_id AND m.target_id=t.id AND m.flow_kind='saving')," +
      "'activityCount',(SELECT count(*)::int FROM public.activity_events a WHERE a.user_id=t.user_id AND a.entity_id='" + contribution.body.id + "' AND a.type='finance_entry')" +
      ")::text FROM public.finance_targets t WHERE t.id='" + goal.body.id + "' AND t.user_id='" + userId + "'"
    ));
    const expectedSavings = { currentAmount: 500, entryCount: 1, entryTotal: 500, activityCount: 1 };
    assert.deepEqual(savingsSnapshot(), expectedSavings,
      'A ₦500 contribution must create one ₦500 ledger entry and increase its goal by exactly ₦500');

    // Replaying the same receipt is a read of the original entry, not another
    // deposit or target adjustment.
    const replay = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, contributionPayload);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.id, contribution.body.id);
    assert.deepEqual(savingsSnapshot(), expectedSavings);

    // Keep the older compatibility endpoint safe as well: its insert trigger
    // owns the same target update, so the handler must not add a second one.
    const legacyGoal = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, { title: 'Synthetic legacy goal', targetAmount: 5000 });
    assert.equal(legacyGoal.status, 201, JSON.stringify(legacyGoal.body));
    const legacyContribution = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, {
      id: randomUUID(),
      type: 'saving',
      flow_kind: 'saving',
      amount: 250,
      date: '2026-12-27T08:30:00.000Z',
      source: 'Synthetic legacy contribution',
      category: 'Savings',
      target_id: legacyGoal.body.id,
    });
    assert.equal(legacyContribution.status, 200, JSON.stringify(legacyContribution.body));
    const legacySnapshot = JSON.parse(localSql(
      "SELECT json_build_object(" +
      "'currentAmount',t.current_amount," +
      "'entryCount',(SELECT count(*)::int FROM public.money_entries m WHERE m.user_id=t.user_id AND m.target_id=t.id AND m.flow_kind='saving')," +
      "'entryTotal',(SELECT coalesce(sum(m.amount),0) FROM public.money_entries m WHERE m.user_id=t.user_id AND m.target_id=t.id AND m.flow_kind='saving')" +
      ")::text FROM public.finance_targets t WHERE t.id='" + legacyGoal.body.id + "' AND t.user_id='" + userId + "'"
    ));
    assert.deepEqual(legacySnapshot, { currentAmount: 250, entryCount: 1, entryTotal: 250 });

    // Create genuinely unallocated savings. This remains one ordinary ledger
    // contribution; allocation below must never manufacture another deposit.
    const generalContribution = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, {
      flowKind: 'saving',
      amount: 2000,
      targetId: null,
      source: 'Synthetic general savings',
      category: 'Savings',
      date: '2026-12-27T09:00:00.000Z',
      requestId: randomUUID(),
    });
    assert.equal(generalContribution.status, 201, JSON.stringify(generalContribution.body));

    // Exercise the actual Wealth card and allocation dialog as a signed-in user.
    await page.goto(origin + '/finance', { waitUntil: 'domcontentloaded' });
    const generalSavingsButton = page.getByRole('button', { name: /General savings.*Allocate to a goal/ });
    await generalSavingsButton.waitFor({ state: 'visible' });
    await generalSavingsButton.click();
    const allocationDialog = page.getByRole('dialog');
    await allocationDialog.getByText('Allocate existing savings').waitFor({ state: 'visible' });
    await allocationDialog.getByLabel('Savings goal').selectOption(goal.body.id);
    await allocationDialog.getByLabel('Amount to allocate').fill('500');
    const allocationRequestPromise = page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/finance/savings/allocate' &&
      request.method() === 'POST'
    );
    const allocationResponsePromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/finance/savings/allocate' &&
      response.request().method() === 'POST'
    );
    await allocationDialog.getByRole('button', { name: 'Save', exact: true }).click();
    const allocationRequest = await allocationRequestPromise;
    const firstAllocationPayload = allocationRequest.postDataJSON();
    const allocationResponse = await allocationResponsePromise;
    assert.equal(allocationResponse.status(), 201, await allocationResponse.text());
    const allocationResult = await allocationResponse.json();
    assert.equal(allocationResult.targetId, goal.body.id);
    assert.equal(Number(allocationResult.amount), 500);
    assert.equal(allocationResult.replayed, false);

    const allocationSnapshot = (targetId) => JSON.parse(localSql(
      "SELECT json_build_object(" +
      "'targetAmount',round(t.target_amount,2)::text," +
      "'currentAmount',round(t.current_amount,2)::text," +
      "'ledgerCount',(SELECT count(*)::int FROM public.money_entries m WHERE m.user_id=t.user_id)," +
      "'ledgerTotal',(SELECT round(coalesce(sum(m.amount),0),2)::text FROM public.money_entries m WHERE m.user_id=t.user_id AND coalesce(m.flow_kind,m.type::text)='saving')," +
      "'allocationTotal',(SELECT round(coalesce(sum(a.amount),0),2)::text FROM public.savings_goal_allocations a JOIN public.savings_goal_allocation_requests r ON r.id=a.request_id WHERE r.target_id=t.id)," +
      "'allocationRows',(SELECT count(*)::int FROM public.savings_goal_allocations a JOIN public.savings_goal_allocation_requests r ON r.id=a.request_id WHERE r.target_id=t.id)," +
      "'general',(SELECT round((coalesce(sum(CASE coalesce(m.flow_kind,m.type::text) WHEN 'saving' THEN m.amount WHEN 'savings_release' THEN -m.amount ELSE 0 END),0) - " +
      "(SELECT coalesce(sum(x.current_amount),0) FROM public.finance_targets x WHERE x.user_id=t.user_id AND x.status='active')),2)::text FROM public.money_entries m WHERE m.user_id=t.user_id)" +
      ")::text FROM public.finance_targets t WHERE t.id='" + targetId + "' AND t.user_id='" + userId + "'"
    ));
    const afterFirstAllocation = allocationSnapshot(goal.body.id);
    assert.deepEqual(afterFirstAllocation, {
      targetAmount: '10000.00',
      currentAmount: '1000.00',
      ledgerCount: 3,
      ledgerTotal: '2750.00',
      allocationTotal: '500.00',
      allocationRows: 1,
      general: '1500.00',
    }, 'Allocating ₦500 must move existing savings, not add a deposit or change the goal target');

    // Replaying the same request returns its receipt and cannot increment the
    // goal a second time.
    const allocationReplay = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/savings/allocate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, firstAllocationPayload);
    assert.equal(allocationReplay.status, 200, JSON.stringify(allocationReplay.body));
    assert.equal(allocationReplay.body.replayed, true);
    assert.deepEqual(allocationSnapshot(goal.body.id), afterFirstAllocation);

    // A second, partial allocation can consume the remaining part of the same
    // original contribution without modifying that ledger row.
    const partialAllocation = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/savings/allocate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, { targetId: goal.body.id, amount: '250', requestId: randomUUID() });
    assert.equal(partialAllocation.status, 201, JSON.stringify(partialAllocation.body));
    const afterPartialAllocation = allocationSnapshot(goal.body.id);
    assert.deepEqual(afterPartialAllocation, {
      targetAmount: '10000.00',
      currentAmount: '1250.00',
      ledgerCount: 3,
      ledgerTotal: '2750.00',
      allocationTotal: '750.00',
      allocationRows: 2,
      general: '1250.00',
    });

    // The server refuses an allocation larger than General savings.
    const excessiveAllocation = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/savings/allocate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, { targetId: goal.body.id, amount: '2000', requestId: randomUUID() });
    assert.equal(excessiveAllocation.status, 400);
    assert.deepEqual(allocationSnapshot(goal.body.id), afterPartialAllocation);

    // An allocated source contribution cannot be silently edited or deleted.
    assert.throws(() => localSql(
      "BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims='{\"sub\":\"" + userId +
      "\",\"role\":\"authenticated\"}'; UPDATE public.money_entries SET amount=1999 WHERE id='" +
      generalContribution.body.id + "'; COMMIT;"
    ));
    assert.equal(localSql(
      "SELECT amount::text FROM public.money_entries WHERE id='" + generalContribution.body.id + "' AND user_id='" + userId + "'"
    ), '2000.00');

    // Deleting the goal returns its allocations to General savings while
    // preserving the original ledger rows and their dates.
    const deletedGoal = await page.evaluate(async (id) => {
      const response = await fetch('/api/finance/targets?id=' + encodeURIComponent(id), { method: 'DELETE' });
      return { status: response.status, body: await response.json() };
    }, goal.body.id);
    assert.equal(deletedGoal.status, 200, JSON.stringify(deletedGoal.body));
    assert.equal(localSql(
      "SELECT count(*) FROM public.savings_goal_allocation_requests WHERE target_id='" + goal.body.id + "'"
    ), '0');
    assert.equal(localSql(
      "SELECT count(*) FROM public.savings_goal_allocations a JOIN public.savings_goal_allocation_requests r ON r.id=a.request_id WHERE r.target_id='" + goal.body.id + "'"
    ), '0');
    assert.equal(localSql(
      "SELECT round(amount,2)::text || '|' || coalesce(target_id::text,'') FROM public.money_entries WHERE id='" + generalContribution.body.id + "' AND user_id='" + userId + "'"
    ), '2000.00|');

    // Recreate the goal and reassign part of the same existing money. No new
    // ledger entry is needed to restore progress on the replacement goal.
    const replacementGoal = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, { title: 'Synthetic replacement goal', targetAmount: 10000 });
    assert.equal(replacementGoal.status, 201, JSON.stringify(replacementGoal.body));
    const replacementAllocation = await page.evaluate(async (payload) => {
      const response = await fetch('/api/finance/savings/allocate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.json() };
    }, { targetId: replacementGoal.body.id, amount: '500', requestId: randomUUID() });
    assert.equal(replacementAllocation.status, 201, JSON.stringify(replacementAllocation.body));
    const replacementSnapshot = allocationSnapshot(replacementGoal.body.id);
    assert.deepEqual(replacementSnapshot, {
      targetAmount: '10000.00',
      currentAmount: '500.00',
      ledgerCount: 3,
      ledgerTotal: '2750.00',
      allocationTotal: '500.00',
      allocationRows: 1,
      general: '2000.00',
    });

    // The browser context shares the real session. Keep response bodies and
    // cookies out of logs, including on a failed assertion.
    const api = async (path, method='GET', data, expected=200) => {
      const response = await page.request.fetch(origin+path, {method, data, headers:{Origin:origin}, maxRedirects:0});
      assert.equal(response.status(), expected, method+' '+path+' returned '+response.status());
      return response.json();
    };
    assert.equal((await api('/api/profile')).timezone,'Africa/Lagos');
    assert.equal(localSql("SELECT initial_timezone FROM daily_tracking_states WHERE user_id='"+userId+"'"),'Africa/Lagos');
    await api('/api/account/export','POST',{mode:'review',categories:['tasks','settings']});
    await api('/api/account/export','POST',{mode:'review',categories:['ai']},403);
    await api('/api/wealth');
    await api('/api/profile','PUT',{avatarPath:randomUUID()+'/avatar-123.jpg'},400);
    const upload = await page.request.post(origin+'/api/profile/avatar',{multipart:{
      file:{name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('not a picture')},
    }});
    assert.equal(upload.status(),415);
    await api('/api/preferences','PUT',{dndStart:'26:30'},400);
    await api('/api/preferences','PUT',{dndStart:'21:30',dndEnabled:true,defaultReminderChannels:[]});
    assert.match((await api('/api/preferences')).dnd_start_time,/^21:30/);
    const removed = await api('/api/finance/entries','POST',{flowKind:'income',amount:123,requestId:randomUUID()},201);
    localSql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims='{"sub":"${userId}","role":"authenticated"}';
      UPDATE money_entries SET deleted_at=now() WHERE id='${removed.id}'; COMMIT;`);
    assert.equal((await api('/api/finance')).entries.some(row=>row.id===removed.id),false);
    const insight = (await api('/api/insights')).find(row=>row.type==='finance');
    assert.match(insight.summary,/Recorded income: ₦0\.00/);
    const release = {requestId:randomUUID(), flowKind:'savings_release', amount:2000};
    await api('/api/finance/entries','POST',{...release,amount:2001},409);
    await api('/api/finance/entries','POST',release,201);
    await api('/api/finance/entries','POST',release);
    await api('/api/finance/entries','POST',{...release,amount:1},409);
    const extra = {requestId:randomUUID(), flowKind:'saving', amount:1};
    await api('/api/finance/entries','POST',{...extra,amount:'1.001'},400);
    await api('/api/finance/entries','POST',extra,201);
    await api('/api/finance/entries','POST',extra);
    assert.equal(allocationSnapshot(replacementGoal.body.id).general,'1.00');

    const debt = {requestId:randomUUID(), kind:'liability', movement:'existing', counterparty:'QA', amount:250};
    const twice = fn => Promise.all([fn(),fn()]);
    const race = await twice(()=>page.request.post(origin+'/api/finance/savings/allocate',{
      data:{targetId:replacementGoal.body.id, amount:'1',requestId:randomUUID()},headers:{Origin:origin}
    }));
    assert.deepEqual(race.map(result=>result.status()).sort(),[201,400]);
    const last = allocationSnapshot(replacementGoal.body.id);
    assert.equal(last.general,'0.00');
    assert.equal(last.currentAmount,'501.00');
    const small = await api('/api/finance/targets','POST',{title:'QA books',targetAmount:5000},201);
    const deposit = {requestId:randomUUID(),targetId:small.id,amount:500,flowKind:'saving'};
    await api('/api/finance/entries','POST',deposit,201);
    await api('/api/finance/entries','POST',deposit);
    const smallAfter = allocationSnapshot(small.id);
    assert.equal(smallAfter.currentAmount,'500.00');
    assert.equal(smallAfter.targetAmount,'5000.00');
    assert.equal(smallAfter.ledgerCount,last.ledgerCount+1);
    const loans = await twice(()=>api('/api/wealth/debts','POST',debt,201));
    assert.ok(loans[0].id);
    assert.equal(loans[0].id,loans[1].id);
    await api('/api/wealth/debts','POST',{...debt,movement:'new'},409);
    const repayment = {requestId:randomUUID(), debtId:loans[0].id, amount:50};
    const paid = await twice(()=>api('/api/wealth/debts','PATCH',repayment));
    assert.deepEqual(paid.map(row=>Number(row.outstanding_amount)),[200,200]);
    assert.equal(localSql("SELECT count(*) FROM money_entries WHERE user_id='"+userId+"' AND debt_id='"+loans[0].id+"'"),'1');

    const tracked = await api('/api/goals','POST',{title:'QA reading',progressMode:'percentage',
      targetValue:100, startingValue:0, checkinConfig:{frequency:'daily',enabled:true}},201);
    const goalPath = '/api/goals/'+tracked.id;
    await api(goalPath+'/checkins','POST',{progressValue:30},201);
    await api(goalPath+'/checkins','POST',{progressValue:30},409);
    await api(goalPath,'DELETE');
    const events = await api('/api/history?type=goal');
    assert.equal(events.filter(row=>row.entity_id===tracked.id && row.type==='goal_checkin').length,1);

    await api('/api/tasks','POST',{kind:'one_off',title:'Check library'},201);
    await page.setViewportSize({width:390,height:844});
    await page.goto(origin+'/');
    await page.locator('.day-context').getByText('2 open tasks',{exact:true}).waitFor();
    await capture('mobile-today');
    await page.goto(origin+'/tasks');
    const toggle = async name => {
      const target = page.getByRole('button',{name,exact:true});
      await target.waitFor();
      await interactive();
      await target.focus();
      assert.equal(await target.evaluate(el=>el===document.activeElement),true);
      const result = page.waitForResponse(r=>r.url()===origin+'/api/tasks' && r.request().method()==='PATCH');
      await target.press('Enter');
      assert.equal((await result).status(),200);
      await page.reload();
    };
    await toggle('Complete Check library');
    await page.getByRole('button',{name:'Mark Check library incomplete'}).waitFor();
    await capture('mobile-tasks');
    await page.goto(origin+'/');
    await page.locator('.day-context').getByText('1 open task',{exact:true}).waitFor();
    await page.goto(origin+'/tasks');
    await toggle('Mark Check library incomplete');
    await page.getByRole('button',{name:'Complete Check library'}).waitFor();
    await toggle('Complete Finish Writing');
    await page.getByRole('button',{name:'Mark Finish Writing incomplete'}).waitFor();
    assert.ok((await api('/api/history?type=task')).some(row=>row.entity_id===item.id));
    await toggle('Mark Finish Writing incomplete');
    await page.getByRole('button',{name:'Complete Finish Writing'}).waitFor();

    const assignment = await api('/api/assignments','POST',{id:randomUUID(),title:'PHY101 optical report',
      category:'PHY101',localDeadline:'2026-12-27T23:30',timezone:'Africa/Lagos',
      reminderConfig:{enabled:false,channels:['push'],offsetMinutes:[60]}},201);
    const saved = (await api('/api/assignments')).find(row=>row.id===assignment.id);
    assert.equal(new Date(saved.deadline).toISOString(),'2026-12-27T22:30:00.000Z');
    await page.goto(origin+'/calendar');
    await interactive();
    const firstDay = page.locator('[data-day$="-01"]').first();
    const [year,month] = (await firstDay.getAttribute('data-day')).split('-').map(Number);
    const delta = (year-2026)*12+month-12;
    for(let i=0;i<Math.abs(delta);i++) {
      await page.getByRole('button',{name:delta>0?'Previous month':'Next month'}).click();
    }
    await page.locator('[data-day="2026-12-27"]').click();
    await page.getByText('PHY101 optical report',{exact:true}).first().waitFor();
    await page.locator('.agenda-item').filter({hasText:'Finish Writing'}).getByText(/23:00 Africa\/Lagos/).waitFor();
    await page.locator('.agenda-item').filter({hasText:'PHY101 optical report'}).getByText(/23:30 Africa\/Lagos/).waitFor();
    const submit = page.getByRole('button',{name:'Submit PHY101 optical report'});
    await submit.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await capture('mobile-calendar');
    const submitted = page.waitForResponse(r=>r.url()===origin+'/api/assignments/'+assignment.id+'/complete' && r.request().method()==='PATCH');
    await submit.click();
    assert.equal((await submitted).status(),200);
    await page.getByRole('button',{name:'PHY101 optical report submitted'}).waitFor();
    await page.reload();
    assert.ok(!(await api('/api/assignments')).some(row=>row.id===assignment.id));
    assert.ok((await api('/api/history?type=assignment')).some(row=>row.entity_id===assignment.id));

    // Race a genuine queued expense against a conflicting record, with no
    // mocked HTTP responses. Reload and retry must preserve both values.
    await page.goto(origin+'/finance');
    await interactive();
    await page.getByRole('button',{name:'Spent',exact:true}).click();
    const input = page.locator('#wealth-entry-amount');
    await input.fill('456.78');
    await page.context().setOffline(true);
    await page.locator('form').filter({has:input}).locator('button[type=submit]').click();
    await input.waitFor({state:'hidden'});
    const queued = await page.evaluate(()=>new Promise((resolve,reject)=>{
      const req = indexedDB.open('crystrack-offline-first-v1');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const rows = req.result.transaction('outbox').objectStore('outbox').getAll();
        rows.onsuccess = () => resolve(rows.result.map(row=>{
          if (row.body || !row.envelope?.sealed) return reject(Error('Expected a sealed outbox entry'));
          return row.id.split(':').at(-1);
        }));
        rows.onerror = () => reject(rows.error);
        req.result.close();
      };
    }));
    assert.equal(queued.length,1);
    assert.match(queued[0],/^[a-f0-9-]{36}$/);
    localSql(`BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims='{"sub":"${userId}","role":"authenticated"}';
      INSERT INTO money_entries(id,user_id,flow_kind,type,amount,date)
      VALUES('${queued[0]}',auth.uid(),'expense','expense',11,now()); COMMIT;`);
    await page.context().setOffline(false);
    const review = page.getByRole('button',{name:/1 unsynced change needs review/});
    await review.waitFor();
    await page.reload();
    await interactive();
    await review.click();
    const dialog = page.getByRole('dialog',{name:'Review offline captures'});
    await dialog.getByText('Amount (NGN) 456.78').waitFor();
    await capture('mobile-conflict');
    const conflict = page.waitForResponse(r=>r.url()===origin+'/api/finance/entries' && r.request().method()==='POST');
    await dialog.getByRole('button',{name:'Retry',exact:true}).press('Enter');
    const response = await conflict;
    assert.equal(response.status(),409);
    assert.equal(response.request().postDataJSON().requestId,queued[0]);
    await dialog.getByText('Amount (NGN) 456.78').waitFor();
    await dialog.getByRole('button',{name:'Dismiss from this device'}).click();
    await dialog.getByRole('button',{name:'Confirm local dismissal'}).click();
    await dialog.getByText('No rejected captures to review.').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.equal(localSql(`SELECT amount FROM money_entries WHERE user_id='${userId}' AND id='${queued[0]}'`),'11.00');
    assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE user_id='${userId}' AND amount=456.78`),'0');
    // Stop between parent and card creation. The same capture resumes
    // from the original Lagos day, even if the retry is months later.
    const key = randomUUID();
    const parentId = localSql(`INSERT INTO dumps(user_id,raw_text,idempotency_key,status,created_at)
      VALUES('${userId}','Call my tutor tomorrow','${key}','received','2026-12-31T23:30:00Z') RETURNING id`);
    const retry = {text:'Call my tutor tomorrow',idempotencyKey:key,timezone:'Africa/Lagos'};
    const recovered = await api('/api/dumps','POST',retry,201);
    assert.equal(recovered.dump.id,parentId);
    assert.equal(recovered.items[0].event_date,'2027-01-02');
    assert.equal((await api('/api/dumps','POST',retry)).items[0].id,recovered.items[0].id);
    assert.equal(localSql(`SELECT count(*) FROM dump_items WHERE dump_id='${parentId}'`),'1');
    const raw = {text:'Read the first chapter',idempotencyKey:randomUUID()};
    const pending = await api('/api/dumps','POST',raw,201);
    await api('/api/dumps','POST',{...raw,text:'Different intention'},409);
    const itemIds = pending.items.map(row=>row.id);
    assert.equal(itemIds.length,1);
    await api('/api/dumps/cancel','POST',{itemIds});
    await api('/api/dumps/cancel','POST',{itemIds});
    assert.deepEqual((await api('/api/dumps','POST',raw)).items,[]);
    assert.equal(localSql(`SELECT count(*) FROM recurring_tasks WHERE id='${itemIds[0]}'`),'0');
    for (const path of ['/api/dumps','/api/finance/entries','/api/attendance','/api/tasks/'+item.id+'/occurrences/2026-12-27/toggle']) {
      const wrongSession = await page.request.post(origin+path,{headers:{Origin:origin,'X-CrysTrack-Offline-Owner':randomUUID()},data:{}});
      assert.equal(wrongSession.status(),403,path);
    }
    await page.goto(origin+'/settings');
    await interactive();
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await page.waitForURL(url=>url.pathname==='/auth');
    const signedOut = await page.request.get(origin+'/api/tasks',{maxRedirects:0});
    assert.ok([401,403,307].includes(signedOut.status()));
    await verifyRecovery(browser,admin);
    await verifyMoneyAndControls(browser,admin);
    await verifyQuotes(browser,admin);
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
    // The synthetic Auth user lives only in the disposable local Supabase
    // stack. The workflow stops that stack and the hosted runner is discarded.
  }
});
