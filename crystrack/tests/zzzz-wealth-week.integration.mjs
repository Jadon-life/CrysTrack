/** Verified synthetic financial reports on the guarded local database. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localSql } from '../scripts/local-supabase.mjs';

const ownerRead = owner => JSON.parse(localSql(`BEGIN;
 SET LOCAL ROLE authenticated;
 SET LOCAL request.jwt.claims='{"sub":"${owner}","role":"authenticated"}';
 SELECT public.wealth_overview_week_read();
 COMMIT;`));

test('week totals cover more than the display sample and follow the owner’s saved calendar', () => {
  const a = randomUUID(), b = randomUUID();
  const today = localSql("SELECT (now() AT TIME ZONE 'Africa/Lagos')::date");
  localSql(`INSERT INTO auth.users(id,email) VALUES ('${a}','${a}@example.invalid'), ('${b}','${b}@example.invalid');
    INSERT INTO public.profiles(user_id,timezone,scheduling_timezone)
      VALUES ('${a}','Africa/Lagos','Africa/Lagos'), ('${b}','Africa/Lagos','Africa/Lagos');
    INSERT INTO public.money_entries(user_id,type,flow_kind,amount,date,source)
      SELECT '${a}','expense','expense',0.11, ('${today}'::date::timestamp + time '00:05') AT TIME ZONE 'Africa/Lagos','Synthetic expense'
      FROM generate_series(1,105);
    INSERT INTO public.money_entries(user_id,type,flow_kind,amount,date,source)
      VALUES ('${a}','income','income',20.02,(('${today}'::date - 6)::timestamp + time '00:05') AT TIME ZONE 'Africa/Lagos','Synthetic income'),
        ('${b}','expense','expense',99.99,('${today}'::date::timestamp + time '00:05') AT TIME ZONE 'Africa/Lagos','Other owner');`);
  const report = ownerRead(a);
  assert.equal(report.entries.length, 14);
  assert.equal(report.week.entries.length, 100);
  assert.ok(report.week.entries.every(row => row.user_id === a));
  assert.equal(report.week.days.length, 7);
  assert.equal(report.week.days[0].income, '20.02');
  assert.equal(report.week.days[6].day, today);
  assert.equal(report.week.days[6].count, 105);
  assert.equal(report.week.days[6].expense, '11.55');
  assert.equal(report.week.days[6].movement, '-11.55');
  assert.equal(ownerRead(b).week.days[6].expense, '99.99');
  assert.throws(() => localSql('BEGIN; SET LOCAL ROLE anon; SELECT public.wealth_overview_week_read(); COMMIT;'), /docker/);
});
