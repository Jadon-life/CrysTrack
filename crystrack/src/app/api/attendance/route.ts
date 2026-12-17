import { NextResponse } from 'next/server';
import { z } from 'zod';
import { dayKeySchema } from '@/lib/daily-records';
import { createClient } from '@/lib/supabase/server';

const noStore = { 'Cache-Control': 'private, no-store' };
const mutation = z.object({
  day: dayKeySchema,
  timetableId: z.string().uuid(),
  attended: z.boolean(),
  revision: z.number().int().min(0).max(2147483646),
  requestId: z.string().uuid(),
}).strict();

const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

export async function GET(request: Request) {
  const day = dayKeySchema.safeParse(new URL(request.url).searchParams.get('day'));
  if (!day.success) return fail('Invalid attendance day.', 400);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return fail('Unauthorized', 401);
  const { data, error } = await supabase.from('class_attendance')
    .select('timetable_id,attended,revision')
    .eq('user_id', user.id).eq('day', day.data);
  if (error) return fail('Attendance is unavailable right now.', 503);
  return NextResponse.json({ records: data }, { headers: noStore });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return fail('Unauthorized', 401);
  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner !== null && replayOwner !== user.id) return fail('Offline workspace account changed', 403);
  const input = mutation.safeParse(await request.json().catch(() => null));
  if (!input.success) return fail('Invalid attendance request.', 400);
  const { day, timetableId, attended, revision, requestId } = input.data;
  const { data, error } = await supabase.rpc('set_class_attendance', {
    p_day: day, p_timetable_id: timetableId, p_attended: attended, p_revision: revision, p_request_id: requestId,
  });
  if (error) {
    if (error.code === 'PT409') return fail('Attendance changed on another device. Refresh and try again.', 409);
    if (error.code === 'PT404') return fail('Class is unavailable for that day.', 404);
    if (error.code === '22023') return fail('Attendance cannot be updated for that day.', 400);
    if (error.code === '42501') return fail('Unauthorized', 403);
    return fail('Attendance is unavailable right now.', 503);
  }
  return NextResponse.json(data, { headers: noStore });
}
