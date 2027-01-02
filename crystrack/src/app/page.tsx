'use client';
import {AnnualActivity} from '@/components/dashboard/activity';
import { routineOnDay } from '@/lib/calendar-date';
import { formatDate } from '@/lib/utils';

import React, { useEffect, useMemo, useState, useRef } from 'react';
import Link from 'next/link';
import { Check, CircleNotch as Loader2, ArrowCounterClockwise as RotateCcw, CaretRight as ChevronRight, Leaf } from '@phosphor-icons/react';
import { useAuth } from '@/components/layout/auth-provider';
import { useTheme } from '@/components/layout/theme-provider';
import { fetcher, isQueued, patch, post } from '@/lib/api';
import { reportSchema, type WealthReport } from '@/lib/wealth-report';
import { decimal, kobo } from '@/lib/budget-money';
import { useWealthCurrency } from '@/lib/wealth-currency';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { nextDailyBoundary } from '@/lib/today-streak';
import { MoneyAmount } from '@/components/wealth/money-amount';
import dynamic from 'next/dynamic';
// Lazy: new upgrade cards must not weigh down first paint on slow networks.
const ArcticTour = dynamic(() => import('@/components/dashboard/arctic-tour').then(m => m.ArcticTour), { ssr: false });
const TodayClasses = dynamic(() => import('@/components/dashboard/today-classes').then(m => m.TodayClasses), { ssr: false, loading: () => <section className="panorama" aria-label="Today's classes" data-class-state="loading"><div className="pin-stage"><p className="stage-note" role="status">Loading today’s classes…</p></div></section> });
import {
  dayInTimezone,
  dueSoonAssignments,
  nextTodayTaskStatus,
  summarizeToday, isOpenTask, isDueToday,
  type TodayMutation,
} from '@/lib/today-progress';

function recentBalance(report: WealthReport) {
  const { today, timezone, ledgerCount } = report.reporting;
  const date = new Date(today + 'T12:00:00Z');
  const days = Array.from({ length: 7 }, (_, index) =>
    new Date(date.getTime() - (6 - index) * 864e5).toISOString().slice(0, 10));
  const entries = report.entries.map(entry => ({
    day: dayInTimezone(timezone, new Date(entry.date)).dateKey,
    amount: kobo(entry.amount),
    kind: entry.flow_kind ?? entry.type,
  }));
  const oldestDay = entries.at(-1)?.day;
  if (!report.week && ledgerCount > entries.length && (!oldestDay || oldestDay >= days[0])) return null;

  let closing = kobo(report.summary.availableBalance);
  let spent = BigInt(0);
  const movement = new Map<string, bigint>();
  if (report.week) {
    for (const entry of report.week.days) {
      spent += kobo(entry.expense);
      movement.set(entry.day, kobo(entry.movement));
    }
  } else {
    for (const entry of entries) {
      if (entry.day < days[0]) continue;
      const delta = ['income', 'borrow', 'receivable_repayment', 'savings_release'].includes(entry.kind) ? entry.amount
        : ['expense', 'saving', 'lend', 'liability_repayment'].includes(entry.kind) ? -entry.amount : BigInt(0);
      if (entry.kind === 'expense') spent += entry.amount;
      movement.set(entry.day, (movement.get(entry.day) ?? BigInt(0)) + delta);
    }
  }
  const balances = days.toReversed().map(day => {
    const endOfDay = closing;
    closing -= movement.get(day) ?? BigInt(0);
    return endOfDay;
  }).reverse();
  const low = balances.reduce((a, b) => a < b ? a : b);
  const high = balances.reduce((a, b) => a > b ? a : b);
  const points = balances.map((value, i) =>
    `${i * 14 + 1},${high === low ? 13 : 24 - Number((value - low) * BigInt(2000) / (high - low)) / 100}`
  ).join(' ');
  return { spent: decimal(spent), points };
}

