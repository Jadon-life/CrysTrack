import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

function functionBody(sql, signature) {
  const start = sql.indexOf(signature);
  assert.notEqual(start, -1, 'Missing SQL function: ' + signature);
  const marker = sql.indexOf('AS $$', start);
  assert.notEqual(marker, -1, 'Missing function body: ' + signature);
  const end = sql.indexOf('$$;', marker + 5);
  assert.notEqual(end, -1, 'Unterminated function body: ' + signature);
  return sql.slice(marker + 5, end);
}

test('funded savings deletion takes the shared owner lock before ledger rows', () => {
  const migration = read('../src/db/migrations/0048_owner_money_lock_order.sql');
  const removalMigration = read('../src/db/migrations/0047_savings_goal_removal.sql');
  const bills = functionBody(migration, 'FUNCTION crystrack_bills.lock_owner');
  const csv = functionBody(migration, 'FUNCTION crystrack_csv.lock_owner');
  const remove = functionBody(removalMigration, 'FUNCTION public.remove_savings_goal');

  assert.ok(bills.indexOf('hashtextextended(u::text,7)') <
    bills.indexOf('hashtextextended(u::text,38)'));
  assert.ok(csv.indexOf('hashtextextended(u::text,7)') <
    csv.indexOf('hashtextextended(u::text,39)'));
  assert.ok(remove.indexOf('hashtextextended(uid::text,7)') <
    remove.indexOf('UPDATE public.money_entries'));
});

test('CSV direct-entry and import guards use the global owner-lock helper', () => {
  const csv = read('../src/db/migrations/0020_wealth_csv_statements.sql');
  const guard = functionBody(csv, 'FUNCTION crystrack_csv.guard_entry');
  const importer = functionBody(csv, 'FUNCTION public.wealth_csv_import');
  const bill = read('../src/db/migrations/0019_wealth_recurring_bills.sql');
  const billMutate = functionBody(bill, 'FUNCTION public.wealth_bill_mutate');

  assert.ok(guard.indexOf('PERFORM crystrack_csv.lock_owner(u)') <
    guard.indexOf('IF TG_OP'));
  assert.ok(importer.indexOf('PERFORM crystrack_csv.lock_owner(u)') <
    importer.indexOf('INSERT INTO public.money_entries'));
  assert.ok(billMutate.indexOf('PERFORM crystrack_bills.lock_owner(u)') <
    billMutate.indexOf('INSERT INTO public.money_entries'));
});


test('funded deletion race harness covers a direct money-entry writer', () => {
  const race = read('../tests/savings-delete-lock-race-pg17.sh');
  assert.match(race, /crystrack_csv\.lock_owner/);
  assert.match(race, /INSERT INTO public\.money_entries/);
  assert.match(race, /DELETE FROM public\.savings_goal_removals/);
  assert.match(race, /Funded target was not reversed before delete/);
});
