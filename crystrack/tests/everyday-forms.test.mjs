import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { createRequire } from 'node:module';

const native = createRequire(import.meta.url);
function load(file, mocks = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  new Function('require', 'module', 'exports', code)(name => mocks[name] ?? native(name), mod, mod.exports);
  return mod.exports;
}

test('civil dates never shift and instants follow the saved zone', () => {
  const { formatDate } = load('src/lib/utils.ts');
  for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati', 'Africa/Lagos']) {
    assert.equal(formatDate('2026-12-23', zone), 'Wed, 23 Dec 2026');
  }
  assert.equal(formatDate('2026-12-22T23:00:00Z', 'Africa/Lagos'), 'Wed, 23 Dec 2026');
  assert.equal(formatDate('2026-12-22T23:00:00Z', 'America/New_York'), 'Tue, 22 Dec 2026');
});

test('assignment reminders retain exact custom offsets and readable preset durations', () => {
  const { reminderLabel } = load('src/lib/assignments.ts');
  assert.deepEqual([10080,2880,1440,360,120,60,0,95].map(reminderLabel),
    ['1 week before','2 days before','1 day before','6 hours before','2 hours before','1 hour before','At deadline','1 hour 35 minutes before']);
});

const user = crypto.randomUUID();
const auth = { getUser: async () => ({ data: { user: { id: user } } }) };
test('target deletion filters both keys, hides foreign targets and never writes the ledger', async () => {
  const id = crypto.randomUUID(), foreign = crypto.randomUUID();
  const rows = new Map([[id, user], [foreign, crypto.randomUUID()]]);
  let signedIn = false;
  const client = {
    auth: { getUser: () => signedIn ? auth.getUser() : { data: { user: null } } },
    from(table) {
      assert.equal(table, 'finance_targets');
      const filter = {};
      return {
        delete() { return this; },
        eq(key, value) { filter[key] = value; return this; },
        select(columns) { assert.equal(columns, 'id'); return this; },
        maybeSingle() {
          assert.equal(filter.user_id, user);
          if (rows.get(filter.id) !== user) return { data: null };
          rows.delete(filter.id);
          return { data: { id: filter.id } };
        },
      };
    },
  };
  const { DELETE } = load('src/app/api/finance/targets/route.ts', { '@/lib/supabase/server': { createClient: () => client } });
  const remove = key => DELETE(new Request('http://localhost/api/finance/targets?id=' + key, { method: 'DELETE' }));
  assert.equal((await remove(id)).status, 401);
  signedIn = true;
  assert.equal((await remove('bad')).status, 400);
  assert.equal((await remove(foreign)).status, 404);
  assert.equal((await remove(crypto.randomUUID())).status, 404);
  assert.deepEqual(await (await remove(id)).json(), { deleted: id });
  assert.equal((await remove(id)).status, 404);
  assert.ok(rows.has(foreign));
});

test('one-off creation uses the existing dated definition, recurrence still uses daily_create_routine', async () => {
  const writes = [];
  const client = {
    auth,
    from(table) {
      assert.equal(table, 'recurring_tasks');
      return {
        insert(payload) { writes.push(payload); return this; },
        select() { return this; },
        single() { return { data: { id: 'task' } }; },
      };
    },
    rpc(name, args) { assert.equal(name, 'daily_create_routine'); writes.push(args.p_payload); return { data: {} }; },
  };
  const { POST } = load('src/app/api/tasks/route.ts', {
    '@/lib/supabase/server': { createClient: () => client },
    '@/lib/daily-records': load('src/lib/daily-records.ts'),
    '@/lib/daily-records-server': { dailyContext: async () => ({ day:'2026-12-23' }) },
  });
  const create = input => POST(new Request('http://localhost/api/tasks', { method:'POST', body: JSON.stringify(input) }));
  const payload = { kind:'one_off', date:'2028-02-29', dateRole:'deadline', title:'Read chapter' };
  for (const extra of [{ date:'2027-02-29' }, { user_id:crypto.randomUUID() }, { schedules:[0] }, { dateRole:'weekly' }])
    assert.equal((await create({ ...payload, ...extra })).status, 400);
  assert.equal((await create(payload)).status, 201);
  assert.equal((await create({ ...payload, dateRole:'scheduled' })).status, 201);
  assert.equal((await create({ title:'Weekly', schedules:[3] })).status, 201);
  assert.equal(writes.length, 3);
  assert.equal(writes[0].user_id, user);
  assert.equal(writes[0].task_date, '2028-02-29');
  assert.equal(writes[0].task_date_role, 'deadline');
  assert.equal(writes[1].task_date_role, 'scheduled');
  assert.equal(writes[1].reminder_config.enabled, false);
  assert.deepEqual(writes[2].schedules, [3]);
});
