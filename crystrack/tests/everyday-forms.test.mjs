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
      assert.equal(table, 'savings_goal_removals');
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
    '@/lib/assignments': load('src/lib/assignments.ts'),
    '@/lib/daily-records': load('src/lib/daily-records.ts'),
    '@/lib/daily-records-server': { dailyContext: async () => ({ day:'2026-12-23',timezone:'Africa/Lagos' }) },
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
  assert.equal((await create({kind:"one_off",title:"Read later",date:null,dateRole:null})).status,201);
  assert.equal(writes[0].task_undated,false);
  assert.equal(writes[3].task_undated,true);
  assert.equal((await create({...payload,time:'24:01'})).status,400);
  assert.equal((await create({...payload,time:'00:15'})).status,201);
  assert.equal(writes[4].task_at,'2028-02-28T23:15:00.000Z');
  assert.equal(writes[4].task_timezone,'Africa/Lagos');
  assert.equal(writes[3].task_date,null);
  assert.equal(writes[3].task_date_role,null);
  assert.equal((await create({...payload,date:null})).status,400);
  assert.equal((await create({...payload,dateRole:null})).status,400);
});

test('timed task reload retains the capture clock independently of the viewer', async () => {
  const id = crypto.randomUUID();
  const item = {id, user_id:user, task_date:'2026-12-27', task_date_role:'deadline', task_undated:false,
    task_at:'2026-12-27T22:00:00Z', task_timezone:'Africa/Lagos',
    task_revision:0, task_completed_at:null, task_schedules:[]};
  const client = {
    auth,
    from(table) {
      assert.ok(['recurring_tasks','task_occurrences'].includes(table));
      return {
        select(){return this;}, eq(){return this;}, is(){return this;}, in(){return this;}, gte(){return this;},
        order(){return {data:table==='recurring_tasks' ? [item] : []};},
      };
    },
  };
  const {GET} = load('src/app/api/tasks/route.ts', {
    '@/lib/supabase/server':{createClient:()=>client},
    '@/lib/assignments': load('src/lib/assignments.ts'),
    '@/lib/daily-records': load('src/lib/daily-records.ts'),
    '@/lib/daily-records-server':{dailyContext:()=>({day:'2026-12-23'}), dailyWindow:()=>({records:[]})},
  });
  const url='http://localhost/api/tasks';
  const list=async ()=>(await GET(new Request(url))).json();
  for (const result of [await list(), await list()]) {
    assert.match(result[0].due_label, /2026-12-27 · 23:00 Africa\/Lagos$/);
    assert.equal(result[0].scheduled_today,false);
  }
});

test('undated task reads and retries use definition revisions, never a daily record', async () => {
  const id = crypto.randomUUID();
  const item = {id, user_id:user, task_date:null, task_date_role:null, task_undated:true,
    task_revision:0, task_completed_at:null, task_schedules:[]};
  const client = {
    auth,
    from(table) {
      assert.ok(['recurring_tasks','task_occurrences'].includes(table));
      return {
        select(){return this;}, eq(){return this;}, is(){return this;}, in(){return this;}, gte(){return this;},
        order(){return {data:table==='recurring_tasks' ? [item, {...item,id:crypto.randomUUID(),task_undated:false}] : []};},
      };
    },
    rpc(name, args) {
      assert.equal(name,'set_dated_task');
      assert.equal(args.p_id,id);
      if (args.p_revision !== item.task_revision) return {error:{code:'P0001'}};
      item.task_revision++;
      item.task_completed_at=args.p_done ? '2026-12-23T11:00:00Z' : null;
      return {};
    },
  };
  const {GET,PATCH} = load('src/app/api/tasks/route.ts', {
    '@/lib/supabase/server':{createClient:()=>client},
    '@/lib/assignments': load('src/lib/assignments.ts'),
    '@/lib/daily-records': load('src/lib/daily-records.ts'),
    '@/lib/daily-records-server':{dailyContext:()=>({day:'2026-12-23'}), dailyWindow:()=>({records:[]})},
  });
  const url='http://localhost/api/tasks';
  const list=async ()=>(await GET(new Request(url))).json();
  const change=async (revision,done)=>PATCH(new Request(url,{method:'PATCH',body:JSON.stringify({id,revision,done})}));
  const [oneOff,legacy]=await list();
  assert.equal(oneOff.scheduled_today,false);
  assert.equal(oneOff.can_complete_dated,true);
  assert.equal(oneOff.today_status,'pending');
  assert.equal(legacy.can_complete_dated,false);
  assert.equal((await change(0,true)).status,200);
  assert.equal((await list())[0].today_status,'completed');
  assert.equal((await change(0,false)).status,409);
  assert.equal((await change(1,false)).status,200);
  assert.equal((await list())[0].today_status,'pending');
});

