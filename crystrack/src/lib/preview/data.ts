import { DEMO_USER } from './identity';
export { DEMO_USER } from './identity';
/** Bundled fictional DTOs. No SDK, environment credentials, database, clock, or outbound calls.
 * DATA ISOLATION: this fictional fixture is reachable
 * ONLY in env-gated synthetic preview (VERCEL_ENV=preview +
 * CRYSTRACK_PREVIEW_MODE=synthetic-v1 + built preview-demo; see mode.ts).
 * previewRequest returns null in normal mode and auth-provider only injects
 * DEMO_USER in preview-demo, so production accounts never see this data. */
import { buildWealthReport } from '../wealth-report';
import { EXPERIENCE_CONFIG } from '../../config/experience';
// Fictional synthetic fixture (generic name/courses/venues/amounts — never
// personal data). Reference-state pixel QA injects its data via local
// Playwright route interception in qa/capture-app.mjs, never shipped here.
export const DEMO_DAY = '2026-12-16';

const taskId = '00000000-0000-4000-8000-000000000012';
const conversationId = '00000000-0000-4000-8000-000000000014';
const mkTask=(n:number,title:string,weekday:number,status:string,due:string)=>({id:`00000000-0000-4000-8000-00000000001${n}`,user_id:DEMO_USER.id,title,description:'Synthetic reference-state task.',
  active:true,preferred_time:null,category:null,created_at:DEMO_USER.created_at,archived_at:null,
  task_schedules:[{weekday}],scheduled_today:weekday===3,today_status:status,today_occurrence_id:null,
  daily_revision:1,daily_day:DEMO_DAY,scheduling_timezone:'Africa/Lagos',streak:0,due_label:due});
const tasks = [mkTask(2,'Review demo notes',3,'pending','Today'),mkTask(5,'Read demo chapter',4,'pending','Tomorrow'),mkTask(6,'Tidy desk',3,'completed','Today')];
const mkGoal=(n:number,title:string,v:string,t:string,freq:string)=>({id:`00000000-0000-4000-8000-00000000002${n}`,user_id:DEMO_USER.id,title,description:'Synthetic example goal.',
  status:'active',category:'Learning',measurable:true,progress_mode:'percentage',starting_value:'0',progress_value:v,target_value:t,
  deadline:'2026-12-31T23:00:00Z',created_at:DEMO_USER.created_at,goal_checkins:[],checkin_config:{frequency:freq}});
const goals = [mkGoal(3,'Daily walk','4','7','daily'),mkGoal(4,'Reading','3','7','daily'),mkGoal(5,'Study sessions','2','5','weekly')];
const profile = {user_id:DEMO_USER.id,display_name:'Alex Example',timezone:'Africa/Lagos',current_timezone:'Africa/Lagos',
  scheduling_timezone:'Africa/Lagos',avatar_url:null,avatar_signed_url:null,locale:'en-NG'};
const preferences = {theme_preference:'adaptive',reduced_motion:false,weather_enabled:false,dnd_enabled:false,
  default_reminder_channels:[],untimed_task_reminder_time:'10:00',incomplete_task_reminder_time:'19:00'};
