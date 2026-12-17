import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { localSql, readLocalKeys } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
async function account() {
  const client = createClient(keys.NEXT_PUBLIC_SUPABASE_URL, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.signUp({ email: `finance-entry-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!' });
  assert.equal(error, null);
  assert.ok(data.session);
  return { client, id: data.user.id };
}
const input = (flow, amount, target = null) => ({ p_request_id: randomUUID(), p_flow: flow,
  p_amount: amount, p_date: '2026-11-20T18:00:00Z', p_target_id: target,
  p_source: null, p_category: null, p_note: null });
const submit = (actor, args) => actor.client.rpc('finance_entry_submit', args);

test('manual finance commits once, uses exact balances and rolls back a failed linked write', async () => {
  const [owner, other] = await Promise.all([account(), account()]);
  const target = randomUUID();
  const overflow = randomUUID();
  localSql(`INSERT INTO public.finance_targets(id,user_id,title,target_amount,current_amount)
    VALUES ('${target}','${owner.id}','Synthetic target',5,0);`);

  const save = input('saving', '0.30', target);
  const duplicate = await Promise.all([submit(owner, save), submit(owner, save)]);
  assert.ok(duplicate.every(result => !result.error));
  assert.deepEqual(duplicate.map(result => result.data.replayed).sort(), [false, true]);
  assert.equal(localSql(`SELECT current_amount FROM public.finance_targets WHERE id='${target}'`), '0.30');
  assert.equal(localSql(`SELECT count(*) FROM public.activity_events WHERE entity_id='${save.p_request_id}'`), '1');
  assert.equal((await submit(owner, { ...save, p_amount: '0.31' })).error?.code, 'PT409');

  assert.equal((await submit(owner, input('savings_release', '0.01'))).error?.code, 'PT422');
  assert.equal((await submit(owner, input('saving', '0.30'))).error, null);
  const releases = [input('savings_release', '0.30'), input('savings_release', '0.30')];
  const results = await Promise.all(releases.map(args => submit(owner, args)));
  assert.equal(results.filter(result => !result.error).length, 1);
  assert.equal(results.find(result => result.error).error.code, 'PT422');
  const winner = releases[results.findIndex(result => !result.error)];
  assert.equal((await submit(owner, winner)).data.replayed, true);
  assert.equal(localSql(`SELECT current_amount FROM public.finance_targets WHERE id='${target}'`), '0.30');
  const linkedRelease = input('savings_release', '0.30', target);
  assert.equal((await submit(owner, linkedRelease)).error, null);
  assert.equal((await submit(owner, linkedRelease)).data.replayed, true);
  assert.equal(localSql(`SELECT current_amount FROM public.finance_targets WHERE id='${target}'`), '0.00');
  assert.equal((await submit(owner, input('savings_release', '0.01', target))).error?.code, 'PT422');
  assert.equal((await submit(other, input('saving', '0.30', target))).error?.code, 'PT404');
  assert.equal((await submit(other, save)).error?.code, 'PT404');
  assert.equal((await submit(owner, input('expense', '0.001'))).error?.code, '22023');

  localSql(`INSERT INTO public.finance_targets(id,user_id,title,target_amount,current_amount)
    VALUES ('${overflow}','${owner.id}','Synthetic overflow',9999999999.99,9999999999.99);`);
  const rejected = input('saving', '0.01', overflow);
  assert.equal((await submit(owner, rejected)).error?.code, '22003');
  assert.equal(localSql(`SELECT (SELECT count(*) FROM public.money_entries WHERE id='${rejected.p_request_id}'),
    (SELECT count(*) FROM public.activity_events WHERE entity_id='${rejected.p_request_id}'),
    (SELECT count(*) FROM crystrack_finance_write.receipts WHERE request_id='${rejected.p_request_id}'),
    (SELECT current_amount FROM public.finance_targets WHERE id='${overflow}')`), '0|0|0|9999999999.99');
});

test('legacy ledger links preserve owner binding and same-owner unlink behavior', async () => {
  const [owner, other] = await Promise.all([account(), account()]);
  const debt = randomUUID(), flow = randomUUID(), entry = randomUUID();
  localSql(`INSERT INTO wealth_debts(id,user_id,kind,counterparty,original_amount,outstanding_amount)
    VALUES('${debt}','${other.id}','liability','Synthetic lender',8.50,8.50);
    INSERT INTO wealth_expected_flows(id,user_id,direction,title,amount_min)
    VALUES('${flow}','${other.id}','income','Synthetic forecast',8.50);`);
  for (const [column,id] of [['debt_id',debt], ['expected_flow_id',flow]]) {
    assert.throws(() => localSql(`INSERT INTO money_entries(user_id,type,amount,${column}) VALUES('${owner.id}','expense',8.50,'${id}')`), /docker/);
    assert.equal((await owner.client.from('money_entries').insert({
      user_id: owner.id, type: 'expense', flow_kind: 'expense', amount: '8.50', [column]: id,
    })).error?.code, '42501');
  }
  localSql(`INSERT INTO money_entries(id,user_id,type,amount,expected_flow_id)
    VALUES('${entry}','${other.id}','income',8.50,'${flow}');
    DELETE FROM wealth_expected_flows WHERE id='${flow}';`);
  assert.equal(localSql(`SELECT user_id, expected_flow_id IS NULL FROM public.money_entries WHERE id='${entry}'`), `${other.id}|t`);
});
