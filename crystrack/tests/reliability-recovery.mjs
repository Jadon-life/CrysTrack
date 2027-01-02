import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {assertTarget, localSql} from '../scripts/local-supabase.mjs';

const origin='http://127.0.0.1:3000';
const ledger='/api/finance/entries';
const allocation='/api/finance/savings/allocate';
const debt='/api/wealth/debts';
const forecast='/api/wealth/expected';
async function account(admin) {
  const email='recover-'+randomUUID()+'@example.invalid',password=randomUUID()+'A1a!';
  const created=await admin.auth.admin.createUser({email,password,email_confirm:true});
  assert.ok(created.data.user,'synthetic account creation');
  return {email,password,id:created.data.user.id};
}
const interactive=page=>page.locator('#ct-intro').waitFor({state:'hidden'});
async function signIn(page,user) {
  await page.goto(origin+'/auth');
  const unlocked=page.waitForResponse(r=>r.url()===origin+'/api/offline/key' && r.ok());
  await page.locator('#crys-auth-email').fill(user.email);
  await page.locator('#crys-auth-password').fill(user.password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/');
  await unlocked;
  await interactive(page);
  await page.locator('.day-context').waitFor();
}
const call=page=>async(path,method='GET',data,status=200,headers={})=>{
  const r=await page.request.fetch(origin+path,{method,data,headers:{Origin:origin,...headers},maxRedirects:0});
  assert.equal(r.status(),status,method+' '+path+' status '+r.status());
  return r.json();
};
async function sealedRows(page) {
  return page.evaluate(()=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('crystrack-offline-first-v1');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result, tx=db.transaction(['reads','outbox']);
      const pending=tx.objectStore('outbox').getAll(), cache=tx.objectStore('reads').getAll();
      tx.oncomplete=()=>{
        const all=[...pending.result,...cache.result];
        resolve({ids:pending.result.map(row=>row.id).sort(),
          protected:all.every(row=>row.envelope?.sealed instanceof ArrayBuffer && !row.body && !row.data && !row.material)});
        db.close();
      };
      tx.onerror=()=>reject(tx.error);
    };
  }));
}
async function spend(page,value,offline=false){
  await page.goto(origin+'/finance');
  await interactive(page);
  await page.getByRole('button',{name:'Spent',exact:true}).click();
  const input=page.locator('#wealth-entry-amount');
  await input.fill(value);
  if(offline) await page.context().setOffline(true);
  await page.locator('form').filter({has:input}).locator('button[type=submit]').click();
  if(offline) await input.waitFor({state:'hidden'});
}

