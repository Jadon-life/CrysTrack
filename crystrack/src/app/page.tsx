'use client';

import React, { useEffect, useMemo, useState, useRef } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Check,
  Loader2,
  MessageSquareText,
  Plus,
  RotateCcw,
  Target,
} from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
import { MiniCalendar } from '@/components/dashboard/mini-calendar';
import { TodayStreak } from '@/components/dashboard/today-streak';
import { CalmDisclosure } from '@/components/shared/calm-disclosure';
import { useAuth } from '@/components/layout/auth-provider';
import { useTheme } from '@/components/layout/theme-provider';
import { fetcher, isQueued, post } from '@/lib/api';
import { reportSchema } from '@/lib/wealth-report';
import { nextDailyBoundary } from '@/lib/today-streak';
import { MoneyAmount } from '@/components/wealth/money-amount';
import dynamic from 'next/dynamic';
// Lazy: new upgrade cards must not weigh down first paint on slow networks.
const DomainInsightCard = dynamic(() => import('@/components/ai/domain-insight-card').then(m => m.DomainInsightCard), { ssr: false });
const TodayClasses = dynamic(() => import('@/components/dashboard/today-classes').then(m => m.TodayClasses), { ssr: false });
import {
  dayInTimezone,
  dueSoonAssignments,
  groupTodayTasks,
  nextTodayTaskStatus,
  summarizeToday,
  type TodayMutation,
} from '@/lib/today-progress';

