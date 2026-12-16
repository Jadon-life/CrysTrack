/** Synthetic account and attendance checks against guarded loopback Supabase only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { localSql, readLocalKeys } from '../scripts/local-supabase.mjs';

const keys = readLocalKeys();
const client = () => createClient(keys.NEXT_PUBLIC_SUPABASE_URL, keys.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

async function account() {
  const auth = client();
  const credentials = { email: `attendance-${randomUUID()}@example.invalid`, password: randomUUID() + 'aA1!' };
  const { data, error } = await auth.auth.signUp(credentials);
  assert.equal(error, null);
  assert.ok(data.user && data.session);
  return { auth, credentials, owner: data.user.id };
}

test('attendance synchronizes between sessions, preserves history and denies foreign writes', async () => {
  const a = await account();
  const b = await account();
  const otherDevice = client();
  assert.equal((await otherDevice.auth.signInWithPassword(a.credentials)).error, null);
  const timetable = randomUUID();
  const course = randomUUID();
  const day = localSql("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date");
  const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
  localSql(`INSERT INTO public.courses(id,user_id,code,title) VALUES('${course}','${a.owner}','DEMO-ATT','Synthetic course');
    INSERT INTO public.timetable_entries(id,user_id,course_id,weekday,start_time)
    VALUES('${timetable}','${a.owner}','${course}',${weekday},'12:00');`);
  const input = { p_day: day, p_timetable_id: timetable, p_attended: true, p_revision: 0, p_request_id: randomUUID() };
  const set = (auth, args) => auth.rpc('set_class_attendance', args);
  assert.equal((await set(client(), input)).error?.code, '42501');
  assert.equal((await set(b.auth, input)).error?.code, 'PT404');
  assert.ok((await a.auth.from('class_attendance').insert({
    user_id: a.owner, day, timetable_id: timetable, attended: true, revision: 1,
  })).error);
  assert.ok((await a.auth.from('activity_events').insert({
    user_id: a.owner, type: 'class_attendance', entity_type: 'attendance', entity_id: timetable,
  })).error);

  const marked = { timetable_id: timetable, attended: true, revision: 1 };
  const [first, replay] = await Promise.all([set(a.auth, input), set(otherDevice, input)]);
  assert.equal(first.error, null);
  assert.equal(replay.error, null);
  assert.deepEqual(first.data, marked);
  assert.deepEqual(replay.data, marked);
  const reads = auth => auth.from('class_attendance').select('timetable_id,attended,revision').eq('day', day);
  assert.deepEqual((await reads(otherDevice)).data, [marked]);
  assert.deepEqual((await reads(b.auth)).data, []);
  assert.equal((await set(a.auth, { ...input, p_attended: false })).error?.code, 'PT409');
  const undo = { ...input, p_attended: false, p_request_id: randomUUID() };
  assert.equal((await set(otherDevice, undo)).error?.code, 'PT409');
  const undone = await set(otherDevice, { ...undo, p_revision: 1 });
  assert.equal(undone.error, null);
  assert.deepEqual(undone.data, { ...marked, attended: false, revision: 2 });
  assert.deepEqual((await reads(a.auth)).data, [undone.data]);
  const history = auth => auth.from('activity_events').select('metadata_json').eq('entity_id', timetable).eq('entity_type', 'attendance');
  const events = await history(a.auth);
  assert.equal(events.error, null);
  assert.deepEqual(events.data.map(row => row.metadata_json.status).sort(), ['attended', 'undone']);
  assert.deepEqual((await history(b.auth)).data, []);
});
