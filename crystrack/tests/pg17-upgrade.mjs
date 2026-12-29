// Only a freshly started, guarded local Supabase stack. No connection string,
// production dumps, hosted clients or reset/drop paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertTarget, docker, ROOT } from '../scripts/local-supabase.mjs';
import { PROJECT } from '../scripts/local-supabase-policy.mjs';

const historical = 'cccdb56edb14463030a9ce9b2aed8fbcd07579a3';
const directory = 'src/db/migrations';
const file = name => readFileSync(new URL(name, import.meta.url), 'utf8');

function psql(statement, expectedFailure) {
  assertTarget();
  const result = docker(['exec', '-i', 'supabase_db_' + PROJECT, 'psql', '-X',
    '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq'],
    'SET search_path=public,extensions;\n' + statement, true);
  if (expectedFailure) {
    assert.equal(result.status, 3, 'expected a PostgreSQL script error');
    assert.match(result.stderr, expectedFailure);
  } else {
    assert.equal(result.status, 0, result.stderr.slice(-2000));
  }
  return result.stdout.trim();
}

function baseline(weekly) {
  // The September replacement tree omitted earlier production migrations.
  // Recover the full legacy Wealth guards and bill FK from the pinned tree.
  const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  const legacy = git(['ls-tree', '--name-only', '--full-tree', historical + ':crystrack/' + directory]);
  const migrations = new Map();
  for (const name of readdirSync(ROOT + '/' + directory)) {
    if (!/^\d{4}_.*\.sql$/.test(name)) continue;
    const id = Number(name.slice(0,4));
    if (id > 56) continue;
    assert.ok(!migrations.has(id), 'duplicate migration ' + id);
    migrations.set(id, file('../' + directory + '/' + name));
  }
  for (const name of legacy.trim().split('\n')) {
    const id = Number(name.slice(0,4));
    if (id >= 6 && id <= 10) migrations.set(id, git(['show', historical + ':crystrack/' + directory + '/' + name]));
  }
  if (!weekly) migrations.delete(32);
  return migrations;
}

