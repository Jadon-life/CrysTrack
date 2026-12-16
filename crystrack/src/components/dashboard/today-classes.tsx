'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Check, Loader2, MapPin, X } from 'lucide-react';
import { fetcher } from '@/lib/api';
import { clock, detailedClassesForWeekday, type CalendarCourse, type DetailedClass, type TimetableEntry } from '@/lib/calendar-classes';
import { dayInTimezone } from '@/lib/today-progress';
import { useAuth } from '@/components/layout/auth-provider';

function minutesInTimezone(timezone: string, now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const hour = Number(parts.find(p => p.type === 'hour')?.value);
    const minute = Number(parts.find(p => p.type === 'minute')?.value);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : 0;
  } catch { return now.getUTCHours() * 60 + now.getUTCMinutes(); }
}
function pretty(value?: string | null) {
  const m = clock(value).match(/^(\d{1,2}):(\d{2})$/); if (!m) return clock(value);
  const h24 = Number(m[1]); const suffix = h24 >= 12 ? 'pm' : 'am';
  return `${h24 % 12 === 0 ? 12 : h24 % 12}:${m[2]}${suffix}`;
}
const PINS = [{x:'25%',y:'54%'},{x:'70%',y:'54%'},{x:'80%',y:'30%'},{x:'38%',y:'72%'},{x:'68%',y:'78%'},{x:'16%',y:'80%'}];
export interface TodayCanvasContext { classes: DetailedClass[]; doneCount: number; focus: DetailedClass | null; dayPercent: number; weekday: number; attendedCount: number }

