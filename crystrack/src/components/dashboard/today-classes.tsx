'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, BookOpen, Loader2, MapPin } from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
import { fetcher } from '@/lib/api';
import {
  clock,
  detailedClassesForWeekday,
  WEEKDAY_NAMES,
  type CalendarCourse,
  type TimetableEntry,
} from '@/lib/calendar-classes';
import { dayInTimezone } from '@/lib/today-progress';

function minutesInTimezone(timezone: string, now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value);
    const minute = Number(parts.find((part) => part.type === 'minute')?.value);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : 0;
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
}

export function TodayClasses({ timezone }: { timezone: string }) {
  const [courses, setCourses] = useState<CalendarCourse[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let active = true;
    fetcher('/api/courses')
      .then((data) => {
        if (!active) return;
        setCourses(Array.isArray(data?.courses) ? data.courses : []);
        setTimetable(Array.isArray(data?.timetable) ? data.timetable : []);
        setState('ready');
      })
      .catch(() => { if (active) setState('error'); });
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const weekday = dayInTimezone(timezone, now).weekday;
  const classes = useMemo(
    () => detailedClassesForWeekday(weekday, timetable, courses, minutesInTimezone(timezone, now)),
    [courses, now, timetable, timezone, weekday],
  );

  return (
    <GlassCard padding="md" depth="substantial" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpen className="h-4 w-4 shrink-0 text-[var(--theme-primary)]" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-white">Today&apos;s classes</h2>
          <span className="text-xs text-[var(--theme-text-muted)]">{WEEKDAY_NAMES[weekday]}</span>
        </div>
        <Link href="/calendar" className="inline-flex min-h-10 items-center gap-1 text-xs font-semibold text-[var(--theme-primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
          Calendar <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      {state === 'loading' ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-white/85" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading today&apos;s classes…
        </p>
      ) : state === 'error' ? (
        <p className="mt-3 text-sm text-white/85" role="status">Today&apos;s classes could not be loaded right now.</p>
      ) : classes.length === 0 ? (
        <p className="mt-3 rounded-xl border border-white/10 bg-black/10 px-3 py-4 text-sm font-medium text-white">No classes today</p>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {classes.map(({ entry, course, status }) => {
            const highlighted = status === 'current' || status === 'next';
            return (
              <li
                key={entry.id}
                className={`min-w-0 rounded-xl border p-3 ${highlighted ? 'border-cyan-300/60 bg-cyan-400/10' : 'border-white/10 bg-black/10'} ${status === 'done' ? 'opacity-70' : ''}`}
                aria-current={status === 'current' ? 'true' : undefined}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-white">
                    {clock(entry.start_time)}{entry.end_time ? `–${clock(entry.end_time)}` : ''}
                  </p>
                  {highlighted && (
                    <span className="rounded-full bg-cyan-300 px-2 py-0.5 text-xs font-bold text-slate-950">
                      {status === 'current' ? 'Now' : 'Next'}
                    </span>
                  )}
                </div>
                <p className="mt-1 break-words text-sm font-semibold text-white">{course?.code ?? 'Course'}</p>
                {course?.title && <p className="mt-0.5 break-words text-xs leading-relaxed text-white/80">{course.title}</p>}
                <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--theme-text-muted)]">
                  {entry.venue && (
                    <span className="inline-flex min-w-0 items-center gap-1">
                      <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="break-words">{entry.venue}</span>
                    </span>
                  )}
                  {entry.kind && <span className="capitalize">{entry.kind}</span>}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </GlassCard>
  );
}
