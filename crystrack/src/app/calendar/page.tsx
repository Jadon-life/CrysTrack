'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { HighlightBars, Reveal } from '@/components/prototype/scene';
import { GlassCard } from '@/components/shared/glass-card';
import { fetcher } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dayInTimezone } from '@/lib/today-progress';
import { calendarDeadlineDay } from '@/lib/calendar-date';
import { CoursesPanel } from '@/components/courses/courses-panel';
import { CLASS_TONE, classesForWeekday, type CalendarCourse, type TimetableEntry } from '@/lib/calendar-classes';

const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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
  const [hovered, setHovered] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tasks, setTasks] = useState<any[]>([]);
  const [goals, setGoals] = useState<any[]>([]);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [feed, setFeed] = useState<any>({ bills: [], expected: [], tentative: [] });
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
      const [taskData, goalData, assignmentData, feedData, courseData] = await Promise.all([
        fetcher(`/api/tasks?date=${current.dateKey}&weekday=${current.weekday}`).catch(() => []),
        fetcher('/api/goals').catch(() => []),
        fetcher('/api/assignments').catch(() => []),
        fetcher('/api/calendar/feed').catch(() => null),
        fetcher('/api/courses').catch(() => null),
      ]);
      if (!active) return;
      setTimezone(zone);
      setSelected(current.dateKey);
      setCursor(new Date(Number(current.dateKey.slice(0, 4)), Number(current.dateKey.slice(5, 7)) - 1, 1));
      setTasks(Array.isArray(taskData) ? taskData : []);
      setGoals(Array.isArray(goalData) ? goalData : []);
      setAssignments(Array.isArray(assignmentData) ? assignmentData : []);
      if (feedData) setFeed(feedData);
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

    const last = new Date(
      cursor.getFullYear(),
      cursor.getMonth() + 1,
      0,
    );

    const gridStart = new Date(first);
    gridStart.setDate(
      first.getDate() - first.getDay(),
    );

    const cellCount =
      Math.ceil(
        (
          first.getDay() +
          last.getDate()
        ) / 7,
      ) * 7;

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

  const eventDay = (value: unknown) => calendarDeadlineDay(value, timezone);
  const todayKey = dayInTimezone(timezone).dateKey;
  const eventsFor = (date: Date) => {
    const key = dateKey(date);
    // The cells are pure civil dates. Get their weekday without consulting the
    // browser's current clock or interpreting a deadline in browser local time.
    const weekday = new Date(`${key}T12:00:00Z`).getUTCDay();
    const classEvents = classesForWeekday(weekday, timetable, courses);
    const taskEvents = tasks.filter((task: any) => task.task_schedules?.some((schedule: any) => schedule.weekday === weekday && (!schedule.start_date || (eventDay(schedule.start_date) ?? '') <= key) && (!schedule.end_date || (eventDay(schedule.end_date) ?? '9999') >= key))).map((task: any) => ({ type: 'task', title: task.title, tone: 'bg-[#4DB6D6]' }));
    const assignmentEvents = assignments.filter((item: any) => eventDay(item.deadline) === key).map((item: any) => ({ type: 'assignment', title: item.title, tone: 'bg-[#4DB6D6]' }));
    const goalEvents = goals.filter((goal: any) => eventDay(goal.deadline) === key).map((goal: any) => ({ type: 'goal', title: goal.title, tone: 'bg-[#4DB6D6]' }));
    const billEvents = (feed.bills ?? []).filter((b: any) => b.day === key).map((b: any) => ({ type: 'bill', title: `${b.title} · ₦${Number(b.amount).toLocaleString('en-NG')} due`, tone: 'bg-[#4DB6D6]' }));
    const expectedEvents = (feed.expected ?? []).filter((f: any) => eventDay(f.expectedOn) === key).map((f: any) => ({ type: 'expected', title: `${f.direction === 'income' ? 'Expected in' : 'Expected out'}: ${f.title} · ₦${Number(f.amount).toLocaleString('en-NG')}`, tone: 'bg-[#A9E4F7]' }));
    const tentativeEvents = (feed.tentative ?? []).filter((t: any) => t.day === key).map((t: any) => ({ type: 'tentative', title: `${t.title} (tentative — not confirmed)`, tone: 'bg-[#A9E4F7]' }));
    return [...classEvents, ...assignmentEvents, ...goalEvents, ...taskEvents, ...billEvents, ...expectedEvents, ...tentativeEvents];
  };

  const selectedDate = new Date(`${selected}T12:00:00`);
  const selectedEvents = eventsFor(selectedDate);
  const groupsForSelected = [
    { type: 'class', label: 'Classes', tone: CLASS_TONE },
    { type: 'task', label: 'Routines', tone: 'bg-[#4DB6D6]' },
    { type: 'assignment', label: 'Assignments', tone: 'bg-[#4DB6D6]' },
    { type: 'goal', label: 'Goals', tone: 'bg-[#4DB6D6]' },
    { type: 'bill', label: 'Bills due', tone: 'bg-[#4DB6D6]' },
    { type: 'expected', label: 'Expected money', tone: 'bg-[#A9E4F7]' },
    { type: 'tentative', label: 'Tentative (not confirmed)', tone: 'bg-[#A9E4F7]' },
  ].map((category) => ({
    ...category,
    events: selectedEvents.filter((event) => event.type === category.type),
  })).filter((category) => category.events.length > 0);

  const selectedClasses = selectedEvents.filter((event) => event.type === 'class').length;
  const monthEvents = cells.filter(({ inMonth }) => inMonth).flatMap(({ date }) => eventsFor(date));
  const tentativeCount = monthEvents.filter((event) => event.type === 'tentative').length;
  const weekStart = new Date(`${selected}T12:00:00`);
  weekStart.setDate(weekStart.getDate() - weekStart.getDay());
  const weekCells = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(weekStart);
    date.setDate(weekStart.getDate() + index);
    return { date, key: dateKey(date), count: eventsFor(date).length };
  });
  const mixColors: Record<string, string> = {
    class: '#A9E4F7', task: '#4DB6D6', assignment: '#4DB6D6', goal: '#A9E4F7',
    bill: '#4DB6D6', expected: '#A9E4F7', tentative: '#A9E4F7',
  };
  let mixCursor = 0;
  const selectedMix = groupsForSelected.map((category) => {
    const percent = selectedEvents.length ? Math.round((category.events.length / selectedEvents.length) * 100) : 0;
    const start = mixCursor;
    mixCursor += selectedEvents.length ? (category.events.length / selectedEvents.length) * 100 : 0;
    return { ...category, percent, start, end: mixCursor, color: mixColors[category.type] ?? '#E6F8FF' };
  });
  const mixGradient = selectedMix.length
    ? `conic-gradient(${selectedMix.map((item) => `${item.color} ${item.start}% ${item.end}%`).join(', ')})`
    : 'conic-gradient(rgba(255,255,255,.14) 0% 100%)';

  const monthLabel = cursor.toLocaleDateString([], { month: 'long', year: 'numeric' });

  if (loading) return <div className="min-h-[50vh] flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-[var(--theme-primary)]" /></div>;

  return (
    <div className="space-y-6">
      <section className="pinea-canvas" aria-label="Calendar overview">
        <div className="pinea-canvas__scene" aria-hidden="true">
          <div className="proto-hero__stream" />
          <span className="proto-ghost" style={{ right: 8, top: -20, fontSize: 'clamp(4rem,11vw,8rem)' }}>{monthLabel.split(' ')[0].toUpperCase()}</span>
        </div>
        <div className="pinea-canvas__main">
          <h1 className="proto-hero-title mt-4">Calendar, <span className="proto-serif">with the timetable.</span></h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-[var(--theme-text-muted)]">Classes, routines, deadlines, bills due, expected money and tentative dates in one place. Tentative means not confirmed yet.</p>
          <div className="mt-5 flex gap-2 overflow-x-auto pb-1" aria-label="This week">
            {cells.filter(({ date }) => {
              const start = new Date(`${selected}T12:00:00`); start.setDate(start.getDate() - start.getDay());
              const startKey = dateKey(start);
              const end = new Date(start); end.setDate(end.getDate() + 6);
              const key = dateKey(date);
              return key >= startKey && key <= dateKey(end);
            }).map(({ date }) => {
              const key = dateKey(date);
              return (
                <button key={key} type="button" onClick={() => { setSelected(key); setSheetOpen(true); }}
                  className={`proto-pin shrink-0 ${key === selected ? 'is-live' : ''}`} aria-pressed={key === selected}>
                  {weekdayNames[date.getDay()]} {date.getDate()}
                </button>
              );
            })}
          </div>
        </div>
        <section className="pinea-kpi" aria-label="Calendar summary">
          {[
            { label: 'Selected day items', value: selectedEvents.length, note: selectedDate.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) },
            { label: 'Classes that day', value: selectedClasses, note: 'From your timetable' },
            { label: 'Items this month', value: monthEvents.length, note: 'Approx. across ' + monthLabel },
            { label: 'Tentative this month', value: tentativeCount, note: 'Not confirmed yet' },
          ].map((tile) => (
            <div key={tile.label} className="pinea-kpi__tile">
              <p className="pinea-kpi__label text-xs font-semibold text-white">{tile.label}</p>
              <p className="pinea-kpi__value mt-1 text-3xl font-extrabold text-white">{tile.value}</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--theme-text-muted)]">{tile.note}</p>
            </div>
          ))}
        </section>
        <div className="pinea-bottom">
          <GlassCard padding="md" className="pinea-card">
            <p className="proto-eyebrow">Week density</p>
            <h2 className="mt-1 text-sm font-semibold text-white">Items per day this week</h2>
            <HighlightBars values={weekCells.map((day) => day.count)} labels={weekCells.map((day) => weekdayNames[day.date.getDay()])} highlight={weekCells.findIndex((day) => day.key === selected)} />
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--theme-text-muted)]">
              {weekCells.map((day) => (
                <li key={day.key} className={day.key === selected ? 'font-semibold text-white' : undefined}>
                  {weekdayNames[day.date.getDay()]} {day.date.getDate()}: {day.count}
                </li>
              ))}
            </ul>
          </GlassCard>
          <GlassCard padding="md" className="pinea-card">
            <p className="proto-eyebrow">Selected-day mix</p>
            <h2 className="mt-1 text-sm font-semibold text-white">
              {selectedDate.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
            </h2>
            <div className="mt-3 flex items-center gap-4">
              <div aria-hidden="true" className="grid h-24 w-24 shrink-0 place-items-center rounded-full" style={{ background: mixGradient }}>
                <div className="grid h-14 w-14 place-items-center rounded-full bg-[#0B2A3D] text-sm font-bold text-white">{selectedEvents.length}</div>
              </div>
              {selectedMix.length ? (
                <ul className="min-w-0 space-y-1.5 text-xs text-[var(--theme-text-muted)]">
                  {selectedMix.map((item) => (
                    <li key={item.type} className="flex items-center gap-2">
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: item.color }} />
                      <span className="min-w-0 flex-1 text-white">{item.label}</span>
                      <span>{item.events.length} · {item.percent}%</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs leading-relaxed text-[var(--theme-text-muted)]">Nothing scheduled for this day, so there is no mix to show.</p>
              )}
            </div>
          </GlassCard>
        </div>
        <div className="pinea-workstrip">
          <button type="button" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} className="glass-button min-h-11 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Previous month
          </button>
          <button type="button" onClick={() => { setSelected(todayKey); setCursor(new Date(Number(todayKey.slice(0, 4)), Number(todayKey.slice(5, 7)) - 1, 1)); }} className="glass-button min-h-11 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">
            Today
          </button>
          <button type="button" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} className="glass-button min-h-11 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">
            Next month <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setSheetOpen(true)} className="glass-button min-h-11 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">
            Open selected day
          </button>
        </div>
      </section>
      <Reveal><div className="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-4 items-start">
        <GlassCard padding="md" depth="substantial" className="calendar-glass calendar-glass--grid">
          <div className="flex items-center justify-between mb-5"><button type="button" aria-label="Previous month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} className="glass-button !p-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"><ChevronLeft className="w-4 h-4" /></button><p className="text-2xl font-extrabold tracking-tight text-white">{monthLabel}</p><button type="button" aria-label="Next month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} className="glass-button !p-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"><ChevronRight className="w-4 h-4" /></button></div>
          <div className="grid grid-cols-7 gap-1">
            {weekdayNames.map((day) => (
              <div
                key={day}
                className="text-xs uppercase tracking-wide text-center text-[var(--theme-text-muted)] py-2"
              >
                {day}
              </div>
            ))}

            {cells.map(({ date, inMonth }) => {
              const key = dateKey(date);
              const events = eventsFor(date);
              const active = key === selected;
              const today = key === todayKey;
              const groups = [
                { type: 'class', tone: CLASS_TONE },
                { type: 'task', tone: 'bg-[#4DB6D6]' },
                { type: 'assignment', tone: 'bg-[#4DB6D6]' },
                { type: 'goal', tone: 'bg-[#4DB6D6]' },
                { type: 'bill', tone: 'bg-[#4DB6D6]' },
                { type: 'expected', tone: 'bg-[#A9E4F7]' },
                { type: 'tentative', tone: 'bg-[#A9E4F7]' },
              ].filter((group) => events.some((item) => item.type === group.type));

              return (
                <div key={key} className="relative min-w-0" onMouseEnter={() => setHovered(key)} onMouseLeave={() => setHovered(null)}>
                  <button
                    type="button"
                    aria-pressed={active}
                    aria-label={date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) + ', ' + events.length + ' scheduled items'}
                    aria-describedby={hovered === key && events.length ? 'calendar-preview-' + key : undefined}
                    onClick={() => { setSelected(key); setHovered(null); setSheetOpen(true); }}
                    className={cn(
                      'calendar-day proto-cal-day flex min-h-16 w-full flex-col items-center justify-center border px-1 py-2 text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7] sm:min-h-20',
                      active ? 'is-selected border-[var(--theme-primary)] bg-white/10' : 'border-white/[0.07] bg-black/10 hover:bg-white/[0.04]',
                      !inMonth && 'opacity-75',
                    )}
                  >
                    <span className={cn('grid h-8 w-8 place-items-center text-sm font-bold', today ? 'rounded-full bg-gradient-to-br from-[#A9E4F7] to-[#4DB6D6] text-[#0B2A3D]' : 'text-white/90')}>{date.getDate()}</span>
                    <span className="proto-density" aria-hidden="true">
                      {groups.slice(0, 4).map((group) => <i key={group.type} className={group.tone} />)}
                    </span>
                  </button>
                  {hovered === key && events.length > 0 && (
                    <div id={'calendar-preview-' + key} role="tooltip" className={cn(
                      'pointer-events-none absolute bottom-[calc(100%+6px)] z-50 hidden w-56 rounded-xl border border-white/20 bg-[#0B2A3D]/95 p-3 text-left shadow-2xl md:block',
                      date.getDay() === 0 ? 'left-0' : date.getDay() === 6 ? 'right-0' : 'left-1/2 -translate-x-1/2',
                    )}>
                      <p className="text-xs font-semibold text-white">{date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</p>
                      <div className="mt-2 space-y-1.5">
                        {events.slice(0, 4).map((event, index) => (
                          <p key={event.type + index} className="flex items-start gap-2 text-xs text-white/85">
                            <span className={cn('mt-1 h-1.5 w-1.5 shrink-0 rounded-full', event.tone)} />
                            <span className="line-clamp-2">{event.title}</span>
                          </p>
                        ))}
                        {events.length > 4 && <p className="text-xs text-[var(--theme-text-muted)]">+ {events.length - 4} more · Click to see all</p>}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </GlassCard>
        <GlassCard padding="md" depth="substantial" className="calendar-glass h-fit lg:sticky lg:top-24">
          <h2 className="text-sm font-semibold text-white">
            {selectedDate.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
          </h2>
          <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
            {selectedEvents.length} scheduled item{selectedEvents.length === 1 ? '' : 's'} · Open a category to see everything
          </p>
          {selectedEvents.length === 0 ? (
            <div className="mt-4 rounded-xl border border-white/10 bg-black/10 px-3 py-5 text-center">
              <p className="text-sm font-medium text-white">Nothing scheduled for this day</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--theme-text-muted)]">
                A clear day with no classes or other scheduled items.
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-2">
              {groupsForSelected.map((category) => (
                <details key={selected + '-' + category.type} className="calendar-day-details overflow-hidden rounded-xl border border-white/10 bg-black/10">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-3 text-sm font-medium text-white hover:bg-white/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7] [&::-webkit-details-marker]:hidden">
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', category.tone)} aria-hidden="true" />
                    <span className="min-w-0 flex-1">{category.label}</span>
                    <span className="text-xs text-[var(--theme-text-muted)]">{category.events.length}</span>
                    <ChevronDown className="calendar-group-chevron h-4 w-4 text-[var(--theme-text-muted)]" aria-hidden="true" />
                  </summary>
                  <div className="space-y-2 border-t border-white/10 p-2">
                    {category.events.map((event, index) => (
                      <p key={event.type + index} className="calendar-event-glass rounded-lg border border-white/[0.06] p-3 text-sm text-white">
                        {event.title}
                      </p>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          )}
        </GlassCard>
      </div></Reveal>
      <AnimatePresence>
        {sheetOpen && (
          <motion.div className="proto-sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={() => setSheetOpen(false)} role="dialog" aria-modal="true"
            aria-label={selectedDate.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}>
            <motion.div className="proto-sheet" initial={{ y: 70, opacity: 0, scale: .98 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ y: 70, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 300, damping: 32 }} onClick={(event) => event.stopPropagation()}>
              <div className="proto-hero__stream" aria-hidden="true" />
              <div className="relative">
                <div className="flex items-start justify-between gap-3">
                  <span className="proto-pin is-live">{selectedEvents.length} scheduled item{selectedEvents.length === 1 ? '' : 's'}</span>
                  <button type="button" onClick={() => setSheetOpen(false)} aria-label="Close day details"
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5 text-white"><X className="h-4 w-4" /></button>
                </div>
                <p className="proto-hero-title mt-4" style={{ fontSize: 'clamp(2.2rem,8vw,3.4rem)' }}>
                  {selectedDate.toLocaleDateString([], { weekday: 'long' })} <span className="proto-serif">{selectedDate.getDate()}</span>
                </p>
                <p className="mt-1 text-sm text-[var(--theme-text-muted)]">{selectedDate.toLocaleDateString([], { month: 'long', year: 'numeric' })}</p>
                {selectedEvents.length === 0 ? (
                  <p className="mt-6 rounded-2xl border border-white/10 bg-black/25 px-4 py-5 text-sm text-white">Nothing scheduled for this day. A clear day with no classes or other scheduled items.</p>
                ) : (
                  <div className="mt-6 space-y-4">
                    {groupsForSelected.map((category) => (
                      <div key={category.type}>
                        <p className="proto-eyebrow flex items-center gap-2"><span className={cn('h-2 w-2 rounded-full', category.tone)} />{category.label} · {category.events.length}</p>
                        <div className="mt-2 space-y-2">
                          {category.events.map((event, index) => (
                            <p key={event.type + index} className="rounded-2xl border border-white/10 bg-black/30 px-4 py-3 text-sm font-semibold text-white">{event.title}</p>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <CoursesPanel />
    </div>
  );
}
