import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { localSql, readLocalKeys } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
const client = key => createClient(keys.NEXT_PUBLIC_SUPABASE_URL, key,
  { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
const trusted = client(keys.SUPABASE_SERVICE_ROLE_KEY);
async function account() {
  const actor = client(keys.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const { data, error } = await actor.auth.signUp({ email: `legacy-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!' });
  assert.equal(error, null);
  assert.ok(data.session);
  return { actor, owner: data.user.id };
}

const capturedAt = '2026-01-10T23:30:00Z';
const raw = 'paid NGN 19.70 for printing';
const proposal = { raw_segment: raw, proposed_type: 'expense', title: 'Printing', amount: '19.70',
  currency: 'NGN', date_certainty: 'unknown', confidence: 0.9, reasons: [], extracted: {} };
function legacy(owner) {
  const dump = randomUUID(), item = randomUUID(), request = randomUUID();
  localSql(`INSERT INTO public.dumps(id,user_id,raw_text,source,idempotency_key,captured_at,capture_timezone)
    VALUES ('${dump}','${owner}','${raw}','manual_dump','${request}','${capturedAt}','Africa/Lagos');
    INSERT INTO public.dump_items(id,dump_id,user_id,position,raw_segment,proposed_type,title,amount,confidence,extracted)
    VALUES ('${item}','${dump}','${owner}',0,'${raw}','income','Legacy guess',999,0.9,'{}');`);
  return { dump, item, request };
}
const recheck = (writer, owner, item, row = proposal) =>
  writer.rpc('dump_reclassify_pending', { p_owner: owner, p_item_id: item, p_proposal: row });
const file = (actor, id, edits = {}) =>
  actor.rpc('dump_item_file', { p_id: id, p_input: { action: 'confirm', ...edits } });

test('legacy review preserves the original capture and only an explicit new review can file it once', async () => {
  const a = await account(), b = await account();
  const { dump, item, request } = legacy(a.owner);
  assert.equal((await file(a.actor, item)).error?.code, 'PT400');
  assert.equal((await recheck(a.actor, a.owner, item)).error?.code, '42501');
  assert.equal((await recheck(trusted, b.owner, item)).error?.code, 'PT404');
  assert.equal((await file(b.actor, item)).error?.code, 'PT404');
  assert.equal((await recheck(trusted, a.owner, item, { ...proposal, raw_segment: 'Changed' })).error?.code, 'PT409');
  const reviewed = await Promise.all([recheck(trusted, a.owner, item), recheck(trusted, a.owner, item)]);
  for (const review of reviewed) assert.equal(review.error, null, JSON.stringify(review.error));
  const version = reviewed[0].data.item.legacy_review_version;
  assert.ok(version);
  assert.equal(reviewed[1].data.item.legacy_review_version, version);
  assert.equal(reviewed.filter(review => review.data.replayed).length, 1);
  assert.equal(reviewed[0].data.item.status, 'needs_review');
  assert.equal((await file(a.actor, item)).error?.code, 'PT409');
  assert.equal((await file(a.actor, item, { reviewVersion: randomUUID() })).error?.code, 'PT409');
  assert.equal((await file(b.actor, item, { reviewVersion: version })).error?.code, 'PT404');
  const results = await Promise.all([file(a.actor, item, { reviewVersion: version }), file(a.actor, item, { reviewVersion: version })]);
  for (const result of results) assert.equal(result.error, null, JSON.stringify(result.error));
  assert.equal(results.filter(result => result.data.replayed).length, 1);
  assert.equal(localSql(`SELECT count(*),sum(amount),bool_and(date='${capturedAt}'::timestamptz)
    FROM public.money_entries WHERE id='${item}' AND user_id='${a.owner}'`), '1|19.70|t');
  assert.equal(localSql(`SELECT raw_text,idempotency_key,capture_timezone,verified_proposals,
    captured_at='${capturedAt}'::timestamptz FROM public.dumps WHERE id='${dump}'`), `${raw}|${request}|Africa/Lagos|f|t`);
  assert.equal(localSql(`SELECT original_proposal->>'title',original_proposal->>'status'
    FROM crystrack_dump_filing.legacy_reviews WHERE item_id='${item}'`), 'Legacy guess|proposed');

  const exportRows = (actor, review = false) => actor.rpc('account_export_snapshot_v2', {
    p_categories: ['dump', 'wealth'], p_counts_only: review,
  });
  const exported = await exportRows(a.actor);
  assert.equal(exported.error, null, JSON.stringify(exported.error));
  assert.equal(exported.data.owner, a.owner);
  assert.equal(exported.data.data.dumps[0].raw_text, raw);
  assert.equal(exported.data.data.dump_items[0].amount, '19.70');
  assert.equal(exported.data.data.dump_legacy_reviews[0].title, 'Legacy guess');
  assert.equal(exported.data.data.dump_filing_receipts[0].transition, 'file');
  assert.equal(exported.data.data.finance_entry_receipts[0].record_id, item);
  assert.equal(exported.data.data.money_entries[0].amount, '19.70');
  for (const privateField of ['shadow', 'submission', 'input_hash', 'legacy_review_version', 'original_proposal']) {
    assert.equal(JSON.stringify(exported.data).includes(privateField), false);
  }
  const reviewOnly = await exportRows(a.actor, true);
  assert.equal(reviewOnly.error, null, JSON.stringify(reviewOnly.error));
  assert.deepEqual(reviewOnly.data.counts, exported.data.counts);
  assert.deepEqual(reviewOnly.data.data, {});
  const separate = await exportRows(b.actor);
  assert.equal(separate.error, null, JSON.stringify(separate.error));
  assert.equal(separate.data.owner, b.owner);
  for (const rows of Object.values(separate.data.data)) assert.deepEqual(rows, []);
  assert.equal((await exportRows(trusted)).error?.code, '42501');
  const anonymous = client(keys.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  assert.equal((await exportRows(anonymous)).error?.code, '42501');
});

test('legacy review leaves captures with previous filing evidence or duplicate segments untouched', async () => {
  const { owner, actor } = await account();
  const partial = legacy(owner);
  localSql(`INSERT INTO public.money_entries(id,user_id,type,amount,date) VALUES
    ('${partial.item}','${owner}','expense',99,'${capturedAt}');`);
  const prior = await recheck(trusted, owner, partial.item);
  assert.equal(prior.error?.code, 'PT409');
  assert.match(prior.error?.message ?? '', /previous filing/);
  const duplicate = legacy(owner);
  localSql(`INSERT INTO public.dump_items(dump_id,user_id,position,raw_segment,proposed_type,title,confidence)
    VALUES ('${duplicate.dump}','${owner}',1,'${raw}','income','Duplicate',0.9);`);
  assert.equal((await recheck(trusted, owner, duplicate.item)).error?.code, 'PT409');
  assert.equal(localSql(`SELECT count(*) FROM crystrack_dump_filing.legacy_reviews WHERE user_id='${owner}'`), '0');
  const dismissed = await actor.rpc('dump_item_file', { p_id: duplicate.item, p_input: { action: 'dismiss' } });
  assert.equal(dismissed.error, null, JSON.stringify(dismissed.error));
  assert.equal((await recheck(trusted, owner, duplicate.item)).error?.code, 'PT409');
});