function checkInDue(goal: any, dateKey: string, weekday: number, timezone: string) {
  if (goal.checkin_config?.enabled === false) return false;
  const config = goal.checkin_config || {};
  const frequency = config.frequency || 'weekly';
  const scheduled =
    frequency === 'daily' ||
    (Array.isArray(config.days) && config.days.map(Number).includes(weekday));

  if (!scheduled) return false;

  return !(goal.goal_checkins || []).some((item: any) => {
    const date = new Date(item.created_at);
    return !Number.isNaN(date.getTime()) && dayInTimezone(timezone, date).dateKey === dateKey;
  });
}

export default function DashboardPage() {
  const { user } = useAuth();
  const { environment } = useTheme();

  const [loading, setLoading] = useState(true);
  const todayGridRef = useRef<HTMLDivElement>(null);
  // Size the first fold from its real position, including the responsive header
  // and any honest preview/status notices; never reserve a fake fixed header.
  useEffect(() => {
    const grid = todayGridRef.current;
    if (!grid) return;
    const measure = () => {
      const top = Math.max(0, grid.getBoundingClientRect().top + window.scrollY);
      const value = `${Math.round(top)}px`;
      if (grid.style.getPropertyValue('--today-grid-top') !== value) {
        grid.style.setProperty('--today-grid-top', value);
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(grid);
    const header = document.querySelector('.arctic-topbar');
    if (header) observer?.observe(header);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [loading]);
  const [dailyBoundary, setDailyBoundary] = useState(0);
  useEffect(() => {
    const refreshDay = () => setDailyBoundary(value => value + 1);
    window.addEventListener('crystrack-daily-boundary', refreshDay);
    window.addEventListener('crystrack-offline-confirmed',refreshDay);
    return () => {window.removeEventListener('crystrack-daily-boundary', refreshDay);window.removeEventListener('crystrack-offline-confirmed',refreshDay);};
  }, []);
  const [tasks, setTasks] = useState<any[]>([]);
  const [taskLoadFailed, setTaskLoadFailed] = useState(false);
  const [goals, setGoals] = useState<any[]>([]);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [watchlist, setWatchlist] = useState<number | null>(null);
  const [wealth, setWealth] = useState<any>({
    summary: null,
    entries: [],
    targets: [],
    debts: [],
    expectedFlows: [],
  });
  const wealthRead=useRef(0);
  const reportZone=wealth.reporting?.timezone;const reportDay=wealth.reporting?.today;
  useEffect(()=>{
    let active=true;
    const refresh=async()=>{if(document.visibilityState==='hidden')return;const seq=++wealthRead.current;setWealth((old:any)=>({...old,summary:null}));try{const r=reportSchema.parse(await fetcher('/api/wealth',{cache:'no-store'}));if(active&&seq===wealthRead.current)setWealth(r);}catch{if(active&&seq===wealthRead.current)setWealth({summary:null});}};
    const trigger=()=>void refresh();window.addEventListener('focus',trigger);document.addEventListener('visibilitychange',trigger);
    const t=reportZone?setTimeout(trigger,nextDailyBoundary(reportZone)):null;
    return()=>{active=false;window.removeEventListener('focus',trigger);document.removeEventListener('visibilitychange',trigger);if(t)clearTimeout(t);};
  },[user?.id,reportZone,reportDay]);
  const [dayContext, setDayContext] = useState<{ dateKey: string; weekday: number; timezone: string } | null>(null);
  const [taskError, setTaskError] = useState('');
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [undoAction, setUndoAction] = useState<{ taskId: string; title: string; action: TodayMutation; dateKey: string } | null>(null);
  const { currency, setCurrency, rate, loadingRate } = useWealthCurrency();
  const [weekSelection, setWeekSelection] = useState<string | null>(null);
  const [tourWeek, setTourWeek] = useState(false);
  useEffect(() => {
    const highlight = (event: Event) => {
      if (event instanceof CustomEvent) setTourWeek(event.detail === 'week');
    };
    window.addEventListener('crystrack-arctic-tour', highlight);
    return () => window.removeEventListener('crystrack-arctic-tour', highlight);
  }, []);
  const [classCtx, setClassCtx] = useState<any>(null);
  const [weekClasses, setWeekClasses] = useState<number[]>([]);
  useEffect(() => { let on = true; fetcher('/api/courses').then((d: any) => { if (!on) return; const counts = [0,0,0,0,0,0,0]; for (const t of d?.timetable || []) if (counts[t.weekday] !== undefined) counts[t.weekday]++; setWeekClasses(counts); }).catch(() => {}); return () => { on = false; }; }, []);
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => { if (new URLSearchParams(location.search).get('tour') === '1') queueMicrotask(() => setTourOpen(true)); }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      const wealthSequence=++wealthRead.current;

      // Use the saved profile timezone for the daily date and task schedule.
      const [profile, saved] = await Promise.all([
        fetcher('/api/profile').catch(() => null),
        fetcher('/api/daily-records/context').catch(() => null),
      ]);
      const timezone = profile?.scheduling_timezone || profile?.timezone || profile?.current_timezone || environment.timezone || 'UTC';
      const context = saved ? {dateKey:saved.day,weekday:new Date(`${saved.day}T12:00:00Z`).getUTCDay(),timezone:saved.timezone} : { ...dayInTimezone(timezone), timezone };
      const date = context.dateKey;
      const weekday = context.weekday;

      const [
        taskData,
        goalData,
        assignmentData,
        wealthData,
        dumps,
      ] = await Promise.all([
        fetcher(`/api/tasks?date=${date}&weekday=${weekday}`).catch(() => null),
        fetcher('/api/goals').catch(() => []),
        fetcher('/api/assignments').catch(() => []),
        fetcher('/api/wealth').then(value=>reportSchema.parse(value)).catch(() => ({
          summary: null,
          entries: [],
          targets: [],
          debts: [],
          expectedFlows: [],
        })),
        fetcher('/api/dumps').catch(() => null),
      ]);

      if (!active) return;
      setDayContext(context);
      setTasks(Array.isArray(taskData) ? taskData : []);
      setTaskLoadFailed(!Array.isArray(taskData));
      setGoals(Array.isArray(goalData) ? goalData : []);
      setAssignments(Array.isArray(assignmentData) ? assignmentData : []);
      if(wealthSequence===wealthRead.current)setWealth(wealthData);
      setWatchlist(Array.isArray(dumps?.watchlist) ? dumps.watchlist.length : null);
      setLoading(false);
    };

    void load();
    // Hard cap: Today paints within 4s even if every API hangs; data
    // fills in when it arrives. Loading-forever is the Nigeria failure.
    const cap = window.setTimeout(() => { if (active) setLoading(false); }, 4000);
    return () => { active = false; window.clearTimeout(cap); };
  }, [environment.timezone, dailyBoundary]);

  useEffect(() => {
    if (!undoAction) return;
    const timeout = window.setTimeout(() => setUndoAction(null), 7000);
    return () => window.clearTimeout(timeout);
  }, [undoAction]);

  const changeTask = async (
    task: any,
    action: TodayMutation,
    undo = false,
    undoDate?: string,
  ) => {
    if (!dayContext || busyTaskId) return;
    const date = undoDate || dayContext.dateKey;
    if (date !== dayContext.dateKey || dayInTimezone(dayContext.timezone).dateKey !== dayContext.dateKey) {
      setTaskError('The day has changed. Refresh Today before making another change.');
      return;
    }

    const before = task.today_status || 'pending';
    const next = nextTodayTaskStatus(before, action);
    if (!next) return;

    // Optimistic: the tap counts immediately. Online it confirms in the
    // background; offline it is queued on this device and syncs itself.
    setTasks((current) => current.map((entry) =>
      entry.id === task.id ? { ...entry, today_status: next } : entry));
    setBusyTaskId(task.id);
    setTaskError('');

    try {
      const oneOff = task.task_date || task.can_complete_dated;
      const occurrence = oneOff ? await patch('/api/tasks', {id:task.id,revision:task.task_revision,done:next==='completed'}) : await post(
        `/api/tasks/${encodeURIComponent(task.id)}/occurrences/${date}/${action}`, {desiredStatus:next,expectedRevision:task.daily_revision,requestId:crypto.randomUUID()},
      );
      if (isQueued(occurrence)) {
        // Saved on this device; the sync pill shows it and background
        // sync confirms it. Keep the optimistic status, no error.
        if (!undo) setUndoAction({ taskId: task.id, title: task.title, action, dateKey: date });
        return;
      }
      setTasks((current) => current.map((entry) =>
        entry.id === task.id ? { ...entry, today_status: occurrence?.status || next, ...(oneOff ? {task_revision:task.task_revision+1} : {daily_revision:occurrence.revision}) } : entry));
      const refreshed = await fetcher(
        `/api/tasks?date=${dayContext.dateKey}&weekday=${dayContext.weekday}`,
      ).catch(() => null);
      if (Array.isArray(refreshed)) setTasks(refreshed);

      if (undo) {
        setUndoAction(null);
      } else {
        setUndoAction({ taskId: task.id, title: task.title, action, dateKey: date });
      }
    } catch (error) {
      setTasks((current) => current.map((entry) =>
        entry.id === task.id ? { ...entry, today_status: before } : entry));
      setTaskError(error instanceof Error ? error.message : 'Could not update this task. Please try again.');
    } finally {
      // Even a failed response may have committed: verify history, never award optimistically.
      window.dispatchEvent(new Event('crystrack-activity-updated'));
      setBusyTaskId(null);
    }
  };

  const undoLastTaskAction = () => {
    if (!undoAction) return;
    const task = tasks.find((entry) => entry.id === undoAction.taskId);
    if (task) void changeTask(task, undoAction.action, true, undoAction.dateKey);
  };

  // The approved next-move card includes the upcoming task as well as today's work.
  // Only the authoritative current occurrence can be completed from this card.
  const todayTasks = useMemo(() => [...tasks].sort((a,b) =>
    Number(isOpenTask(b))-Number(isOpenTask(a)) ||
    Number(isDueToday(b))-Number(isDueToday(a)) || Number(!!b.can_complete_dated)-Number(!!a.can_complete_dated)
  ), [tasks]);
  const progress = summarizeToday(tasks);
  const completedTasks = progress.completed;
  const dueGoals = dayContext
    ? goals.filter((goal) => checkInDue(goal, dayContext.dateKey, dayContext.weekday, dayContext.timezone))
    : [];
  const upcomingAssignments = dueSoonAssignments(assignments);

  const urgentAssignments = assignments.filter(
    (item) =>
      item.computed_status === 'overdue' ||
      item.computed_status === 'due_today',
  ).length;

  const wealthSummary = wealth.summary;
  const totalSavings = wealthSummary?.savedBalance;

  const weekStart = dayContext ? (() => { const d = new Date(`${dayContext.dateKey}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - ((dayContext.weekday + 6) % 7)); return d; })() : null;
  const loadDays = Array.from({ length: 7 }, (_, i) => {
    const day = weekStart ? new Date(weekStart.getTime() + i * 864e5) : new Date();
    const key = day.toISOString().slice(0, 10);
    const weekday = (i + 1) % 7;
    const count = (weekClasses[weekday] || 0)
      + tasks.filter((t: any) => t.task_date ? t.task_date === key && !t.task_tentative
        : (t.task_schedules || []).some((sc: any) => routineOnDay(sc, key, weekday, dayContext?.timezone || 'UTC'))).length
      + assignments.filter((item) => item.deadline && dayInTimezone(dayContext?.timezone || 'UTC', new Date(item.deadline)).dateKey === key).length;
    return { key, label: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][i], count, today: dayContext?.dateKey === key };
  });
  const weekMax = Math.max(1, ...loadDays.map(d=>d.count));

  if (loading) {
    return (
      <div ref={todayGridRef} className="today-grid" aria-busy="true" aria-label="Loading today">
        <div className="today-head"><p className="greeting">Today, as it is.</p>
          <div className="mt-3 h-16 w-72 max-w-full rounded-2xl" style={{background:'var(--surface-2)'}} /></div>
        <div className="panorama" />
        <section className="overview-panel overview-skeleton" aria-hidden="true" />
        <div className="today-lower" aria-hidden="true"><section className="panel" /><section className="panel" /><section className="panel" /></div>
        <span className="sr-only" role="status">Loading today…</span>
      </div>
    );
  }

  const dateLabel = dayContext ? formatDate(dayContext.dateKey) : '';
  const weekLabel = weekStart ? `${weekStart.toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})} – ${new Date(weekStart.getTime()+6*864e5).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})} · this week` : 'This week';
  const recent = wealthSummary ? recentBalance(wealth) : null;
  const activeAssignments = assignments.filter(item => item.status !== 'completed' && item.status !== 'archived');
  const overdueCount = activeAssignments.filter(item => item.computed_status === 'overdue').length;
  const openTasks = tasks.filter(isOpenTask).length;
  const dueThisWeek = activeAssignments.filter(item => {
    if (!item.deadline) return false;
    const date = dayInTimezone(dayContext?.timezone || 'UTC', new Date(item.deadline)).dateKey;
    return loadDays.some(day => day.key === date);
  }).length;
  const submitted = assignments.filter(item => item.completed_at &&
    dayInTimezone(dayContext?.timezone || 'UTC', new Date(item.completed_at)).dateKey === dayContext?.dateKey).length;
  const commitments = progress.total + (classCtx?.classes.length || 0) + dueThisWeek + submitted;
  const commitmentsDone = completedTasks + (classCtx?.attendedCount || 0) + submitted;
  const momentumPct = commitments ? Math.round((commitmentsDone / commitments) * 100) : 0;
  const activeWeekDay = tourWeek ? loadDays[4]
    : loadDays.find(day => day.key === weekSelection) ?? loadDays.find(day => day.today) ?? loadDays[0];
  return (
    <div className="pb-6">
      <div ref={todayGridRef} className="today-grid">
        <div className="today-head">
          <p className="greeting">Today, as it is.</p>
          <h1>{dateLabel}</h1>
          <div className="day-context">
            <span>{classCtx ? `${classCtx.classes.length} class${classCtx.classes.length === 1 ? '' : 'es'}` : 'Classes loading'}</span><i className="context-dot" aria-hidden="true" />
            <span>{openTasks} open task{openTasks === 1 ? '' : 's'}</span><i className="context-dot" aria-hidden="true" />
            {urgentAssignments ? <Link href="/assignments">{urgentAssignments} assignment{urgentAssignments === 1 ? '' : 's'} due</Link> : <span>A little space to focus</span>}
          </div>
          <div className="mini-actions">
            <button type="button" className="arctic-btn" onClick={() => setTourOpen(true)}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d="m9 5 11 7-11 7Z" /></svg> Play tour</button>
            <span className="live-label"><i aria-hidden="true" />Your day, at your pace</span>
          </div>
          {tourOpen && <ArcticTour onStop={() => setTourOpen(false)} />}
        </div>

        <TodayClasses key={user?.id} timezone={dayContext?.timezone || environment.timezone || 'UTC'} onContext={setClassCtx} />

        <section className="overview-panel" aria-label="Life overview">
          <div className="overview-heading"><h2>Life overview</h2><p>{weekLabel}</p></div>
          {!wealthSummary ? <p role="status" className="mt-4 text-sm" style={{color:'var(--muted)'}}>You’re offline and there’s no saved Wealth copy yet. Balances will appear when the connection returns.</p> : <>
          <div className="kpi-primary">
            <span className="kpi-label">Spendable balance</span>
            <p className="balance-value"><MoneyAmount amount={wealthSummary.safeToSpend} currency={currency} rate={rate?.usdNgn} inspect={false} /></p>
            <div className="kpi-trend">
              <div><span className="kpi-caption">Last 7 days</span>
              <p className="kpi-detail">{recent ? <><MoneyAmount amount={recent.spent} currency={currency} rate={rate?.usdNgn} inspect={false} /> spent</> : 'Full week unavailable'}</p></div>
              {recent && <svg width="86" height="26" viewBox="0 0 86 26" role="img" aria-label="Daily available balance over the last seven days"><polyline fill="none" stroke="var(--accent)" strokeWidth="1.5" points={recent.points} /></svg>}
            </div>
          </div>
          <div className="kpi-secondary">
            <div className="kpi-copy"><p className="kpi-label">Today’s tasks</p><p className="kpi-detail">{progress.remaining} remaining today</p></div>
            <p className="stat-value">{completedTasks}<small>/ {progress.total}</small></p>
            <div className="progress" style={{gridColumn:'1 / -1'}} role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Task completion"><i style={{width:`${progress.percent}%`}} /></div>
          </div>
          <div className="kpi-secondary">
            <div className="kpi-copy"><p className="kpi-label">Assignments due</p><p className="kpi-detail">{overdueCount} overdue · {watchlist === null ? 'Watchlist unavailable' : `${watchlist} on Watchlist`}</p></div>
            <div className="stat-value assignment-count">{dueThisWeek}<small>this week</small></div>
          </div>
          <div className="kpi-secondary">
            <div className="kpi-copy"><p className="kpi-label">Set aside</p><p className="kpi-detail">{(wealth.targets || []).length} savings goal{(wealth.targets || []).length === 1 ? '' : 's'}</p></div>
            <strong className="stat-value balance-value">{totalSavings === undefined ? '—' : <MoneyAmount amount={totalSavings} currency={currency} rate={rate?.usdNgn} inspect={false} />}</strong>
          </div>
          </>}
          <div className="overview-foot">
            <span>{currency === 'NGN' ? 'Just this moment. No pressure.' : rate ? isRestrictedPreview() ? 'Synthetic USD rate' : rate.stale ? 'Cached USD reference rate' : 'USD reference rate' : loadingRate ? 'Loading USD reference rate…' : 'USD conversion unavailable'}</span>
            <button type="button" onClick={() => setCurrency(currency === 'NGN' ? 'USD' : 'NGN')} aria-label="Toggle currency view">₦ / $</button>
          </div>
        </section>

        <div className="today-lower">
          <section className="panel next-tasks" aria-label="Your next move">
            <div className="flex items-start justify-between"><div><h2>Your next move</h2><p className="sub">Small things, a little lighter.</p></div><Link href="/tasks" aria-label="Open Tasks" className="arctic-quiet-icon"><ChevronRight size={17}/></Link></div>
            <div className="mt-2">
              {todayTasks.slice(0, 3).map((task: any) => (
                <div key={task.id} className="next-row">
                  <button type="button" aria-label={task.today_status === 'completed' ? `Mark ${task.title} incomplete` : `Complete ${task.title}`} aria-pressed={task.today_status === 'completed'}
                    disabled={busyTaskId !== null || (!task.scheduled_today && !task.can_complete_dated) || task.today_status === 'skipped' || task.today_status === 'missed'}
                    onClick={() => void changeTask(task, 'toggle')} className={`next-check${task.today_status === 'completed' ? ' done' : ''}`}>
                    {busyTaskId === task.id ? <Loader2 className="h-4 w-4 animate-spin" /> : task.today_status === 'completed' ? <Check className="h-4 w-4" /> : null}
                  </button>
                  <div className="min-w-0">
                    <p className={`truncate text-sm ${task.today_status === 'completed' ? 'line-through opacity-60' : ''}`}>{task.title}</p>
                    <p className="text-xs" style={{color:'var(--muted)'}}>{task.today_status === 'completed' ? 'Complete' : task.today_status === 'skipped' ? 'Skipped today' : task.due_label || (task.scheduled_today ? 'Today' : 'Upcoming')}</p>
                  </div>
                </div>
              ))}
              {taskLoadFailed ? <p role="alert" className="py-4 text-sm">Today&apos;s tasks could not be loaded.</p> : todayTasks.length === 0 && <p className="py-4 text-sm" style={{color:'var(--muted)'}}>Nothing scheduled today. Add a task when you are ready.</p>}
            </div>
            <p className="focus-caption"><Leaf size={12} aria-hidden="true"/> One thing at a time is enough.</p>
            {undoAction && <button type="button" onClick={undoLastTaskAction} className="arctic-btn mt-3"><RotateCcw className="h-4 w-4" /> Undo {undoAction.title}</button>}
            {taskError && <p role="alert" className="mt-2 text-xs">{taskError}</p>}
          </section>

          <section className="panel rhythm-panel" aria-label="Your momentum">
            <h2>Your momentum</h2>
            <p className="sub">Tasks, assignments &amp; today&apos;s classes</p>
            <div className="gauge-wrap" role="img" aria-label={`${momentumPct}% of commitments done`}>
              <svg className="gauge-svg" viewBox="0 0 240 166" aria-hidden="true">
                <g className="gauge-ticks">{Array.from({length:25},(_,i)=>{
                  const a=(140+i*(260/24))*Math.PI/180,cx=120,cy=115,r1=86,r2=i%4?90:94;
                  return <line key={i} x1={cx+r1*Math.cos(a)} y1={cy+r1*Math.sin(a)} x2={cx+r2*Math.cos(a)} y2={cy+r2*Math.sin(a)}/>;
                })}</g>
                <path className="gauge-track" d="M62.5 163.2 A75 75 0 1 1 177.5 163.2"/>
                {momentumPct>0&&<path className="gauge-fill" d="M62.5 163.2 A75 75 0 1 1 177.5 163.2" pathLength="100" strokeDasharray="100" strokeDashoffset={100-momentumPct}/>}
              </svg>
              <div className="gauge-number"><strong>{momentumPct}<small>%</small></strong><span>{commitmentsDone} of {commitments} commitments done</span></div>
            </div>
            <div className="gauge-caption"><span className={`arctic-quiet-status${momentumPct>=60?' is-good':''}`}><i aria-hidden="true"/>{momentumPct>=60?'On track':'One step at a time'}</span></div>
          </section>

          <section className="panel week-panel" aria-label="This week">
            <div className="flex items-start justify-between"><div><h2>This week</h2><p className="sub">Classes, tasks &amp; due dates</p></div><Link href="/calendar" aria-label="Open Calendar" className="arctic-quiet-icon"><ChevronRight size={17}/></Link></div>
            <div className="bar-chart" data-kind="count" aria-label="Items by day">
              <div className="chart-grid" aria-hidden="true"><span>{weekMax}</span><span>{Math.round(weekMax/2)}</span><span>0</span></div>
              <div className="chart-bars" role="group" aria-label="Choose a day to see commitments">
                {loadDays.map(d=><button key={d.key} type="button" className={`bar-column${activeWeekDay===d?' selected':''}`} aria-label={`${d.label}: ${d.count} items`} aria-pressed={activeWeekDay===d} onClick={()=>setWeekSelection(d.key)}>
                  <span className="bar-tooltip">{d.label} · {d.count} items</span>
                  <span className="bar-track"><i style={{height:`${d.count>0?Math.max(3,d.count/weekMax*100):0}%`}}/></span>
                  <span className="bar-label">{d.label}</span>
                </button>)}
              </div>
            </div>
          </section>
        </div>
      </div>
      {dayContext && <AnnualActivity today={dayContext.dateKey}/>}

    </div>
  );
}
