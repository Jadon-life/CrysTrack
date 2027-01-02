'use client';

import { MomentField } from '@/components/shared/moment-field';
import { RoutineStats, useHistoryWindow } from '@/components/dashboard/activity';
import React, { useCallback, useEffect, useState } from 'react';
import { isOpenTask, isDueToday } from '@/lib/today-progress';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { CreateModal } from '@/components/shared/create-modal';
import { fetcher, patch, post } from '@/lib/api';
import { ArcticDialog } from '@/components/shared/arctic-dialog';
import { cn, formatDate } from '@/lib/utils';
import { Plus, Calendar, CircleNotch as Loader2, Archive } from '@phosphor-icons/react';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function TasksPage() {
  const searchParams = useSearchParams();
  const [tasks, setTasks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [listFilter, setListFilter] = useState<'all'|'open'|'watchlist'|'done'>(searchParams.get('view')==='watchlist'?'watchlist':'all');
  const [editing,setEditing]=useState<any>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<any>(null);
  const [archiving, setArchiving] = useState(false);
  const [recurring, setRecurring] = useState(false);
  const [taskDate, setTaskDate] = useState<string | null>(null);
  const [onceTime,setOnceTime]=useState('');
  const [dateRole, setDateRole] = useState('');
  const [newTask, setNewTask] = useState({
    title: '', description: '', preferredTime: '', category: '', schedules: [] as number[],
    remindersEnabled: false, reminderChannel: 'push', beforeMinutes: 15, atPreferredTime: true, followUp: false, endOfDayReminder: false,
  });
  const [schedulingDay,setSchedulingDay] = useState('');

  const history=useHistoryWindow(schedulingDay);
  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const context = await fetcher('/api/daily-records/context');
      setSchedulingDay(context.day);
      setTasks(await fetcher(`/api/tasks?date=${context.day}`));
    } catch (e: any) {
      setError(navigator.onLine ? 'Could not load tasks. Refresh to try again.' : "You're offline and there's no saved copy yet. Your routines will appear when the connection returns.");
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
    if (!recurring) {
      if (dateRole && !taskDate) throw new Error('Select a date');
      await post('/api/tasks', {
        kind: 'one_off', title: newTask.title, description: newTask.description, category: newTask.category,
        ...(dateRole&&onceTime?{time:onceTime}:{}), date: dateRole ? taskDate : null, dateRole: dateRole || null,
      });
    } else {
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
    }
    setOnceTime('');setTaskDate(null);
    setDateRole('');
    setRecurring(false);
    await loadTasks();
    window.dispatchEvent(new Event('crystrack-activity-updated'));
    setNewTask((current) => ({ title: '', description: '', preferredTime: '', category: '', schedules: [], remindersEnabled: false, reminderChannel: current.reminderChannel, beforeMinutes: 15, atPreferredTime: true, followUp: false, endOfDayReminder: false }));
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
      if (task?.task_date || task?.can_complete_dated) await patch('/api/tasks', {id: taskId, revision: task.task_revision, done: local !== 'completed'});
      else await post(`/api/tasks/${taskId}/occurrences/${schedulingDay}/toggle`, {desiredStatus:task?.today_status === 'completed' ? 'pending' : 'completed',expectedRevision:task?.daily_revision,requestId:crypto.randomUUID()});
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

  const openList = tasks.filter(isOpenTask);
  const doneList = tasks.filter((t: any) => t.today_status === 'completed');
  const watchList = openList.filter((t: any) => (!t.task_date || t.task_tentative) && !t.scheduled_today && !(t.task_schedules || []).length);
  const focusTask = tasks.find((t: any) => t.id === focusId) || openList.find(isDueToday) || openList[0] || tasks[0] || null;
  const listedTasks = listFilter === 'open' ? openList : listFilter === 'done' ? doneList : listFilter === 'watchlist' ? watchList : tasks;
  const taskLabel = (task: any) => {
    const due = task.task_date ? task.due_label?.replace(task.task_date, formatDate(task.task_date)) : task.due_label;
    if (task.today_status === 'completed') return task.task_date ? 'Complete · ' + due : 'Complete';
    return task.today_status === 'skipped' ? 'Skipped today' : due || (task.scheduled_today ? 'Today' : task.task_schedules?.length ? 'Upcoming' : 'No date');
  };
  const nextFocus = () => { if (!openList.length) return; const i = openList.findIndex((t: any) => t.id === focusTask?.id); setFocusId(openList[(i + 1) % openList.length].id); };
  return (
    <div className="arctic-secondary arctic-tasks space-y-5">
<div className="page-head">
        <h1>Tasks, dated or not.</h1>
      </div>

      {error && <div className="rounded-xl border border-[#1E7EA0]/20 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#A9E4F7]">{error}</div>}

      <div className="arctic-screen-toolbar">
        <div className="filter-pills" role="group" aria-label="Filter tasks">
          {([['all','All',tasks.length],['open','Open',openList.length],['watchlist','Watchlist',watchList.length],['done','Done',doneList.length]] as const).map(([key,label,count]) => (
            <button key={key} type="button" aria-pressed={listFilter===key} className={listFilter===key?'is-active':''} onClick={() => setListFilter(key)}>{label}<small>{count}</small></button>
          ))}
        </div>
        <button type="button" className="arctic-btn" onClick={() => setShowCreate(true)}><Plus className="w-4 h-4" /> Add task</button>
      </div>

      <div className="ref-grid ref-grid--tasks">
        <section className="panel arctic-task-focus" aria-label="Task in focus">
          <div className="focus-header"><p className="sub">One thing now</p><p className="sub">{focusTask?.today_status==='completed' ? 'Complete' : focusTask?.today_status==='skipped'?'Skipped today':'In focus'}</p></div>
          {focusTask ? <>
            <h2 className="focus-title">{focusTask.title}</h2>
            {focusTask.task_revision!=null && !focusTask.task_completed_at && <button type="button" className="arctic-quiet-button" onClick={()=>setEditing({...focusTask,title:focusTask.definition_title??focusTask.title})}>Edit task</button>}
            <p className="focus-date sub"><Calendar className="inline h-4 w-4 mr-1" />{taskLabel(focusTask)}</p>
            <button type="button" disabled={(!focusTask.can_complete_dated && !focusTask.scheduled_today) || focusTask.today_status==='skipped'}
              onClick={() => void toggleTaskCompletion(focusTask.id)}
              className="focus-complete flex min-h-11 w-full items-center justify-center gap-2 text-sm font-medium disabled:opacity-50"
              style={{background:'var(--accent)',color:'var(--accent-ink)'}}>
              {focusTask.today_status==='completed' ? 'Mark incomplete' : '✓ Mark complete'}
            </button>
            <div className="focus-secondary grid grid-cols-2">
              <Link className="arctic-btn justify-center" href="/calendar"><Calendar className="h-4 w-4" /> Calendar</Link>
              <button type="button" className="arctic-btn justify-center" onClick={nextFocus}>› Next task</button>
            </div>
          </> : <p className="mt-6 text-sm" style={{color:'var(--muted)'}}>No tasks yet. Add one when you are ready.</p>}
          <div className="task-progress-block border-t" style={{borderColor:'var(--line)'}}>
            <div className="flex items-center justify-between text-sm"><span style={{color:'var(--muted)'}}>Your progress</span><span className="tabular-nums">{doneList.length} / {tasks.length}</span></div>
            <div className="progress mt-3" role="progressbar" aria-valuenow={tasks.length?Math.round(doneList.length/tasks.length*100):0} aria-valuemin={0} aria-valuemax={100} aria-label="Task progress"><i style={{width:`${tasks.length?doneList.length/tasks.length*100:0}%`}} /></div>
            <div className="task-context"><span><strong>{openList.length}</strong> still open</span><span><strong>{watchList.length}</strong> on Watchlist</span></div>
            <div className="task-focus-foot"><p className="sub">{schedulingDay ? formatDate(schedulingDay) : ''}</p>{focusTask?.scheduled_today&&focusTask.today_status!=='completed'&&<button type="button" className="arctic-quiet-button" onClick={()=>void toggleTaskSkip(focusTask.id)}>{focusTask.today_status==='skipped'?'Unskip':'Skip today'}</button>}</div>
          </div>
        </section>

        <section className="panel arctic-task-list" aria-label="Your tasks">
          <h2>Your tasks</h2>
          <p className="sub">Select a task to bring it into focus.</p>
          <div className="mt-4">
            {listedTasks.map((task: any) => (
              <div key={task.id}><div className={`task-row${focusTask?.id===task.id?' is-selected':''}`}>
                <button type="button" className={`task-check${task.today_status==='completed'?' done':''}`}
                  disabled={(!task.scheduled_today && !task.can_complete_dated) || task.today_status==='skipped'}
                  aria-label={task.today_status==='completed' ? `Mark ${task.title} incomplete` : `Complete ${task.title}`}
                  aria-pressed={task.today_status==='completed'}
                  onClick={() => void toggleTaskCompletion(task.id)}>{task.today_status==='completed' ? '✓' : ''}</button>
                <button type="button" className="task-copy min-w-0 flex-1 text-left" onClick={() => setFocusId(task.id)} aria-label={`Bring ${task.title} into focus`}>
                  <span className={`task-name block ${task.today_status==='completed'?'line-through opacity-60':''}`}>{task.title}</span>
                  <span className="sub block">{taskLabel(task)}</span>
                </button>
                <button type="button" className="skip-btn" aria-label={`Archive ${task.title}`} onClick={() => setArchiveTarget(task)}>×</button>
              </div><RoutineStats task={task} today={schedulingDay} snapshots={history?.snapshots}/></div>
            ))}
            {loading ? <p role="status" className="py-6 text-sm">Loading tasks…</p> : listedTasks.length===0 && <p className="py-6 text-sm" style={{color:'var(--muted)'}}>No matching tasks.</p>}
          </div>
        </section>
      </div>

      {archiveTarget && (
        <ArcticDialog title={archiveTarget.task_date || archiveTarget.task_undated ? 'Archive task?' : 'Archive routine?'} busy={archiving}
          onClose={() => setArchiveTarget(null)}
          description={`${archiveTarget.title} will disappear from Tasks. Future reminders stop and completion history stays available.`}>
          {error && <p role="alert">{error}</p>}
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
                {archiving ? 'Archiving…' : archiveTarget.task_date || archiveTarget.task_undated ? 'Archive task' : 'Archive routine'}
              </button>
            </div>
        </ArcticDialog>
      )}

      <CreateModal isOpen={!!editing} title="Edit task" onClose={()=>setEditing(null)} onSubmit={async()=>{
        await patch('/api/tasks/'+editing.id,{title:editing.title,revision:editing.task_revision,
          date:editing.task_date||null,role:editing.task_date?editing.task_date_role||'scheduled':null});
        await loadTasks();
      }}>
        {editing&&<div className="space-y-4">
          <label>Task name<input className="w-full rounded-xl bg-white/5 p-3" maxLength={255} required value={editing.title} onChange={e=>setEditing({...editing,title:e.target.value})}/></label>
          {editing.task_date||editing.task_undated?<><label>Date<MomentField className="w-full rounded-xl bg-white/5 p-3" type="date" required={!!editing.task_at} value={editing.task_date||''} onChange={e=>setEditing({...editing,task_date:e.target.value})}/></label>
          {editing.task_date&&<label>Date meaning<select value={editing.task_date_role||'scheduled'} onChange={e=>setEditing({...editing,task_date_role:e.target.value})}><option value="scheduled">Scheduled</option><option value="deadline">Deadline</option></select></label>}
          {editing.task_at&&<p>Changing the day keeps the original time and timezone.</p>}</>:<p>Routine changes apply from tomorrow.</p>}
        </div>}
      </CreateModal>
      <CreateModal isOpen={showCreate} onClose={() => setShowCreate(false)} title="Create task" onSubmit={handleCreate}>
        <div className="space-y-4">
          <div><label htmlFor="tasks-create-0" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Task name *</label><input id="tasks-create-0" value={newTask.title} onChange={(e) => setNewTask({ ...newTask, title: e.target.value })} placeholder="e.g. Collect my textbook" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50" required /></div>
          <div className="flex gap-2" role="group" aria-label="Task frequency">
            <button type="button" className="arctic-btn" aria-pressed={!recurring} onClick={() => setRecurring(false)}>One-off</button>
            <button type="button" className="arctic-btn" aria-pressed={recurring} onClick={() => setRecurring(true)}>Recurring</button>
          </div>
          {!recurring ? <div className="grid grid-cols-2 gap-3">
            <label>Timing<select value={dateRole} onChange={e => {setDateRole(e.target.value);if(!e.target.value){setOnceTime('');setTaskDate(null);}}}>
              <option value="">No date</option><option value="scheduled">Scheduled for</option><option value="deadline">Due by</option>
            </select></label>
            {dateRole && <label>Date<MomentField type="date" value={taskDate ?? ''} required onChange={e => setTaskDate(e.target.value)} /></label>}
            {dateRole&&<label className="col-span-2">Time (optional)<MomentField type="time" value={onceTime} onChange={e=>setOnceTime(e.target.value)}/></label>}
          </div> : <>
          <div><label className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Days *</label><div className="flex gap-2 flex-wrap">{weekdays.map((day, i) => <button key={day} aria-pressed={newTask.schedules.includes(i)} type="button" onClick={() => toggleDay(i)} className={cn('px-3 py-1.5 rounded-lg text-xs font-medium transition-all border', newTask.schedules.includes(i) ? 'bg-[#1E7EA0]/15 text-[#A9E4F7] border-[#1E7EA0]/30' : 'bg-white/[0.035] text-[#4DB6D6] border-white/10 hover:bg-white/5')}>{day}</button>)}</div></div>
            <div><label htmlFor="tasks-create-1" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Preferred time</label><MomentField id="tasks-create-1" type="time" value={newTask.preferredTime} onChange={(e) => setNewTask({ ...newTask, preferredTime: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#1E7EA0]/50" /></div>

          </>}
          <details className="arctic-advanced"><summary>More options</summary>{recurring&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={newTask.remindersEnabled} onChange={e => setNewTask({...newTask, remindersEnabled:e.target.checked})} /> Remind me</label>}
          <div><label htmlFor="tasks-create-2" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Description</label><textarea id="tasks-create-2" value={newTask.description} onChange={(e) => setNewTask({ ...newTask, description: e.target.value })} placeholder="What does this task involve?" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50 resize-none h-20" /></div>
            <div><label htmlFor="tasks-create-3" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Category</label><input id="tasks-create-3" value={newTask.category} onChange={(e) => setNewTask({ ...newTask, category: e.target.value })} placeholder="e.g. Health" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50" /></div>
          </details>
        </div>
      </CreateModal>
    </div>
  );
}