// Prototype copy: richer synthetic ledger so the redesign can be judged
// with living numbers. Still fictional, read-only, clearly labelled demo.
// Fictional round-number ledger (no personal amounts): available ₦46,000, saved ₦15,000.
const mkEntry=(n:number,type:string,amount:string,date:string,source:string,category:string)=>({id:`00000000-0000-4000-8000-${String(40+n).padStart(12,'0')}`,user_id:DEMO_USER.id,type,flow_kind:type,amount,date,source,category});
const demoEntries=[
  mkEntry(1,'income','60000.00','2026-12-01T09:00:00Z','Example income','Income'),
  mkEntry(2,'income','10000.00','2026-12-09T08:00:00Z','Example top-up','Income'),
  mkEntry(3,'expense','2000.00','2026-12-10T12:00:00Z','Example groceries','Food'),
  mkEntry(4,'expense','1000.00','2026-12-11T08:00:00Z','Example transport','Transport'),
  mkEntry(5,'expense','1500.00','2026-12-12T10:00:00Z','Example materials','School'),
  mkEntry(6,'expense','2500.00','2026-12-13T13:00:00Z','Example groceries','Food'),
  mkEntry(7,'expense','500.00','2026-12-14T08:00:00Z','Example transport','Transport'),
  mkEntry(8,'expense','1000.00','2026-12-15T11:00:00Z','Example printing','Printing'),
  mkEntry(9,'expense','500.00','2026-12-16T12:00:00Z','Example lunch','Food'),
  mkEntry(10,'saving','10000.00','2026-12-05T10:00:00Z','Saved for Example laptop goal','Savings'),
  mkEntry(11,'saving','3000.00','2026-12-06T10:00:00Z','Saved for Example cushion goal','Savings'),
  mkEntry(12,'saving','2000.00','2026-12-07T10:00:00Z','Saved for Example materials goal','Savings'),
];
const demoWealth=buildWealthReport({timezone:'Africa/Lagos',today:DEMO_DAY,count:demoEntries.length,
  buckets:[
    {month:'2026-12',kind:'income',category:'Income',amount:'70000.00',count:2},
    {month:'2026-12',kind:'expense',category:'Food',amount:'5000.00',count:3},
    {month:'2026-12',kind:'expense',category:'Transport',amount:'1500.00',count:2},
    {month:'2026-12',kind:'expense',category:'School',amount:'1500.00',count:1},
    {month:'2026-12',kind:'expense',category:'Printing',amount:'1000.00',count:1},
    {month:'2026-12',kind:'saving',category:'Savings',amount:'15000.00',count:3},
  ],
  entries:[...demoEntries].sort((a,b)=>b.date.localeCompare(a.date)),
  targets:[
    {id:'00000000-0000-4000-8000-000000000051',user_id:DEMO_USER.id,title:'Example laptop goal',target_amount:'100000.00',current_amount:'10000.00',status:'active',deadline:null},
    {id:'00000000-0000-4000-8000-000000000052',user_id:DEMO_USER.id,title:'Example cushion goal',target_amount:'40000.00',current_amount:'3000.00',status:'active',deadline:null},
    {id:'00000000-0000-4000-8000-000000000054',user_id:DEMO_USER.id,title:'Example materials goal',target_amount:'20000.00',current_amount:'2000.00',status:'active',deadline:null},
  ],
  debts:[{id:'00000000-0000-4000-8000-000000000053',user_id:DEMO_USER.id,kind:'liability',original_amount:'2000.00',outstanding_amount:'2000.00',due_date:null,status:'open',counterparty:'Example Friend'}],
  expectedFlows:[]},DEMO_USER.id);

const demoDumpItems = [
  {id:'00000000-0000-4000-8000-000000000021',raw_segment:'example subscription 2k monthly',proposed_type:'bill',final_type:null,title:'Example subscription 2k monthly',amount:2000,currency:'NGN',course_code:null,event_date:'2026-12-21',date_certainty:'tentative',confidence:0.9,extracted:{confidenceLabel:'Sure',frequency:'monthly',wealthCategory:'Subscriptions'},reasons:['recurring bill'],status:'proposed',created_at:DEMO_USER.created_at},
  {id:'00000000-0000-4000-8000-000000000022',raw_segment:'food budget 20k this month',proposed_type:'budget',final_type:null,title:'Food budget 20k this month',amount:40000,currency:'NGN',course_code:null,event_date:null,date_certainty:'unknown',confidence:0.9,extracted:{confidenceLabel:'Sure',wealthCategory:'Food'},reasons:['monthly budget limit'],status:'proposed',created_at:DEMO_USER.created_at},
  {id:'00000000-0000-4000-8000-000000000023',raw_segment:'example income 10k next week',proposed_type:'expected',final_type:null,title:'Example income 10k next week',amount:20000,currency:'NGN',course_code:null,event_date:'2026-12-21',date_certainty:'tentative',confidence:0.85,extracted:{confidenceLabel:'Sure',direction:'income',wealthCategory:'Family'},reasons:['money expected in'],status:'proposed',created_at:DEMO_USER.created_at},
  {id:'00000000-0000-4000-8000-000000000024',raw_segment:'i owe example friend 2k',proposed_type:'debt',final_type:'debt',title:'I owe Example Friend 2k',amount:5000,currency:'NGN',course_code:null,event_date:null,date_certainty:'unknown',confidence:0.9,extracted:{confidenceLabel:'Sure',counterparty:'Example Friend',debtKind:'liability'},reasons:['you owe Example Friend'],status:'confirmed',created_record_type:'wealth_debt',created_at:DEMO_USER.created_at},
];
const TT:[number,string,string,string,string,string][]=[ // weekday, code, title, venue, start, end (invented demo timetable)
[1,'DEMO-101','Example foundations','Hall A','10:00','11:00'],[1,'DEMO-102','Example mathematics','Hall B','11:00','12:00'],
[2,'DEMO-103','Example physics','Hall B','12:00','13:00'],[2,'DEMO-201','Example computing','Room 1','14:00','16:00'],
[3,'DEMO-103','Example physics','Hall B','10:00','11:00'],[3,'DEMO-201','Example computing','Room 2','14:00','16:00'],
[4,'DEMO-104','Example practical','Lab 1','08:00','10:00'],[5,'DEMO-105','Example communication','Online','15:00','17:00']];
const courseCodes=[...new Set(TT.map(r=>r[1]))];
const demoCourses={courses:courseCodes.map((code,i)=>({id:`00000000-0000-4000-8000-${String(31+i).padStart(12,'0')}`,code,title:TT.find(r=>r[1]===code)![2],lecturer:null})),
 timetable:TT.map((r,i)=>({id:`00000000-0000-4000-8000-${String(100+i).padStart(12,'0')}`,course_id:`00000000-0000-4000-8000-${String(31+courseCodes.indexOf(r[1])).padStart(12,'0')}`,weekday:r[0],start_time:r[4],end_time:r[5],venue:r[3],kind:'lecture'})),
 materials:[{id:'00000000-0000-4000-8000-000000000033',course_id:`00000000-0000-4000-8000-${String(31+courseCodes.indexOf('DEMO-103')).padStart(12,'0')}`,title:'Example slides (NotebookLM)',kind:'notebooklm',url:null}]};