export function rehearse(sql, weekly) {
  const version = sql('SHOW server_version_num;');
  assert.match(version, /^17\d{4}$/);
  assert.equal(sql("SELECT to_regclass('public.profiles') IS NULL AND NOT EXISTS(SELECT FROM auth.users);"), 't',
    'Requires a fresh, empty synthetic stack');
  const migrations = baseline(weekly);
  const apply = id => {
    assert.ok(migrations.has(id), 'missing migration ' + id);
    sql(migrations.get(id));
  };
  for (let id=0; id<=50; id++) {
    if (id===11 || id===12 || (id===32 && !weekly) || (id>34 && id<45)) continue;
    // 0033 revokes privileges on two historical repair snapshots. Only the
    // empty table shapes are required. Never load original backup contents.
    if (id===33) sql(`
      CREATE TABLE public.repair_backup_task_occurrences_20260818 (LIKE public.task_occurrences);
      CREATE TABLE public.repair_backup_task_schedules_20260818 (LIKE public.task_schedules);`);
    apply(id);
  }
  const weeklyExists = () => sql("SELECT to_regprocedure('public.wealth_overview_week_read()') IS NOT NULL;");
  assert.equal(weeklyExists(), weekly ? 't' : 'f');
  console.log('PostgreSQL', version, 'through 0050, weekly reader', weekly ? 'present' : 'absent');

  sql(`BEGIN;
    INSERT INTO auth.users(id,email) VALUES
      ('fa000000-0000-4000-8000-000000000001','upgrade-a@example.invalid'),
      ('fa000000-0000-4000-8000-000000000002','upgrade-b@example.invalid');
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claims='{"sub":"fa000000-0000-4000-8000-000000000001","role":"authenticated"}';
    INSERT INTO finance_targets(id,user_id,title,target_amount,current_amount)
      VALUES ('fa000000-0000-4000-8000-000000000003',auth.uid(),'Books',5000,0);
    SELECT wealth_write_entry(NULL,'{"flowKind":"saving","amount":1000.25}');
    SELECT allocate_general_savings('fa000000-0000-4000-8000-000000000003',800.25,
      'fa000000-0000-4000-8000-000000000004');
    COMMIT;`);

  const readers = 'FROM pg_proc WHERE pronamespace=\'public\'::regnamespace AND proname IN ' +
    "('wealth_overview_read','wealth_overview_week_read','wealth_budget_month','allocate_general_savings')";
  const settings = () => sql(`SELECT jsonb_agg(jsonb_build_array(oid,proowner,proacl,prosecdef,proconfig,provolatile)
    ORDER BY oid) ${readers};`);
  const definitions = () => sql(`SELECT jsonb_agg(pg_get_functiondef(oid) ORDER BY oid) ${readers};`);
  const data = () => sql(`SELECT jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(m)-'entry_origin' ORDER BY id) FROM money_entries m),
    (SELECT jsonb_agg(t ORDER BY id) FROM finance_targets t),
    (SELECT jsonb_agg(a ORDER BY id) FROM savings_goal_allocation_requests a));`);
  const grants=settings(), original=definitions(), rows=data();
  assert.equal(JSON.parse(grants).length,weekly ? 4 : 3);
  assert.equal(sql(`SELECT bool_and(has_function_privilege('authenticated',oid,'EXECUTE')
    AND NOT has_function_privilege('anon',oid,'EXECUTE')) ${readers};`),'t');

  // Fail late in 0051 after earlier readers have been rewritten. Use the
  // exact migration, then inspect the rollback from another connection.
  const allocation = 'public.allocate_general_savings(uuid,numeric,uuid)';
  const definition = sql(`SELECT pg_get_functiondef(to_regprocedure('${allocation}'));`);
  sql(`ALTER FUNCTION ${allocation} RENAME TO unavailable_allocation;`);
  sql(migrations.get(51), /Missing or incompatible ledger reader public.allocate_general_savings/);
  sql('ALTER FUNCTION public.unavailable_allocation(uuid,numeric,uuid) RENAME TO allocate_general_savings;');
  assert.equal(definitions(), original);
  const drift = definition.replace('IF uid IS NULL THEN', 'IF uid IS NULL OR false THEN');
  assert.notEqual(drift, definition);
  sql(drift);
  sql(migrations.get(51), /Review installed ledger reader public.allocate_general_savings/);
  assert.equal(sql("SELECT to_regclass('crystrack_overview.active_entries') IS NULL;"),'t');
  assert.equal(sql(`SELECT pg_get_functiondef(to_regprocedure('${allocation}'));`),drift);
  sql(definition);
  assert.equal(definitions(),original);
  if (weekly) {
    sql('ALTER FUNCTION public.wealth_overview_week_read() SECURITY INVOKER;');
    sql(migrations.get(51), /Review installed ledger reader public.wealth_overview_week_read/);
    sql('ALTER FUNCTION public.wealth_overview_week_read() SECURITY DEFINER;');
    assert.equal(definitions(),original);
    console.log('PASS incompatible optional reader rejected');
  }
  assert.equal(settings(),grants);
  assert.equal(data(),rows);
  console.log('PASS missing required reader, unexpected body and transactional rollback');

  for (let id=51; id<=56; id++) {
    apply(id);
    console.log('Committed',String(id).padStart(4,'0'));
  }
  assert.equal(settings(),grants);
  assert.equal(weeklyExists(), weekly ? 't' : 'f');
  assert.equal(data(),rows);
  sql(file('./pg17-upgrade.sql'));
  sql(file('./wealth-integrity.sql'));
  console.log('PASS preserved records, reader permissions, RLS, triggers, receipts, financial reconciliation');
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  assert.equal(process.env.CRYSTRACK_MIGRATION_REHEARSAL,'0050');
  assert.ok(['present','absent'].includes(process.argv[2]));
  rehearse(psql,process.argv[2]==='present');
}
