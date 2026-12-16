'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { TaskWeekGrid } from '@/components/tasks/task-week-grid';
import { GlassCard } from '@/components/shared/glass-card';
import { DomainInsightCard } from '@/components/ai/domain-insight-card';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { CreateModal } from '@/components/shared/create-modal';
import { del, fetcher, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import { groupTodayTasks, summarizeToday } from '@/lib/today-progress';
import { Plus, Flame, Calendar, Clock, Filter, Loader2, CheckCircle2, Bell, SkipForward, Archive, Trash2, ChevronDown } from 'lucide-react';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Check a routine's actual creation day in the saved scheduling timezone.
// Newly created routines remain visible today without changing frozen daily outcomes.
function createdOnDay(iso: string, timezone: string, dayKey: string): boolean {
  if (!dayKey) return false;
  const instant = new Date(iso);
  if (!Number.isFinite(instant.getTime())) return false;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(instant);
    const value = (type: string) => parts.find((part) => part.type === type)?.value;
    return `${value('year')}-${value('month')}-${value('day')}` === dayKey;
  } catch {
    return false;
  }
}

export default function TasksPage() {
  const searchParams = useSearchParams();
  const [taskView,setTaskView] = useState<'today'|'week'>('today');
  const [tasks, setTasks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filterDay, setFilterDay] = useState<number | null>(null);
  const [listFilter, setListFilter] = useState<'all'|'open'|'watchlist'|'done'>('all');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<any>(null);
  const [archiving, setArchiving] = useState(false);
  const [newTask, setNewTask] = useState({
    title: '', description: '', preferredTime: '', category: '', schedules: [] as number[],
    remindersEnabled: true, reminderChannel: 'push', beforeMinutes: 15, atPreferredTime: true, followUp: true, endOfDayReminder: true,
  });
  const [schedulingDay,setSchedulingDay] = useState('');
  const today = schedulingDay ? new Date(`${schedulingDay}T12:00:00Z`).getUTCDay() : 0;

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const context = await fetcher('/api/daily-records/context');
      setSchedulingDay(context.day);
      setTasks(await fetcher(`/api/tasks?date=${context.day}`));
    } catch (e: any) {
      setError("You're offline and there's no saved copy yet. Your routines will appear when the connection returns.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetcher('/api/preferences').then((prefs: any) => {
      const channels = prefs?.default_reminder_channels || ['push'];
      const reminderChannel = channels.includes('push') && channels.includes('telegram') ? 'both' : channels.includes('telegram') ? 'telegram' : 'push';
      setNewTask((current: any) => ({ ...current, reminderChannel }));
    }).catch(() => null);
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void loadTasks();
    });
  }, [loadTasks]);

  useEffect(() => {
    if (searchParams.get('create') !== 'task') return;

    queueMicrotask(() => {
      setShowCreate(true);
    });
  }, [searchParams]);

  const handleCreate = async () => {
    if (!newTask.title.trim()) throw new Error('Title is required');
    if (newTask.schedules.length === 0) throw new Error('Select at least one day');
    await post('/api/tasks', {
      title: newTask.title, description: newTask.description, preferredTime: newTask.preferredTime, category: newTask.category, schedules: newTask.schedules,
      reminderConfig: {
        enabled: newTask.remindersEnabled,
        channels: newTask.reminderChannel === 'both' ? ['push', 'telegram'] : [newTask.reminderChannel],
        beforeMinutes: newTask.beforeMinutes, atPreferredTime: newTask.atPreferredTime,
        followUpMinutes: newTask.followUp ? [120] : [], endOfDayReminder: newTask.endOfDayReminder,
      },
    });
    setTaskView('today');
    await loadTasks();
    window.dispatchEvent(new Event('crystrack-activity-updated'));
    setNewTask((current) => ({ title: '', description: '', preferredTime: '', category: '', schedules: [], remindersEnabled: true, reminderChannel: current.reminderChannel, beforeMinutes: 15, atPreferredTime: true, followUp: true, endOfDayReminder: true }));
  };

  const toggleDay = (day: number) => {
    setNewTask((prev) => ({
      ...prev,
      schedules: prev.schedules.includes(day) ? prev.schedules.filter((value) => value !== day) : [...prev.schedules, day],
    }));
  };

  useEffect(()=>{const update=()=>void loadTasks();window.addEventListener('crystrack-offline-confirmed',update);return()=>window.removeEventListener('crystrack-offline-confirmed',update);},[loadTasks]);

  const toggleTaskCompletion = async (taskId: string) => {
    setError('');
    const item=tasks.find(x=>x.id===taskId);const local=item?.today_status;
    setTasks(current=>current.map(x=>x.id===taskId?{...x,today_status:local==='completed'?'pending':'completed'}:x));
    try {
      const task = tasks.find(item => item.id === taskId);
      await post(`/api/tasks/${taskId}/occurrences/${schedulingDay}/toggle`, {desiredStatus:task?.today_status === 'completed' ? 'pending' : 'completed',expectedRevision:task?.daily_revision,requestId:crypto.randomUUID()});
      await loadTasks();
    } catch (e: any) {
      await loadTasks();
      setError(e.message || 'Failed to update task');
    } finally { window.dispatchEvent(new Event('crystrack-activity-updated')); }
  };

  const toggleTaskSkip = async (taskId: string) => {
    setError('');
    const item=tasks.find(x=>x.id===taskId);const local=item?.today_status;
    setTasks(current=>current.map(x=>x.id===taskId?{...x,today_status:local==='skipped'?'pending':'skipped'}:x));
    try {
      const task = tasks.find(item => item.id === taskId);
      await post(`/api/tasks/${taskId}/occurrences/${schedulingDay}/skip`, {desiredStatus:task?.today_status === 'skipped' ? 'pending' : 'skipped',expectedRevision:task?.daily_revision,requestId:crypto.randomUUID()});
      await loadTasks();
    } catch (e: any) {
      await loadTasks();
      setError(e.message || 'Failed to skip task');
    } finally { window.dispatchEvent(new Event('crystrack-activity-updated')); }
  };

  const archiveRoutine = async () => {
    if (!archiveTarget || archiving) return;

    setArchiving(true);
    setError('');

    try {
      const response = await fetch(`/api/tasks/${archiveTarget.id}/archive`, {
        method: 'POST',
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        throw new Error(data?.error || 'Failed to archive routine');
      }

      setArchiveTarget(null);
      await loadTasks();
      window.dispatchEvent(new Event('crystrack-activity-updated'));
    } catch (e: any) {
      setError(e.message || 'Failed to archive routine');
    } finally {
      setArchiving(false);
    }
  };

  const deleteTask = async (task: any) => {
    if (!window.confirm(`Delete "${task.title}" from future days? Your recorded history and today’s plan will be kept.`)) return;
    setError('');
    try {
      await del(`/api/tasks/${task.id}`);
      await loadTasks();
      window.dispatchEvent(new Event('crystrack-activity-updated'));
    } catch (e: any) {
      setError(e.message || 'Failed to delete task');
    }
  };

  const todayTasks = useMemo(
    () => tasks.filter((task: any) => task.scheduled_today).sort((a: any, b: any) => (a.preferred_time || '99:99').localeCompare(b.preferred_time || '99:99')),
    [tasks],
  );
  const todayGroups = useMemo(() => groupTodayTasks(todayTasks), [todayTasks]);
  const newlyCreated = useMemo(
    () => tasks
      .filter((task: any) => !task.scheduled_today && task.created_at
        && createdOnDay(task.created_at, task.scheduling_timezone || 'UTC', schedulingDay))
      .sort((a: any, b: any) => Date.parse(b.created_at) - Date.parse(a.created_at)),
    [tasks, schedulingDay],
  );
  const progress = summarizeToday(tasks);
  const completedToday = progress.completed;
  const completionPercent = progress.percent;

  const openList = tasks.filter((t: any) => t.today_status !== 'completed');
  const doneList = tasks.filter((t: any) => t.today_status === 'completed');
  const watchList = tasks.filter((t: any) => !(t.task_schedules || []).length);
  const focusTask = tasks.find((t: any) => t.id === focusId) || openList.find((t: any) => t.scheduled_today) || openList[0] || tasks[0] || null;
  const listedTasks = listFilter === 'open' ? openList : listFilter === 'done' ? doneList : listFilter === 'watchlist' ? watchList : tasks;
  const taskLabel = (t: any) => t.today_status === 'completed' ? 'Complete' : t.today_status === 'skipped' ? 'Skipped today' : t.due_label || (t.scheduled_today ? 'Today' : 'Upcoming');
  const nextFocus = () => { if (!openList.length) return; const i = openList.findIndex((t: any) => t.id === focusTask?.id); setFocusId(openList[(i + 1) % openList.length].id); };
  const filteredTasks = filterDay !== null
    ? tasks.filter((task: any) => task.task_schedules?.some((schedule: any) => schedule.weekday === filterDay))
    : tasks;

  return (
    <div className="space-y-5">
<div className="page-head">
        <span className="proto-eyebrow">One thing at a time</span>
        <h1>Tasks, dated or not.</h1>
        <p>One thing gets your attention. The rest can wait.</p>
      </div>

      {error && <div className="rounded-xl border border-[#1E7EA0]/20 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#A9E4F7]">{error}</div>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="filter-pills" role="group" aria-label="Filter tasks">
          {([['all','All',tasks.length],['open','Open',openList.length],['watchlist','Watchlist',watchList.length],['done','Done',doneList.length]] as const).map(([key,label,count]) => (
            <button key={key} type="button" aria-pressed={listFilter===key} className={listFilter===key?'is-active':''} onClick={() => setListFilter(key)}>{label}<small>{count}</small></button>
          ))}
        </div>
        <button type="button" className="arctic-btn" onClick={() => setShowCreate(true)}><Plus className="w-4 h-4" /> Add task</button>
      </div>

      <div className="ref-grid ref-grid--tasks">
        <section className="panel" aria-label="Task in focus">
          <div className="flex items-center justify-between"><p className="sub">Doing now</p><p className="sub">In focus</p></div>
          {focusTask ? <>
            <h2 className="mt-6 text-4xl font-medium tracking-tight">{focusTask.title}</h2>
            <p className="sub mt-2">{taskLabel(focusTask)}</p>
            <button type="button" disabled={!focusTask.scheduled_today || focusTask.today_status==='skipped'}
              onClick={() => void toggleTaskCompletion(focusTask.id)}
              className="mt-8 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl text-sm font-semibold disabled:opacity-50"
              style={{background:'var(--accent)',color:'var(--accent-ink)'}}>
              {focusTask.today_status==='completed' ? 'Mark incomplete' : '✓ Mark complete'}
            </button>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <button type="button" className="arctic-btn justify-center" onClick={() => setTaskView('week')}>Change date</button>
              <button type="button" className="arctic-btn justify-center" onClick={nextFocus}>› Next task</button>
            </div>
            {focusTask.scheduled_today && focusTask.today_status!=='completed' && (
              <button type="button" className="skip-btn mt-2" onClick={() => void toggleTaskSkip(focusTask.id)}>{focusTask.today_status==='skipped' ? 'Unskip today' : 'Skip today'}</button>
            )}
          </> : <p className="mt-6 text-sm" style={{color:'var(--muted)'}}>No tasks yet. Add one when you are ready.</p>}
          <div className="mt-8 border-t pt-5" style={{borderColor:'var(--line)'}}>
            <div className="flex items-center justify-between text-sm"><span style={{color:'var(--muted)'}}>Your progress</span><span className="tabular-nums">{doneList.length} / {tasks.length}</span></div>
            <div className="progress mt-3" role="progressbar" aria-valuenow={tasks.length?Math.round(doneList.length/tasks.length*100):0} aria-valuemin={0} aria-valuemax={100} aria-label="Task progress"><i style={{width:`${tasks.length?doneList.length/tasks.length*100:0}%`}} /></div>
            <p className="mt-4 text-sm"><strong>{openList.length}</strong> <span style={{color:'var(--muted)'}}>still open</span>&nbsp;&nbsp;<strong>{watchList.length}</strong> <span style={{color:'var(--muted)'}}>on Watchlist</span></p>
            <p className="sub mt-2">{schedulingDay ? new Date(`${schedulingDay}T12:00:00Z`).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'}) : ''}</p>
          </div>
        </section>

        <section className="panel" aria-label="Your tasks">
          <h2>Your tasks</h2>
          <p className="sub">Select a task to bring it into focus.</p>
          <div className="mt-4">
            {listedTasks.map((task: any) => (
              <div key={task.id} className={`task-row${focusTask?.id===task.id?' is-selected':''}`}>
                <button type="button" className={`task-check${task.today_status==='completed'?' done':''}`}
                  disabled={!task.scheduled_today || task.today_status==='skipped'}
                  aria-label={task.today_status==='completed' ? `Mark ${task.title} incomplete` : `Complete ${task.title}`}
                  aria-pressed={task.today_status==='completed'}
                  onClick={() => void toggleTaskCompletion(task.id)}>{task.today_status==='completed' ? '✓' : ''}</button>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setFocusId(task.id)} aria-label={`Bring ${task.title} into focus`}>
                  <span className={`block truncate text-[15px] ${task.today_status==='completed'?'line-through opacity-60':''}`}>{task.title}</span>
                  <span className="sub block">{taskLabel(task)}</span>
                </button>
                <button type="button" className="skip-btn" aria-label={`Archive ${task.title}`} onClick={() => setArchiveTarget(task)}>×</button>
              </div>
            ))}
            {listedTasks.length===0 && <p className="py-6 text-sm" style={{color:'var(--muted)'}}>Nothing here. A little space to focus.</p>}
          </div>
        </section>
      </div>

      <DomainInsightCard domain="tasks" />

      <div className="flex flex-wrap gap-2 scenic-readable-strip" aria-label="Task views">
        <Button variant={taskView==='today'?'primary':'ghost'} aria-pressed={taskView==='today'} onClick={()=>setTaskView('today')}>Today’s routines</Button>
        <Button variant={taskView==='week'?'primary':'ghost'} aria-pressed={taskView==='week'} onClick={()=>setTaskView('week')}>Week grid</Button>
      </div>
      {taskView==='week' ? <TaskWeekGrid onChange={loadTasks} /> : <>


      <section className="space-y-3">
        <div className="flex items-center justify-between gap-4 scenic-readable-strip">
          <div>
            <h2 className="text-lg font-semibold text-white">Today</h2>
            <p className="mt-1 text-xs text-[var(--theme-text-muted)]" aria-live="polite">
              {completedToday} of {todayTasks.length} scheduled routines complete
              {progress.skipped > 0 ? ' · ' + progress.skipped + ' skipped' : ''}
              {progress.remaining > 0 ? ' · ' + progress.remaining + ' remaining' : ''}
            </p>
          </div>
          <div className="relative h-[66px] w-[66px] shrink-0" role="img" aria-label={completionPercent + '% of scheduled routines completed'}>
            <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90" aria-hidden="true">
              <circle cx="40" cy="40" r="31" pathLength="100" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="7" />
              <circle cx="40" cy="40" r="31" pathLength="100" fill="none" stroke="var(--theme-primary)" strokeWidth="7" strokeLinecap="round" strokeDasharray={completionPercent + ' 100'} />
            </svg>
            <span className="absolute inset-0 grid place-items-center text-sm font-semibold text-white">{completionPercent}%</span>
          </div>
        </div>

        {loading && <div className="flex justify-center py-10" role="status"><Loader2 className="h-7 w-7 animate-spin text-[var(--theme-primary)]" /><span className="sr-only">Loading today&apos;s routines</span></div>}
        {!loading && todayTasks.length === 0 && (
          <GlassCard padding="lg" className="py-8 text-center">
            <CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-[var(--theme-primary)]" aria-hidden="true" />
            <p className="text-sm font-semibold text-white">No routines are scheduled for today.</p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--theme-text-muted)]">
              Add a routine when you are ready.
            </p>
            <Button variant="primary" onClick={() => setShowCreate(true)} className="mt-4">
              <Plus className="mr-1.5 h-4 w-4" /> Create a routine
            </Button>
          </GlassCard>
        )}
        {!loading && progress.allDone && (
          <div className="flex items-center gap-2 rounded-xl border border-[#4DB6D6]/25 bg-[#1E7EA0]/10 px-3 py-2 text-sm text-[#E6F8FF]" role="status">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> All scheduled routines are complete
          </div>
        )}
        {!loading && todayTasks.length > 0 && (
          <GlassCard padding="md" className="max-h-[34rem] overflow-y-auto">
            <div className="space-y-4">
              {todayGroups.map((group) => (
                <div key={group.key} className="space-y-1">
                  <h3 className="px-2 text-xs font-semibold uppercase tracking-wide text-[var(--theme-text-muted)]">{group.label}</h3>
                  {group.tasks.map((task: any) => (
                    <div key={task.id} className="flex items-center gap-2 rounded-xl px-1 py-1.5 transition-colors hover:bg-white/[0.045]">
                      <Checkbox
                        checked={task.today_status === 'completed'}
                        disabled={task.today_status === 'skipped' || task.today_status === 'missed'}
                        aria-label={task.today_status === 'completed' ? 'Mark ' + task.title + ' incomplete' : 'Complete ' + task.title}
                        onCheckedChange={() => void toggleTaskCompletion(task.id)}
                        className="h-10 w-10 shrink-0 rounded-full border-white/25 data-[state=checked]:border-[#1E7EA0] data-[state=checked]:bg-[#1E7EA0]"
                      />
                      <div className="min-w-0 flex-1">
                        <p className={cn('break-words text-sm font-medium', task.today_status === 'completed' ? 'text-white/55 line-through' : 'text-white')}>{task.title}</p>
                        <p className="mt-0.5 text-xs text-[var(--theme-text-muted)]">
                          {task.preferred_time || 'Any time'}
                          {task.today_status === 'skipped' ? ' · Skipped' : ''}
                          {task.category ? ' · ' + task.category : ''}
                          {' · '}
                          <span title="Routine streak">{task.streak || 0} streak</span>
                        </p>
                      </div>
                      {task.today_status !== 'completed' && task.today_status !== 'missed' && (
                        <button
                          type="button"
                          aria-label={(task.today_status === 'skipped' ? 'Undo skip for ' : 'Skip ') + task.title}
                          onClick={() => void toggleTaskSkip(task.id)}
                          className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--theme-text-muted)] hover:bg-white/10 hover:text-[#A9E4F7] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
                        >
                          <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                          {task.today_status === 'skipped' ? 'Unskip' : 'Skip'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </GlassCard>
        )}
      </section>

      {!loading && newlyCreated.length > 0 && (
        <section className="space-y-3" aria-labelledby="newly-created-routines-heading">
          <div className="scenic-readable-strip">
            <h2 id="newly-created-routines-heading" className="text-base font-semibold text-white">Routines added today</h2>
            <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
              Saved and visible immediately. They start on their next matching scheduled day, so today&apos;s completion totals stay accurate.
            </p>
          </div>
          <GlassCard padding="md">
            <ul className="space-y-3">
              {newlyCreated.map((task: any) => (
                <li key={task.id} className="flex items-start justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.035] px-3 py-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-white">{task.title}</p>
                    {task.description && <p className="mt-1 break-words text-xs text-[var(--theme-text-muted)]">{task.description}</p>}
                    <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
                      {(task.task_schedules || []).map((schedule: any) => weekdays[schedule.weekday]).join(', ') || 'Schedule pending'}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-md border border-[#4DB6D6]/20 bg-[#1E7EA0]/10 px-2 py-1 text-xs font-medium text-[#A9E4F7]">Saved</span>
                </li>
              ))}
            </ul>
          </GlassCard>
        </section>
      )}

      <section className="routine-readable-section">
        <details className="group overflow-hidden rounded-2xl border border-[var(--theme-border)] bg-black/15">
          <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 py-4 text-white hover:bg-white/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-[#A9E4F7] [&::-webkit-details-marker]:hidden">
            <Calendar className="h-5 w-5 shrink-0 text-[var(--theme-primary)]" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-base font-semibold">All routines</span>
              <span className="mt-1 block text-xs text-[var(--theme-text-muted)]">
                {tasks.length} routine{tasks.length === 1 ? '' : 's'} · Open to manage schedules, archive or delete
              </span>
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--theme-text-muted)] transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
          </summary>
          <div className="space-y-4 border-t border-white/10 px-3 py-4 sm:px-4">
        <div className="flex flex-wrap items-center gap-2 pb-1">
          <button onClick={() => setFilterDay(null)} className={cn('flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition-all border', filterDay === null ? 'bg-[#1E7EA0]/15 text-[#A9E4F7] border-[#1E7EA0]/30' : 'bg-white/[0.025] text-[#4DB6D6] border-white/10 hover:bg-white/5')}>
            <Filter className="w-3.5 h-3.5" /> All
          </button>
          {weekdays.map((day, i) => (
            <button key={day} onClick={() => setFilterDay(i)} className={cn('px-3 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition-all border', filterDay === i ? 'bg-[#1E7EA0]/15 text-[#A9E4F7] border-[#1E7EA0]/30' : i === today ? 'bg-white/[0.06] text-white border-white/15' : 'bg-white/[0.025] text-[#4DB6D6] border-white/10 hover:bg-white/5')}>
              {day}
            </button>
          ))}
        </div>

        {!loading && filteredTasks.length === 0 && (
          <GlassCard padding="lg" className="text-center py-8">
            <p className="text-sm font-semibold text-white">
              {tasks.length === 0 ? 'No routines created yet.' : 'No routines match this day.'}
            </p>
            <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
              {tasks.length === 0 ? 'Build a routine that fits your week.' : 'Try another day or show all routines.'}
            </p>
            {tasks.length === 0 ? (
              <Button variant="primary" onClick={() => setShowCreate(true)} className="mt-4">
                <Plus className="w-4 h-4 mr-1.5" /> Create your first routine
              </Button>
            ) : (
              <button type="button" onClick={() => setFilterDay(null)} className="mt-4 inline-flex min-h-10 items-center rounded-lg border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">
                Show all routines
              </button>
            )}
          </GlassCard>
        )}

        <div className="space-y-2">
          {filteredTasks.map((task: any) => {
            const schedules = task.task_schedules?.map((schedule: any) => schedule.weekday) || [];
            return (
              <GlassCard key={task.id} padding="md">
                <div className="flex items-start gap-4">
                  <div className="mt-0.5 w-9 h-9 rounded-lg bg-[#1E7EA0]/10 flex items-center justify-center shrink-0">
                    <Calendar className="w-4 h-4 text-[#4DB6D6]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-white">{task.title}</h3>
                      <StatusBadge status={task.scheduled_today ? task.today_status : 'not_scheduled'} />
                    </div>
                    {task.description && <p className="text-sm text-[var(--theme-text-muted)] mt-1">{task.description}</p>}
                    <div className="flex items-center gap-4 mt-3 flex-wrap text-xs text-[#1E7EA0]">
                      <div className="flex items-center gap-1.5"><Calendar className="w-3.5 h-3.5" /><span>{schedules.map((day: number) => weekdays[day]).join(', ')}</span></div>
                      {task.preferred_time && <div className="flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" /><span>{task.preferred_time}</span></div>}
                      <div className="flex items-center gap-1.5 text-[#4DB6D6]"><Flame className="w-3.5 h-3.5" /><span>{task.streak || 0} streak</span></div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {task.category && <span className="text-xs px-2 py-1 rounded-full bg-white/[0.035] text-[#4DB6D6] border border-white/10 shrink-0">{task.category}</span>}
                    <button
                      type="button"
                      onClick={() => setArchiveTarget(task)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.045] px-2.5 py-1.5 text-xs font-medium text-[#E6F8FF] transition-colors hover:border-[#4DB6D6]/35 hover:bg-[#1E7EA0]/12 hover:text-[#E6F8FF]"
                      title="Archive routine"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Archive</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteTask(task)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E7EA0]/20 bg-[#1E7EA0]/10 px-2.5 py-1.5 text-xs font-semibold text-[#A9E4F7] transition-colors hover:bg-[#1E7EA0]/20"
                      title="Remove routine from future days"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Delete</span>
                    </button>
                  </div>
                </div>
              </GlassCard>
            );
          })}
        </div>
          </div>
        </details>
      </section>

      {archiveTarget && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close archive confirmation"
            className="absolute inset-0 bg-black/65"
            onClick={() => !archiving && setArchiveTarget(null)}
          />
          <GlassCard padding="lg" className="relative w-full max-w-md">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#4DB6D6]/20 bg-[#1E7EA0]/10">
                <Archive className="h-5 w-5 text-[#A9E4F7]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-white">Archive routine?</h2>
                <p className="mt-2 text-sm leading-relaxed text-[#E6F8FF]">
                  <span className="font-medium text-white">{archiveTarget.title}</span> will disappear from Tasks and stop generating future routine reminders.
                </p>
                <p className="mt-2 text-xs leading-relaxed text-[#A9E4F7]">
                  Your completion history will be preserved. This is not a permanent delete.
                </p>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <Button
                type="button"
                variant="ghost"
                disabled={archiving}
                onClick={() => setArchiveTarget(null)}
              >
                Cancel
              </Button>
              <button
                type="button"
                disabled={archiving}
                onClick={() => void archiveRoutine()}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#4DB6D6]/20 bg-[#1E7EA0]/15 px-4 py-2 text-sm font-semibold text-[#E6F8FF] transition-colors hover:bg-[#1E7EA0]/25 disabled:cursor-wait disabled:opacity-60"
              >
                {archiving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
                {archiving ? 'Archiving...' : 'Archive routine'}
              </button>
            </div>
          </GlassCard>
        </div>
      )}

      </>}

      <CreateModal isOpen={showCreate} onClose={() => setShowCreate(false)} title="Create recurring task" onSubmit={handleCreate}>
        <div className="space-y-4">
          <div><label className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Task name *</label><input value={newTask.title} onChange={(e) => setNewTask({ ...newTask, title: e.target.value })} placeholder="e.g. Morning workout" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50" required /></div>
          <div><label className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Description</label><textarea value={newTask.description} onChange={(e) => setNewTask({ ...newTask, description: e.target.value })} placeholder="What does this routine involve?" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50 resize-none h-20" /></div>
          <div><label className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Days *</label><div className="flex gap-2 flex-wrap">{weekdays.map((day, i) => <button key={day} type="button" onClick={() => toggleDay(i)} className={cn('px-3 py-1.5 rounded-lg text-xs font-medium transition-all border', newTask.schedules.includes(i) ? 'bg-[#1E7EA0]/15 text-[#A9E4F7] border-[#1E7EA0]/30' : 'bg-white/[0.035] text-[#4DB6D6] border-white/10 hover:bg-white/5')}>{day}</button>)}</div></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div><label className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Preferred time</label><input type="time" value={newTask.preferredTime} onChange={(e) => setNewTask({ ...newTask, preferredTime: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#1E7EA0]/50" /></div>
            <div><label className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Category</label><input value={newTask.category} onChange={(e) => setNewTask({ ...newTask, category: e.target.value })} placeholder="e.g. Health" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50" /></div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/10 p-4 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-start gap-2"><Bell className="w-4 h-4 text-[var(--theme-primary)] mt-0.5" /><div><p className="text-sm font-medium text-white">Reminders</p><p className="text-xs text-[#4DB6D6] mt-0.5">Time helps CrysTrack prompt you; completion still counts any time that day.</p></div></div>
              <button type="button" onClick={() => setNewTask({ ...newTask, remindersEnabled: !newTask.remindersEnabled })} className={cn('w-11 h-6 rounded-full relative transition-colors shrink-0', newTask.remindersEnabled ? 'bg-[var(--theme-primary)]' : 'bg-white/10')}><span className={cn('absolute top-1 w-4 h-4 rounded-full bg-white transition-all', newTask.remindersEnabled ? 'left-6' : 'left-1')} /></button>
            </div>
            {newTask.remindersEnabled && (
              <>
                <div><label className="block text-xs text-[#4DB6D6] mb-1.5">Delivery channel</label><select value={newTask.reminderChannel} onChange={(e) => setNewTask({ ...newTask, reminderChannel: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"><option value="push" className="bg-[#0B2A3D]">Web Push</option><option value="telegram" className="bg-[#0B2A3D]">Telegram</option><option value="both" className="bg-[#0B2A3D]">Web Push + Telegram</option></select></div>
                {newTask.preferredTime && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div><label className="block text-xs text-[#4DB6D6] mb-1.5">Before preferred time</label><select value={newTask.beforeMinutes} onChange={(e) => setNewTask({ ...newTask, beforeMinutes: Number(e.target.value) })} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"><option value={0} className="bg-[#0B2A3D]">No early reminder</option><option value={10} className="bg-[#0B2A3D]">10 minutes before</option><option value={15} className="bg-[#0B2A3D]">15 minutes before</option><option value={30} className="bg-[#0B2A3D]">30 minutes before</option><option value={60} className="bg-[#0B2A3D]">1 hour before</option></select></div>
                    <label className="flex items-center gap-2 text-xs text-[#A9E4F7] mt-6"><input type="checkbox" checked={newTask.atPreferredTime} onChange={(e) => setNewTask({ ...newTask, atPreferredTime: e.target.checked })} /> Remind me at the preferred time</label>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[#A9E4F7]"><label className="flex items-center gap-2"><input type="checkbox" checked={newTask.followUp} onChange={(e) => setNewTask({ ...newTask, followUp: e.target.checked })} /> Follow up later if still incomplete</label><label className="flex items-center gap-2"><input type="checkbox" checked={newTask.endOfDayReminder} onChange={(e) => setNewTask({ ...newTask, endOfDayReminder: e.target.checked })} /> End-of-day reminder if still incomplete</label></div>
              </>
            )}
          </div>
        </div>
      </CreateModal>
    </div>
  );
}
