import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { localSql, readLocalKeys } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
async function account() {
  const client = createClient(keys.NEXT_PUBLIC_SUPABASE_URL, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.signUp({ email: `filing-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!' });
  assert.equal(error, null);
  assert.ok(data.session);
  const id = data.user.id;
  localSql(`INSERT INTO public.profiles(user_id,display_name,timezone) VALUES ('${id}','Filing fixture','Africa/Lagos')
    ON CONFLICT (user_id) DO UPDATE SET timezone='Africa/Lagos';`);
  return { client, id };
}

async function capture(owner, kind, extra = {}) {
  const { data, error } = await owner.client.rpc('dump_capture_submit', {
    p_request_id: randomUUID(), p_text: 'Synthetic filing', p_source: 'manual_dump', p_captured_at: null, p_timezone: 'Africa/Lagos',
    p_proposals: [{ position: 0, raw_segment: 'Synthetic filing', title: 'Synthetic filing', proposed_type: kind,
      confidence: 0.9, date_certainty: 'unknown', reasons: [], extracted: {}, status: 'proposed', ...extra }],
  });
  assert.equal(error, null);
  return data.items[0].id;
}
const file = (actor, id, edits = {}) => actor.client.rpc('dump_item_file', { p_id: id, p_input: { action: 'confirm', ...edits } });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

test('all supported filing destinations commit and return the original receipt on retry', async () => {
  const owner = await account();
  const scenarios = [
    ['expense', 'money_entry', { amount: 0.31, currency: 'NGN', extracted: { category: 'printing' } }],
    ['income', 'money_entry', { amount: 12.34 }],
    ['goal', 'savings_contribution', { amount: 9.87, extracted: { category: 'savings' } }],
    ['goal', 'goal', { extracted: { frequency: 'weekly', weekday: 4 } }],
    ['task', 'task', { extracted: { frequency: 'daily' } }],
    ['task', 'task', { event_date: today, date_certainty: 'confirmed' }],
    ['assignment', 'assignment', { event_date: today, date_certainty: 'confirmed' }],
    ['assignment', 'dump_item_watchlist', { event_date: today, date_certainty: 'tentative' }],
    ['note', 'note', {}],
    ['bill', 'wealth_recurring_bill', { amount: 124.32, event_date: today, date_certainty: 'confirmed',
      extracted: { wealthCategory: 'Utilities', frequency: 'monthly' } }],
    ['budget', 'wealth_monthly_budget', { amount: 74.42, extracted: { wealthCategory: 'Food' } }],
    ['expected', 'wealth_expected_flow', { amount: 12.53, extracted: { direction: 'expense' } }],
    ['debt', 'wealth_debt', { amount: 42.67, extracted: { counterparty: 'Synthetic person', debtKind: 'liability' } }],
  ];
  for (const [kind, destination, extra] of scenarios) {
    const id = await capture(owner, kind, extra);
    const committed = await file(owner, id);
    assert.equal(committed.error, null, `${kind} ${JSON.stringify(committed.error)}`);
    assert.equal(committed.data.item.created_record_type, destination);
    const replay = await file(owner, id);
    assert.equal(replay.data.replayed, true);
    assert.equal(replay.data.item.created_record_id, committed.data.item.created_record_id);
    if (destination === 'dump_item_watchlist') {
      const firm = await file(owner, id, { eventDate: today, dateCertainty: 'confirmed' });
      assert.equal(firm.error, null, JSON.stringify(firm.error));
      assert.equal(firm.data.item.created_record_type, 'assignment');
      assert.equal((await file(owner, id, { eventDate: today, dateCertainty: 'confirmed' })).data.replayed, true);
    }
  }
  assert.equal(localSql(`SELECT current_amount FROM public.finance_targets WHERE user_id='${owner.id}'`), '9.87');
  assert.equal(localSql(`SELECT count(*) FROM public.activity_events WHERE user_id='${owner.id}' AND type='finance_entry'`), '3');
});

test('Dump bill without a confirmed schedule leaves no commitment, correction or receipt', async () => {
  const owner = await account();
  const bill = await capture(owner, 'bill', { amount: '18.30', event_date: today, date_certainty: 'tentative' });
  for (const edits of [{ frequency: 'monthly' }, { dateCertainty: 'confirmed' }]) {
    assert.equal((await file(owner, bill, edits)).error?.code, 'PT400');
    assert.equal(localSql(`SELECT status,
      (SELECT count(*) FROM public.wealth_recurring_bills WHERE id='${bill}'),
      (SELECT count(*) FROM public.wealth_bill_occurrences WHERE bill_id='${bill}'),
      (SELECT count(*) FROM public.dump_corrections WHERE dump_item_id='${bill}'),
      (SELECT count(*) FROM crystrack_dump_filing.receipts WHERE item_id='${bill}')
      FROM public.dump_items WHERE id='${bill}'`), 'proposed|0|0|0|0');
  }
  const corrected = await file(owner, bill, { dateCertainty: 'confirmed', frequency: 'monthly' });
  assert.equal(corrected.error, null);
  assert.equal(corrected.data.item.created_record_type, 'wealth_recurring_bill');
});

test('filing rejects foreign and changed submissions, and serializes a bulk cancellation', async () => {
  const [owner, other] = await Promise.all([account(), account()]);
  const id = await capture(owner, 'expense', { amount: 1.97 });
  assert.equal((await file(other, id)).error?.code, 'PT404');
  const results = await Promise.all([file(owner, id), file(owner, id, { amount: 1.98 })]);
  assert.equal(results.filter(result => !result.error).length, 1);
  assert.equal(results.find(result => result.error).error.code, 'PT409');
  assert.equal(localSql(`SELECT count(*) FROM public.money_entries WHERE id='${id}'`), '1');
  const race = await capture(owner, 'expense', { amount: 2.68 });
  const cancel = (actor, ids) => actor.client.rpc('dump_items_cancel', { p_ids: ids });
  assert.equal((await cancel(other, [race])).error?.code, 'PT404');
  assert.equal((await cancel(owner, [id, race])).error?.code, 'PT409');
  assert.equal(localSql(`SELECT status FROM public.dump_items WHERE id='${race}'`), 'proposed');
  const [confirmed, cancelled] = await Promise.all([file(owner, race), cancel(owner, [race, race])]);
  assert.notEqual(Boolean(confirmed.error), Boolean(cancelled.error));
  assert.equal((confirmed.error ?? cancelled.error).code, 'PT409');
  assert.equal(localSql(`SELECT count(*) FROM public.money_entries WHERE id='${race}'`), confirmed.data ? '1' : '0');
  const fractional = await capture(owner, 'expense', { amount: 2 });
  assert.equal((await file(owner, fractional, { amount: 2.001 })).error?.code, '22023');
  assert.equal(localSql(`SELECT status FROM public.dump_items WHERE id='${fractional}'`), 'proposed');
});

test('finance and Dump RPCs expose only authenticated execution and keep receipt tables private', () => {
  const functions = [
    'public.finance_entry_submit(uuid,text,numeric,timestamptz,text,text,text,uuid)',
    'public.dump_capture_submit(uuid,text,text,timestamptz,text,jsonb)',
    'public.dump_item_file(uuid,jsonb)',
    'public.dump_items_cancel(uuid[])',
  ];
  for (const signature of functions) {
    assert.equal(localSql(`SELECT prosecdef, proconfig @> ARRAY['search_path=""'],
      has_function_privilege('authenticated',oid,'EXECUTE'),
      has_function_privilege('anon',oid,'EXECUTE'), has_function_privilege('service_role',oid,'EXECUTE')
      FROM pg_proc WHERE oid='${signature}'::regprocedure`), 't|t|t|f|f');
  }
  for (const table of ['crystrack_finance_write.receipts', 'crystrack_dump_filing.receipts']) {
    assert.equal(localSql(`SELECT relrowsecurity, has_table_privilege('authenticated',oid,'SELECT'),
      has_table_privilege('authenticated',oid,'INSERT') FROM pg_class WHERE oid='${table}'::regclass`), 't|f|f');
  }
});

test('manual release and a concurrent Dump contribution settle exactly once on the same target', async () => {
  const owner = await account();
  const first = await capture(owner, 'goal', { amount: '0.60', extracted: { category: 'savings' } });
  assert.equal((await file(owner, first)).error, null);
  const target = localSql(`SELECT id FROM public.finance_targets WHERE user_id='${owner.id}'`);
  const contribution = await capture(owner, 'goal', { amount: '0.27', extracted: { category: 'savings' } });
  const releaseArgs = { p_request_id: randomUUID(), p_flow: 'savings_release',
    p_amount: '0.51', p_date: null, p_source: null, p_category: null, p_note: null, p_target_id: target };
  const release = () => owner.client.rpc('finance_entry_submit', releaseArgs);
  const [filed, released] = await Promise.all([file(owner, contribution), release()]);
  assert.equal(filed.error, null);
  assert.equal(released.error, null);
  assert.equal((await file(owner, contribution)).data.replayed, true);
  assert.equal((await release()).data.replayed, true);
  assert.equal(localSql(`SELECT current_amount, (SELECT count(*) FROM public.money_entries WHERE target_id='${target}'),
    (SELECT count(*) FROM public.activity_events WHERE entity_id IN ('${first}','${contribution}','${releaseArgs.p_request_id}'))
    FROM public.finance_targets WHERE id='${target}'`), '0.36|3|3');
});

test('Dump ownership and lifecycle fields cannot be written directly', async () => {
  const [owner, other] = await Promise.all([account(), account()]);
  const item = await capture(owner, 'note');
  const foreignItem = await capture(other, 'note');
  assert.equal((await owner.client.from('dump_items').update({ status: 'confirmed' }).eq('id', item)).error?.code, '42501');
  assert.equal((await owner.client.from('dump_items').delete().eq('id', item)).error?.code, '42501');
  assert.equal((await owner.client.from('dump_corrections').insert({
    dump_item_id: foreignItem, user_id: owner.id, proposed_type: 'note', corrected_type: 'task',
  })).error?.code, '42501');
  assert.equal((await owner.client.from('dump_shadow_scores').insert({
    dump_item_id: foreignItem, user_id: owner.id, live_version: 'synthetic', shadow_version: 'synthetic',
    live_type_correct: false, shadow_type_correct: false, live_fully_correct: false, shadow_fully_correct: false,
  })).error?.code, '23503');
  assert.equal((await owner.client.from('dump_model_state')
    .insert({ user_id: owner.id, live_version: 'candidate-r24-2026-12' })).error?.code, '23514');
  assert.equal(localSql(`SELECT status FROM public.dump_items WHERE id='${item}'`), 'proposed');
});

test('failure after destination write rolls back ledger, target, activity, confirmation and receipts', async () => {
  const owner = await account();
  const id = await capture(owner, 'goal', { amount: 20, extracted: { category: 'savings' } });
  const name = `synthetic_filing_${id.replaceAll('-', '')}`;
  localSql(`CREATE FUNCTION crystrack_dump_filing.${name}() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS
    $$BEGIN IF NEW.item_id='${id}' THEN RAISE EXCEPTION 'Synthetic receipt failure'; END IF; RETURN NEW; END$$;
    CREATE TRIGGER ${name} BEFORE INSERT ON crystrack_dump_filing.receipts FOR EACH ROW EXECUTE FUNCTION crystrack_dump_filing.${name}();`);
  try {
    assert.ok((await file(owner, id)).error);
    assert.equal(localSql(`SELECT status FROM public.dump_items WHERE id='${id}'`), 'proposed');
    assert.equal(localSql(`SELECT (SELECT count(*) FROM public.money_entries WHERE id='${id}'),
      (SELECT count(*) FROM public.finance_targets WHERE user_id='${owner.id}'),
      (SELECT count(*) FROM public.activity_events WHERE entity_id='${id}'),
      (SELECT count(*) FROM crystrack_finance_write.receipts WHERE request_id='${id}')`), '0|0|0|0');
  } finally {
    localSql(`DROP TRIGGER ${name} ON crystrack_dump_filing.receipts; DROP FUNCTION crystrack_dump_filing.${name}();`);
  }
  assert.equal((await file(owner, id)).error, null);
  const target = localSql(`SELECT id FROM public.finance_targets WHERE user_id='${owner.id}'`);
  assert.ok((await owner.client.from('finance_targets').update({ current_amount: 100 }).eq('id', target)).error);
  assert.ok((await owner.client.from('money_entries').insert({ user_id: owner.id, type: 'saving', amount: 100 })).error);
  assert.ok((await owner.client.from('money_entries').delete().eq('id', id)).error);
  assert.ok((await owner.client.rpc('adjust_target', { target_uuid: target, amount_delta: 100 })).error);
  const refused = await owner.client.rpc('finance_entry_submit', { p_request_id: randomUUID(), p_flow: 'savings_release',
    p_amount: '20.01', p_date: null, p_source: null, p_category: null, p_note: null, p_target_id: target });
  assert.equal(refused.error?.code, 'PT422');
});
