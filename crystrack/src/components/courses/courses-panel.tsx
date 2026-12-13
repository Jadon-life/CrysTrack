'use client';

import React, { useEffect, useState } from 'react';
import { BookOpen, Loader2, Plus } from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
import { fetcher, post } from '@/lib/api';

// Minimal courses face: course list, weekly timetable, material pointers.
// Pointers only — slides/PDFs live in NotebookLM or Drive, CrysTrack just
// remembers where they are. Storage needs migration 0028; until then this
// stays quiet with an honest note instead of pretending.
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Course = { id: string; code: string; title: string; lecturer?: string | null };
type Entry = { id: string; course_id: string; weekday: number; start_time: string; end_time?: string | null; venue?: string | null; kind: string };
type Material = { id: string; course_id?: string | null; title: string; kind: string; url?: string | null };

export function CoursesPanel() {
  const [courses, setCourses] = useState<Course[]>([]);
  const [timetable, setTimetable] = useState<Entry[]>([]);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [slot, setSlot] = useState({ courseId: '', weekday: '1', startTime: '08:00', venue: '' });
  const [material, setMaterial] = useState({ courseId: '', title: '', url: '' });

  async function load() {
    try {
      const data = await fetcher('/api/courses');
      setCourses(data.courses ?? []);
      setTimetable(data.timetable ?? []);
      setMaterials(data.materials ?? []);
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    }
  }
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

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      await load();
      setMessage(ok);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'That did not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const codeOf = (id: string) => courses.find((c) => c.id === id)?.code ?? 'Course';
  const inputClass =
    'min-h-10 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white placeholder:text-white/40';

  return (
    <GlassCard padding="md" depth="substantial">
      <div className="flex items-center gap-2">
        <BookOpen className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-white">Courses &amp; timetable</h2>
      </div>
      {unavailable ? (
        <p className="mt-2 text-xs text-[var(--theme-text-muted)]">
          Courses storage is not set up yet (migration 0028). Your timetable and material pointers
          will live here once it is applied — heavy files stay in NotebookLM, CrysTrack only points to them.
        </p>
      ) : (
        <>
          {courses.length === 0 ? (
            <p className="mt-2 text-xs text-[var(--theme-text-muted)]">No courses yet. Add your first course code below.</p>
          ) : (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {courses.map((course) => (
                <li key={course.id} className="rounded-xl border border-white/10 bg-black/20 px-3 py-2">
                  <p className="text-sm font-semibold text-white">
                    {course.code}
                    {course.title ? <span className="font-normal text-white/70"> · {course.title}</span> : null}
                  </p>
                  <ul className="mt-1 space-y-0.5 text-xs text-white/70">
                    {timetable.filter((e) => e.course_id === course.id).map((e) => (
                      <li key={e.id}>
                        {WEEKDAYS[e.weekday]} {String(e.start_time).slice(0, 5)}
                        {e.end_time ? `–${String(e.end_time).slice(0, 5)}` : ''} · {e.kind}
                        {e.venue ? ` · ${e.venue}` : ''}
                      </li>
                    ))}
                    {materials.filter((m) => m.course_id === course.id).map((m) => (
                      <li key={m.id}>
                        {m.url ? (
                          <a href={m.url} target="_blank" rel="noreferrer" className="text-sky-300 hover:underline">
                            {m.title}
                          </a>
                        ) : (
                          m.title
                        )}{' '}
                        <span className="text-white/40">({m.kind})</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 grid gap-3 lg:grid-cols-3">
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!code.trim()) return;
                void run(async () => {
                  await post('/api/courses', { kind: 'course', code: code.trim(), title: title.trim() });
                  setCode(''); setTitle('');
                }, 'Course saved.');
              }}
            >
              <label className="sr-only" htmlFor="course-code">Course code</label>
              <input id="course-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="PHY 101" className={`${inputClass} w-24`} />
              <label className="sr-only" htmlFor="course-title">Course title</label>
              <input id="course-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" className={`${inputClass} min-w-0 flex-1`} />
              <button type="submit" disabled={busy || !code.trim()} className="glass-button-primary inline-flex min-h-10 items-center gap-1 px-3 text-xs disabled:opacity-50">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Course
              </button>
            </form>

            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const courseId = slot.courseId || courses[0]?.id;
                if (!courseId) return;
                void run(
                  () => post('/api/courses', {
                    kind: 'timetable', courseId, weekday: Number(slot.weekday),
                    startTime: slot.startTime, venue: slot.venue.trim() || undefined,
                  }),
                  'Timetable slot saved.',
                );
              }}
            >
              <label className="sr-only" htmlFor="slot-course">Timetable course</label>
              <select id="slot-course" value={slot.courseId} onChange={(e) => setSlot({ ...slot, courseId: e.target.value })} className={inputClass}>
                <option value="">First course</option>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
              </select>
              <label className="sr-only" htmlFor="slot-day">Weekday</label>
              <select id="slot-day" value={slot.weekday} onChange={(e) => setSlot({ ...slot, weekday: e.target.value })} className={inputClass}>
                {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d.slice(0, 3)}</option>)}
              </select>
              <label className="sr-only" htmlFor="slot-time">Start time</label>
              <input id="slot-time" type="time" value={slot.startTime} onChange={(e) => setSlot({ ...slot, startTime: e.target.value })} className={inputClass} />
              <label className="sr-only" htmlFor="slot-venue">Venue</label>
              <input id="slot-venue" value={slot.venue} onChange={(e) => setSlot({ ...slot, venue: e.target.value })} placeholder="Venue" className={`${inputClass} w-24`} />
              <button type="submit" disabled={busy || courses.length === 0} className="glass-button-primary inline-flex min-h-10 items-center gap-1 px-3 text-xs disabled:opacity-50">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Slot
              </button>
            </form>

            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!material.title.trim()) return;
                void run(async () => {
                  await post('/api/courses', {
                    kind: 'material', courseId: material.courseId || courses[0]?.id,
                    title: material.title.trim(), url: material.url.trim() || undefined,
                    materialKind: material.url.includes('notebooklm') ? 'notebooklm' : 'link',
                  });
                  setMaterial({ courseId: '', title: '', url: '' });
                }, 'Material pointer saved.');
              }}
            >
              <label className="sr-only" htmlFor="material-title">Material title</label>
              <input id="material-title" value={material.title} onChange={(e) => setMaterial({ ...material, title: e.target.value })} placeholder="Material (e.g. Week 3 slides)" className={`${inputClass} min-w-0 flex-1`} />
              <label className="sr-only" htmlFor="material-url">Material link</label>
              <input id="material-url" value={material.url} onChange={(e) => setMaterial({ ...material, url: e.target.value })} placeholder="NotebookLM / Drive link" className={`${inputClass} min-w-0 flex-1`} />
              <button type="submit" disabled={busy || !material.title.trim()} className="glass-button-primary inline-flex min-h-10 items-center gap-1 px-3 text-xs disabled:opacity-50">
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Pointer
              </button>
            </form>
          </div>
          <p className="mt-2 text-xs text-[var(--theme-text-muted)]" aria-live="polite">
            {busy ? <Loader2 className="inline h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            {message ?? 'Material pointers only — heavy files stay in NotebookLM or Drive.'}
            {timetable.length > 0 ? ` · ${timetable.length} slot${timetable.length === 1 ? '' : 's'} for ${[...new Set(timetable.map((e) => codeOf(e.course_id)))].join(', ')}` : ''}
          </p>
        </>
      )}
    </GlassCard>
  );
}
