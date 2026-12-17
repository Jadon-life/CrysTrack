import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { localSql, readLocalKeys } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
async function account() {
  const client = createClient(keys.NEXT_PUBLIC_SUPABASE_URL, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signUp({ email: `commitment-${randomUUID()}@example.invalid`, password: randomUUID() + 'Aa1!' });
  assert.equal(error, null);
  assert.ok(data.session);
  return { client, id: data.user.id };
}
const submit = (account, operation, input, id = randomUUID()) => account.client.rpc('wealth_commitment_submit',
  { p_request_id: id, p_operation: operation, p_input: input });
const debt = { kind: 'liability', counterparty: 'Synthetic lender', amount: '1.20', movement: 'existing' };
const forecast = { direction: 'expense', title: 'Synthetic bill estimate', amount: '1.00', amountMax: '2.00', frequency: 'one_off' };

test('declarations have no cash effect; loans and repayments commit exact balances and replay once', async () => {
  const [owner, foreign] = await Promise.all([account(), account()]);
  const id = randomUUID();
  const created = await submit(owner, 'debt_create', debt, id);
  assert.equal(created.error, null);
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE debt_id='${id}'`), '0');
  assert.equal((await submit(owner,'debt_create',{...debt, amount:'1.2'},id)).data.replayed, true);
  assert.equal((await submit(owner,'debt_create',{ ...debt,movement:'new' },id)).error.code,'PT409');
  const borrowed = randomUUID(), lent = randomUUID();
  assert.equal((await submit(owner,'debt_create',{...debt,movement:'new'},borrowed)).error,null);
  assert.equal((await submit(owner,'debt_create',{...debt,kind:'receivable',movement:'new'},lent)).error,null);
  assert.equal(localSql(`SELECT string_agg(flow_kind || ':' || amount,',' ORDER BY flow_kind) FROM money_entries WHERE id IN ('${borrowed}','${lent}')`), 'borrow:1.20,lend:1.20');
  assert.equal((await submit(foreign,'debt_repay',{id,amount:'0.40'})).error.code,'PT404');
  assert.equal((await submit(owner,'debt_repay',{id,amount:'0.401'})).error.code,'22023');
  const requestId = randomUUID();
  const results = await Promise.all([submit(owner,'debt_repay',{id,amount:'0.70'},requestId),
    submit(owner,'debt_repay',{id,amount:'0.70'},requestId)]);
  assert.ok(results.every(r => !r.error));
  assert.equal(results.filter(r => r.data?.replayed).length,1);
  assert.equal(localSql(`SELECT outstanding_amount FROM wealth_debts WHERE id='${id}'`),'0.50');
  assert.equal(localSql(`SELECT count(*),sum(amount) FROM money_entries WHERE debt_id='${id}'`),'1|0.70');
  const last = await Promise.all([submit(owner,'debt_repay',{id,amount:'0.50'}),
    submit(owner,'debt_repay',{id,amount:'0.50'})]);
  assert.equal(last.find(r => r.data)?.data.record.status,'settled');
  assert.equal(last.find(r => r.error)?.error.code,'PT422');
  assert.equal((await submit(owner,'debt_repay',{id,amount:'0.70'},requestId)).data.replayed,true);
});

test('forecast confirmation replays and survives a failed receipt write without mixed effects', async () => {
  const [owner, foreign] = await Promise.all([account(), account()]);
  const id = randomUUID(), request = randomUUID();
  const creates = await Promise.all([
    submit(owner,'expected_create',forecast,id), submit(owner,'expected_create',forecast,id),
  ]);
  assert.ok(creates.every(r => !r.error));
  assert.equal(creates.filter(r => r.data.replayed).length,1);
  assert.equal((await submit(owner,'expected_create',{...forecast,direction:'income'},id)).error.code,'PT409');
  assert.equal((await submit(foreign,'expected_confirm',{id,amount:'0.10'})).error.code,'PT404');
  const functionName = 'receipt_test_' + request.replaceAll('-', '');
  localSql(`CREATE FUNCTION crystrack_finance_write.${functionName}() RETURNS trigger LANGUAGE plpgsql AS
    $$BEGIN IF NEW.request_id='${request}' THEN RAISE EXCEPTION 'Synthetic receipt failure'; END IF; RETURN NEW; END$$;
    CREATE TRIGGER ${functionName} BEFORE INSERT ON crystrack_finance_write.commitment_receipts
      FOR EACH ROW EXECUTE FUNCTION crystrack_finance_write.${functionName}();`);
  try {
    assert.ok((await submit(owner,'expected_confirm',{id,amount:'3.10'},request)).error);
    assert.equal(localSql(`SELECT status,last_actual_amount IS NULL,(SELECT count(*) FROM money_entries WHERE expected_flow_id='${id}')
      FROM wealth_expected_flows WHERE id='${id}'`), 'active|t|0');
  } finally {
    localSql(`DROP TRIGGER ${functionName} ON crystrack_finance_write.commitment_receipts;
      DROP FUNCTION crystrack_finance_write.${functionName}();`);
  }
  const confirmations = await Promise.all([
    submit(owner,'expected_confirm',{id,amount:'3.10'},request),
    submit(owner,'expected_confirm',{id,amount:'3.10'},request),
  ]);
  assert.ok(confirmations.every(r => !r.error));
  assert.equal(confirmations.filter(r => r.data?.replayed).length,1);
  assert.equal((await submit(owner,'expected_confirm',{id,amount:'3.10'})).error.code,'PT409');
  assert.equal(localSql(`SELECT status,last_actual_amount,(SELECT sum(amount) FROM money_entries WHERE expected_flow_id='${id}')
    FROM wealth_expected_flows WHERE id='${id}'`), 'completed|3.10|3.10');
  assert.equal((await owner.client.from('wealth_expected_flows').update({status:'active'}).eq('id',id)).error.code,'42501');
  assert.equal((await owner.client.from('money_entries').delete().eq('id',request)).error.code,'42501');
});
