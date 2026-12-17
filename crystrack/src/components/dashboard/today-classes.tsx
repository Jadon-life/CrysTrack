'use client';
import React, { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowRight, Check, Clock, Leaf, Loader2, MapPin, Play, X } from 'lucide-react';
import { fetcher } from '@/lib/api';
import { clock, detailedClassesForWeekday, type CalendarCourse, type DetailedClass, type TimetableEntry } from '@/lib/calendar-classes';
import { dayInTimezone } from '@/lib/today-progress';
import { useAuth } from '@/components/layout/auth-provider';
import { useTheme } from '@/components/layout/theme-provider';
import { useClassAttendance } from './use-class-attendance';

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
const morphEase = 'cubic-bezier(.65, 0, .35, 1)';
function pinTransform(pin: DOMRect, card: DOMRect) {
  return `translate(${pin.left - card.left}px, ${pin.top - card.top}px) scale(${pin.width / card.width}, ${pin.height / card.height})`;
}
export interface TodayCanvasContext { classes: DetailedClass[]; doneCount: number; focus: DetailedClass | null; dayPercent: number; weekday: number; attendedCount: number }

export function TodayClasses({ timezone, onContext }: { timezone: string; heading?: React.ReactNode; rightKpi?: unknown; bottomAnalytics?: unknown; workStrip?: unknown; onContext?: (ctx: TodayCanvasContext) => void }) {
  const { user } = useAuth();
  const { reducedMotion } = useTheme();
  const [courses, setCourses] = useState<CalendarCourse[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [state, setState] = useState<'loading'|'ready'|'error'>('loading');
  const [now, setNow] = useState(() => new Date());
  const [selectedPin, setSelectedId] = useState<string | null>(null);
  const [tourClass, setTourClass] = useState<'closed' | 'open' | 'marked'>('closed');
  const stageRef = useRef<HTMLDivElement>(null);
  const pinRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [compact, setCompact] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const attendRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const animation = useRef<Animation | null>(null);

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
  const classes = detailedClassesForWeekday(weekday, timetable, courses, nowMinutes);
  const tourPin = tourClass === 'closed' ? undefined : classes[0]?.entry.id;
  const selectedId = tourClass === 'closed' ? selectedPin : tourPin ?? null;
  useEffect(() => {
    const tour = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      if (event.detail === 'open-class') {
        setCompact(matchMedia('(max-width: 760px)').matches);
        setTourClass('open');
      } else if (event.detail === 'mark-class') setTourClass('marked');
      else if (event.detail === 'overview' || event.detail === 'end') setTourClass('closed');
    };
    window.addEventListener('crystrack-arctic-tour', tour);
    return () => window.removeEventListener('crystrack-arctic-tour', tour);
  }, []);
  const focus = classes.find(i => i.status === 'current') ?? classes.find(i => i.status === 'next') ?? null;
  const doneCount = classes.filter(i => i.status === 'done').length;
  const attendance = useClassAttendance(user?.id, day.dateKey);
  const attended = (id: string) => id === tourPin ? tourClass === 'marked' : attendance.attended(id);
  const attendedCount = classes.filter(i => attended(i.entry.id)).length;
  const starts = classes.map(i => { const m = clock(i.entry.start_time).match(/^(\d+):(\d+)$/); return m ? Number(m[1])*60+Number(m[2]) : 0; });
  const ends = classes.map(i => { const m = clock(i.entry.end_time).match(/^(\d+):(\d+)$/); return m ? Number(m[1])*60+Number(m[2]) : 0; });
  const dayPercent = classes.length && Math.max(...ends) > Math.min(...starts)
    ? Math.max(0, Math.min(100, Math.round(((nowMinutes - Math.min(...starts)) / (Math.max(...ends) - Math.min(...starts))) * 100))) : 0;
  const publishContext = useEffectEvent(() => {
    onContext?.({ classes, doneCount, focus, dayPercent, weekday, attendedCount });
  });
  useEffect(() => {
    publishContext();
  }, [courses, timetable, weekday, nowMinutes, attendedCount, onContext]);
  const selected = classes.find(i => i.entry.id === selectedId) ?? null;
  const finishClose = (id: string | null, restoreFocus: boolean) => {
    setSelectedId(null);
    if (restoreFocus && id) requestAnimationFrame(() => pinRefs.current[id]?.focus({ preventScroll: true }));
  };
  const close = (restoreFocus = true) => {
    const id = selectedId;
    const card = cardRef.current;
    const pin = id && pinRefs.current[id];
    if (compact || !card || !pin || reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishClose(id, restoreFocus);
      return;
    }
    if (card.inert) return;
    animation.current?.cancel();
    card.inert = true;
    const reverse = card.animate([
      { transform: 'none', opacity: 1 },
      { transform: pinTransform(pin.getBoundingClientRect(), card.getBoundingClientRect()), opacity: 0 },
    ], { duration: 300, easing: morphEase, fill: 'forwards' });
    animation.current = reverse;
    void reverse.finished.then(() => finishClose(id, restoreFocus), () => {});
  };
  const dismiss = useEffectEvent((restoreFocus: boolean) => close(restoreFocus));
  useEffect(() => {
    if (!selectedId || tourPin) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !compact) dismiss(true);
    };
    const onResize = () => {
      animation.current?.cancel();
      setSelectedId(null);
      pinRefs.current[selectedId]?.focus({ preventScroll: true });
    };
    const onPointer = (event: PointerEvent) => {
      if (!compact && event.target instanceof Element && !event.target.closest('.pin-detail, .class-pin')) {
        dismiss(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('resize', onResize);
    };
  }, [compact, selectedId, tourPin]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    const stage = stageRef.current;
    const pin = selectedId && pinRefs.current[selectedId];
    if (compact || !card || !stage || !pin) return;
    const stageRect = stage.getBoundingClientRect();
    const pinRect = pin.getBoundingClientRect();
    const margin = 12;
    const room = Math.min(stageRect.right, innerWidth - margin) - stageRect.left;
    const lower = document.querySelector('.today-lower')?.getBoundingClientRect().top ?? innerHeight;
    const neighbors = Object.values(pinRefs.current).filter(element => element && element !== pin)
      .map(element => element!.getBoundingClientRect());
    const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
    // Try the generous card first. A narrower viewport or nearby class may
    // need the previous compact desktop size rather than an overlapping card.
    const widths = [...new Set([352, 320, 286].map(value => Math.max(1, Math.min(value, room - 12))))];
    const overlapArea = (x: number, y: number, width: number, height: number, rect: DOMRect) =>
      Math.max(0, Math.min(x + width + 5, rect.right) - Math.max(x - 5, rect.left)) *
      Math.max(0, Math.min(y + height + 5, rect.bottom) - Math.max(y - 5, rect.top));
    const placements: { width: number; heightCap: number; left: number; y: number; overlap: number }[] = [];
    for (const width of widths) {
      card.style.width = `${width}px`;
      card.style.maxHeight = '';
      const naturalHeight = card.getBoundingClientRect().height;
      const preferredBottom = Math.min(innerHeight - margin, lower - 8);
      const bottom = preferredBottom - margin >= naturalHeight ? preferredBottom : innerHeight - margin;
      const heightCap = Math.max(1, bottom - margin);
      card.style.maxHeight = `${heightCap}px`;
      const height = card.getBoundingClientRect().height;
      const minLeft = stageRect.left + 6;
      const maxLeft = stageRect.left + room - width - 6;
      const maxTop = Math.max(margin, bottom - height);
      const top = clamp(pinRect.top - 35, margin, maxTop);
      const center = (pinRect.left + pinRect.right - width) / 2;
      const candidates = [
        [pinRect.right + 12, top], [pinRect.left - width - 12, top],
        [center, pinRect.top - height - 8], [center, pinRect.bottom + 8], [center, top],
      ].map(([left, y]) => [clamp(left, minLeft, maxLeft), clamp(y, margin, maxTop)]);
      for (const [left, y] of candidates) {
        placements.push({ width, heightCap, left, y, overlap: neighbors.reduce((sum, rect) => sum + overlapArea(left, y, width, height, rect), 0) });
      }
      if (placements.some(candidate => candidate.overlap === 0)) break;
    }
    const best = placements.find(candidate => candidate.overlap === 0) ??
      placements.reduce((a, b) => b.overlap < a.overlap ? b : a);
    card.style.width = `${best.width}px`;
    card.style.maxHeight = `${best.heightCap}px`;
    card.style.left = `${best.left - stageRect.left}px`;
    card.style.top = `${best.y - stageRect.top}px`;
    const focus = () => {
      if (tourPin) return;
      const control = attendRef.current?.disabled ? closeRef.current : attendRef.current;
      control?.focus({ preventScroll: true });
    };
    if (reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      focus();
      return;
    }
    const opening = card.animate([
      { transform: pinTransform(pinRect, card.getBoundingClientRect()), opacity: 0.6 },
      { transform: 'none', opacity: 1 },
    ], { duration: 520, easing: morphEase });
    animation.current = opening;
    void opening.finished.then(focus, () => {});
    return () => animation.current?.cancel();
  }, [compact, selectedId, reducedMotion, tourPin]);

  const openPin = (item: DetailedClass) => {
    setCompact(matchMedia('(max-width: 760px)').matches);
    setSelectedId(item.entry.id);
  };
  const detailBody = (item: DetailedClass) => (
    <>
      <div className="class-image">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="class-forest-photo" src="/arctic/forest-828.webp" alt="" width={828} height={466} />
        <span className="image-label"><Leaf size={12} aria-hidden="true" />A little space for learning</span>
        <button ref={closeRef} type="button" onClick={() => close()} aria-label="Close class details" className="class-close"><X className="h-4 w-4" /></button>
      </div>
      <div className="class-card-body">
        <div className="class-card-title"><h2>{item.course?.code ?? 'Course'}</h2><span className={`class-status${item.status === 'done' || item.status === 'current' ? ' accent' : ''}`}><i aria-hidden="true" />{item.status === 'current' ? 'Now' : item.status === 'next' ? 'Next' : item.status === 'done' ? 'Finished' : 'Later'}</span></div>
        {item.course?.title && <p className="course-name">{item.course.title}</p>}
        <div className="class-card-info"><Clock aria-hidden="true" /><span>{pretty(item.entry.start_time)} – {pretty(item.entry.end_time)}</span></div>
        {item.entry.venue && <div className="class-card-info"><MapPin aria-hidden="true" /><span>{item.entry.venue}</span></div>}
        {item.entry.kind && <p className="class-card-info capitalize">{item.entry.kind}</p>}
      <button ref={attendRef} type="button" onClick={() => { if (!tourPin) void attendance.toggle(item.entry.id); }}
        aria-pressed={attended(item.entry.id)}
        disabled={Boolean(tourPin) || attendance.disabled || attendance.pending(item.entry.id)}
        className="arctic-btn attendance-cta" style={attended(item.entry.id) ? {background:'var(--accent)',color:'var(--accent-ink)'} : undefined}>
        {attended(item.entry.id) ? <><Check className="h-4 w-4" /> Attended · tap to undo</> : <><Play aria-hidden="true" /> Mark attended</>}
      </button>
      {attendance.pending(item.entry.id) && <p role="status" className="mt-2 text-xs">Waiting to sync</p>}
      {attendance.message && <p role="status" className="mt-2 text-xs">{attendance.message}</p>}
      <Link href="/calendar" className="class-calendar-link">Open in Calendar <ArrowRight className="h-4 w-4" /></Link>
      </div>
    </>
  );
  return (
    <section className="panorama" aria-label="Today's classes" data-class-state={state}>
      <div className="pin-stage" ref={stageRef}>
        <svg className="pin-trail" viewBox="0 0 800 200" preserveAspectRatio="none" aria-hidden="true"><path className="path-base" d="M0 150C140 150 180 100 300 90S550 85 800 40" pathLength="100" /><path className="path-lit" d="M0 150C140 150 180 100 300 90S550 85 800 40" pathLength="100" strokeDasharray={`${dayPercent} 100`} /></svg>
        {state === 'loading' && <p role="status" className="stage-note"><Loader2 className="inline h-4 w-4 animate-spin" /> Loading today&apos;s classes…</p>}
        {state === 'error' && <p role="status" className="stage-note">Today&apos;s classes could not be loaded right now.</p>}
        {state === 'ready' && classes.length === 0 && <p className="stage-note">No classes today. Tap a class. Make it yours.</p>}
        {classes.map((item, index) => {
          const x = classes.length === 1 ? 45 : classes.length === 2 ? 25 + index * 45 : 16 + index * 68 / (classes.length - 1);
          const y = 159 - Math.sin((index + 1) / (classes.length + 1) * Math.PI) * 66;
          const isSel = selectedId === item.entry.id;
          return (
            <button key={item.entry.id} type="button" ref={el => { pinRefs.current[item.entry.id] = el; }}
              onClick={() => openPin(item)}
              className={`class-pin${isSel ? ' is-expanded' : ''}${attended(item.entry.id) ? ' attended' : ''}`}
              style={{ '--pin-x': `${x}%`, '--pin-y': `${y}px` } as React.CSSProperties}
              aria-expanded={isSel} aria-controls={isSel && !compact ? 'arctic-pin-detail' : undefined}
              aria-label={`${item.course?.code ?? 'Course'}, ${pretty(item.entry.start_time)} to ${pretty(item.entry.end_time)}${item.entry.venue ? `, ${item.entry.venue}` : ''}${attended(item.entry.id) ? ', attended' : ''}. View details`}>
              {attended(item.entry.id) ? <Check aria-hidden="true" /> : <MapPin aria-hidden="true" />}
              <span><strong>{item.course?.code ?? 'Course'}</strong>
              <small>{attended(item.entry.id) ? 'Attended' : pretty(item.entry.start_time).replace(':00','')}</small></span>
            </button>
          );
        })}
        {selected && !compact && (
          <article ref={cardRef} id="arctic-pin-detail" className="pin-detail" role="dialog" aria-label={`${selected.course?.code ?? 'Course'} details`}>
            {detailBody(selected)}
          </article>
        )}
        {classes.length > 0 && <p className="stage-note"><Leaf aria-hidden="true" />Tap a class. Make it yours.</p>}
      </div>
      {selected && compact && tourPin && <div className="class-sheet" aria-hidden="true">{detailBody(selected)}</div>}
      {selected && compact && !tourPin && <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[89] bg-black/60" />
          <Dialog.Content className="class-sheet" aria-modal="true" aria-describedby={undefined} onOpenAutoFocus={event => {
            event.preventDefault();
            const control = attendRef.current?.disabled ? closeRef.current : attendRef.current;
            control?.focus({ preventScroll: true });
          }}>
            <Dialog.Title className="sr-only">{selected.course?.code ?? 'Course'} details</Dialog.Title>
            {detailBody(selected)}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>}

    </section>
  );
}
