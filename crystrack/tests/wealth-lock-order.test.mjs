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

test('Bills and CSV acquire the shared Wealth owner lock before subsystem locks', () => {
  const migration = read('../src/db/migrations/0048_owner_money_lock_order.sql');
  const bills = functionBody(migration, 'FUNCTION crystrack_bills.lock_owner');
  const csv = functionBody(migration, 'FUNCTION crystrack_csv.lock_owner');

  const billsWealth = bills.indexOf('hashtextextended(u::text,7)');
  const billsLocal = bills.indexOf('hashtextextended(u::text,38)');
  const billsState = bills.indexOf('INSERT INTO crystrack_bills.states');
  assert.ok(billsWealth >= 0 && billsLocal > billsWealth && billsState > billsLocal);

  const csvWealth = csv.indexOf('hashtextextended(u::text,7)');
  const csvLocal = csv.indexOf('hashtextextended(u::text,39)');
  assert.ok(csvWealth >= 0 && csvLocal > csvWealth);
});

test('Money-entry routes and RPCs use the ordered helpers before ledger writes', () => {
  const bills = read('../src/db/migrations/0019_wealth_recurring_bills.sql');
  const csv = read('../src/db/migrations/0020_wealth_csv_statements.sql');
  const dump = read('../src/db/migrations/0045_dump_transactional_filing.sql');

  const billMutate = functionBody(bills, 'FUNCTION public.wealth_bill_mutate');
  assert.ok(billMutate.indexOf('PERFORM crystrack_bills.lock_owner(u)') <
    billMutate.indexOf('INSERT INTO public.money_entries'));

  const csvGuard = functionBody(csv, 'FUNCTION crystrack_csv.guard_entry');
  assert.ok(csvGuard.indexOf('PERFORM crystrack_csv.lock_owner(u)') <
    csvGuard.indexOf('IF TG_OP'));

  const csvImport = functionBody(csv, 'FUNCTION public.wealth_csv_import');
  assert.ok(csvImport.indexOf('PERFORM crystrack_csv.lock_owner(u)') <
    csvImport.indexOf('INSERT INTO public.money_entries'));

  const submit = functionBody(dump, 'FUNCTION crystrack_dump_filing.submit_money_entry');
  assert.ok(submit.indexOf('hashtextextended(p_owner::text, 7)') <
    submit.indexOf('SELECT * INTO target'));

  const directRace = read('../tests/dump-wealth-race-pg17.sh');
  assert.match(directRace, /crystrack_csv\.lock_owner/);
  assert.match(directRace, /INSERT INTO public\.money_entries/);
  assert.doesNotMatch(directRace, /wealth_write_entry/);

  const savingsRemovalPath = new URL('../src/db/migrations/0047_savings_goal_removal.sql', import.meta.url);
  if (fs.existsSync(savingsRemovalPath)) {
    const removal = fs.readFileSync(savingsRemovalPath, 'utf8');
    const remove = functionBody(removal, 'FUNCTION public.remove_savings_goal');
    assert.ok(remove.indexOf('hashtextextended(uid::text,7)') <
      remove.indexOf('UPDATE public.money_entries'));
  }
});
