/** Signed-in synthetic regression against a guarded normal build and local Supabase. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
import { localSql, readLocalKeys } from './local-supabase.mjs';

const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:3013');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
const health = await fetch(new URL('/api/health', origin));
assert.equal(health.status, 200);
assert.equal(health.headers.get('x-crystrack-preview'), null);
assert.equal((await health.json()).checks.supabaseAuth.ok, true);

const local = readLocalKeys();
const supabaseOrigin = new URL(local.NEXT_PUBLIC_SUPABASE_URL).origin;
const executablePath = process.env.CRYSTRACK_CHROMIUM_PATH;
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const ownContext = async () => {
  const context = await browser.newContext({ viewport: {width:390,height:844}, reducedMotion: 'reduce', timezoneId: 'Africa/Lagos' });
  await context.route('**/*', route => [origin.origin, supabaseOrigin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const email = `arctic-${randomUUID()}@example.invalid`;
  const password = randomUUID() + 'aA1!';
  const client = createClient(local.NEXT_PUBLIC_SUPABASE_URL, local.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const signup = await client.auth.signUp({ email, password });
  assert.equal(signup.error, null);
  assert.ok(signup.data.user && signup.data.session);
  // Confirm the app itself can start a session and set authenticated browser cookies.
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  await page.goto(new URL('/auth', origin).href);
  await page.getByLabel('Email address', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(origin.href);
  await page.getByRole('heading', { name: 'Life overview', exact: true }).waitFor();
  return { page, client, owner: signup.data.user.id };
};
const json = async (response, status = 200) => {
  assert.equal(response.status(), status, new URL(response.url()).pathname);
  return response.json();
};
const get = (account, route) => account.page.request.get(new URL(route, origin).href).then(response => json(response));
const post = (account, route, data, status = 200) =>
  account.page.request.post(new URL(route, origin).href, { data }).then(response => json(response, status));
const dump = (account, text) => post(account, '/api/dumps', { text, idempotencyKey: randomUUID() }, 201);
const file = (account, id, data, status) => post(account, `/api/dumps/items/${id}/confirm`, data, status);

try {
  const a = await ownContext();
  const {page} = a;
  const today = (await get(a,'/api/daily-records/context')).day;
  const day = offset => new Date(Date.parse(today) + offset*86400000).toISOString().slice(0,10);
  const due = day(1);
  await page.locator('#arctic-dump-trigger').click();
  await page.getByRole('dialog').getByRole('textbox',{name:'Dump it here.',exact:true}).fill('Call dentist by ' + due);
  const reading = page.waitForResponse(r=>r.url().endsWith('/api/dumps') && r.request().method()==='POST');
  await page.getByRole('dialog').getByRole('button',{name:'Check my reading',exact:true}).click();
  const [card] = (await json(await reading,201)).items;
  assert.equal(card.extracted.dateRole,'deadline');
  assert.equal(card.title,'Call Dentist');
  assert.equal(await page.getByLabel('Date meaning for '+card.title).inputValue(),'deadline');
  assert.equal(await page.locator('#dump-amount-'+card.id).count(),0);
  const saved = page.waitForResponse(r=>r.url().endsWith(card.id+'/confirm'));
  await page.getByRole('button',{name:'Confirm '+card.title,exact:true}).click();
  await json(await saved);
  assert.equal((await file(a,card.id,{action:'confirm'})).replayed,true);

  const task = async id => (await get(a,'/api/tasks')).find(t=>t.id===id);
  const first = await task(card.id);
  assert.equal(first.task_date,due);
  assert.deepEqual(first.task_schedules,[]);
  assert.equal(first.reminder_config.enabled,false);

  // Two simultaneous confirmations of the same Dump card must create one task.
  const [raceCard] = (await dump(a,'Call dentist by '+day(2))).items;
  const raceResults = await Promise.all([
    file(a,raceCard.id,{action:'confirm'}),
    file(a,raceCard.id,{action:'confirm'}),
  ]);
  assert.equal(raceResults.length,2);
  const raceTask = await task(raceCard.id);
  assert.equal(raceTask.task_date,day(2));
  assert.equal(localSql("SELECT count(*) FROM public.recurring_tasks WHERE id='"+raceCard.id+"' AND user_id='"+a.owner+"'"),'1');
  assert.equal(localSql("SELECT count(*) FROM public.dump_items WHERE id='"+raceCard.id+"' AND status='confirmed' AND created_record_id='"+raceCard.id+"'"),'1');
  assert.equal(localSql("SELECT count(*) FROM public.task_occurrences WHERE task_id='"+raceCard.id+"'"),'0');
  assert.equal((await file(a,raceCard.id,{action:'confirm'})).replayed,true);
  // Concurrent completion requests with the same revision are idempotent.
  const raceCompletion = () => a.page.request.patch(origin.origin+'/api/tasks',{data:{id:raceCard.id,revision:0,done:true}});
  const completionResponses = await Promise.all([raceCompletion(),raceCompletion()]);
  for (const response of completionResponses) assert.equal(response.status(),200);
  assert.equal((await task(raceCard.id)).task_revision,1);
  assert.equal((await task(raceCard.id)).today_status,'completed');
  const staleCompletion = await a.page.request.patch(origin.origin+'/api/tasks',{data:{id:raceCard.id,revision:0,done:false}});
  assert.equal(staleCompletion.status(),409);
  assert.equal((await task(raceCard.id)).today_status,'completed');

  // Force a failure after dump_items is updated but before the task insert
  // commits. The function transaction must roll back both writes.
  const [rollbackCard] = (await dump(a,'Call clinic by '+day(3))).items;
  localSql(`
    DROP TRIGGER IF EXISTS crystrack_deadline_test_fail_insert ON public.recurring_tasks;
    CREATE OR REPLACE FUNCTION public.crystrack_deadline_test_fail_insert_fn()
    RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF NEW.title='__crystrack_rollback_probe__' THEN
        RAISE EXCEPTION 'intentional deadline rollback test';
      END IF;
      RETURN NEW;
    END $fn$;
    CREATE TRIGGER crystrack_deadline_test_fail_insert
      BEFORE INSERT ON public.recurring_tasks
      FOR EACH ROW EXECUTE FUNCTION public.crystrack_deadline_test_fail_insert_fn();
  `);
  try {
    await file(a,rollbackCard.id,{action:'confirm',title:'__crystrack_rollback_probe__'},409);
    const state = localSql("SELECT status || ':' || coalesce(final_type,'') || ':' || coalesce(created_record_id::text,'') FROM public.dump_items WHERE id='"+rollbackCard.id+"' AND user_id='"+a.owner+"'");
    assert.match(state,/^(proposed|needs_review)::$/);
    assert.equal(localSql("SELECT count(*) FROM public.recurring_tasks WHERE id='"+rollbackCard.id+"' AND user_id='"+a.owner+"'"),'0');
    assert.equal(localSql("SELECT count(*) FROM public.task_occurrences WHERE task_id='"+rollbackCard.id+"'"),'0');
  } finally {
    localSql(`
      DROP TRIGGER IF EXISTS crystrack_deadline_test_fail_insert ON public.recurring_tasks;
      DROP FUNCTION IF EXISTS public.crystrack_deadline_test_fail_insert_fn();
    `);
  }
  await page.goto(origin.origin+'/tasks');
  await page.getByText('Due · '+due,{exact:true}).first().waitFor();
  const changed = page.waitForResponse(r=>r.request().method()==='PATCH' && r.url().endsWith('/api/tasks'));
  await page.getByRole('button',{name:'Complete '+card.title,exact:true}).click();
  await json(await changed);
  const change = (account,done,revision,status=200) => account.page.request.patch(origin.origin+'/api/tasks',
    {data:{id:card.id,done,revision}}).then(r=>json(r,status));
  await change(a,true,0);
  assert.equal((await task(card.id)).today_status,'completed');
  await page.goto(origin.origin+'/calendar');
  await page.locator('[data-day="'+due+'"]').click();
  await page.getByRole('button',{name:'Reopen '+card.title,exact:true}).waitFor();
  await change(a,false,1);
  await change(a,true,0,409);
  const b = await ownContext();
  await change(b,true,2,409);
  assert.ok(!(await get(b,'/api/tasks')).some(t=>t.id===card.id));
  for(const [text,kind] of [['Call clinic by '+day(-1),'late'],['Read novel on '+due,'schedule'],['Call bank by '+due,'tentative']]){
    const [item]=(await dump(a,text)).items;
    await file(a,item.id,{action:'confirm',...(kind==='tentative'?{dateCertainty:'tentative'}:{})});
    const row=await task(item.id);
    if(kind==='late'){
      assert.match(row.due_label,/Overdue/);
      await json(await page.request.patch(origin.origin+'/api/tasks',{data:{id:item.id,done:true,revision:0}}));
      assert.equal((await task(item.id)).today_status,'completed');
    } else if(kind==='schedule') {
      assert.equal(row.task_date_role,'scheduled');
      assert.equal(row.task_date,due);
      assert.equal(row.can_complete_dated,false);
      assert.deepEqual(row.task_schedules,[]);
      await json(await page.request.patch(origin.origin+'/api/tasks',{data:{id:item.id,done:true,revision:0}}),409);
      assert.equal((await task(item.id)).today_status,'pending');
      assert.equal(localSql("SELECT count(*) FROM public.task_occurrences WHERE task_id='"+item.id+"'"),'0');
    }
    else assert.match(row.due_label,/Tentative deadline/);
  }
  const [scheduledToday] = (await dump(a,'Call doctor on '+today)).items;
  await file(a,scheduledToday.id,{action:'confirm'});
  assert.equal((await file(a,scheduledToday.id,{action:'confirm'})).replayed,true);
  await file(a,scheduledToday.id,{action:'confirm',eventDate:due},409);
  const todayRow=await task(scheduledToday.id);
  assert.equal(todayRow.task_date_role,'scheduled');
  assert.equal(todayRow.can_complete_dated,true);
  await json(await page.request.patch(origin.origin+'/api/tasks',{data:{id:scheduledToday.id,done:true,revision:0}}));
  assert.equal((await task(scheduledToday.id)).today_status,'completed');
  const scheduledChange = (done,revision,status=200) => page.request.patch(origin.origin+'/api/tasks',
    {data:{id:scheduledToday.id,done,revision}}).then(r=>json(r,status));
  await scheduledChange(true,0);
  await scheduledChange(false,1);
  await scheduledChange(false,1);
  await scheduledChange(true,0,409);
  assert.equal((await task(scheduledToday.id)).today_status,'pending');
  const [abandoned] = (await dump(a,'Call clinic on '+today)).items;
  await post(a,'/api/dumps/cancel',{itemIds:[abandoned.id]});
  await file(a,abandoned.id,{action:'confirm'},409);
  assert.ok(!(await task(abandoned.id)));
  const [cancelled] = (await dump(a,'Call dentist by '+due)).items;
  await file(a,cancelled.id,{action:'dismiss'});
  await file(a,cancelled.id,{action:'confirm'},409);
  assert.ok(!(await task(cancelled.id)));
  assert.equal(localSql("SELECT count(*) FROM public.task_occurrences WHERE task_id='"+card.id+"'"),'0');
  console.log('PASS signed-in review, filing, Tasks, Calendar, early and late completion, replay, isolation and tentative dates');
} finally { await browser.close(); }
