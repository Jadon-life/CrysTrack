'use client';

import { MomentField } from '@/components/shared/moment-field';
import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { WarningCircle as AlertCircle, Bell, Notebook as BrainCircuit, Calendar, CheckCircle as CheckCircle2, CircleNotch as Loader2, ChatText as MessageSquareText, Plus, Target, Trash as Trash2 } from '@phosphor-icons/react';
import { GlassCard } from '@/components/shared/glass-card';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { resolveLocalDeadline } from '@/lib/assignments';
import { ConfirmRemoval } from '@/components/shared/arctic-dialog';
import { CreateModal } from '@/components/shared/create-modal';
import { del, fetcher, patch, post } from '@/lib/api';
import { cn, getRelativeTime, formatDate } from '@/lib/utils';
import { goalCheckinState } from '@/lib/goals/checkin-occurrence';
import { dayInTimezone } from '@/lib/today-progress';
import { reportSchema, type WealthReport } from '@/lib/wealth-report';
import { useWealthCurrency } from '@/lib/wealth-currency';
import { MoneyAmount } from '@/components/wealth/money-amount';
import Link from 'next/link';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const emptyCheckIn = { durationMinutes: '', responseText: '', learnedText: '', blockers: '', progressValue: '' };

function newGoalState() {
  return {
    title: '', description: '', deadline: '', category: '',
    progressMode: 'ai', startingValue: '0', targetValue: '', progressUnit: '%', aiCoaching: false,
    checkinFrequency: 'off', checkinDays: [] as number[], checkinTime: '20:00', reminderChannel: 'off',
    deadlineReminders: false,
  };
}

function goalPercent(goal: any) {
  if (goal.progress_mode !== 'percentage' && !goal.measurable) return null;
  const start = goal.starting_value == null ? 0 : Number(goal.starting_value);
  const current = Number(goal.progress_value ?? start);
  const target = Number(goal.target_value);
  if (!Number.isFinite(target) || target === start) return null;
  return Math.max(0, Math.min(100, Math.round((((current - start) / (target - start)) * 100) * 10) / 10));
}

function checkInState(goal: any) {
  return goal.checkin_state || { status: 'not_scheduled', due: false, available: false, completed: false };
}

function goalIsOverdue(goal: any) {
  if (!goal.deadline || goal.status !== 'active') return false;
  const deadline = new Date(goal.deadline).getTime();
  return Number.isFinite(deadline) && deadline < Date.now();
}