export function TodayClasses({ timezone, onContext }: { timezone: string; heading?: React.ReactNode; rightKpi?: unknown; bottomAnalytics?: unknown; workStrip?: unknown; onContext?: (ctx: TodayCanvasContext) => void }) {
  const { user } = useAuth();
  const attendanceKey = `crystrack-attendance-${user?.id ?? 'anon'}-${dayInTimezone(timezone).dateKey}`;
  const [courses, setCourses] = useState<CalendarCourse[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [state, setState] = useState<'loading'|'ready'|'error'>('loading');
  const [now, setNow] = useState(() => new Date());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [attended, setAttended] = useState<Record<string, boolean>>({});
  const stageRef = useRef<HTMLDivElement>(null);
  const pinRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [detailPos, setDetailPos] = useState<{left:number;top:number;maxHeight:number}|null>(null);

  useEffect(() => {
    let active = true;
    fetcher('/api/courses').then(data => { if (!active) return; setCourses(Array.isArray(data?.courses)?data.courses:[]); setTimetable(Array.isArray(data?.timetable)?data.timetable:[]); setState('ready'); })
      .catch(() => { if (active) setState('error'); });
    const t = window.setInterval(() => setNow(new Date()), 60000);
    return () => { active = false; window.clearInterval(t); };
  }, []);
  const day = dayInTimezone(timezone, now);
  const weekday = day.weekday;
  const nowMinutes = minutesInTimezone(timezone, now);
  const classes = useMemo(() => detailedClassesForWeekday(weekday, timetable, courses, nowMinutes), [courses, nowMinutes, timetable, weekday]);
  const focus = classes.find(i => i.status === 'current') ?? classes.find(i => i.status === 'next') ?? null;
  const doneCount = classes.filter(i => i.status === 'done').length;
  const attendedCount = classes.filter(i => attended[i.entry.id]).length;
  const starts = classes.map(i => { const m = clock(i.entry.start_time).match(/^(\d+):(\d+)$/); return m ? Number(m[1])*60+Number(m[2]) : 0; });
  const ends = classes.map(i => { const m = clock(i.entry.end_time).match(/^(\d+):(\d+)$/); return m ? Number(m[1])*60+Number(m[2]) : 0; });
  const dayPercent = classes.length && Math.max(...ends) > Math.min(...starts)
    ? Math.max(0, Math.min(100, Math.round(((nowMinutes - Math.min(...starts)) / (Math.max(...ends) - Math.min(...starts))) * 100))) : 0;
  useEffect(() => { onContext?.({ classes, doneCount, focus, dayPercent, weekday, attendedCount }); }, [classes, doneCount, focus, dayPercent, weekday, attendedCount, onContext]);
  useEffect(() => {
    queueMicrotask(() => { try { setAttended(JSON.parse(localStorage.getItem(attendanceKey) || '{}')); } catch { setAttended({}); } });
  }, [attendanceKey]);
  const toggleAttended = (id: string) => setAttended(prev => {
    const next = { ...prev, [id]: !prev[id] };
    try { localStorage.setItem(attendanceKey, JSON.stringify(next)); } catch {}
    window.dispatchEvent(new CustomEvent('crystrack-attendance', { detail: { dateKey: day.dateKey, attended: next } }));
    return next;
  });
  const selected = classes.find(i => i.entry.id === selectedId) ?? null;
  const close = () => { const id = selectedId; setSelectedId(null); if (id) pinRefs.current[id]?.focus(); };
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const onResize = () => setSelectedId(null);
    document.addEventListener('keydown', onKey); window.addEventListener('resize', onResize);
    return () => { document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  const openPin = (item: DetailedClass) => {
    setSelectedId(item.entry.id);
    const stage = stageRef.current, pin = pinRefs.current[item.entry.id];
    if (stage && pin) {
      const sr = stage.getBoundingClientRect(), pr = pin.getBoundingClientRect();
      const width = 286, height = Math.min(340, window.innerHeight - 24);
      let left = pr.left - sr.left + pr.width / 2 - width / 2;
      left = Math.max(6, Math.min(left, sr.width - width - 6));
      let top = pr.top - sr.top - height - 18;
      if (top < -sr.top + 12) top = pr.bottom - sr.top + 14;
      top = Math.max(-sr.top + 12, Math.min(top, window.innerHeight - sr.top - height - 12));
      setDetailPos({ left, top, maxHeight: height });
    }
  };
  const detailBody = (item: DetailedClass) => (
    <div className="class-card-body">
      <div className="flex items-start justify-between gap-3">
        <span className="text-xs" style={{color:'var(--muted)'}}>{item.status === 'current' ? 'Now' : item.status === 'next' ? 'Next' : item.status === 'done' ? 'Done' : 'Later'} · {pretty(item.entry.start_time)}–{pretty(item.entry.end_time)}</span>
        <button type="button" onClick={close} aria-label="Close class details" className="grid h-9 w-9 place-items-center rounded-full border border-white/15"><X className="h-4 w-4" /></button>
      </div>
      <p className="mt-2 text-2xl font-semibold">{item.course?.code ?? 'Course'}</p>
      {item.course?.title && <p className="course-name text-sm" style={{color:'var(--muted)'}}>{item.course.title}</p>}
      <p className="mt-3 flex flex-wrap gap-3 text-sm">
        <span>{pretty(item.entry.start_time)}–{pretty(item.entry.end_time)}</span>
        {item.entry.venue && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{item.entry.venue}</span>}
        {item.entry.kind && <span className="capitalize">{item.entry.kind}</span>}
      </p>
      <button type="button" onClick={() => toggleAttended(item.entry.id)} aria-pressed={!!attended[item.entry.id]}
        className="arctic-btn mt-4 w-full justify-center" style={attended[item.entry.id] ? {background:'var(--accent)',color:'var(--accent-ink)'} : undefined}>
        {attended[item.entry.id] ? <><Check className="h-4 w-4" /> Attended — undo</> : 'Mark attended'}
      </button>
      <Link href="/calendar" className="arctic-btn mt-2 w-full justify-center">Open in Calendar <ArrowRight className="h-4 w-4" /></Link>
    </div>
  );
  return (
    <section className="panorama" aria-label="Today's classes">
      <div className="pin-stage" ref={stageRef}>
        <svg className="pin-trail" viewBox="0 0 1000 220" preserveAspectRatio="none" aria-hidden="true"><path d="M0,178 C240,168 420,150 620,142 C780,136 900,128 1000,122" fill="none" stroke="rgba(205,229,240,.5)" strokeWidth="1" /></svg>
        {state === 'loading' && <p role="status" className="stage-note"><Loader2 className="inline h-4 w-4 animate-spin" /> Loading today&apos;s classes…</p>}
        {state === 'error' && <p role="status" className="stage-note">Today&apos;s classes could not be loaded right now.</p>}
        {state === 'ready' && classes.length === 0 && <p className="stage-note">No classes today. Tap a class. Make it yours.</p>}
        {classes.map((item, index) => {
          const pos = PINS[index % PINS.length];
          const isSel = selectedId === item.entry.id;
          return (
            <button key={item.entry.id} type="button" ref={el => { pinRefs.current[item.entry.id] = el; }}
              onClick={() => openPin(item)}
              className={`class-pin${isSel ? ' is-expanded' : ''}${attended[item.entry.id] ? ' attended' : ''}`}
              style={{ '--pin-x': pos.x, '--pin-y': pos.y } as React.CSSProperties}
              aria-label={`${item.course?.code ?? 'Course'}, ${pretty(item.entry.start_time)} to ${pretty(item.entry.end_time)}${item.entry.venue ? `, ${item.entry.venue}` : ''}${attended[item.entry.id] ? ', attended' : ''}. View details`}>
              {attended[item.entry.id] && <Check className="h-4 w-4" aria-hidden="true" />}
              <span><strong>{item.course?.code ?? 'Course'}</strong>
              <small>{attended[item.entry.id] ? 'Attended' : pretty(item.entry.start_time).replace(':00','')}</small></span>
            </button>
          );
        })}
        <AnimatePresence>
          {selected && detailPos && (
            <motion.div key={selected.entry.id} className="pin-detail" role="dialog" aria-label={`${selected.course?.code ?? 'Course'} details`}
              initial={{ opacity: 0, scale: .92 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: .92 }}
              transition={{ duration: .32, ease: [0.22, 1, 0.36, 1] }}
              style={{ left: detailPos.left, top: detailPos.top, maxHeight: detailPos.maxHeight }}>
              {detailBody(selected)}
            </motion.div>
          )}
        </AnimatePresence>
        {classes.length > 0 && <p className="stage-note">Tap a class. Make it yours.</p>}
      </div>
      {selected && <div className="class-sheet" role="dialog" aria-modal="true" aria-label={`${selected.course?.code ?? 'Course'} details`}>{detailBody(selected)}</div>}
    </section>
  );
}
