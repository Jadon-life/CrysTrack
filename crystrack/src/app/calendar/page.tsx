'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, Check, ChevronLeft, ChevronRight, ClipboardList, Loader2, MapPin } from 'lucide-react';
import { fetcher, patch, post } from '@/lib/api';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { dayInTimezone } from '@/lib/today-progress';
import { formatDate } from '@/lib/utils';
import { calendarDeadlineDay, routineOnDay } from '@/lib/calendar-date';
import { classesForWeekday, detailedClassesForWeekday, clock, type CalendarCourse, type TimetableEntry } from '@/lib/calendar-classes';

const weekdayNames = ['S','M','T','W','T','F','S'];
const weekdayLong = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
function shortClock(value?: string|null) {
  const m=clock(value).match(/^(\d{1,2}):(\d{2})$/);
  if(!m)return '—';
  const hour=Number(m[1]);return `${hour%12||12}${m[2]==='00'?'':':'+m[2]}${hour<12?'am':'pm'}`;
}
function civilLabel(date: Date) {
  return formatDate(dateKey(date));
}

function dateKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function CalendarPage() {
  const [cursor, setCursor] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selected, setSelected] = useState(() => dateKey(new Date()));
  const [timezone, setTimezone] = useState('UTC');
  const [busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [dayRead,setDayRead]=useState<{day:string;items:any[]}|null>(null);
  const [tasks, setTasks] = useState<any[]>([]);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [assignmentMonth,setAssignmentMonth]=useState('');
  const [courses, setCourses] = useState<CalendarCourse[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      const profile = await fetcher('/api/profile').catch(() => null);
      let zone = String(profile?.scheduling_timezone || profile?.timezone || 'UTC');
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date());
      } catch {
        zone = 'UTC';
      }
      const current = dayInTimezone(zone);
      const [taskData, courseData] = await Promise.all([
        fetcher(`/api/tasks?date=${current.dateKey}&weekday=${current.weekday}`).catch(() => null),
        fetcher('/api/courses').catch(() => null),
      ]);
      if (!active) return;
      setTimezone(zone);
      setSelected(current.dateKey);
      setCursor(new Date(Number(current.dateKey.slice(0, 4)), Number(current.dateKey.slice(5, 7)) - 1, 1));
      setTasks(Array.isArray(taskData) ? taskData : []);
      setDayRead(Array.isArray(taskData)?{day:current.dateKey,items:taskData}:null);
      if(!Array.isArray(taskData)||!courseData)setError('Some calendar records could not be loaded.');
      setCourses(Array.isArray(courseData?.courses) ? courseData.courses : []);
      setTimetable(Array.isArray(courseData?.timetable) ? courseData.timetable : []);
      setLoading(false);
    };
    void load();
    return () => { active = false; };
  }, []);

  const cells = useMemo(() => {
    const first = new Date(
      cursor.getFullYear(),
      cursor.getMonth(),
      1,
    );

    const gridStart = new Date(first);
    gridStart.setDate(
      first.getDate() - first.getDay(),
    );

    // Keep the approved six-row month geometry stable between months.
    const cellCount = 42;

    return Array.from(
      { length: cellCount },
      (_, index) => {
        const date = new Date(gridStart);

        date.setDate(
          gridStart.getDate() + index,
        );

        return {
          date,
          inMonth:
            date.getFullYear() ===
              cursor.getFullYear() &&
            date.getMonth() ===
              cursor.getMonth(),
        };
      },
    );
  }, [cursor]);

  const monthKey=dateKey(cursor).slice(0,7);
  const rangeStart=dateKey(cells[0].date),rangeEnd=dateKey(cells[cells.length-1].date);
  useEffect(()=>{
    if(loading)return;
    let active=true;
    const read=async()=>{
      try{
        const rows:any[]=[];
        for(let page=0;active;page++){
          const params=new URLSearchParams({page:String(page),state:'all',limit:'200',from:rangeStart,to:rangeEnd});
          const result=await fetcher('/api/assignments?'+params);
          if(!Array.isArray(result?.items))throw Error('Incomplete deadlines response.');
          rows.push(...result.items);
          if(!result.hasMore)break;
        }
        if(active){setAssignments(rows);setAssignmentMonth(monthKey);}
      }catch{if(active){setError('Calendar deadlines could not be verified.');setAssignmentMonth('');}}
    };
    void read();return()=>{active=false;};
  },[loading,rangeStart,rangeEnd,monthKey]);
  const eventDay = (value: unknown) => calendarDeadlineDay(value, timezone);
  const todayKey = dayInTimezone(timezone).dateKey;
  // A day-specific read supplies frozen routines and one-off task occurrences.
  // Never infer completion from a repeating schedule.
  useEffect(()=>{
    if(loading)return;
    let active=true;
    void fetcher(`/api/tasks?date=${selected}`).then(items=>{
      if(active&&Array.isArray(items))setDayRead({day:selected,items});
    }).catch(()=>{if(active)setError('Some task records could not be verified.');});
    return()=>{active=false;};
  },[selected,loading]);
  const scheduledFor=(task:any,key:string,weekday:number)=>task.task_schedules?.some(
    (schedule:any)=>routineOnDay(schedule,key,weekday,timezone));
  const eventsFor=(date:Date)=>{
    const key=dateKey(date);
    const weekday=new Date(`${key}T12:00:00Z`).getUTCDay();
    const classEvents=classesForWeekday(weekday,timetable,courses);
    const deadlineEvents=(assignmentMonth===monthKey?assignments:[]).filter(item=>eventDay(item.deadline)===key&&item.status!=='archived');
    const recorded=dayRead?.day===key?dayRead.items:key===todayKey?tasks:null;
    const taskEvents=(recorded??tasks).filter(task=>
      (task.task_date===key&&!task.task_tentative)||
      (recorded&&task.scheduled_today&&(key===todayKey||!isRestrictedPreview()))||
      (key!==todayKey&&scheduledFor(task,key,weekday))
    ).map(task=>({...task,calendarStatus:task.task_date?task.today_status:recorded&&task.scheduled_today&&(key===todayKey||!isRestrictedPreview())?task.today_status:'planned'}));
    return {classes:classEvents,assignments:deadlineEvents,tasks:taskEvents};
  };
  const selectedDate=new Date(`${selected}T12:00:00`);
  const q=eventsFor(selectedDate);
  const selectedClasses=detailedClassesForWeekday(new Date(`${selected}T12:00:00Z`).getUTCDay(),timetable,courses,0);
  const monthLabel=cursor.toLocaleDateString('en-GB',{month:'long',year:'numeric'});
  const readOnly=isRestrictedPreview();
  const toggleTask=async(task:any)=>{
    if(!task.task_date && (readOnly||selected!==todayKey||!task.daily_revision))return;
    if(readOnly||busy||(task.task_date&&!task.can_complete_dated)||task.calendarStatus==='skipped'||task.calendarStatus==='missed')return;
    setBusy(task.id);setError('');
    try{
      if(task.task_date) await patch('/api/tasks',{id:task.id,revision:task.task_revision,done:task.calendarStatus!=='completed'});
      else await post(`/api/tasks/${task.id}/occurrences/${selected}/toggle`,{desiredStatus:task.calendarStatus==='completed'?'pending':'completed',expectedRevision:task.daily_revision,requestId:crypto.randomUUID()});
      const items=await fetcher(`/api/tasks?date=${selected}`);
      if(Array.isArray(items)){if(selected===todayKey)setTasks(items);else setTasks(prev=>prev.map(t=>t.id===task.id?items.find((x:any)=>x.id===task.id)??t:t));setDayRead({day:selected,items});}
      window.dispatchEvent(new Event('crystrack-activity-updated'));
    }catch(e){setError(e instanceof Error?e.message:'Task update was not confirmed.');}finally{setBusy(null);}
  };
  const submitAssignment=async(item:any)=>{
    if(readOnly||busy||!item.revision||item.status==='completed')return;
    setBusy(item.id);setError('');
    try{
      await patch(`/api/assignments/${item.id}/complete`,{revision:item.revision});
      setAssignments(items=>items.map(a=>a.id===item.id?{...a,status:'completed'}:a));
      window.dispatchEvent(new Event('crystrack-activity-updated'));
    }catch(e){setError(e instanceof Error?e.message:'Submission was not confirmed.');}finally{setBusy(null);}
  };

  if (loading) return <div className="min-h-[50vh] flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-[var(--theme-primary)]" /></div>;

  return (
    <div className="arctic-secondary arctic-calendar space-y-6" data-calendar-state={assignmentMonth===monthKey?'ready':'loading-deadlines'}>
      <header className="page-head">
        <span className="proto-eyebrow">A clearer view</span>
        <h1>Calendar, with the timetable.</h1>
        <p>Classes, deadlines and dated tasks, together. Nothing guessed.</p>
      </header>
      {error&&<p className="sub" role="alert">{error}</p>}
      <div className="arctic-calendar-layout">
        <section className="panel arctic-calendar-panel" aria-label="Month calendar">
          <div className="calendar-head"><h2 aria-live="polite">{monthLabel}</h2>
            <div className="calendar-controls">
              <button type="button" className="arctic-quiet-icon" aria-label="Previous month" onClick={()=>{const month=new Date(cursor.getFullYear(),cursor.getMonth()-1,1);setCursor(month);setSelected(dateKey(month));}}><ChevronLeft size={17}/></button>
              <button type="button" className="arctic-quiet-button" onClick={()=>{setSelected(todayKey);setCursor(new Date(Number(todayKey.slice(0,4)),Number(todayKey.slice(5,7))-1,1));}}>Today</button>
              <button type="button" className="arctic-quiet-icon" aria-label="Next month" onClick={()=>{const month=new Date(cursor.getFullYear(),cursor.getMonth()+1,1);setCursor(month);setSelected(dateKey(month));}}><ChevronRight size={17}/></button>
            </div>
          </div>
          <div className="calendar-weekdays" aria-hidden="true">{weekdayNames.map((day,index)=><span key={index}>{day}</span>)}</div>
          <div className="arctic-calendar-grid calendar-grid" role="group" aria-label={monthLabel+'. Use arrow keys to choose a day.'}>
            {cells.map(({date,inMonth})=>{
              const key=dateKey(date),events=eventsFor(date),active=key===selected;
              const today = key === todayKey;
              const hasDeadline=events.assignments.some(item=>item.status!=='completed');
              const hasTask=events.tasks.some(item=>item.calendarStatus!=='completed');
              return <button key={key} type="button" className={`calendar-day${!inMonth?' is-outside':''}${active?' is-selected':''}${today?' is-today':''}`} aria-pressed={active} aria-current={today?'date':undefined}
                data-day={key} aria-label={civilLabel(date)+(events.classes.length?`, ${events.classes.length} classes`:'')+(hasDeadline?', deadline due':'')+(hasTask?', task planned':'')}
                onClick={()=>{setSelected(key);if(!inMonth)setCursor(new Date(date.getFullYear(),date.getMonth(),1));}}
                onKeyDown={event=>{
                  const shifts:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
                  if(!(event.key in shifts))return;
                  const next=new Date(date);next.setDate(next.getDate()+shifts[event.key]);const nextKey=dateKey(next);
                  event.preventDefault();setSelected(nextKey);
                  const el=event.currentTarget.closest('.calendar-grid')?.querySelector<HTMLButtonElement>(`[data-day="${nextKey}"]`);
                  if(el)el.focus();else setCursor(new Date(next.getFullYear(),next.getMonth(),1));
                }}>
                <span className="arctic-calendar-number">{date.getDate()}</span><span className="calendar-dots" aria-hidden="true">{events.classes.length>0&&<i className="class-dot"/>}{hasDeadline&&<i className="deadline-dot"/>}{hasTask&&<i className="task-dot"/>}</span>
              </button>;
            })}
          </div>
          <div className="calendar-legend"><span><i className="class-dot"/>Classes</span><span><i className="deadline-dot"/>Deadlines</span><span><i className="task-dot"/>Tasks</span></div>
        </section>
        <section className="panel arctic-agenda-panel" aria-label="Selected day's agenda">
          <header className="agenda-date-header"><span className="proto-eyebrow">{weekdayLong[selectedDate.getDay()]}</span><h2 className="agenda-date">{civilLabel(selectedDate)}</h2><p className="sub">{selected===todayKey?'Today, in time order.':'Your plan for this day.'}</p></header>
          <div className="agenda-counts"><span><strong>{q.classes.length}</strong> {q.classes.length===1?'class':'classes'}</span><span><strong>{assignmentMonth===monthKey?q.assignments.length:'—'}</strong> {q.assignments.length===1?'deadline':'deadlines'}</span><span><strong>{q.tasks.length}</strong> {q.tasks.length===1?'task':'tasks'}</span></div>
          {selectedClasses.length>0&&<section className="agenda-section"><h3 className="proto-eyebrow">Classes · {selectedClasses.length}</h3>{selectedClasses.map(({entry,course},i)=>{
            const start=clock(entry.start_time),end=clock(entry.end_time);
            const overlaps=Boolean(start&&end&&selectedClasses.some(({entry:other},j)=>j!==i&&clock(other.start_time)&&clock(other.end_time)&&clock(other.start_time)<end&&start<clock(other.end_time)));
            return <article key={entry.id} className="agenda-class"><div className="agenda-time"><strong>{shortClock(entry.start_time)}</strong><span>{shortClock(entry.end_time)}</span></div><div className="agenda-copy"><h3>{course?.code??'Class'}</h3><p>{course?.title||'Class'}</p>{entry.venue&&<span className="meta"><MapPin size={12}/>{entry.venue}</span>}</div>{overlaps&&<span className="agenda-overlap">Overlap</span>}</article>;
          })}</section>}
          {q.assignments.length>0&&<section className="agenda-section"><h3 className="proto-eyebrow">Deadlines · {q.assignments.length}</h3>{q.assignments.map(item=><article key={item.id} className={`agenda-item${item.status==='completed'?' is-done':''}`}><button type="button" className={`agenda-check${item.status==='completed'?' is-done':''}`} disabled={readOnly||Boolean(busy)||!item.revision||item.status==='completed'} aria-label={item.status==='completed'?item.title+' submitted':'Submit '+item.title} aria-pressed={item.status==='completed'} onClick={()=>void submitAssignment(item)}>{item.status==='completed'?<Check size={14}/>:<ClipboardList size={15}/>}</button><div><strong>{item.title}</strong><span className="meta">{item.course_code||item.category||'General'} · {item.status==='completed'?'Submitted':item.deadline.includes('T')
              ? 'Due '+new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hour:'2-digit',minute:'2-digit'}).format(new Date(item.deadline))+' '+timezone
              : 'Due this day'}</span></div></article>)}</section>}
          {q.tasks.length>0&&<section className="agenda-section"><h3 className="proto-eyebrow">Tasks · {q.tasks.length}</h3>{q.tasks.map(task=><article key={task.id} className={`agenda-item${task.calendarStatus==='completed'?' is-done':''}`}><button type="button" className={`agenda-check${task.calendarStatus==='completed'?' is-done':''}`} disabled={readOnly||Boolean(busy)||(task.task_date?!task.can_complete_dated:selected!==todayKey||!task.daily_revision)||['skipped','missed'].includes(task.calendarStatus)} aria-label={(task.calendarStatus==='completed'?'Reopen ':'Complete ')+task.title} aria-pressed={task.calendarStatus==='completed'} onClick={()=>void toggleTask(task)}>{task.calendarStatus==='completed'&&<Check size={14}/>}</button><div><strong>{task.title}</strong><span className="meta">{task.calendarStatus==='completed'?'Complete':task.task_date?task.due_label?.replace(task.task_date,formatDate(task.task_date)):task.calendarStatus==='skipped'?'Skipped':task.calendarStatus==='missed'?'Missed':'Planned for this day'}</span></div></article>)}</section>}
          {assignmentMonth!==monthKey&&<p className="sub mt-4" role="status">Checking firm deadlines…</p>}
          {assignmentMonth===monthKey&&!q.classes.length&&!q.assignments.length&&!q.tasks.length&&<div className="calendar-empty"><h3>A little open space.</h3><p className="sub">Nothing is scheduled for this day.</p></div>}
        </section>
      </div>
      <div className="calendar-footnote"><CalendarDays size={18} aria-hidden="true"/><p>Classes repeat weekly. Tasks and assignments without a firm date stay on the Watchlist.</p><Link className="arctic-quiet-button" href="/tasks?view=watchlist">Tasks</Link><Link className="arctic-quiet-button" href="/assignments?view=watchlist">Assignments <ChevronRight size={15}/></Link></div>
    </div>
  );
}