function checkInDue(goal: any, dateKey: string, weekday: number, timezone: string) {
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

function goalPercent(goal: any) {
  if (goal.progress_mode !== 'percentage' && !goal.measurable) return null;

  const start = goal.starting_value == null ? 0 : Number(goal.starting_value);
  const current = Number(goal.progress_value ?? start);
  const target = Number(goal.target_value);

  if (!Number.isFinite(target) || target === start) return null;

  return Math.max(
    0,
    Math.min(100, Math.round(((current - start) / (target - start)) * 100)),
  );
}

export default function DashboardPage() {
  const { user } = useAuth();
  const { environment } = useTheme();

  const [loading, setLoading] = useState(true);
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
  const [history, setHistory] = useState<any[]>([]);
  const [reminders, setReminders] = useState<any[]>([]);
  const [dayContext, setDayContext] = useState<{ dateKey: string; weekday: number; timezone: string } | null>(null);
  const [taskError, setTaskError] = useState('');
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [undoAction, setUndoAction] = useState<{ taskId: string; title: string; action: TodayMutation; dateKey: string } | null>(null);
  const [currency, setCurrency] = useState<'NGN'|'USD'>('NGN');
  const [classCtx, setClassCtx] = useState<any>(null);
  const [weekClasses, setWeekClasses] = useState<number[]>([]);
  useEffect(() => { let on = true; fetcher('/api/courses').then((d: any) => { if (!on) return; const counts = [0,0,0,0,0,0,0]; for (const t of d?.timetable || []) if (counts[t.weekday] !== undefined) counts[t.weekday]++; setWeekClasses(counts); }).catch(() => {}); return () => { on = false; }; }, []);
  const [tourStep, setTourStep] = useState<number | null>(null);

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
        historyData,
        reminderData,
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
        fetcher('/api/history').catch(() => []),
        fetcher('/api/reminders?limit=6').catch(() => []),
      ]);

      if (!active) return;
      setDayContext(context);
      setTasks(Array.isArray(taskData) ? taskData : []);
      setTaskLoadFailed(!Array.isArray(taskData));
      setGoals(Array.isArray(goalData) ? goalData : []);
      setAssignments(Array.isArray(assignmentData) ? assignmentData : []);
      if(wealthSequence===wealthRead.current)setWealth(wealthData);
      setHistory(Array.isArray(historyData) ? historyData : []);
      setReminders(Array.isArray(reminderData) ? reminderData : []);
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
      const occurrence = await post(
        `/api/tasks/${encodeURIComponent(task.id)}/occurrences/${date}/${action}`, {desiredStatus:next,expectedRevision:task.daily_revision,requestId:crypto.randomUUID()},
      );
      if (isQueued(occurrence)) {
        // Saved on this device; the sync pill shows it and background
        // sync confirms it. Keep the optimistic status, no error.
        if (!undo) setUndoAction({ taskId: task.id, title: task.title, action, dateKey: date });
        return;
      }
      setTasks((current) => current.map((entry) =>
        entry.id === task.id ? { ...entry, today_status: occurrence?.status || next, daily_revision:occurrence.revision } : entry));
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

  const todayTasks = useMemo(
    () => tasks.filter((task) => task.scheduled_today),
    [tasks],
  );
  const todayGroups = useMemo(() => groupTodayTasks(todayTasks), [todayTasks]);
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
      + tasks.filter((t: any) => (t.task_schedules || []).some((sc: any) => sc.weekday === weekday)).length
      + assignments.filter((item) => String(item.deadline || '').slice(0, 10) === key).length;
    return { label: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][i], count, today: dayContext?.dateKey === key };
  });
  const nextAssignment = upcomingAssignments[0];

  if (loading) {
    return (
      <div className="today-grid" aria-busy="true" aria-label="Loading today">
        <div className="today-head"><p className="greeting">Today, as it is.</p>
          <div className="mt-3 h-16 w-72 max-w-full rounded-2xl" style={{background:'var(--surface-2)'}} /></div>
        <div className="panorama" />
        <section className="overview-panel overview-skeleton" aria-hidden="true" />
        <div className="today-lower" aria-hidden="true"><section className="panel" /><section className="panel" /><section className="panel" /></div>
        <span className="sr-only" role="status">Loading today…</span>
      </div>
    );
  }

  const dateObj = dayContext ? new Date(`${dayContext.dateKey}T12:00:00Z`) : null;
  const dateLabel = dateObj ? dateObj.toLocaleDateString('en-GB', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).replace(/^(\w{3}) (\d+) (\w{3})$/, '$1, $3 $2') : '';
  const weekLabel = weekStart ? `${weekStart.toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})} – ${new Date(weekStart.getTime()+6*864e5).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})} · this week` : 'This week';
  const reportDayKey = wealth.reporting?.today || dayContext?.dateKey || '';
  const spend7 = (wealth.entries || []).filter((e: any) => (e.flow_kind || e.type) === 'expense' && String(e.date).slice(0,10) <= reportDayKey && String(e.date).slice(0,10) > new Date(new Date(`${reportDayKey}T12:00:00Z`).getTime() - 7*864e5).toISOString().slice(0,10)).sort((x: any, y: any) => String(x.date).localeCompare(String(y.date)));
  const spent7Total = spend7.reduce((sum: number, e: any) => sum + Math.abs(Number(e.amount) || 0), 0);
  const spark = spend7.map((e: any) => Math.abs(Number(e.amount) || 0));
  const sparkMax = Math.max(1, ...spark);
  const watchCount = assignments.filter((a: any) => !a.deadline).length;
  const openTasks = tasks.filter((t: any) => t.today_status !== 'completed').length;
  const dueThisWeek = assignments.filter((a: any) => a.deadline && weekStart && String(a.deadline).slice(0,10) >= weekStart.toISOString().slice(0,10) && String(a.deadline).slice(0,10) <= new Date(weekStart.getTime()+6*864e5).toISOString().slice(0,10)).length;
  const commitments = tasks.length + (classCtx?.classes.length || 0) + assignments.length;
  const commitmentsDone = completedTasks + (classCtx?.attendedCount || 0);
  const momentumPct = commitments ? Math.round((commitmentsDone / commitments) * 100) : 0;
  const tourCaptions = ['Your day, in focus.', 'Tap a class. Make it yours.', 'Dump it here. Check my reading before anything saves.', 'Life overview keeps money, tasks and Watchlist in one place.'];
  return (
    <div className="pb-6">
      {urgentAssignments > 0 && <a href="#today-deadlines" className="mb-3 flex min-h-10 items-center gap-2 rounded-full border border-white/20 bg-black/30 px-4 py-3 text-sm font-semibold text-white underline underline-offset-4"><AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />{urgentAssignments} assignment{urgentAssignments===1?'':'s'} need attention · View deadlines</a>}
      <div className="today-grid">
        <div className="today-head">
          <p className="greeting">Today, as it is.</p>
          <h1>{dateLabel}{dateObj && <span>{dateObj.getUTCFullYear()}</span>}</h1>
          <div className="day-context">
            <span>{classCtx ? `${classCtx.classes.length} class${classCtx.classes.length === 1 ? '' : 'es'}` : 'Classes loading'}</span><span aria-hidden="true">·</span>
            <span>{openTasks} open task{openTasks === 1 ? '' : 's'}</span><span aria-hidden="true">·</span>
            <span>A little space to focus</span>
            {(environment.city || environment.temperatureC != null) && <span>{environment.city || 'Local'} · {environment.temperatureC == null ? '--' : `${Math.round(environment.temperatureC)}°C`}</span>}
          </div>
          <div className="mini-actions">
            <button type="button" className="arctic-btn" onClick={() => setTourStep(0)}>▷ Play tour</button>
            <span className="self-center text-xs" style={{color:'var(--scene-muted)'}}>• Your day, at your pace</span>
          </div>
          {tourStep !== null && (
            <div role="status" className="mt-3 max-w-md rounded-2xl border border-white/15 bg-black/40 p-4 text-sm text-white backdrop-blur">
              <p>{tourCaptions[tourStep]}</p>
              <div className="mt-3 flex gap-2">
                {tourStep < tourCaptions.length - 1
                  ? <button type="button" className="arctic-btn" onClick={() => setTourStep(tourStep + 1)}>Next</button>
                  : <button type="button" className="arctic-btn" onClick={() => setTourStep(null)}>Done</button>}
                <button type="button" className="arctic-btn" onClick={() => setTourStep(null)}>Stop tour</button>
              </div>
            </div>
          )}
        </div>

        <TodayClasses timezone={dayContext?.timezone || environment.timezone || 'UTC'} onContext={setClassCtx} />

        <section className="overview-panel" aria-label="Life overview">
          <h2>Life overview</h2>
          <p className="text-xs" style={{color:'var(--muted)'}}>{weekLabel}</p>
          {!wealthSummary ? <p role="status" className="mt-4 text-sm" style={{color:'var(--muted)'}}>You’re offline and there’s no saved Wealth copy yet. Balances will appear when the connection returns.</p> : <>
          <div className="kpi-primary">
            <p className="text-xs" style={{color:'var(--muted)'}}>Spendable balance</p>
            <p className="mt-1 text-4xl font-medium tabular-nums tracking-tight"><MoneyAmount amount={wealthSummary.availableBalance || 0} currency={currency} rate={currency === 'USD' ? 1550 : null} inspect={false} /></p>
            <div className="mt-3 flex items-end justify-between gap-3">
              <div><p className="text-xs" style={{color:'var(--muted)'}}>Last 7 days</p>
              <p className="text-xs font-medium"><MoneyAmount amount={spent7Total} currency={currency} rate={currency === 'USD' ? 1550 : null} inspect={false} /> spent</p></div>
              <svg width="86" height="26" viewBox="0 0 86 26" aria-hidden="true"><polyline fill="none" stroke="var(--accent)" strokeWidth="1.5" points={spark.length ? spark.map((v: number, i: number) => `${(i / Math.max(1, spark.length - 1)) * 84 + 1},${24 - (v / sparkMax) * 20}`).join(' ') : '1,24 85,24'} /></svg>
            </div>
          </div>
          <div className="kpi-secondary">
            <div><p className="text-sm">Tasks completed</p><p className="text-xs" style={{color:'var(--muted)'}}>{openTasks} remaining</p></div>
            <p className="text-2xl font-medium tabular-nums">{completedTasks}<span className="text-xs" style={{color:'var(--muted)'}}> /{tasks.length}</span></p>
            <div className="progress" style={{gridColumn:'1 / -1'}} role="progressbar" aria-valuenow={tasks.length ? Math.round(completedTasks/tasks.length*100) : 0} aria-valuemin={0} aria-valuemax={100} aria-label="Task completion"><i style={{width:`${tasks.length ? completedTasks/tasks.length*100 : 0}%`}} /></div>
          </div>
          <div className="kpi-secondary">
            <div><p className="text-sm">Assignments due</p><p className="text-xs" style={{color:'var(--muted)'}}>{watchCount} on Watchlist</p></div>
            <div className="text-right"><p className="text-2xl font-medium tabular-nums">{dueThisWeek}</p><p className="text-xs" style={{color:'var(--muted)'}}>this week</p></div>
          </div>
          <div className="kpi-secondary">
            <div><p className="text-sm">Set aside</p><p className="text-xs" style={{color:'var(--muted)'}}>{(wealth.targets || []).length} savings goal{(wealth.targets || []).length === 1 ? '' : 's'}</p></div>
            <strong className="text-xl font-medium tabular-nums">{totalSavings === undefined ? '—' : <MoneyAmount amount={totalSavings} currency={currency} rate={currency === 'USD' ? 1550 : null} inspect={false} />}</strong>
          </div>
          </>}
          <div className="overview-foot">
            <span>{currency === 'USD' ? 'USD at demo rate ₦1,550/$1 · ledger NGN' : 'Just this moment. No pressure.'}</span>
            <button type="button" onClick={() => setCurrency(currency === 'NGN' ? 'USD' : 'NGN')} aria-label="Toggle currency view">₦ / $</button>
          </div>
        </section>

        <div className="today-lower">
          <section className="panel" aria-label="Your next move">
            <div className="flex items-start justify-between"><div><h2>Your next move</h2><p className="sub">Small things, a little lighter.</p></div><Link href="/tasks" aria-label="Open Tasks" className="text-lg" style={{color:'var(--muted)'}}>›</Link></div>
            <div className="mt-2">
              {tasks.slice(0, 3).map((task: any) => (
                <div key={task.id} className="next-row">
                  <button type="button" aria-label={task.today_status === 'completed' ? `Mark ${task.title} incomplete` : `Complete ${task.title}`} aria-pressed={task.today_status === 'completed'}
                    disabled={busyTaskId !== null || !task.scheduled_today || task.today_status === 'skipped' || task.today_status === 'missed'}
                    onClick={() => void changeTask(task, 'toggle')} className={`next-check${task.today_status === 'completed' ? ' done' : ''}`}>
                    {busyTaskId === task.id ? <Loader2 className="h-4 w-4 animate-spin" /> : task.today_status === 'completed' ? <Check className="h-4 w-4" /> : null}
                  </button>
                  <div className="min-w-0">
                    <p className={`truncate text-sm ${task.today_status === 'completed' ? 'line-through opacity-60' : ''}`}>{task.title}</p>
                    <p className="text-xs" style={{color:'var(--muted)'}}>{task.today_status === 'completed' ? 'Complete' : task.today_status === 'skipped' ? 'Skipped today' : task.due_label || (task.scheduled_today ? 'Today' : 'Upcoming')}</p>
                  </div>
                  {task.scheduled_today && task.today_status !== 'completed' && task.today_status !== 'missed' && (
                    <button type="button" className="skip-btn" disabled={busyTaskId !== null}
                      aria-label={task.today_status === 'skipped' ? `Undo skip for ${task.title}` : `Skip ${task.title} today`}
                      onClick={() => void changeTask(task, 'skip')}>{task.today_status === 'skipped' ? 'Unskip' : 'Skip'}</button>
                  )}
                </div>
              ))}
              {tasks.length === 0 && <p className="py-4 text-sm" style={{color:'var(--muted)'}}>Nothing scheduled today. Add a task when you are ready.</p>}
            </div>
            <p className="mt-3 text-xs" style={{color:'var(--muted)'}}>One thing at a time is enough.</p>
            {undoAction && <button type="button" onClick={undoLastTaskAction} className="arctic-btn mt-3"><RotateCcw className="h-4 w-4" /> Undo {undoAction.title}</button>}
            {taskError && <p role="alert" className="mt-2 text-xs">{taskError}</p>}
          </section>

          <section className="panel" aria-label="Your momentum">
            <h2>Your momentum</h2>
            <p className="sub">Tasks, assignments &amp; today&apos;s classes</p>
            <div className="relative mx-auto mt-5 h-[150px] w-[150px]" role="img" aria-label={`${momentumPct}% of commitments done`}>
              <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden="true">
                <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(203,227,239,.16)" strokeWidth="5" strokeDasharray="2 5" />
                <circle cx="60" cy="60" r="52" pathLength="100" fill="none" stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" strokeDasharray={`${momentumPct} 100`} />
              </svg>
              <div className="absolute inset-0 grid place-items-center text-center">
                <div><p className="text-4xl font-medium tabular-nums">{momentumPct}<span className="text-base" style={{color:'var(--muted)'}}>%</span></p>
                <p className="mt-1 text-xs" style={{color:'var(--muted)'}}>{commitmentsDone} of {commitments} commitments done</p></div>
              </div>
            </div>
            <p className="mt-3 text-center text-xs" style={{color:'var(--muted)'}}>• One step at a time</p>
            <p className="mt-3 text-xs" style={{color:'var(--muted)'}}>{dueGoals.length} goal check-ins due{classCtx ? ` · ${classCtx.attendedCount} of ${classCtx.classes.length} classes attended` : ''}</p>
          </section>

          <section className="panel" aria-label="This week">
            <div className="flex items-start justify-between"><div><h2>This week</h2><p className="sub">Classes, tasks &amp; due dates</p></div><Link href="/calendar" aria-label="Open Calendar" className="text-lg" style={{color:'var(--muted)'}}>›</Link></div>
            <div className="bar-chart" role="img" aria-label={loadDays.map(d => `${d.label} ${d.count} items`).join(', ')}>
              {loadDays.map(d => (
                <div key={d.label} className="col">
                  {d.today && <span className="rounded-md px-2 py-0.5 text-xs font-medium" style={{background:'var(--accent)',color:'var(--accent-ink)'}}>{d.label} · {d.count} items</span>}
                  <div className={`bar${d.today ? ' today' : ''}`} style={{height:`${Math.max(6, d.count / Math.max(1, ...loadDays.map(x => x.count)) * 88)}px`}} />
                  <span className="lab">{d.label}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 space-y-1 text-sm">
              {upcomingAssignments.slice(0, 2).map((a: any) => <p key={a.id} className="truncate">{a.title}</p>)}
              {nextAssignment == null && <p style={{color:'var(--muted)'}}>Nothing due soon.</p>}
            </div>
          </section>
        </div>
      </div>

      <div className="mt-5 space-y-4">
        <TodayStreak />
        <DomainInsightCard domain="overview" />
        <CalmDisclosure title="Today&apos;s tasks" description={`${completedTasks} of ${todayTasks.length} done`}>
          <GlassCard padding="md">
            {taskLoadFailed && <p role="alert" className="text-sm">You’re offline and there’s no saved copy of today yet.</p>}
            {todayGroups.map(group => (
              <div key={group.key} className="mb-3"><p className="text-xs font-semibold uppercase tracking-wide" style={{color:'var(--muted)'}}>{group.label}</p>
                {group.tasks.map((task: any) => <p key={task.id} className="flex items-center gap-2 py-1 text-sm"><span className="min-w-0 flex-1 truncate">{task.title} <span style={{color:'var(--muted)'}}>· {task.preferred_time || 'Any time'}{task.today_status === 'skipped' ? ' · Skipped' : ''}</span></span>{task.today_status !== 'completed' && task.today_status !== 'missed' && <button type="button" className="skip-btn" disabled={busyTaskId !== null} aria-label={task.today_status === 'skipped' ? `Undo skip for ${task.title}` : `Skip ${task.title} today`} onClick={() => void changeTask(task, 'skip')}>{task.today_status === 'skipped' ? 'Unskip' : 'Skip'}</button>}</p>)}
              </div>
            ))}
            <Link href="/tasks" className="text-xs font-semibold">Tasks &amp; Week grid <ArrowRight className="inline h-3.5 w-3.5" /></Link>
          </GlassCard>
        </CalmDisclosure>
        <CalmDisclosure title="Assignments & reminders" description={`${assignments.length} assignments · ${reminders.length} reminders`}>
          <GlassCard padding="md"><h2 id="today-deadlines" tabIndex={-1} className="text-sm font-semibold">Assignments &amp; reminders</h2>
            {upcomingAssignments.map((a: any) => <p key={a.id} className="py-1 text-sm">{a.title}</p>)}
            {reminders.length > 0 && <p className="mt-2 text-xs"><Bell className="inline h-3.5 w-3.5" /> {reminders.length} reminder events visible</p>}
            <MiniCalendar eventDates={assignments.map((i: any) => i.deadline).filter(Boolean)} />
          </GlassCard>
        </CalmDisclosure>
        <CalmDisclosure title="Goal check-ins" description={`${goals.length} goals`}>
          <GlassCard padding="md">{goals.slice(0, 3).map((goal: any) => { const pct = goalPercent(goal); return <p key={goal.id} className="py-1 text-sm">{goal.title}{pct != null ? ` · ${pct}%` : ''}</p>; })}
            {goals.length === 0 && <p className="text-sm">No active goals yet.</p>}<Link href="/goals" className="text-xs font-semibold">View all goals</Link></GlassCard>
        </CalmDisclosure>
        <CalmDisclosure title="Recent activity" description="Recorded activity and full history">
          <GlassCard padding="md">{history.slice(0, 6).map((item: any) => <p key={item.id} className="py-1 text-sm">{item.metadata_json?.title || item.type?.replaceAll('_', ' ') || 'Activity'}</p>)}
            {history.length === 0 && <p className="text-sm">Completed routines and check-ins will appear here.</p>}
            <Link href="/history" className="text-xs font-semibold">Full history</Link></GlassCard>
        </CalmDisclosure>
      </div>
    </div>
  );
}