test('basic goals opt out of check-ins, coaching and deadline alerts without changing legacy schedules', async () => {
  const helpers = load('src/lib/goals/checkin-occurrence.ts', { '@/lib/reminders':load('src/lib/reminders.ts') });
  const client = { auth, from: () => ({
    insert: data => ({ select: () => ({ single: () => ({ data }) }) }),
  }) };
  const { POST } = load('src/app/api/goals/route.ts', {
    '@/lib/supabase/server': { createClient: () => client },
    '@/lib/goals/checkin-occurrence': helpers,
  });
  const create = async fields => {
    const response = await POST(new Request('http://localhost/api/goals', {method:'POST',
      body:JSON.stringify({title:'Practice', deadline:'2030-01-01', ...fields})}));
    assert.equal(response.status, 201);
    return response.json();
  };
  const basic = await create({});
  assert.equal(basic.progress_mode,'ai');
  assert.equal(basic.ai_coaching,false);
  assert.equal(basic.deadline_reminder_config.enabled,false);
  assert.equal(basic.checkin_config.enabled,false);
  const now = new Date('2026-12-23T10:00Z');
  const state = config => helpers.goalCheckinState(config,[],now,'Africa/Lagos');
  assert.equal(state(basic.checkin_config).due,false);
  assert.equal(state(basic.checkin_config).nextOccurrenceStartDate,null);
  assert.equal(helpers.goalCheckinAccountability(basic,[],now,'Africa/Lagos').scheduled,0);
  assert.equal(state(null).frequency,'weekly');
  assert.ok(state(null).nextOccurrenceStartDate);
  assert.ok(state({frequency:'daily'}).due);
  const tracking = await create({progressMode:'percentage',targetValue:4,aiCoaching:true,
    checkinConfig:{frequency:'daily'}, deadlineReminderConfig:{enabled:true,channels:['telegram']}});
  assert.equal(tracking.ai_coaching,true);
  assert.equal(tracking.deadline_reminder_config.enabled,true);
  assert.equal(state(tracking.checkin_config).due,true);
});

test('locked goal deletion reports the owner-scoped unlock date without another write', async () => {
  const id=crypto.randomUUID();
  let deletes=0, code='P0001', message='Protected savings target', day='2026-01-02';
  const client={auth, from:()=>({
    delete(){ deletes++; return this; },
    select(col){ this.col=col; return this; },
    eq(key,value){ assert.equal(value,key==='id'?id:user); return this; },
    maybeSingle(){ return this.col==='id' ? {error:{code,message}} :
      {data:{locked_until:day}}; },
  })};
  const { DELETE } = load('src/app/api/finance/targets/route.ts', { '@/lib/supabase/server': { createClient: () => client } });
  const remove=()=>DELETE(new Request('http://localhost/api/finance/targets?id='+id,{method:'DELETE'}));
  for (code of ['P0001','23514']) {
    const res=await remove();
    assert.equal(res.status,409);
    const {error}=await res.json();
    assert.match(error,/locked.*2026-01-02 in your saved timezone/);
    assert.doesNotMatch(error,/UTC/);
  }
  code='P0001';
  day=null;
  assert.equal((await remove()).status,409);
  message='Locked';
  assert.equal((await remove()).status,409);
  message='Unexpected failure';
  day='2099-01-02';
  assert.equal((await remove()).status,500);
  assert.equal(deletes,5);
  code='PT409';
  const configured=await remove();
  assert.equal(configured.status,409);
  assert.match((await configured.json()).error,/Spend & Save/);
  code='23503';
  assert.equal((await remove()).status,409);
});
