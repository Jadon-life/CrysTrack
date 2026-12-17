import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { readLocalKeys } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
const client = (key = keys.NEXT_PUBLIC_SUPABASE_ANON_KEY) => createClient(keys.NEXT_PUBLIC_SUPABASE_URL, key,
  { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
async function account() {
  const actor = client();
  const { data, error } = await actor.auth.signUp({ email: `dump-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!' });
  assert.equal(error, null);
  assert.ok(data.session);
  return { actor, id: data.user.id };
}

test('Dump capture is owner scoped, transactional and replayable after an unobserved response', async () => {
  const [owner, other] = await Promise.all([account(), account()]);
  const request = { p_request_id: randomUUID(), p_text: 'Synthetic task', p_source: 'manual_dump',
    p_captured_at: '2026-11-12T22:30:00Z', p_timezone: 'Africa/Lagos', p_proposals: [{
      position: 0, raw_segment: 'Synthetic task', title: 'Synthetic task', proposed_type: 'task',
      confidence: 0.9, date_certainty: 'unknown', reasons: [], extracted: {}, status: 'proposed',
    }] };
  const service = client(keys.SUPABASE_SERVICE_ROLE_KEY);
  const submit = (account, body) => service.rpc('dump_capture_classified', { ...body, p_owner: account.id });
  assert.ok((await owner.actor.rpc('dump_capture_submit', request)).error);
  assert.ok((await owner.actor.rpc('dump_capture_classified', { ...request, p_owner: other.id })).error);
  const malformed = { ...request, p_proposals: [...request.p_proposals, { ...request.p_proposals[0] }] };
  assert.equal((await submit(owner, malformed)).error?.code, '23505');
  assert.deepEqual((await owner.actor.from('dumps').select('id').eq('idempotency_key', request.p_request_id)).data, []);

  const duplicate = await Promise.all([submit(owner, request), submit(owner, request)]);
  assert.ok(duplicate.every(result => !result.error));
  assert.deepEqual(duplicate.map(result => result.data.replayed).sort(), [false, true]);
  assert.equal(duplicate[0].data.dump.id, duplicate[1].data.dump.id);
  assert.equal(duplicate[0].data.items[0].id, duplicate[1].data.items[0].id);
  assert.equal(duplicate[0].data.dump.capture_timezone, 'Africa/Lagos');
  assert.equal(Date.parse(duplicate[0].data.dump.captured_at), Date.parse(request.p_captured_at));
  assert.equal((await submit(owner, { ...request, p_text: 'Changed text' })).error?.code, 'PT409');
  assert.deepEqual((await other.actor.from('dump_items').select('id').eq('id', duplicate[0].data.items[0].id)).data, []);
  assert.equal((await submit(other, request)).data.replayed, false);
  assert.ok((await client().rpc('dump_capture_classified', { ...request, p_owner: owner.id })).error);
});
