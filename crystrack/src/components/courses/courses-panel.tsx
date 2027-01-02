'use client';

import React, { useEffect, useState } from 'react';
import { BookOpen, CalendarBlank as CalendarDays } from '@phosphor-icons/react';
import { GlassCard } from '@/components/shared/glass-card';
import { fetcher } from '@/lib/api';
import {
  clock,
  timetableByWeekday,
  type CalendarCourse,
  type TimetableEntry,
} from '@/lib/calendar-classes';

type Material = { id: string; course_id?: string | null; title: string; kind: string; url?: string | null };

export function CoursesPanel() {
  const [courses, setCourses] = useState<CalendarCourse[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    fetcher('/api/courses')
      .then((data) => {
        if (!active) return;
        setCourses(data.courses ?? []);
        setTimetable(data.timetable ?? []);
        setMaterials(data.materials ?? []);
        setUnavailable(false);
      })
      .catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, []);

  const courseOf = (id: string) => courses.find((course) => course.id === id);
  const days = timetableByWeekday(timetable);

  return (
    <GlassCard padding="md" depth="substantial">
      <div className="flex items-center gap-2">
        <CalendarDays className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-white">Weekly timetable</h2>
        {timetable.length > 0 && (
          <span className="text-xs text-[var(--theme-text-muted)]">{timetable.length} classes each week</span>
        )}
      </div>

      {unavailable ? (
        <p className="mt-2 text-xs text-[var(--theme-text-muted)]">Your timetable could not be loaded right now.</p>
      ) : days.length === 0 ? (
        <p className="mt-2 text-xs text-[var(--theme-text-muted)]">No timetable has been added to your account yet.</p>
      ) : (
        <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          {days.map((day) => (
            <section key={day.weekday} className="min-w-0 rounded-xl border border-white/10 bg-black/20 p-3" aria-label={`${day.name} timetable`}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--theme-primary)]">{day.name}</h3>
              <ul className="mt-3 space-y-3">
                {day.entries.map((entry) => {
                  const course = courseOf(entry.course_id);
                  return (
                    <li key={entry.id} className="min-w-0">
                      <p className="text-xs font-semibold text-white">
                        {clock(entry.start_time)}{entry.end_time ? `–${clock(entry.end_time)}` : ''}
                      </p>
                      <p className="mt-0.5 break-words text-sm font-semibold text-white">{course?.code ?? 'Course'}</p>
                      {course?.title && <p className="break-words text-xs text-white/70">{course.title}</p>}
                      {entry.venue && <p className="break-words text-xs text-[var(--theme-text-muted)]">{entry.venue}</p>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {!unavailable && courses.length > 0 && (
        <div className="mt-6 border-t border-white/10 pt-4">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-white">Courses</h3>
          </div>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[...courses].sort((a, b) => a.code.localeCompare(b.code)).map((course) => (
              <li key={course.id} className="min-w-0 rounded-xl border border-white/10 bg-black/20 px-3 py-2">
                <p className="break-words text-sm font-semibold text-white">{course.code}</p>
                {course.title && <p className="break-words text-xs text-white/70">{course.title}</p>}
                {materials.filter((material) => material.course_id === course.id).map((material) => (
                  <p key={material.id} className="mt-1 break-words text-xs text-white/70">
                    {material.url ? (
                      <a href={material.url} target="_blank" rel="noreferrer" className="text-[#A9E4F7] hover:underline">{material.title}</a>
                    ) : material.title}{' '}
                    <span className="text-white/50">({material.kind})</span>
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </GlassCard>
  );
}