function SavingsPurpose(){
  const [targets,setTargets]=useState<WealthReport['targets']|null>(null);
  const {currency,rate}=useWealthCurrency();
  useEffect(()=>{let active=true;void fetcher('/api/wealth',{cache:'no-store'}).then(raw=>reportSchema.parse(raw)).then(report=>{if(active)setTargets(report.targets);}).catch(()=>{if(active)setTargets(null);});return()=>{active=false;};},[]);
  return <section className="panel" aria-label="Savings, with purpose"><div className="flex items-start justify-between gap-3"><div><h2>Savings, with purpose</h2><p className="sub">Small amounts add up.</p></div><Link href="/finance?create=savings-goal#savings-goals" className="arctic-btn">New goal</Link></div>
  {targets===null?<p className="sub mt-4">Savings are not available yet.</p>:targets.length?targets.map(target=>{
    const pct=Number(target.target_amount)>0?Math.max(0,Math.min(100,Number(target.current_amount)/Number(target.target_amount)*100)):0;
    return <div key={target.id} className="arctic-purpose-row"><div className="flex justify-between gap-3"><h3>{target.title}</h3><MoneyAmount amount={target.current_amount} currency={currency} rate={rate?.usdNgn} inspect={false}/></div><div className="progress" role="progressbar" aria-label={target.title+' saved'} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><i style={{width:pct+'%'}}/></div><div className="flex justify-between gap-3 items-center sub"><span>of <MoneyAmount amount={target.target_amount} currency={currency} rate={rate?.usdNgn} inspect={false}/></span><span>{Math.round(pct)}%</span><Link href={'/finance?save='+encodeURIComponent(target.id)+'#savings-goals'} className="arctic-quiet-icon" aria-label={'Save toward '+target.title}>+</Link></div></div>;
  }):<p className="sub mt-4">Create a savings goal to start.</p>}</section>;
}
export default function GoalsPage() {
  const searchParams = useSearchParams();
  const [editing,setEditing]=useState<any>(null);
  const [finished,setFinished]=useState<any[]>([]);
  const [goals, setGoals] = useState<any[]>([]);
  const [weekContext, setWeekContext] = useState<{ day: string; timezone: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<any>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [checkInGoal, setCheckInGoal] = useState<any | null>(null);
  const [checkIn, setCheckIn] = useState(emptyCheckIn);
  const [newGoal, setNewGoal] = useState(newGoalState());

  const loadGoals = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [rows, context] = await Promise.all([
        fetcher('/api/goals?includeCompleted=1'),
        fetcher('/api/daily-records/context').catch(() => null),
      ]);
      setGoals(rows.filter((g:any)=>g.status!=='completed'));
      setFinished(rows.filter((g:any)=>g.status==='completed'));
      setWeekContext(context);
    }
    catch (e: any) { setError(e.message || 'Failed to load goals'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    fetcher('/api/preferences').then((prefs: any) => {
      const channels = prefs?.notification_policy?.enabled ? prefs.default_reminder_channels || [] : [];
      const reminderChannel = channels.includes('push') && channels.includes('telegram') ? 'both' : channels.includes('telegram') ? 'telegram' : channels.includes('push') ? 'push' : 'off';
      setNewGoal((current: any) => ({ ...current, reminderChannel }));
    }).catch(() => null);
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void loadGoals();
    });
  }, [loadGoals]);
  useEffect(() => {
    if (searchParams.get('create') !== 'goal') return;

    queueMicrotask(() => {
      setShowCreate(true);
    });
  }, [searchParams]);

  const toggleCheckinDay = (day: number) => setNewGoal((current) => ({
    ...current,
    checkinDays: current.checkinFrequency === 'weekly'
      ? [day]
      : current.checkinDays.includes(day)
        ? current.checkinDays.filter((value) => value !== day)
        : [...current.checkinDays, day],
  }));

  const setCheckinFrequency = (frequency: string) => setNewGoal((current) => ({
    ...current,
    checkinFrequency: frequency,
    checkinDays: frequency === 'daily'
      ? []
      : frequency === 'weekly'
        ? [current.checkinDays[0] ?? new Date().getDay()]
        : current.checkinDays.length ? current.checkinDays : [new Date().getDay()],
  }));

  const handleCreate = async () => {
    if (!newGoal.title.trim()) throw new Error('Title is required');
    if (newGoal.progressMode === 'percentage' && !newGoal.targetValue) throw new Error('Numeric goals need a target value');
    if (!['off', 'daily'].includes(newGoal.checkinFrequency) && newGoal.checkinDays.length === 0) throw new Error('Choose at least one check-in day');

    if (newGoal.deadline && !weekContext?.timezone) throw new Error('Refresh to verify your scheduling timezone.');
    const deadline = newGoal.deadline && weekContext ? new Date(Date.parse(resolveLocalDeadline(newGoal.deadline + 'T23:59', weekContext.timezone)) + 59000) : null;
    await post('/api/goals', {
      title: newGoal.title,
      description: newGoal.description,
      deadline: deadline?.toISOString() || null,
      category: newGoal.category,
      progressMode: newGoal.progressMode,
      startingValue: newGoal.progressMode === 'percentage' ? newGoal.startingValue : null,
      targetValue: newGoal.progressMode === 'percentage' ? newGoal.targetValue : null,
      progressUnit: newGoal.progressMode === 'percentage' ? newGoal.progressUnit : null,
      aiCoaching: newGoal.progressMode === 'percentage' && newGoal.aiCoaching,
      checkinConfig: newGoal.checkinFrequency === 'off' ? { enabled: false } : {
        enabled: true,
        frequency: newGoal.checkinFrequency,
        days: newGoal.checkinFrequency === 'daily' ? [] : newGoal.checkinDays,
        time: newGoal.checkinTime,
        channels: newGoal.reminderChannel === 'off' ? [] : newGoal.reminderChannel === 'both' ? ['push', 'telegram'] : [newGoal.reminderChannel],
      },
      deadlineReminderConfig: {
        enabled: Boolean(newGoal.deadline && newGoal.deadlineReminders && newGoal.reminderChannel !== 'off'),
        offsetMinutes: [10080, 4320, 1440],
        channels: newGoal.reminderChannel === 'off' ? [] : newGoal.reminderChannel === 'both' ? ['push', 'telegram'] : [newGoal.reminderChannel],
      },
    });
    await loadGoals();
    window.dispatchEvent(new Event('crystrack-activity-updated'));
    setNewGoal((current) => ({ ...newGoalState(), reminderChannel: current.reminderChannel }));
  };

  const submitCheckIn = async () => {
    if (!checkInGoal) throw new Error('No goal selected');
    if (goalIsOverdue(checkInGoal)) throw new Error('This goal deadline has passed. Check-ins are closed.');
    if (checkInGoal.progress_mode === 'ai' && !checkIn.responseText.trim() && !checkIn.learnedText.trim() && !checkIn.blockers.trim()) {
      throw new Error('Private reflection check-ins need a short description of what changed or what you did');
    }
    const result = await post(`/api/goals/${checkInGoal.id}/checkins`, checkIn);
    await loadGoals();
    window.dispatchEvent(new Event('crystrack-activity-updated'));
    if (checkInGoal.progress_mode === 'ai') {
      setError('Check-in saved privately.');
    } else if (result?.aiStatus === 'off') {
      setError('Check-in saved. AI is off; your private reflection stays local. Review AI & Privacy in Settings if you want external analysis of permitted numeric patterns.');
    } else if ((checkInGoal.progress_mode === 'ai' || checkInGoal.ai_coaching) && result?.aiConfigured === false) {
      setError('Check-in saved. AI is not configured on this server; no provider analysis was generated.');
    } else if (result?.aiStatus === 'unavailable') {
      setError('Check-in saved. Optional AI analysis was unavailable or permission changed; no new AI result is confirmed.');
    } else if (result?.analysis?.status === 'unavailable') {
      setError(`Check-in saved. AI analysis could not run: ${result.analysis.summary}`);
    }
    setCheckInGoal(null);
    setCheckIn(emptyCheckIn);
  };

  const handleDeleteGoal = async (goal: any) => {
    setError('');
    try {
      await del(`/api/goals/${goal.id}`);
      if (checkInGoal?.id === goal.id) {
        setCheckInGoal(null);
        setCheckIn(emptyCheckIn);
      }
      await loadGoals();
      window.dispatchEvent(new Event('crystrack-activity-updated'));
    } catch (e: any) {
      throw new Error(e.message || 'Failed to delete goal');
    }
  };

  const weekly = weekContext ? (() => {
    const today = new Date(weekContext.day + 'T12:00:00Z');
    const monday = today.getTime() - ((today.getUTCDay() + 6) % 7) * 864e5;
    const rows = goals.map(goal => {
      const segments = Array.from({ length: 7 }, (_, i) => {
        const day = new Date(monday + i * 864e5);
        const date = day.toISOString().slice(0, 10);
        const inZone = dayInTimezone(weekContext.timezone, day).dateKey;
        const instant = inZone === date ? day : new Date(day.getTime() + (inZone > date ? -12 : 12) * 3600e3);
        const slot = goalCheckinState(goal.checkin_config, goal.goal_checkins || [], instant, weekContext.timezone);
        const created = goal.created_at ? dayInTimezone(weekContext.timezone, new Date(goal.created_at)).dateKey : date;
        const scheduled = slot.scheduledToday && created <= date;
        return { date, scheduled, completed: scheduled && slot.completed };
      });
      return { goal, segments };
    });
    return {
      rows,
      scheduled: rows.flatMap(row => row.segments).filter(slot => slot.scheduled).length,
      completed: rows.flatMap(row => row.segments).filter(slot => slot.completed).length,
    };
  })() : null;

  return (
    <div className="arctic-secondary arctic-goals space-y-6">
      <header className="page-head">
        <h1>Goals, checked in.</h1>
      </header>
      <div className="arctic-screen-toolbar"><div><p className="sub">{goals.filter(goal=>checkInState(goal).completed).length} checked in today</p>{weekContext&&<p className="sub">{formatDate(weekContext.day)}</p>}</div><button type="button" className="arctic-btn" onClick={()=>setShowCreate(true)}><Plus className="w-4 h-4"/>New goal</button></div>

      {error && <div className="rounded-xl border border-[#1E7EA0]/20 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#A9E4F7]">{error}</div>}
      {!loading && weekly && weekly.rows.length > 0 && (
        <section className="panel arctic-goal-summary" aria-label="Weekly check-ins">
          <div className="goal-summary-top">
            <div className="goal-summary-primary"><span className="proto-eyebrow">Weekly check-ins</span><div className="goal-lead-number"><strong>{weekly.completed}</strong><span> / {weekly.scheduled}</span></div><p className="sub">{weekly.completed} of {weekly.scheduled} planned check-ins this week.</p><p className="goal-weekrange sub">{[weekly.rows[0]?.segments[0]?.date,weekly.rows[0]?.segments[6]?.date].filter(Boolean).map(day=>new Date(day+'T12:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'})).join(' – ')}</p></div>
            <div className="goal-summary-copy"><h2>Small steps.<br/><em>Steady progress.</em></h2><div className="goal-summary-stat"><strong>{weekly.rows.filter(row=>row.segments.some(slot=>slot.scheduled)&&row.segments.every(slot=>!slot.scheduled||slot.completed)).length}<span> / {weekly.rows.filter(row=>row.segments.some(slot=>slot.scheduled)).length}</span></strong><span className="sub">weekly goals complete</span></div></div>
          </div>
        </section>
      )}

      {loading && <div className="flex justify-center py-12"><Loader2 className="w-8 h-8 text-[var(--theme-primary)] animate-spin" /></div>}
      {!loading && <div className="arctic-goals-workspace">
        <section className="panel" aria-label="Your habits">
          <h2>Your habits</h2><p className="sub">Check in once a day. Every step stays visible.</p>
          {goals.map(goal=>{
            const state=checkInState(goal),overdue=goalIsOverdue(goal),percent=goalPercent(goal);
            const slots=goal.checkin_config?.enabled===false?undefined:weekly?.rows.find(row=>row.goal.id===goal.id)?.segments;
            const done=slots?.filter(slot=>slot.completed).length??0,planned=slots?.filter(slot=>slot.scheduled).length??0;
            return <article key={goal.id} id={'goal-'+goal.id} className="arctic-habit-row">
              <div className="habit-main min-w-0"><div className="habit-title-row"><h3>{goal.title}</h3><span className="sub capitalize">{goal.checkin_config?.enabled===false?'No check-ins':goal.checkin_config?.frequency||'Weekly'}</span></div>
                {slots&&<div className="progress habit-progress" role="progressbar" aria-label={goal.title+' weekly check-ins'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={planned?Math.round(done/planned*100):0}><i style={{width:(planned?done/planned*100:0)+'%'}}/></div>}
                <p className="sub">{overdue?'Deadline passed':state.completed?'Checked in today':state.available?'Not checked in today':'Not scheduled today'}{percent!=null?' · '+percent+'% toward target':''}</p>
              </div><div className="arctic-habit-count"><strong>{slots?done:'—'}<span>{slots?' / '+planned:''}</span></strong><span className="sub">this week</span></div>
              <button type="button" className="arctic-btn goal-check" disabled={overdue||!state.available} onClick={()=>{setCheckInGoal(goal);setCheckIn({...emptyCheckIn,progressValue:percent!=null?String(goal.progress_value??goal.starting_value??0):''});}}>{state.completed?'Checked in':overdue?'Closed':state.available?'Check in today':'Not scheduled'}</button>
              <button type="button" className="arctic-quiet-button" onClick={()=>setEditing({...goal,done:false})} aria-label={'Edit '+goal.title}>Edit</button>
              <button type="button" className="arctic-quiet-icon habit-delete" aria-label={'Delete '+goal.title} onClick={()=>setRemoving(goal)}>×</button>
            </article>;
          })}
          {!goals.length&&<p className="sub py-6">Add your first goal to begin.</p>}
        </section>
        <SavingsPurpose/>
      </div>}
      {removing && <ConfirmRemoval title={`Delete ${removing.title}?`}
        description="This permanently removes its check-ins, insights and reminders. Past activity stays in History."
        onClose={() => setRemoving(null)} onRemove={() => handleDeleteGoal(removing)} />}
      {finished.length>0&&<section className="panel mt-4"><h2 className="proto-eyebrow">Completed goals</h2>
        {finished.map(goal=><div key={goal.id} className="flex flex-wrap items-center gap-3 py-2">
          <span className="flex-1 break-words">{goal.title}</span>
          <button type="button" className="arctic-btn" onClick={()=>setEditing({...goal,done:false})}>Reopen</button>
          <button type="button" aria-label={'Delete '+goal.title} onClick={()=>setRemoving(goal)}>Delete</button>
        </div>)}</section>}
      <CreateModal isOpen={!!editing} title={editing?.status==='completed'?'Reopen goal':'Edit goal'} onClose={()=>setEditing(null)} onSubmit={async()=>{
        await patch('/api/goals/'+editing.id,{title:editing.title,revision:editing.lifecycle_revision,done:editing.done});
        await loadGoals();
      }}>
        {editing&&<div className="space-y-4">
          <label>Goal name<input className="w-full rounded-xl bg-white/5 p-3" required maxLength={255} value={editing.title} onChange={e=>setEditing({...editing,title:e.target.value})}/></label>
          <label className="flex gap-3"><input type="checkbox" checked={editing.done} onChange={e=>setEditing({...editing,done:e.target.checked})}/> Mark as completed</label>
        </div>}
      </CreateModal>
      <CreateModal isOpen={showCreate} onClose={() => setShowCreate(false)} title="Create goal" onSubmit={handleCreate}>
        <div className="space-y-4">
          <div><label htmlFor="goals-create-0" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Goal *</label><input id="goals-create-0" value={newGoal.title} onChange={(e) => setNewGoal({ ...newGoal, title: e.target.value })} placeholder="e.g. Gain 10kg by December 13" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white placeholder:text-[#1E7EA0]" /></div>
          <div><label htmlFor="goals-create-1" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Deadline</label><MomentField id="goals-create-1" type="date" value={newGoal.deadline} onChange={(e) => setNewGoal({ ...newGoal, deadline: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" /></div>
          <div><label htmlFor="goals-create-2" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Describe the outcome</label><textarea id="goals-create-2" value={newGoal.description} onChange={(e) => setNewGoal({ ...newGoal, description: e.target.value })} placeholder="What would success look like?" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white resize-none h-20" /></div>
          <details className="arctic-advanced">
            <summary>More options</summary>
            <div><label htmlFor="goals-create-3" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Category</label><input id="goals-create-3" value={newGoal.category} onChange={(e) => setNewGoal({ ...newGoal, category: e.target.value })} placeholder="Fitness, Learning, Project…" className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" /></div>

          <div className="rounded-xl border border-white/10 bg-black/10 p-4 space-y-4">
            <div><p className="text-sm font-medium text-white">How should progress be tracked?</p><p className="text-xs text-[#4DB6D6] mt-1">Use numbers when the outcome has a real measurement; use qualitative tracking for local written evidence. Optional AI can discuss numeric patterns; private reflections are not sent.</p></div>
            <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setNewGoal({ ...newGoal, progressMode: 'percentage' })} className={cn('rounded-xl border p-3 text-left', newGoal.progressMode === 'percentage' ? 'border-[var(--theme-primary)] bg-[color-mix(in_srgb,var(--theme-primary)_14%,transparent)]' : 'border-white/10 bg-white/[0.03]')}><p className="text-xs font-semibold text-white">Numeric / Percentage</p><p className="text-xs text-[#4DB6D6] mt-1">Weight, books, pages, %, projects…</p></button><button type="button" onClick={() => setNewGoal({ ...newGoal, progressMode: 'ai', aiCoaching: false })} className={cn('rounded-xl border p-3 text-left', newGoal.progressMode === 'ai' ? 'border-[#4DB6D6]/50 bg-[#1E7EA0]/10' : 'border-white/10 bg-white/[0.03]')}><p className="text-xs font-semibold text-white">Qualitative / Reflection</p><p className="text-xs text-[#4DB6D6] mt-1">Private evidence, with optional numeric-pattern coaching.</p></button></div>
            {newGoal.progressMode === 'percentage' && <><label><input type="checkbox" checked={newGoal.aiCoaching} onChange={e=>setNewGoal({...newGoal, aiCoaching:e.target.checked})} /> Allow optional AI coaching on numeric progress</label><div className="grid grid-cols-3 gap-2"><div><label htmlFor="goals-create-4" className="block text-xs text-[#4DB6D6] mb-1">Starting</label><input id="goals-create-4" type="number" value={newGoal.startingValue} onChange={(e) => setNewGoal({ ...newGoal, startingValue: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white" /></div><div><label htmlFor="goals-create-5" className="block text-xs text-[#4DB6D6] mb-1">Target</label><input id="goals-create-5" type="number" value={newGoal.targetValue} onChange={(e) => setNewGoal({ ...newGoal, targetValue: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white" /></div><div><label htmlFor="goals-create-6" className="block text-xs text-[#4DB6D6] mb-1">Unit</label><input id="goals-create-6" value={newGoal.progressUnit} onChange={(e) => setNewGoal({ ...newGoal, progressUnit: e.target.value })} placeholder="kg, books, %" className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white" /></div></div></>}
          </div>

          <div className="rounded-xl border border-white/10 bg-black/10 p-4 space-y-4">
            <div className="flex gap-2"><Bell className="w-4 h-4 text-[var(--theme-primary)] mt-0.5" /><div><p className="text-sm font-medium text-white">Check-in rhythm</p><p className="text-xs text-[#4DB6D6] mt-1">Choose when you want to check in. Missed days stay blank.</p></div></div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><div><label htmlFor="goals-create-7" className="block text-xs text-[#4DB6D6] mb-1">Frequency</label><select id="goals-create-7" value={newGoal.checkinFrequency} onChange={(e) => setCheckinFrequency(e.target.value)} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"><option value="off">Off</option><option value="daily" className="bg-[#0B2A3D]">Daily</option><option value="weekly" className="bg-[#0B2A3D]">Weekly</option><option value="specific" className="bg-[#0B2A3D]">Specific days</option></select></div><div><label htmlFor="goals-create-8" className="block text-xs text-[#4DB6D6] mb-1">Check-in time</label><MomentField id="goals-create-8" disabled={newGoal.checkinFrequency === 'off'} type="time" value={newGoal.checkinTime} onChange={(e) => setNewGoal({ ...newGoal, checkinTime: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white" /></div></div>
            {!['off', 'daily'].includes(newGoal.checkinFrequency) && <div className="flex flex-wrap gap-2">{weekdays.map((day, index) => <button type="button" key={day} aria-pressed={newGoal.checkinDays.includes(index)} onClick={() => toggleCheckinDay(index)} className={cn('px-2.5 py-1.5 rounded-lg border text-xs', newGoal.checkinDays.includes(index) ? 'border-[var(--theme-primary)] text-white bg-white/10' : 'border-white/10 text-[#4DB6D6]')}>{day}</button>)}</div>}
            <div><label htmlFor="goals-create-9" className="block text-xs text-[#4DB6D6] mb-1">Reminder channel</label><select id="goals-create-9" value={newGoal.reminderChannel} onChange={(e) => setNewGoal({ ...newGoal, reminderChannel: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"><option value="off">Off</option><option value="push" className="bg-[#0B2A3D]">Web Push</option><option value="telegram" className="bg-[#0B2A3D]">Telegram</option><option value="both" className="bg-[#0B2A3D]">Web Push + Telegram</option></select></div>
            {newGoal.deadline && newGoal.reminderChannel !== 'off' && <label className="flex items-center gap-2 text-xs text-[#A9E4F7]"><input type="checkbox" checked={newGoal.deadlineReminders} onChange={(e) => setNewGoal({ ...newGoal, deadlineReminders: e.target.checked })} /> Warn me as the goal deadline approaches</label>}
          </div>
          </details>
        </div>
      </CreateModal>

      <CreateModal isOpen={Boolean(checkInGoal)} onClose={() => { setCheckInGoal(null); setCheckIn(emptyCheckIn); }} title={checkInGoal ? `Check in · ${checkInGoal.title}` : 'Goal check-in'} onSubmit={submitCheckIn}>
        <div className="space-y-4">
          {checkInGoal?.progress_mode === 'percentage' && <div><label htmlFor="goals-create-10" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Current {checkInGoal.progress_unit || 'value'}</label><input id="goals-create-10" type="number" value={checkIn.progressValue} onChange={(e) => setCheckIn({ ...checkIn, progressValue: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" /><p className="text-xs text-[#1E7EA0] mt-1">CrysTrack calculates the real percentage from your starting and target values.</p></div>}
          <div><label htmlFor="goals-create-11" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">What moved forward?</label><textarea id="goals-create-11" value={checkIn.responseText} onChange={(e) => setCheckIn({ ...checkIn, responseText: e.target.value })} placeholder={checkInGoal?.progress_mode === 'ai' ? 'Describe what you did or what changed. This private reflection stays local. Permitted AI uses numeric patterns; you can choose text to discuss in AI chat.' : 'Optional evidence or context for this progress update.'} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white resize-none h-24" /></div>
          <div><label htmlFor="goals-create-12" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">What did you learn?</label><textarea id="goals-create-12" value={checkIn.learnedText} onChange={(e) => setCheckIn({ ...checkIn, learnedText: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white resize-none h-16" /></div>
          <div><label htmlFor="goals-create-13" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Blockers</label><textarea id="goals-create-13" value={checkIn.blockers} onChange={(e) => setCheckIn({ ...checkIn, blockers: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white resize-none h-16" /></div>
          <div><label htmlFor="goals-create-14" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Minutes spent</label><input id="goals-create-14" type="number" min="0" value={checkIn.durationMinutes} onChange={(e) => setCheckIn({ ...checkIn, durationMinutes: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white" /></div>
          {(checkInGoal?.progress_mode === 'ai' || checkInGoal?.ai_coaching) && <div className="rounded-xl border border-[#1E7EA0]/20 bg-[#1E7EA0]/10 p-3 text-xs text-[#E6F8FF]"><div className="flex gap-2"><BrainCircuit className="w-4 h-4 shrink-0" /><p>For automatic check-ins, AI only receives limited numeric progress, timing and check-in patterns when enabled in Privacy settings. Goal titles, target values and private reflections are not sent automatically. AI cannot evaluate your full goal or written evidence from numeric patterns alone.</p></div></div>}
        </div>
      </CreateModal>
    </div>
  );
}
