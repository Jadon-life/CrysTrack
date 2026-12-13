import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

// Courses / timetable / material pointers (migration 0028, file only until
// the approved gate). Pointers only — heavy material stays in NotebookLM.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
const unavailable = () =>
  NextResponse.json(
    { error: 'Courses storage is not set up yet (migration 0028). Nothing was saved.' },
    { status: 503, ...noStore },
  );

const createSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('course'),
    code: z.string().trim().min(2).max(20),
    title: z.string().trim().max(200).default(''),
    lecturer: z.string().trim().max(200).optional(),
    semester: z.string().trim().max(50).optional(),
  }).strict(),
  z.object({
    kind: z.literal('timetable'),
    courseId: z.string().uuid(),
    weekday: z.number().int().min(0).max(6),
    startTime: z.string().regex(/^\d{2}:\d{2}$/),
    endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    venue: z.string().trim().max(200).optional(),
    entryKind: z.enum(['lecture', 'tutorial', 'practical', 'other']).default('lecture'),
  }).strict(),
  z.object({
    kind: z.literal('material'),
    courseId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(255),
    materialKind: z.enum(['slide', 'pdf', 'link', 'notebooklm', 'drive', 'other']).default('link'),
    url: z.string().trim().max(2000).optional(),
    note: z.string().trim().max(1000).optional(),
  }).strict(),
]);

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const [courses, timetable, materials] = await Promise.all([
    supabase.from('courses').select('*').eq('user_id', user.id).order('code'),
    supabase.from('timetable_entries').select('*').eq('user_id', user.id).order('weekday').order('start_time'),
    supabase.from('material_pointers').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(200),
  ]);
  if (courses.error || timetable.error || materials.error) return unavailable();
  return NextResponse.json(
    { courses: courses.data ?? [], timetable: timetable.data ?? [], materials: materials.data ?? [] },
    noStore,
  );
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid request.' }, { status: 400 }); }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Check the course details and try again.' }, { status: 400 });
  const input = parsed.data;

  if (input.kind === 'course') {
    const { data, error } = await supabase.from('courses').upsert(
      { user_id: user.id, code: input.code.toUpperCase(), title: input.title, lecturer: input.lecturer ?? null, semester: input.semester ?? null },
      { onConflict: 'user_id,code' },
    ).select('*').single();
    if (error) return unavailable();
    return NextResponse.json({ course: data }, { status: 201, ...noStore });
  }
  if (input.kind === 'timetable') {
    const { data: course } = await supabase.from('courses').select('id').eq('id', input.courseId).eq('user_id', user.id).maybeSingle();
    if (!course) return NextResponse.json({ error: 'Course not found.' }, { status: 404 });
    const { data, error } = await supabase.from('timetable_entries').insert({
      user_id: user.id, course_id: input.courseId, weekday: input.weekday,
      start_time: input.startTime, end_time: input.endTime ?? null,
      venue: input.venue ?? null, kind: input.entryKind,
    }).select('*').single();
    if (error) return unavailable();
    return NextResponse.json({ entry: data }, { status: 201, ...noStore });
  }
  if (input.courseId) {
    const { data: course } = await supabase.from('courses').select('id').eq('id', input.courseId).eq('user_id', user.id).maybeSingle();
    if (!course) return NextResponse.json({ error: 'Course not found.' }, { status: 404 });
  }
  const { data, error } = await supabase.from('material_pointers').insert({
    user_id: user.id, course_id: input.courseId ?? null, title: input.title,
    kind: input.materialKind, url: input.url ?? null, note: input.note ?? null,
  }).select('*').single();
  if (error) return unavailable();
  return NextResponse.json({ material: data }, { status: 201, ...noStore });
}