export async function verifyRecovery(browser,admin) {
  assertTarget();
  const [a,b]=await Promise.all([account(admin),account(admin)]);
  const context=await browser.newContext({timezoneId:'Africa/Lagos',viewport:{width:390,height:844}});
  const page=await context.newPage();
  await signIn(page,a);
  const other=await context.newPage();
  await other.goto(origin+'/settings');
  await interactive(other);
  await spend(page,'417.65',true);
  const snapshot=await sealedRows(page);
  assert.equal(snapshot.ids.length,1);
  assert.ok(snapshot.protected);
  const id=snapshot.ids[0].split(':').at(-1);
  assert.match(id,/^[a-f0-9-]{36}$/);
  // An explicit sign-out can be cancelled with the pending entry still present.
  const warned=other.waitForEvent('dialog');
  await other.getByRole('button',{name:'Sign out',exact:true}).click({noWaitAfter:true});
  const confirmation=await warned;
  assert.match(confirmation.message(),/locked/);
  await confirmation.dismiss();
  await other.close();
  // Drop the browser session while offline. The server never received the
  // queued request. Re-enter this same IndexedDB profile as a second owner.
  await context.clearCookies();
  await page.close();
  const next=await context.newPage();
  await context.setOffline(false);
  await signIn(next,b);
  await next.reload();
  await next.locator('.day-context').waitFor();
  assert.deepEqual(await sealedRows(next),snapshot);
  assert.equal(await next.getByText(/417\.65|unsynced change|saved on this device/i).count(),0);
  const denied=await next.request.post(origin+'/api/offline/key',{headers:{Origin:origin,'X-CrysTrack-Offline-Owner':a.id}});
  assert.equal(denied.status(),403);
  await call(next)(ledger,'POST',{requestId:id,flowKind:'expense',amount:417.65},403,{'X-CrysTrack-Offline-Owner':a.id});
  await next.goto(origin+'/settings');
  await interactive(next);
  const clear=next.getByRole('button',{name:'Clear device copy'});
  await next.getByRole('button',{name:'Privacy & Data',exact:true}).click();
  next.once('dialog',dialog=>dialog.accept());
  await clear.click();
  await next.getByText('Device copy removed.').waitFor();
  assert.deepEqual(await sealedRows(next),snapshot);
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE id='${id}'`),'0');
  await next.keyboard.press('Escape');
  await next.getByRole('button',{name:'Sign out',exact:true}).click();
  await next.waitForURL(u=>u.pathname==='/auth');
  const replay=next.waitForResponse(r=>r.url()===origin+ledger&&r.request().method()==='POST');
  await signIn(next,a);
  const replayed=await replay;
  assert.equal(replayed.request().postDataJSON().requestId,id);
  assert.equal(replayed.status(),201);
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE id='${id}' AND user_id='${a.id}' AND amount=417.65`),'1');
  console.log('PASS encrypted owner queue, cancelled logout, lost session, B denial, B-only clear, A-only replay');

  // Forward the authentic request, then discard its response after commit.
  // A network interruption must never be simulated with a fake success body.
  let lost;
  await next.route(origin+ledger,async route=>{
    const result=await route.fetch();
    lost={status:result.status(),payload:route.request().postDataJSON()};
    await route.abort('failed');
  },{times:1});
  await spend(next,'361.29');
  const review=next.getByRole('button',{name:/unsynced change needs review/i});
  await next.getByText(/Outcome uncertain.*Check Wealth/).first().waitFor();
  assert.equal(lost.status,201);
  const queued=await sealedRows(next);
  assert.equal(queued.ids.length,1);
  assert.ok(queued.protected);
  await next.reload();
  await interactive(next);
  await review.click();
  const dialog=next.getByRole('dialog',{name:'Review offline captures'});
  await dialog.getByText(/Outcome uncertain/).waitFor();
  const retry=next.waitForResponse(r=>r.url()===origin+ledger && r.request().method()==='POST');
  await dialog.getByRole('button',{name:'Retry',exact:true}).click();
  const response=await retry;
  assert.equal(response.status(),200);
  assert.deepEqual(response.request().postDataJSON(),lost.payload);
  await dialog.getByText('No rejected captures to review.').waitFor();
  await next.keyboard.press('Escape');
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE user_id='${a.id}' AND amount=361.29`),'1');
  console.log('PASS interrupted HTTP response, reload, explicit identical retry, one expense');
  await context.close();
}

export async function verifyMoneyAndControls(browser,admin) {
  assertTarget();
  const a=await account(admin);
  const page=await browser.newPage({timezoneId:'Africa/Lagos'});
  await signIn(page,a);
  const api=call(page);
  const submit=async(path,method,fields,change,created=201)=>{
    const body={requestId:randomUUID(),...fields};
    const row=await api(path,method,body,created);
    const again=await api(path,method,body,path===allocation||path===ledger?200:created);
    assert.equal(again.id??again.requestId,row.id??row.requestId);
    await api(path,method,{...body,...change},409);
    return row;
  };
  const income={flowKind:'income',amount:9000};
  const one=await submit(ledger,'POST',income,{amount:1});
  const two=await submit(ledger,'POST',income,{amount:1});
  assert.notEqual(one.id,two.id);
  await api(ledger,'POST',income,400);
  await api(ledger,'POST',{...income,currency:'USD',requestId:randomUUID()},400);
  await api(debt,'POST',{counterparty:'Sample',movement:'existing',kind:'liability',amount:2,currency:'USD',requestId:randomUUID()},400);
  await api('/api/finance','POST',{type:'income',amount:5},400);
  const goal=await api('/api/finance/targets','POST',{title:'Books',targetAmount:5000},201);
  const originInfo={currency:'USD',amount:'2.50',rate:'1600'};
  await api(ledger,'POST',{requestId:randomUUID(),flowKind:'saving',amount:3999,origin:originInfo},400);
  const saved=await submit(ledger,'POST',{amount:4000,flowKind:'saving',origin:originInfo},{origin:{...originInfo,amount:'2',rate:'2000'}});
  assert.deepEqual(saved.entry_origin,originInfo);
  await submit(ledger,'POST',{amount:500,flowKind:'saving',targetId:goal.id},{amount:300});
  const moved=await submit(allocation,'POST',{amount:'4000',origin:originInfo,targetId:goal.id},{origin:{...originInfo,amount:'4',rate:'1000'}});
  assert.deepEqual(moved.origin,originInfo);
  assert.equal(localSql(`SELECT current_amount FROM finance_targets WHERE id='${goal.id}'`),'4500.00');
  await api('/api/finance/targets?id='+goal.id,'DELETE');
  const late=await api(allocation,'POST',{requestId:moved.requestId,amount:'4000',origin:originInfo,targetId:goal.id});
  assert.equal(late.replayed,true);
  assert.deepEqual(late.origin,originInfo);
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE user_id='${a.id}' AND flow_kind='saving'`),'2');
  const loan=await submit(debt,'POST',{counterparty:'Synthetic',movement:'existing',kind:'liability',amount:300},{amount:301});
  await submit(debt,'PATCH',{debtId:loan.id,amount:50},{amount:51},200);
  assert.equal(localSql(`SELECT outstanding_amount FROM wealth_debts WHERE id='${loan.id}'`),'250.00');
  const plan=await submit(forecast,'POST',{title:'Upkeep',direction:'income',frequency:'monthly',amountMin:50},{amountMin:51});
  await submit(forecast,'PATCH',{flowId:plan.id,action:'confirm',actualAmount:55},{actualAmount:56},200);
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE expected_flow_id='${plan.id}' AND amount=55`),'1');
  console.log('PASS all keyed money routes, legitimate identical incomes, original USD and conversion mismatch');
  const task=await api('/api/tasks','POST',{kind:'one_off',title:'Collect ID'},201);
  await page.goto(origin+'/calendar');
  await interactive(page);
  const links=page.locator('.calendar-footnote');
  await links.getByRole('link',{name:'Tasks'}).click();
  await page.getByRole('button',{name:/Watchlist/,pressed:true}).waitFor();
  await page.goBack();
  await links.getByRole('link',{name:'Assignments'}).click();
  await page.getByRole('button',{name:/Watchlist/,pressed:true}).waitFor();
  await page.goto(origin+'/tasks');
  await interactive(page);
  await page.getByRole('button',{name:'Edit task',exact:true}).click();
  const editor=page.getByRole('dialog');
  await editor.getByLabel('Task name').fill('Collect campus card');
  await editor.locator('.moment-trigger').click();
  await page.getByLabel('Date YYYY-MM-DD').fill('2030-06-05');
  await page.locator('.moment-panel').getByText('Apply',{exact:true}).click();
  await editor.getByLabel('Date meaning').selectOption('deadline');
  await editor.getByRole('button',{name:'Save',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  await page.reload();
  await page.getByText('Collect campus card',{exact:true}).first().waitFor();
  const edited=(await api('/api/tasks')).find(t=>t.id===task.id);
  assert.equal(edited.task_date_role,'deadline');
  await api('/api/tasks/'+task.id,'PATCH',{title:'Stale',date:null,role:null,revision:task.task_revision},409);
  const g=await api('/api/goals','POST',{title:'Read weekly',progressMode:'percentage',targetValue:100,checkinConfig:{enabled:false}},201);
  await page.goto(origin+'/goals');
  await interactive(page);
  const activity=async()=> (await api('/api/daily-records?activity=year')).total;
  const baseline=await activity();
  await page.getByRole('button',{name:'Edit Read weekly'}).click();
  await editor.getByLabel('Goal name').fill('Finish reading');
  await editor.getByLabel('Mark as completed').check();
  await editor.getByRole('button',{name:'Save',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  await page.reload();
  assert.equal(await activity(),baseline+1,'completed goal contributes exactly once');
  await page.getByRole('button',{name:'Reopen',exact:true}).click();
  await editor.getByRole('button',{name:'Save',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  assert.equal(await activity(),baseline,'reopening removes completion credit');
  assert.ok((await api('/api/goals')).some(row=>row.id===g.id&&row.title==='Finish reading'));
  assert.equal(localSql(`SELECT count(*) FROM goal_checkins WHERE goal_id='${g.id}'`),'0');
  const assignment=await api('/api/assignments','POST',{id:randomUUID(),title:'PHY105 report',category:'PHY105',
    localDeadline:'2030-12-27T23:30',timezone:'Africa/Lagos',reminderConfig:{enabled:false,channels:['push'],offsetMinutes:[60]}},201);
  const complete='/api/assignments/'+assignment.id+'/complete';
  await api(complete+'?action=invalid','PATCH',{revision:assignment.revision},400);
  const done=await api(complete,'PATCH',{revision:assignment.revision});
  await api(complete+'?action=reopen','PATCH',{revision:assignment.revision},409);
  await page.goto(origin+'/assignments');
  await interactive(page);
  await page.getByRole('button',{name:/Submitted/}).first().click();
  await page.getByRole('button',{name:'Reopen PHY105 report'}).click();
  await page.getByText(/Reopened. Find it in active assignments/).waitFor();
  assert.ok((await api('/api/assignments')).some(row=>row.id===assignment.id&&row.revision===done.revision+1));
  assert.equal((await api('/api/history?type=assignment')).filter(e=>e.entity_id===assignment.id&&e.type==='assignment_completed').length,0);
  await page.close();
  console.log('PASS signed-in task editing, stale revision, goal completion/reopening, assignment reopen and history reconciliation');
}

export async function verifyQuotes(browser,admin) {
  assertTarget();
  const a=await account(admin);
  const page=await browser.newPage({timezoneId:'Africa/Lagos'});
  await signIn(page,a);
  const api=call(page);
  const day=localSql(`SELECT (now() AT TIME ZONE crystrack_budgets.zone('${a.id}'))::date`);
  const timezone=localSql(`SELECT crystrack_budgets.zone('${a.id}')`);
  const origin={currency:'USD',amount:'2.50',rate:'1600'};
  const quote=async(kind,body,method='POST')=>{
    const url='/api/wealth/'+kind;
    const data={...body,timezone,requestId:randomUUID(),origin};
    const result=await api(url,method,data);
    assert.deepEqual(await api(url,method,data),result);
    await api(url,method,{...data,origin:{...origin,amount:'4',rate:'1000'}},409);
    await api(url,method,{...data,requestId:randomUUID(),origin:{...origin,rate:'1500'}},400);
    const row=localSql(`SELECT source_quote FROM crystrack_${kind}.requests WHERE user_id='${a.id}' AND request_id='${data.requestId}'`);
    assert.deepEqual(JSON.parse(row),origin);
    return result;
  };
  await quote('budgets',{month:day.slice(0,7)+'-01',category:'Food',revision:0,limit:'4000.00'});
  const bill=await quote('bills',{id:randomUUID(),revision:0,action:'create',fields:{
    title:'Student plan',category:'Subscriptions',merchant:null,amount:'4000.00',frequency:'monthly',
    firstDue:day,endDate:null,reminderEnabled:false,
  }});
  const occurrence=JSON.parse(localSql(`SELECT json_build_object('occurrenceId',id,'occurrenceRevision',revision)
    FROM wealth_bill_occurrences WHERE bill_id='${bill.id}' AND due_day='${day}' AND user_id='${a.id}'`));
  const paid=await quote('bills',{id:bill.id,revision:bill.revision,action:'pay',fields:{...occurrence,actualAmount:'4000.00'}},'PATCH');
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE id='${paid.entryId}' AND amount=4000 AND user_id='${a.id}'`),'1');
  assert.equal(localSql(`SELECT count(*) FROM money_entries WHERE sep28_bill_id='${bill.id}'`),'1');
  await page.close();
  console.log('PASS original budget, bill and payment USD quotes, changed-key conflicts, conversion mismatch rollback, one expense');
}
