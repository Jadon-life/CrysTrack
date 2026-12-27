// Run with node --test tests/dump-filing-security.integration.mjs on guarded local Supabase with 0045.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { localSql, readLocalKeys } from '../scripts/local-supabase.mjs';

test('authenticated PostgREST cannot override the locked Dump reading', async t => {
  const keys = readLocalKeys();
  const client = createClient(keys.NEXT_PUBLIC_SUPABASE_URL, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const { data, error } = await client.auth.signUp({
    email: `filing-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!',
  });
  assert.ifError(error);
  assert.ok(data.session);
  const owner = data.user.id;
  const dump = randomUUID();
  const cards = [];
  function card(type, role, { frame, disposition = 'confirm', amount = null, title = type, ...fields } = {}) {
    const id = randomUUID();
    const semantic = { version: 2, disposition, role, frame: {
      actor: 'owner', ownership: 'self', attributed: false, negative: false, modality: 'actual', ...frame,
    } };
    cards.push({ id, position: cards.length, type, title, amount, extracted: { ...fields, semantic } });
    return id;
  }
  const other = { actor: 'Ada', ownership: 'other' };
  const personal = ['task', 'goal', 'assignment'].map(type => [type, card(type, 'none', { frame: other })]);
  const reported = card('note', 'reported', { frame: { ...other, attributed: true } });
  const task = card('task', 'none');
  const unsafe = [{ attributed: true }, { negative: true }, other,
    ...['planned', 'conditional', 'uncertain'].map(modality => ({ modality }))].map(frame =>
    card('expense', 'expense', { amount: 20, frame }));
  const expense = card('expense', 'expense', { amount: 20 });
  const missing = card('expense', 'expense', { disposition: 'clarify', question: 'Enter the amount in NGN before confirming.' });
  const date = card('task', 'none', { disposition: 'clarify', question: 'Which date applies? Choose a date and type before confirming.' });
  const pending = card('expected', 'expected', { amount: 20, direction: 'income' });
  const blocked = { disposition: 'blocked', amount: 20, question: 'Possible repeated transaction. Verify the original before entering it once in Wealth.' };
  const duplicate = card('expense', 'expense', blocked);
  const duplicateLoan = card('debt', 'origination', blocked);
  const balance = card('debt', 'balance', { ...blocked, question: 'Match the existing debt in Wealth. This must not create another loan.' });
  const loan = card('debt', 'origination', { ...blocked, question: 'Record this loan in Wealth. Dump cannot guarantee a single cash movement on concurrent retries.' });
  const unnamed = card('debt', 'origination', { amount: 20, disposition: 'clarify', question: 'Who is the loan with?' });
  const target = card('goal', 'target', { title: 'Earpiece', category: 'savings_target', frame: { modality: 'planned' },
    disposition: 'clarify', question: 'Enter the savings goal amount in NGN before confirming.' });
  const named = card('goal', 'target', { title: 'Fees', category: 'savings_target', amount: 30000 });
  const deposit = { title: 'Earpiece', category: 'savings', amount: 5000 };
  const saved = card('goal', 'contribution', deposit);
  const maybe = card('goal', 'contribution', { ...deposit, frame: { modality: 'uncertain' } });
  const ambiguous = card('goal', 'contribution', { ...deposit, title: 'Fees' });

  // Only fixture setup and read-back use local SQL. Every filing uses the user's JWT.
  localSql(`BEGIN;
    INSERT INTO public.dumps(id,user_id,raw_text) VALUES ('${dump}','${owner}','Synthetic RPC checks');
    INSERT INTO public.dump_items(id,dump_id,user_id,position,raw_segment,title,proposed_type,confidence,amount,currency,extracted)
      SELECT id,'${dump}','${owner}',position,type,title,type,0.9,amount,'NGN',extracted
      FROM jsonb_to_recordset('${JSON.stringify(cards).replaceAll("'", "''")}'::jsonb)
        AS x(id uuid, position int, type text, title text, amount numeric, extracted jsonb);
    COMMIT;`);
  const file = (id, edits) => client.rpc('dump_item_file', { p_id: id, p_input: { action: 'confirm', ...edits } });
  async function deny(id, edits) {
    const result = await file(id, edits);
    assert.equal(result.error?.code, 'PT400', JSON.stringify({ id, edits, error: result.error }));
  }
  const debt = { correctedType: 'debt', debtKind: 'liability', debtMovement: 'new', counterparty: 'Ada' };
  await t.test('third-party actions, reported speech and evidence tampering', async () => {
    const change = await client.from('dump_items').update({ extracted: {} }).eq('id', reported);
    assert.equal(change.error?.code, '42501');
    for (const [correctedType, id] of personal) {
      await deny(id, { correctedType });
      await deny(reported, { correctedType });
    }
  });
  await t.test('attribution, negation, modality and incompatible financial edits', async () => {
    for (const id of unsafe) await deny(id, { correctedType: 'expense', amount: 10 });
    await deny(expense, { correctedType: 'income' });
    await deny(expense, { correctedType: 'task' });
    await deny(task, { correctedType: 'expense', amount: 20 });
    await deny(task, { correctedType: 'goal', category: 'savings', amount: 20 });
    await deny(pending, { direction: 'expense' });
  });
  await t.test('a type alone cannot resolve questions or override duplicate and debt safeguards', async () => {
    await deny(target, { correctedType: 'goal' });
    await deny(named, { category: 'savings' });
    await deny(maybe, {});
    await deny(saved, { title: 'Fees' });
    await deny(saved, {});
    await deny(date, { correctedType: 'task' });
    await deny(missing, { correctedType: 'expense' });
    await deny(duplicate, { correctedType: 'expense', amount: 21 });
    await deny(duplicateLoan, debt);
    await deny(balance, debt);
    await deny(loan, { ...debt, debtMovement: 'existing' });
    await deny(unnamed, { ...debt, counterparty: undefined });
    assert.equal(localSql(`SELECT count(*) FROM public.dump_items i
      LEFT JOIN crystrack_dump_filing.receipts r ON r.item_id=i.id
      WHERE i.dump_id='${dump}' AND i.status='proposed' AND r.item_id IS NULL;`), String(cards.length));
  });
  await t.test('valid corrections, exact replay, existing debt and both cash directions', async () => {
    for (const [id, edits] of [[reported, {}], [task, { correctedType: 'goal' }],
      [balance, { ...debt, debtMovement: 'existing' }], [loan, { ...debt, debtKind: 'receivable' }], [unnamed, debt]]) {
      const result = await file(id, edits);
      assert.ifError(result.error);
      assert.equal(result.data.item.status, 'confirmed');
    }
    const answer = { correctedType: 'expense', amount: 12.34 };
    const results = await Promise.all([file(missing, answer), file(missing, answer)]);
    for (const result of results) assert.ifError(result.error);
    assert.equal(results.filter(r => r.data.replayed).length, 1);
    assert.equal((await file(missing, { ...answer, amount: 13 })).error?.code, 'PT409');
    assert.equal(localSql(`SELECT count(*), count(*) FILTER (WHERE id='${missing}' AND amount=12.34),
      count(*) FILTER (WHERE debt_id='${loan}' AND flow_kind='lend'), count(*) FILTER (WHERE debt_id='${unnamed}' AND flow_kind='borrow')
      FROM public.money_entries WHERE user_id='${owner}';`), '3|1|1|1');
  });
  await t.test('targets never move money and only a unique owner match receives a deposit once', async () => {
    const answer = { correctedType: 'goal', amount: 50000 };
    for (const [id, edits] of [[named, {}], [target, answer]]) {
      const result = await file(id, edits);
      assert.ifError(result.error);
      assert.equal(result.data.item.created_record_type, 'finance_target');
    }
    assert.equal((await file(target, answer)).data.replayed, true);
    assert.equal(localSql("SELECT count(*) FROM public.finance_targets WHERE user_id='" + owner +
      "' AND current_amount=0 AND target_amount IN (30000,50000);"), '2');
    // Use the owner session here too. The Wealth guard rejects unbound SQL.
    const second = await client.from('finance_targets').insert({user_id:owner,title:'fees',target_amount:123});
    assert.ifError(second.error);
    await deny(ambiguous, {});
    const results = await Promise.all([file(saved, {}), file(saved, {})]);
    for (const result of results) assert.ifError(result.error);
    assert.equal(results.filter(r => r.data.replayed).length, 1);
    assert.equal((await file(saved, { amount: 6000 })).error?.code, 'PT409');
    assert.equal(localSql("SELECT count(*),sum(amount),sum(t.current_amount) FROM public.money_entries m " +
      "JOIN public.finance_targets t ON t.id=m.target_id WHERE m.user_id='" + owner + "' AND t.id='" + target + "';"),
      '1|5000.00|5000.00');
    assert.equal(localSql("SELECT count(*) FROM public.money_entries WHERE user_id='" + owner + "';"), '4');
  });
});