const context = {day:DEMO_DAY,timezone:'Africa/Lagos',revision:1,captureStartsOn:DEMO_DAY};
const conversation = {id:conversationId,title:'About this synthetic demo',created_at:DEMO_USER.created_at,updated_at:DEMO_USER.created_at};

/** A closed allowlist. Unknown routes never fall through to a live implementation. */
export function demoRead(pathname: string, search = new URLSearchParams()): unknown | undefined {
  if (pathname === '/api/ai/privacy') return {enabled:false,wealthEnabled:false,revision:0,policy:'2026-11-12-free-no-training-v2',acceptedPolicy:null,acceptedAt:null,configured:false};
  if (pathname === '/api/ai/privacy/context') return {context:{policy:'2026-11-12-free-no-training-v2',as_of_date:DEMO_DAY,wealth_included:false,evidence_limit:'Bundled synthetic example; no account or provider access.'},revision:0,notice:'Synthetic context only. No AI provider request.'};
  if (/^\/api\/ai\/domain\/(tasks|goals|assignments|wealth|overview)$/.test(pathname)) return {insight:null,enabled:false,wealthEnabled:false,configured:false,cached:false,source:'none'};
  if (pathname === '/api/crystals') return {enabled:false,revision:1,total:'0',pendingMoment:false};
  if (pathname === '/api/profile') return profile;
  if (pathname === '/api/preferences') return preferences;
  if (pathname === '/api/wealth/csv/context') return {today:DEMO_DAY,timezone:'Africa/Lagos'};
  if (pathname === '/api/wealth/bills') return {today:DEMO_DAY,timezone:'Africa/Lagos',revision:'00000000000000000000000000000000',page:0,hasMore:false,items:[],occurrences:[],plans:{seven:'0.00',thirty:'0.00',overdue:0}};
  if (pathname === '/api/wealth/budgets') return {month:'2026-12-01',currentMonth:'2026-12-01',minimum:'2025-12-01',timezone:'Africa/Lagos',currency:'NGN',startsAt:'2026-11-30T23:00:00Z',endsAt:'2026-12-31T23:00:00Z',items:EXPERIENCE_CONFIG.wealth.categories.map(category=>({category,id:null,revision:0,active:false,limit:null,spent:'0.00',entryCount:0,left:null,percentUsed:null,createdAt:null,updatedAt:null,removedAt:null}))};
  if (pathname === '/api/tasks/week') {
    const dates=['2026-12-13','2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19'];
    return {context,from:dates[0],to:dates[6],minimum:dates[0],maximum:dates[0],revision:'00000000000000000000000000000000',nextCursor:null,
      days:dates.map(day=>({day,timezone:'Africa/Lagos',mode:day<DEMO_DAY?'past':day===DEMO_DAY?'today':'future',evidence:day<DEMO_DAY?'missing':day===DEMO_DAY?'incomplete':'planned',count:null})),
      rows:tasks.map(task=>({id:task.id,title:task.title,nameSource:'current',active:true,cells:dates.map((day,i)=>{
        const scheduled = task.task_schedules.some(schedule => schedule.weekday === i);
        const editable = day === DEMO_DAY && scheduled;
        return {
          day,
          state: day < DEMO_DAY ? 'unverified' : !scheduled ? 'not_scheduled' : editable ? task.today_status : 'planned',
          title: day < DEMO_DAY ? null : task.title,
          revision: editable ? task.daily_revision : null,
          editable,
        };
      })}))};
  }
  if (pathname === '/api/tasks') return tasks;
  if (pathname === '/api/goals') return goals;
  if (pathname === '/api/assignments') { const items=[
    {id:'00000000-0000-4000-8000-000000000061',user_id:DEMO_USER.id,title:'Example lab report',description:null,category:'DEMO-201',course_code:'DEMO-201',deadline:'2026-12-19T12:00:00Z',status:'pending',priority:'medium',computed_status:'upcoming',completed_at:null,created_at:DEMO_USER.created_at},
    {id:'00000000-0000-4000-8000-000000000062',user_id:DEMO_USER.id,title:'Example problem set',description:null,category:'DEMO-102',course_code:'DEMO-102',deadline:'2026-12-22T12:00:00Z',status:'pending',priority:'medium',computed_status:'upcoming',completed_at:null,created_at:DEMO_USER.created_at}];
    if (!search.has('page')) return items;
    const state = search.get('state');
    const from = search.get('from');
    const to = search.get('to');
    const visible = items.filter(item => (!state || ['all', 'active', item.computed_status].includes(state)) &&
      (!from || item.deadline.slice(0, 10) >= from) && (!to || item.deadline.slice(0, 10) <= to));
    return {items:visible.slice(0, Number(search.get('limit') || 30)),hasMore:false,page:0,timezone:'Africa/Lagos',now:'2026-12-16T13:08:00Z',counts:{upcoming:items.length},week:['2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20','2026-12-21','2026-12-22'].map(day=>({day,count:items.filter(item=>item.deadline.startsWith(day)).length}))}; }
  if (pathname === '/api/daily-records/context') return context;
  if (pathname === '/api/daily-records') return {context,snapshots:[]};
  if (/^\/api\/daily-notes\/\d{4}-\d{2}-\d{2}$/.test(pathname)) return {day_key:DEMO_DAY,body:'',revision:0,updated_at:null};
  if (pathname === '/api/wealth') return demoWealth;
  if (pathname === '/api/dumps' && search.get('view') === 'history') return {dumps:[{id:'00000000-0000-4000-8000-000000000020',raw_text:'example subscription 2k monthly. food budget 40k. example income 10k next week. i owe example friend 2k',created_at:DEMO_USER.created_at,items:demoDumpItems}],counts:{waiting:3,confirmed:1,dismissed:0}};
  if (pathname === '/api/dumps') return {items:demoDumpItems.filter(i=>i.status!=='confirmed'),watchlist:[{
    id:'00000000-0000-4000-8000-000000000063',title:'Example test (next week)',course_code:'DEMO-101',
    event_date:'2026-12-23',date_certainty:'tentative',status:'confirmed',created_record_type:'dump_item_watchlist',
  }]};
  if (pathname === '/api/calendar/feed') return {bills:[{id:'demo-bill-1',title:'Example subscription',day:'2026-12-21',amount:2000}],expected:[{id:'demo-exp-1',title:'Example income 10k',direction:'income',amount:10000,expectedOn:'2026-12-21T12:00:00Z',frequency:'one_off'}],tentative:[],available:{bills:true,expected:true,tentative:true}};
  if (pathname === '/api/courses') return demoCourses;
  if (pathname === '/api/attendance') return {records:[]};
  if (['/api/finance','/api/finance/entries','/api/finance/targets','/api/wealth/debts','/api/wealth/expected','/api/reminders'].includes(pathname)) return [];
  if (pathname === '/api/history') {
    const rows = [{id:'synthetic-history',type:'task_completed',entity_type:'task',entity_id:taskId,
    created_at:DEMO_USER.created_at,metadata_json:{title:'Completed task: Tidy desk',date:DEMO_DAY,status:'completed'}}];
    if (!search.has('page')) return rows;
    const page = Number(search.get('page')) || 0;
    const term = search.get('search')?.trim().toLowerCase() || '';
    const matching = rows.filter(row => (!search.get('type') || search.get('type') === row.entity_type || (search.get('type')==='study' && ['assignment','attendance'].includes(row.entity_type))) && (!search.get('status') || search.get('status') === row.metadata_json.status)
      && row.metadata_json.title.toLowerCase().includes(term));
    return {items:page === 0 ? matching : [],hasMore:false,nextPage:page+1,total:matching.length};
  }
  if (pathname === '/api/insights') return [{id:'synthetic-insight',type:'summary',title:'A calm place to explore',
    summary:'These are bundled examples, not personal analytics.',riskLevel:'low',recommendations:['Explore the pages and appearance switch.'],generatedAt:DEMO_USER.created_at}];
  if (pathname === '/api/ai/conversations') return [conversation];
  if (pathname === `/api/ai/conversations/${conversationId}`) return {conversation,messages:[{id:'synthetic-message',role:'assistant',
    content:'This is a bundled example. Live AI, personal context and message sending are disabled in this demo.',created_at:DEMO_USER.created_at}]};
  if (pathname === '/api/telegram/status') return {connected:false,connection:null,demo:true};
  if (pathname === '/api/push/subscribe') return {active:false,demo:true};
  return undefined;
}
