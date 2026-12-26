import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { assertTarget, localSql } from '../scripts/local-supabase.mjs';
import { DOCKER_SOCKET, PROJECT, localEnvironment } from '../scripts/local-supabase-policy.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function psqlSession(sql) {
  assertTarget();
  return new Promise((resolve, reject) => {
    const child = spawn('docker', [
      '--host', DOCKER_SOCKET, 'exec', '-i', 'supabase_db_' + PROJECT,
      'psql', '-X', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq',
    ], { env: localEnvironment(process.env), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.end(sql);
  });
}

// Report only synthetic SQL diagnostics from the guarded local database.
async function syntheticSql(sql) {
  const result = await psqlSession(sql);
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim();
}

async function waitForWriterLocks(applicationName, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const count = Number(localSql(
      "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING(pid) " +
      "WHERE a.application_name='" + applicationName + "' AND l.locktype='advisory' AND l.granted"
    ));
    if (count >= 2) return;
    await delay(25);
  }
  throw new Error('Writer did not acquire both owner and CSV advisory locks');
}

test('direct money-entry write and funded savings deletion serialize without deadlock', { timeout: 45000 }, async () => {
  const owner = randomUUID();
  const target = randomUUID();
  const firstEntry = randomUUID();
  const secondEntry = randomUUID();
  const claims = "SET LOCAL request.jwt.claims='{\"sub\":\"" + owner + "\",\"role\":\"authenticated\"}';";
  let writerResult;
  let deleteResult;

  // Unique synthetic rows remain only in the disposable local test database.
  try {
    const fixtureOwner = 'f5a50000-0000-4000-8000-000000000001';
    await syntheticSql(
      "INSERT INTO auth.users(id,email) VALUES('" + fixtureOwner + "','" + fixtureOwner + "@fixture.invalid') ON CONFLICT (id) DO NOTHING;"
    );
    const wealthFixture = fs.readFileSync(new URL('../tests/wealth-guards-pg17.sql', import.meta.url), 'utf8');
    await syntheticSql('BEGIN;\n' + wealthFixture + '\nCOMMIT;');

    await syntheticSql(
      "INSERT INTO auth.users(id,email) VALUES('" + owner + "','" + owner + "@example.invalid');" +
      "INSERT INTO profiles(user_id,timezone,scheduling_timezone) VALUES('" + owner + "','Africa/Lagos','Africa/Lagos') ON CONFLICT (user_id) DO UPDATE SET timezone=excluded.timezone,scheduling_timezone=excluded.scheduling_timezone;"
    );

    await syntheticSql(
      "BEGIN; SET LOCAL ROLE authenticated; " + claims +
      "INSERT INTO public.finance_targets(id,user_id,title,target_amount,current_amount) " +
      "VALUES('" + target + "',auth.uid(),'Owner-lock race',10000,0);" +
      "INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,target_id) " +
      "VALUES('" + firstEntry + "',auth.uid(),'saving','saving',5000,now(),'Initial savings','Savings','" + target + "');" +
      "COMMIT;"
    );

    await syntheticSql(
      "DROP TRIGGER IF EXISTS ct_assert_reversed ON public.finance_targets;" +
      "CREATE OR REPLACE FUNCTION public.ct_assert_reversed() RETURNS trigger LANGUAGE plpgsql AS $$ " +
      "BEGIN IF OLD.current_amount IS DISTINCT FROM 0 THEN " +
      "RAISE EXCEPTION 'Funded target was not reversed before delete: %',OLD.current_amount; " +
      "END IF; RETURN OLD; END $$;" +
      "CREATE TRIGGER ct_assert_reversed BEFORE DELETE ON public.finance_targets " +
      "FOR EACH ROW WHEN (OLD.id='" + target + "'::uuid) " +
      "EXECUTE FUNCTION public.ct_assert_reversed();"
    );

    const writerSql =
      "BEGIN; " + claims +
      "SET LOCAL application_name='ct-lock-writer'; " +
      "SELECT crystrack_csv.lock_owner('" + owner + "'); " +
      "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout='20s'; " +
      "DO $$ BEGIN " +
      "FOR attempt IN 1..400 LOOP " +
      "IF EXISTS (SELECT FROM pg_locks WHERE NOT granted " +
      "AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) THEN RETURN; END IF; " +
      "PERFORM pg_sleep(.025); END LOOP; " +
      "RAISE EXCEPTION 'Savings deletion did not wait on the owner lock'; END $$; " +
      "INSERT INTO public.money_entries(id,user_id,type,flow_kind,amount,date,source,category,target_id) " +
      "VALUES('" + secondEntry + "',auth.uid(),'saving','saving',1200,now()," +
      "'Concurrent REST savings','Savings','" + target + "'); COMMIT;";

    const writerPromise = psqlSession(writerSql);
    await waitForWriterLocks('ct-lock-writer');

    const deleteSql =
      "BEGIN; " + claims +
      "SET LOCAL application_name='ct-lock-delete'; " +
      "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout='25s'; " +
      "DELETE FROM public.savings_goal_removals WHERE id='" + target + "'; COMMIT;";
    const deletePromise = psqlSession(deleteSql);

    [writerResult, deleteResult] = await Promise.all([writerPromise, deletePromise]);
    assert.equal(writerResult.code, 0, writerResult.stderr);
    assert.equal(deleteResult.code, 0, deleteResult.stderr);

    const summary = JSON.parse(localSql(
      "SELECT jsonb_build_object(" +
      "'targetExists',EXISTS(SELECT FROM public.finance_targets WHERE id='" + target + "')," +
      "'entries',(SELECT count(*) FROM public.money_entries WHERE id IN('" + firstEntry + "','" + secondEntry + "'))," +
      "'linked',(SELECT count(*) FROM public.money_entries WHERE id IN('" + firstEntry + "','" + secondEntry + "') AND target_id IS NOT NULL)," +
      "'amount',(SELECT sum(amount) FROM public.money_entries WHERE id IN('" + firstEntry + "','" + secondEntry + "'))," +
      "'events',(SELECT count(*) FROM public.activity_events WHERE type='finance_entry' AND entity_id IN('" + firstEntry + "','" + secondEntry + "'))" +
      ")::text"
    ));
    assert.equal(summary.targetExists, false);
    assert.equal(Number(summary.entries), 2);
    assert.equal(Number(summary.linked), 0);
    assert.equal(Number(summary.amount), 6200);
    assert.equal(Number(summary.events), 2);
  } finally {
    await syntheticSql(
      "DROP TRIGGER IF EXISTS ct_assert_reversed ON public.finance_targets;" +
      "DROP FUNCTION IF EXISTS public.ct_assert_reversed();"
    );
  }
});
