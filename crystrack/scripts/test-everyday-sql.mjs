/**
 * SQL smoke test in a fresh, in-memory PostgreSQL (PGlite) instance.
 * This uses synthetic Auth/Storage scaffolding, not Supabase services. It does
 * not certify hosted compatibility, delivery transports, or backup recovery.
 * Tooling only: install @electric-sql/pglite@0.3.14 outside the application and
 * set CRYSTRACK_PGLITE_ROOT to that package's absolute directory.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const moduleRoot = process.env.CRYSTRACK_PGLITE_ROOT;
if (!moduleRoot || !path.isAbsolute(moduleRoot)) throw Error('Set CRYSTRACK_PGLITE_ROOT to the installed test-only PGlite package.');
const { PGlite } = await import(pathToFileURL(path.join(moduleRoot, 'dist/index.js')));
const { uuid_ossp } = await import(pathToFileURL(path.join(moduleRoot, 'dist/contrib/uuid_ossp.js')));
const pg = await PGlite.create({ extensions: { uuid_ossp } });
const evidence = { engine: '', migrations: [], checks: [], limitations: 'In-memory PostgreSQL with synthetic Auth/Storage schema; no hosted Supabase, external delivery or concurrent connections.' };

async function scalar(sql, params = []) {
  const result = await pg.query(sql, params);
  return Object.values(result.rows[0] || {})[0];
}
async function asUser(id, work, role = 'authenticated') {
  await pg.exec(`SET ROLE ${role}`);
  await pg.query("SELECT set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', $2, false)", [id || '', role]);
  try { return await work(); }
  finally {
    await pg.exec('RESET ROLE');
    await pg.exec("SELECT set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claim.role','',false)");
  }
}
async function rejectsCode(action, codes) {
  await assert.rejects(action, error => codes.includes(error.code), `Expected SQLSTATE ${codes.join(' or ')}`);
}
async function check(name, action) {
  await action();
  evidence.checks.push(name);
  console.log(`PASS ${name}`);
}

try {
  evidence.engine = await scalar('SELECT version()');
  await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE SCHEMA storage;
    CREATE SCHEMA extensions;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.role',true),'')
    $$;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name,'/') $$;
    GRANT USAGE ON SCHEMA public,auth,storage,extensions TO anon,authenticated,service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth,storage,extensions TO anon,authenticated,service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA storage TO service_role;
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon,authenticated,service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
    SET search_path=public,extensions;
  `);
  const folder = path.join(root, 'src/db/migrations');
  // Match the existing guarded local Supabase runner: 0025 is historical and
  // intentionally excluded there too. Never rewrite historical migration SQL.
  const names = fs.readdirSync(folder).filter(name => /^\d{4}_.+\.sql$/.test(name) && !name.startsWith('0025_')).sort();
  for (const name of names) {
    if (process.env.CRYSTRACK_SQL_BASELINE_ONLY === '1' && name.slice(0, 4) > '0044') continue;
    const sql = fs.readFileSync(path.join(folder, name), 'utf8');
    try {
      // psql commits the enum extension before the following explicit BEGIN.
      // PGlite exec() would otherwise group that entire string in one implicit
      // transaction, which rejects the first use of the new enum value.
      const begin = sql.indexOf('\nBEGIN;');
      if (begin >= 0 && /ALTER TYPE[\s\S]*ADD VALUE/.test(sql.slice(0, begin))) {
        await pg.exec(sql.slice(0, begin));
        await pg.exec(sql.slice(begin));
      } else await pg.exec(sql);
    } catch (error) { throw new Error(`Migration ${name}: ${error.code || ''} ${error.message}`); }
    evidence.migrations.push({ name, sha256: createHash('sha256').update(sql).digest('hex') });
  }
  console.log(`PASS applied ${evidence.migrations.length} exact migration files to a fresh synthetic database`);
  const owner = randomUUID(), other = randomUUID();
  await pg.query('INSERT INTO auth.users(id,email) VALUES ($1,$2),($3,$4)', [owner, 'owner@example.invalid', other, 'other@example.invalid']);
  await pg.query("INSERT INTO public.profiles(user_id,timezone,scheduling_timezone) VALUES ($1,'Africa/Lagos','Africa/Lagos'),($2,'Africa/Lagos','Africa/Lagos')", [owner, other]);
  await check('existing exact finance write still commits once and rejects changed retries', async () => {
    const request = randomUUID();
    const call = amount => scalar("SELECT public.finance_entry_submit($1,'expense',$2,'2026-12-19T12:00:00Z',NULL,NULL,'Food',NULL)", [request, amount]);
    await asUser(owner, async () => {
      const first = await call('0.30');
      const second = await call('0.30');
      assert.equal(first.replayed, false);
      assert.equal(second.replayed, true);
      await rejectsCode(() => call('0.31'), ['PT409']);
    });
    assert.equal(await scalar('SELECT amount::text FROM money_entries WHERE id=$1', [request]), '0.30');
    await asUser(other, async () => assert.equal(await scalar('SELECT count(*)::int FROM money_entries WHERE id=$1', [request]), 0));
  });

  if (process.env.CRYSTRACK_SQL_BASELINE_ONLY !== '1') {
    const source = (amount, ngn, rate = '1600') => ({ currency: 'USD', amount, ngn, rate,
      quotedAt: '2026-12-19T12:00:00.000Z', confirmedAt: '2026-12-19T12:01:00.000Z' });
    const submit = (request, operation, input, original = null) => scalar(
      'SELECT public.wealth_currency_submit($1,$2,$3::jsonb,$4::jsonb)',
      [request, operation, JSON.stringify(input), original ? JSON.stringify(original) : null]);
    const now = new Date(await scalar('SELECT clock_timestamp()')).toISOString();
    const today = await scalar("SELECT (clock_timestamp() AT TIME ZONE 'Africa/Lagos')::date::text");
    const month = today.slice(0, 7) + '-01';
    const usdEntry = randomUUID();
    const entry = { flowKind: 'expense', amount: '15.50', date: now, category: 'Food', source: 'Synthetic lunch' };
    const pennySource = source('0.01', '15.50', '1550.25');
    await check('USD cents retain their original denomination and exact confirmed NGN rounding', async () => {
      await asUser(owner, async () => {
        const first = await submit(usdEntry, 'entry', entry, pennySource);
        assert.equal(first.entry.amount, 15.5);
        assert.deepEqual(first.entry.source_money, pennySource);
        assert.equal((await submit(usdEntry, 'entry', entry, pennySource)).replayed, true);
        await rejectsCode(() => submit(usdEntry, 'entry', entry, source('0.02', '15.50', '775.125')), ['PT409']);
      });
      assert.equal(await scalar('SELECT amount::text FROM public.money_entries WHERE id=$1', [usdEntry]), '15.50');
      assert.equal(await scalar('SELECT count(*)::int FROM public.money_entries WHERE id=$1', [usdEntry]), 1);
    });
    await check('invalid source arithmetic rolls back both ledger and source receipt', async () => {
      const id = randomUUID();
      await asUser(owner, () => rejectsCode(() => submit(id, 'entry', entry, source('1.00', '15.50')), ['22023']));
      assert.equal(await scalar('SELECT count(*)::int FROM public.money_entries WHERE id=$1', [id]), 0);
      assert.equal(await scalar('SELECT count(*)::int FROM crystrack_finance_write.source_receipts WHERE request_id=$1', [id]), 0);
    });
    await check('currency overview and private provenance enforce owner isolation', async () => {
      await asUser(owner, async () => {
        const overview = await scalar('SELECT public.wealth_overview_currency_read(true)');
        assert.deepEqual(overview.entries.find(row => row.id === usdEntry).source_money, pennySource);
        await rejectsCode(() => pg.query('SELECT * FROM crystrack_finance_write.source_money'), ['42501']);
      });
      await asUser(other, async () => {
        const overview = await scalar('SELECT public.wealth_overview_currency_read(true)');
        assert.ok(!overview.entries.some(row => row.id === usdEntry));
        await rejectsCode(() => submit(usdEntry, 'entry', entry, pennySource), ['PT404', 'PT409', '23505']);
      });
      await asUser(null, () => rejectsCode(() => submit(randomUUID(), 'entry', entry, pennySource), ['42501']), 'anon');
    });
    const debtId = randomUUID();
    await check('USD debt and repayment remain atomic and retain each separate source amount', async () => {
      await asUser(owner, async () => {
        const debt = await submit(debtId, 'debt_create', { kind: 'liability', movement: 'new', counterparty: 'Synthetic Sam', amount: '16000.00', occurredAt: now }, source('10.00', '16000.00'));
        assert.equal(debt.record.outstanding_amount, 16000);
        const repaymentId = randomUUID();
        const payload = { id: debtId, amount: '4000.00', occurredAt: now };
        const original = source('2.50', '4000.00');
        await submit(repaymentId, 'debt_repay', payload, original);
        assert.equal((await submit(repaymentId, 'debt_repay', payload, original)).replayed, true);
        const overview = await scalar('SELECT public.wealth_overview_currency_read(false)');
        const debtRow = overview.debts.find(row => row.id === debtId);
        assert.equal(String(debtRow.outstanding_amount), '12000.00');
        assert.equal(debtRow.source_money.amount, '10.00');
        assert.equal(overview.entries.find(row => row.id === repaymentId).source_money.amount, '2.50');
      });
      await asUser(other, () => rejectsCode(() => submit(randomUUID(), 'debt_repay', { id: debtId, amount: '1600.00', occurredAt: now }, source('1.00', '1600.00')), ['PT404']));
    });
    await check('USD savings targets and expected ranges preserve structured source values', async () => {
      const targetId = randomUUID(), flowId = randomUUID();
      await asUser(owner, async () => {
        const target = await submit(targetId, 'target', { title: 'Synthetic savings', targetAmount: '80000.00' }, source('50.00', '80000.00'));
        assert.equal(target.source_money.amount, '50.00');
        const range = { ...source('5.00', '8000.00'), amountMax: '10.00', ngnMax: '16000.00' };
        await submit(flowId, 'expected_create', { direction: 'income', title: 'Synthetic expected money', amount: '8000.00', amountMax: '16000.00', frequency: 'one_off' }, range);
        const overview = await scalar('SELECT public.wealth_overview_currency_read(false)');
        assert.deepEqual(overview.expectedFlows.find(row => row.id === flowId).source_money, range);
      });
    });
    await check('USD budget edits preserve original currency and recovery changes clear stale metadata', async () => {
      const request = randomUUID();
      await asUser(owner, async () => {
        const payload = { month, category: 'Food', limit: '32000.00', revision: 0, timezone: 'Africa/Lagos' };
        await submit(request, 'budget_set', payload, source('20.00', '32000.00'));
        const data = await scalar('SELECT public.wealth_budget_currency_read($1)', [month]);
        assert.equal(data.items.find(row => row.category === 'Food').sourceMoney.amount, '20.00');
        await scalar("SELECT public.wealth_budget_mutate('set',$1,'Food','33000.00',1,$2,'Africa/Lagos')", [month, randomUUID()]);
        const changed = await scalar('SELECT public.wealth_budget_currency_read($1)', [month]);
        assert.equal(changed.items.find(row => row.category === 'Food').sourceMoney, null);
      });
    });
    await check('legacy budget replay cannot attach currency metadata after a later edit', async () => {
      const old = randomUUID();
      await asUser(owner, async () => {
        await scalar("SELECT public.wealth_budget_mutate('set',$1,'Transport','1600.00',0,$2,'Africa/Lagos')", [month, old]);
        await scalar("SELECT public.wealth_budget_mutate('set',$1,'Transport','3200.00',1,$2,'Africa/Lagos')", [month, randomUUID()]);
        await rejectsCode(() => submit(old, 'budget_set', { month, category: 'Transport', limit: '1600.00', revision: 0, timezone: 'Africa/Lagos' }, source('1.00', '1600.00')), ['PT409']);
        const data = await scalar('SELECT public.wealth_budget_currency_read($1)', [month]);
        const row = data.items.find(row => row.category === 'Transport');
        assert.equal(row.limit, '3200.00');
        assert.equal(row.sourceMoney, null);
      });
    });
    await check('USD bill payment keeps immutable ledger protections and exact source provenance', async () => {
      const id = randomUUID();
      const fields = { title: 'Synthetic subscription', category: 'Subscriptions', amount: '1600.00', frequency: 'monthly', firstDue: today, reminderEnabled: true };
      await asUser(owner, async () => {
        await submit(randomUUID(), 'bill_create', { id, revision: 0, timezone: 'Africa/Lagos', fields }, source('1.00', '1600.00'));
        const data = await scalar('SELECT public.wealth_bill_currency_read($1)', [id]);
        assert.equal(data.items[0].sourceMoney.amount, '1.00');
        const occurrence = data.occurrences.find(row => row.billId === id && row.dueDay === today);
        assert.ok(occurrence);
        const pay = await submit(randomUUID(), 'bill_pay', { id, revision: data.items[0].revision, timezone: 'Africa/Lagos', fields: { occurrenceId: occurrence.id, occurrenceRevision: occurrence.revision, actualAmount: '1680.00' } }, source('1.05', '1680.00'));
        const updated = await scalar('SELECT public.wealth_bill_currency_read($1)', [id]);
        const paid = updated.occurrences.find(row => row.id === occurrence.id);
        assert.equal(paid.status, 'paid');
        assert.equal(paid.sourceMoney.amount, '1.05');
        await rejectsCode(() => pg.query('UPDATE public.money_entries SET amount=1700 WHERE id=$1', [pay.entryId]), ['42501', 'PT409']);
      });
    });
    await check('legacy bill replay cannot attach an obsolete dollar amount to an edited plan', async () => {
      const id = randomUUID(), old = randomUUID();
      const fields = { title: 'Legacy synthetic plan', category: 'Subscriptions', amount: '1600.00', frequency: 'monthly', firstDue: today, reminderEnabled: true };
      await asUser(owner, async () => {
        await scalar("SELECT public.wealth_bill_mutate('create',$1,0,$2,'Africa/Lagos',$3::jsonb)", [id, old, JSON.stringify(fields)]);
        await scalar("SELECT public.wealth_bill_mutate('edit',$1,1,$2,'Africa/Lagos',$3::jsonb)", [id, randomUUID(), JSON.stringify({ ...fields, amount: '3200.00' })]);
        await rejectsCode(() => submit(old, 'bill_create', { id, revision: 0, timezone: 'Africa/Lagos', fields }, source('1.00', '1600.00')), ['PT409']);
        const data = await scalar('SELECT public.wealth_bill_currency_read($1)', [id]);
        assert.equal(data.items[0].amount, '3200.00');
        assert.equal(data.items[0].sourceMoney, null);
      });
    });
    await check('export contains owner-scoped source amounts alongside NGN records', async () => {
      await asUser(owner, async () => {
        const legacy = await scalar("SELECT public.account_export_snapshot_v2(ARRAY['wealth'],false,NULL)");
        assert.equal(legacy.data.wealth_source_money, undefined, 'Pinned recovery v2 catalog must remain unchanged');
        const exported = await scalar("SELECT public.account_export_snapshot_v3(ARRAY['wealth'],false,NULL)");
        assert.ok(exported.data.wealth_source_money.some(row => row.entity_id === usdEntry && row.source.amount === '0.01'));
        assert.ok(exported.data.wealth_source_money.every(row => row.user_id === owner));
      });
      await asUser(other, async () => {
        const exported = await scalar("SELECT public.account_export_snapshot_v3(ARRAY['wealth'],false,NULL)");
        assert.equal(exported.data.wealth_source_money.length, 0);
      });
    });

    const service = work => asUser(null, work, 'service_role');
    const claimLease = () => scalar('SELECT public.claim_notification_dispatch($1)', [owner]);
    const releaseLease = token => scalar('SELECT public.release_notification_dispatch($1,$2)', [owner, token]);
    const assignmentId = randomUUID();
    await pg.query("INSERT INTO public.assignments(id,user_id,title,deadline,reminder_config) VALUES ($1,$2,'Synthetic deadline',clock_timestamp()+interval '1 hour','{\"enabled\":true,\"offsetMinutes\":[1440,60,0]}')", [assignmentId, owner]);
    await pg.query("INSERT INTO public.user_preferences(user_id,dnd_enabled,default_reminder_channels,reminder_defaults) VALUES($1,false,ARRAY['push','telegram'],'{\"notifications\":{\"enabled\":false}}')", [owner]);
    const version = await scalar('SELECT reminder_version FROM public.assignments WHERE id=$1', [assignmentId]);
    const claimAssignment = token => scalar("SELECT public.quiet_claim_reminder($1,$2,'assignment',$3,$4,1440)", [owner, token, assignmentId, version]);
    await check('notification dispatch is service-only and remains off without explicit consent', async () => {
      await asUser(owner, () => rejectsCode(claimLease, ['42501']));
      await asUser(null, () => rejectsCode(claimLease, ['42501']), 'anon');
      await service(async () => {
        const lease = await claimLease();
        assert.ok(lease);
        assert.equal(await claimLease(), null);
        assert.equal(await claimAssignment(lease), null);
        await releaseLease(lease);
      });
    });
    await pg.query("UPDATE public.user_preferences SET reminder_defaults='{\"notifications\":{\"enabled\":true}}' WHERE user_id=$1", [owner]);
    await check('quiet hours suppress delivery and release upcoming reminders when quiet time ends', async () => {
      await pg.query("UPDATE public.user_preferences SET dnd_enabled=true,dnd_start_time='00:00',dnd_end_time='00:00' WHERE user_id=$1", [owner]);
      await service(async () => {
        const lease = await claimLease();
        assert.equal(await claimAssignment(lease), null);
        await releaseLease(lease);
      });
      await pg.query('UPDATE public.user_preferences SET dnd_enabled=false WHERE user_id=$1', [owner]);
    });
    await check('overlapping dispatch and retries cannot repeat acknowledged channels', async () => {
      let delivery;
      await service(async () => {
        const lease = await claimLease();
        assert.equal(await claimLease(), null);
        delivery = await claimAssignment(lease);
        assert.deepEqual([...delivery.channelsToAttempt].sort(), ['push', 'telegram']);
        assert.equal(await claimAssignment(lease), null);
        await scalar('SELECT public.quiet_finish_reminder($1,$2,$3,$4,$5,$6)', [owner, lease, delivery.id, ['push'], ['telegram'], 'Synthetic transport failure']);
        await releaseLease(lease);
      });
      // Simulate elapsed retry time without sleeping. Only this disposable
      // fixture's timestamp trigger is temporarily disabled and restored.
      await pg.exec('ALTER TABLE public.reminder_deliveries DISABLE TRIGGER reminder_deliveries_touch_updated_at');
      await pg.query("UPDATE public.reminder_deliveries SET updated_at=clock_timestamp()-interval '6 minutes' WHERE id=$1", [delivery.id]);
      await pg.exec('ALTER TABLE public.reminder_deliveries ENABLE TRIGGER reminder_deliveries_touch_updated_at');
      await service(async () => {
        const lease = await claimLease();
        const retry = await claimAssignment(lease);
        assert.deepEqual(retry.channelsToAttempt, ['telegram']);
        await scalar('SELECT public.quiet_finish_reminder($1,$2,$3,$4,$5,NULL)', [owner, lease, retry.id, ['push', 'telegram'], []]);
        assert.equal(await claimAssignment(lease), null);
        await releaseLease(lease);
      });
      assert.equal(await scalar('SELECT count(*)::int FROM reminder_deliveries WHERE entity_id=$1', [assignmentId]), 1);
    });
    await check('completed, deleted and foreign assignments cannot produce reminders', async () => {
      const completed = randomUUID(), foreign = randomUUID();
      await pg.query("INSERT INTO public.assignments(id,user_id,title,deadline,status,reminder_config) VALUES ($1,$2,'Completed',clock_timestamp()+interval '1 hour','completed','{\"enabled\":true,\"offsetMinutes\":[1440]}'),($3,$4,'Foreign',clock_timestamp()+interval '1 hour','upcoming','{\"enabled\":true,\"offsetMinutes\":[1440]}')", [completed, owner, foreign, other]);
      await service(async () => {
        const lease = await claimLease();
        for (const id of [completed, foreign, randomUUID()]) {
          assert.equal(await scalar("SELECT public.quiet_claim_reminder($1,$2,'assignment',$3,1,1440)", [owner, lease, id]), null);
        }
        await releaseLease(lease);
      });
    });
    await check('task reminders require an explicit time and skip completed date-key occurrences', async () => {
      const task = randomUUID(), completed = randomUUID();
      // Avoid a midnight boundary in this clock-dependent fixture only.
      const utcHour = Number(await scalar("SELECT extract(hour FROM clock_timestamp() AT TIME ZONE 'UTC')::int"));
      const fixtureZone = `Etc/GMT${utcHour - 12 >= 0 ? '+' : ''}${utcHour - 12}`;
      await pg.query('UPDATE public.profiles SET timezone=$2,scheduling_timezone=$2 WHERE user_id=$1', [owner, fixtureZone]);
      const local = (await pg.query("SELECT to_char(clock_timestamp() AT TIME ZONE $1 + interval '10 minutes','HH24:MI') AS time,extract(dow FROM clock_timestamp() AT TIME ZONE $1)::int AS weekday,(clock_timestamp() AT TIME ZONE $1)::date::text AS day", [fixtureZone])).rows[0];
      for (const id of [task, completed]) {
        await pg.query("INSERT INTO public.recurring_tasks(id,user_id,title,preferred_time,reminder_config) VALUES ($1,$2,'Synthetic timed task',$3,'{\"enabled\":true,\"beforeMinutes\":15}')", [id, owner, local.time]);
        await pg.query('INSERT INTO public.task_schedules(task_id,weekday) VALUES($1,$2)', [id, local.weekday]);
      }
      await pg.query("INSERT INTO public.task_occurrences(task_id,date,status) VALUES($1,$2::date::timestamp AT TIME ZONE 'UTC','completed')", [completed, local.day]);
      await service(async () => {
        const lease = await claimLease();
        const due = await scalar("SELECT public.quiet_claim_reminder($1,$2,'task',$3,NULL,NULL)", [owner, lease, task]);
        assert.ok(due?.payload.body.includes(local.time));
        assert.equal(await scalar("SELECT public.quiet_claim_reminder($1,$2,'task',$3,NULL,NULL)", [owner, lease, completed]), null);
        await releaseLease(lease);
      });
      await pg.query("UPDATE public.profiles SET timezone='Africa/Lagos',scheduling_timezone='Africa/Lagos' WHERE user_id=$1", [owner]);
    });
    await check('class reminders use saved local time and suppress recorded attendance', async () => {
      const utcHour = Number(await scalar("SELECT extract(hour FROM clock_timestamp() AT TIME ZONE 'UTC')::int"));
      const zone = `Etc/GMT${utcHour - 12 >= 0 ? '+' : ''}${utcHour - 12}`;
      await pg.query('UPDATE public.profiles SET timezone=$2,scheduling_timezone=$2 WHERE user_id=$1', [owner, zone]);
      const local = (await pg.query("SELECT (clock_timestamp() AT TIME ZONE $1 + interval '20 minutes')::time::text AS time,extract(dow FROM clock_timestamp() AT TIME ZONE $1)::int AS weekday,(clock_timestamp() AT TIME ZONE $1)::date::text AS day", [zone])).rows[0];
      const course = randomUUID(), lesson = randomUUID(), attended = randomUUID();
      await pg.query("INSERT INTO public.courses(id,user_id,code) VALUES($1,$2,'TEST101')", [course, owner]);
      for (const id of [lesson, attended]) await pg.query('INSERT INTO public.timetable_entries(id,user_id,course_id,weekday,start_time) VALUES($1,$2,$3,$4,$5)', [id, owner, course, local.weekday, local.time]);
      await pg.query('INSERT INTO public.class_attendance(user_id,day,timetable_id,attended,revision) VALUES($1,$2,$3,true,1)', [owner, local.day, attended]);
      await service(async () => {
        const lease = await claimLease();
        const due = await scalar("SELECT public.quiet_claim_reminder($1,$2,'class',$3,NULL,NULL)", [owner, lease, lesson]);
        assert.equal(due?.payload.title, 'TEST101');
        assert.equal(await scalar("SELECT public.quiet_claim_reminder($1,$2,'class',$3,NULL,NULL)", [owner, lease, attended]), null);
        await releaseLease(lease);
      });
      await pg.query("UPDATE public.profiles SET timezone='Africa/Lagos',scheduling_timezone='Africa/Lagos' WHERE user_id=$1", [owner]);
    });
    await check('goal reminders remain separately opt-in and completed goals are skipped', async () => {
      const goal = randomUUID(), completed = randomUUID();
      await pg.query("INSERT INTO public.goals(id,user_id,title,status,deadline,deadline_reminder_config) VALUES($1,$2,'Synthetic goal','active',clock_timestamp()+interval '1 hour','{\"enabled\":true,\"offsetMinutes\":[1440]}'),($3,$2,'Completed goal','completed',clock_timestamp()+interval '1 hour','{\"enabled\":true,\"offsetMinutes\":[1440]}')", [goal, owner, completed]);
      await service(async () => {
        const lease = await claimLease();
        assert.equal(await scalar("SELECT public.quiet_claim_reminder($1,$2,'goal',$3,NULL,NULL)", [owner, lease, goal]), null);
        await releaseLease(lease);
      });
      await pg.query("UPDATE public.user_preferences SET reminder_defaults='{\"notifications\":{\"enabled\":true,\"goals\":true}}' WHERE user_id=$1", [owner]);
      await service(async () => {
        const lease = await claimLease();
        assert.ok(await scalar("SELECT public.quiet_claim_reminder($1,$2,'goal',$3,NULL,NULL)", [owner, lease, goal]));
        assert.equal(await scalar("SELECT public.quiet_claim_reminder($1,$2,'goal',$3,NULL,NULL)", [owner, lease, completed]), null);
        await releaseLease(lease);
      });
    });
    await check('bill reminders retain delivery history and stop after confirmed payment', async () => {
      const id = randomUUID();
      const dueDay = await scalar("SELECT CASE WHEN (clock_timestamp() AT TIME ZONE 'Africa/Lagos')::time < time '09:00' THEN ((clock_timestamp() AT TIME ZONE 'Africa/Lagos')::date-1)::text ELSE (clock_timestamp() AT TIME ZONE 'Africa/Lagos')::date::text END");
      const fields = { title: 'Synthetic due bill', category: 'Utilities', amount: '1200.00', frequency: 'monthly', firstDue: dueDay, reminderEnabled: true };
      await asUser(owner, () => submit(randomUUID(), 'bill_create', { id, revision: 0, timezone: 'Africa/Lagos', fields }, source('0.75', '1200.00')));
      const occurrence = (await pg.query('SELECT id,revision FROM public.wealth_bill_occurrences WHERE bill_id=$1 AND due_day=$2', [id, dueDay])).rows[0];
      await service(async () => {
        const lease = await claimLease();
        const due = await scalar("SELECT public.quiet_claim_reminder($1,$2,'bill',$3,$4,NULL)", [owner, lease, occurrence.id, occurrence.revision]);
        assert.ok(due);
        await scalar('SELECT public.quiet_finish_reminder($1,$2,$3,$4,$5,NULL)', [owner, lease, due.id, ['push'], []]);
        await releaseLease(lease);
      });
      assert.equal(await scalar("SELECT count(*)::int FROM public.activity_events WHERE entity_id=$1 AND type='reminder_sent'", [occurrence.id]), 1);
      await asUser(owner, () => submit(randomUUID(), 'bill_pay', { id, revision: 1, timezone: 'Africa/Lagos', fields: { occurrenceId: occurrence.id, occurrenceRevision: occurrence.revision, actualAmount: '1200.00' } }, source('0.75', '1200.00')));
      await service(async () => {
        const lease = await claimLease();
        assert.equal(await scalar("SELECT public.quiet_claim_reminder($1,$2,'bill',$3,$4,NULL)", [owner, lease, occurrence.id, occurrence.revision]), null);
        await releaseLease(lease);
      });
    });
  }

  const out = path.join(root, '.preview-test/everyday');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'sql-results.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(`PASS ${evidence.checks.length} SQL scenarios; ${evidence.engine}`);
} finally { await pg.close(); }
