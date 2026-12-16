'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';
import { Reveal } from '@/components/prototype/scene';
import { GlassCard } from '@/components/shared/glass-card';
import { fetcher } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dayInTimezone } from '@/lib/today-progress';
import { calendarDeadlineDay } from '@/lib/calendar-date';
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

  const monthLabel = cursor.toLocaleDateString([], { month: 'long', year: 'numeric' });

  if (loading) return <div className="min-h-[50vh] flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-[var(--theme-primary)]" /></div>;

  return (
    <div className="arctic-secondary arctic-calendar space-y-6">
      <header className="page-head">
        <span className="proto-eyebrow">A clearer view</span>
        <h1>Calendar, with the timetable.</h1>
        <p>Classes, deadlines and dated tasks, together. Nothing guessed.</p>
      </header>
      <Reveal><div className="arctic-calendar-layout">
        <GlassCard padding="md" depth="substantial" className="calendar-glass calendar-glass--grid arctic-calendar-panel">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-2xl font-medium tracking-tight text-white" aria-live="polite">{monthLabel}</h2>
            <div className="flex gap-2">
              <button type="button" aria-label="Previous month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} className="arctic-btn !min-w-11 !p-2 justify-center"><ChevronLeft className="h-4 w-4" /></button>
              <button type="button" className="arctic-btn" onClick={() => {
                setSelected(todayKey);
                setCursor(new Date(Number(todayKey.slice(0, 4)), Number(todayKey.slice(5, 7)) - 1, 1));
              }}>Today</button>
              <button type="button" aria-label="Next month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} className="arctic-btn !min-w-11 !p-2 justify-center"><ChevronRight className="h-4 w-4" /></button>
            </div>
          </div>
          <div className="arctic-calendar-grid grid grid-cols-7">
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
                    onClick={() => { setSelected(key); setHovered(null); }}
                    className={cn(
                      'calendar-day proto-cal-day flex min-h-16 w-full flex-col items-center justify-center border px-1 py-2 text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7] sm:min-h-20',
                      active ? 'is-selected' : '',
                      today && 'is-today',
                      !inMonth && 'is-outside',
                    )}
                  >
                    <span className="arctic-calendar-number">{date.getDate()}</span>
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
          <div className="calendar-legend"><span><i className="class-dot"/>Classes</span><span><i className="deadline-dot"/>Deadlines</span><span><i className="task-dot"/>Tasks</span></div>
        </GlassCard>
        <GlassCard padding="md" depth="substantial" className="calendar-glass arctic-agenda-panel h-fit">
          <h2 className="agenda-date">
            {selectedDate.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
          </h2>
          <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
            {selectedEvents.length} scheduled item{selectedEvents.length === 1 ? '' : 's'}
          </p>
          {selectedEvents.length === 0 ? (
            <div className="mt-4 rounded-xl border border-white/10 bg-black/10 px-3 py-5 text-center">
              <p className="text-sm font-medium text-white">Nothing scheduled for this day</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--theme-text-muted)]">
                A clear day with no classes or other scheduled items.
              </p>
            </div>
          ) : (
            <div className="arctic-agenda mt-4">
              {groupsForSelected.map((category) => (
                <details key={selected + '-' + category.type} open className="calendar-day-details arctic-agenda-section">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-3 text-sm font-medium text-white hover:bg-white/[0.05] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7] [&::-webkit-details-marker]:hidden">
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', category.tone)} aria-hidden="true" />
                    <span className="min-w-0 flex-1">{category.label}</span>
                    <span className="text-xs text-[var(--theme-text-muted)]">{category.events.length}</span>
                    <ChevronDown className="calendar-group-chevron h-4 w-4 text-[var(--theme-text-muted)]" aria-hidden="true" />
                  </summary>
                  <div className="space-y-2 border-t border-white/10 p-2">
                    {category.events.map((event, index) => (
                      <p key={event.type + index} className="calendar-event-glass arctic-agenda-event">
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
      <div className="calendar-footnote flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-[var(--scene-muted)]">Classes repeat weekly. Tasks and assignments without a firm date stay on the Watchlist.</p><Link className="arctic-btn" href="/assignments">View Watchlist</Link></div>
    </div>
  );
}
