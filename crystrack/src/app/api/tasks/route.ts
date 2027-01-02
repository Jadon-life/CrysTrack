import { createClient } from '@/lib/supabase/server';
import { dailyContext, dailyWindow, dailyFailure } from '@/lib/daily-records-server';
import { dayKeySchema } from '@/lib/daily-records';
import { resolveLocalDeadline } from '@/lib/assignments';
import { z } from 'zod';
import { NextResponse } from 'next/server';

const DAY_MS = 24 * 60 * 60 * 1000;

function dateKeyToDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function occurrenceDateKey(value: string) {
  return value.slice(0, 10);
}

function calculateStreak(
  weekdays: number[],
  occurrences: Array<{ date: string; status: string }>,
  todayKey: string,
) {
  const start = dateKeyToDate(todayKey);
  if (!start || weekdays.length === 0) return 0;

  const completed = new Set(
    occurrences.filter((occurrence) => occurrence.status === 'completed').map((occurrence) => occurrenceDateKey(occurrence.date)),
  );

  let streak = 0;
  let cursor = new Date(start.getTime());
  if (weekdays.includes(cursor.getUTCDay()) && !completed.has(todayKey)) cursor = new Date(cursor.getTime() - DAY_MS);

  for (let checked = 0; checked < 366; checked += 1) {
    if (!weekdays.includes(cursor.getUTCDay())) {
      cursor = new Date(cursor.getTime() - DAY_MS);
      continue;
    }
    const key = cursor.toISOString().slice(0, 10);
    if (!completed.has(key)) break;
    streak += 1;
    cursor = new Date(cursor.getTime() - DAY_MS);
  }
  return streak;
}

function normaliseReminderConfig(value: any) {
  const channels = Array.isArray(value?.channels)
    ? Array.from(new Set(value.channels.filter((channel: unknown) => channel === 'push' || channel === 'telegram')))
    : ['push'];
  return {
    enabled: value?.enabled !== false,
    channels: channels.length ? channels : ['push'],
    beforeMinutes: Math.min(180, Math.max(0, Number(value?.beforeMinutes ?? 15) || 0)),
    atPreferredTime: value?.atPreferredTime !== false,
    followUpMinutes: Array.isArray(value?.followUpMinutes)
      ? value.followUpMinutes.map(Number).filter((minutes: number) => Number.isFinite(minutes) && minutes > 0 && minutes <= 720).slice(0, 4)
      : [120],
    endOfDayReminder: value?.endOfDayReminder !== false,
  };
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
  const context = await dailyContext(supabase);
  const url = new URL(request.url);
  const requestedDate = url.searchParams.get('date');
  const todayKey = requestedDate ? dayKeySchema.parse(requestedDate) : context.day;
  const todayDate = dateKeyToDate(todayKey)!;
  const window = await dailyWindow(supabase,todayKey,todayKey);
  const frozen = window.records[0]?.routines || [];

  const { data: tasks, error: taskError } = await supabase
    .from('recurring_tasks')
    .select('*, task_schedules(*)')
    .eq('user_id', user.id)
    .is('archived_at', null)
    .eq('active', true)
    .order('created_at', { ascending: false });

  if (taskError) throw taskError;
  const taskList = [...(tasks || [])];
  for (const row of frozen) {
    if (!taskList.some(task => task.id === row.routine_key)) taskList.push({id:row.routine_key,user_id:user.id,task_schedules:[],title:row.title});
  }
  if (!taskList.length) return NextResponse.json([]);

  const taskIds = taskList.map((task: any) => task.id);
  const historyStart = new Date((todayDate?.getTime() || Date.now()) - 370 * DAY_MS).toISOString();
  const { data: occurrences, error: occurrenceError } = await supabase
    .from('task_occurrences')
    .select('id, task_id, date, status, completed_at')
    .in('task_id', taskIds)
    .gte('date', historyStart)
    .order('date', { ascending: false });

  if (occurrenceError) throw occurrenceError;

  const byTask = new Map<string, any[]>();
  for (const occurrence of occurrences || []) {
    const list = byTask.get(occurrence.task_id) || [];
    list.push(occurrence);
    byTask.set(occurrence.task_id, list);
  }

  return NextResponse.json(taskList.map((task: any) => {
    const taskOccurrences = byTask.get(task.id) || [];
    const weekdays = (task.task_schedules || []).map((schedule: any) => schedule.weekday);
    const todayOccurrence = taskOccurrences.find((occurrence: any) => occurrenceDateKey(occurrence.date) === todayKey);
    const daily = frozen.find(row => row.routine_key === task.id);
    const undated = task.task_undated === true && !weekdays.length && !daily && !taskOccurrences.length;
    const scheduledToday = !task.task_date && (Boolean(daily) || Boolean(todayOccurrence)); // One-off dates do not alter daily routine evidence.
    const clock = task.task_at && task.task_timezone
      ? new Intl.DateTimeFormat('en-GB', { timeZone: task.task_timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(task.task_at)) + ' ' + task.task_timezone
      : null;
    const overdue = task.task_at ? Date.parse(task.task_at) < Date.now() : task.task_date < context.day;
    const snapshot = daily ? {title:daily.title,description:daily.description,preferred_time:daily.preferred_time,category:daily.category} : {};
    return {
      ...task, ...snapshot,
      daily_revision: daily?.revision || null,
      definition_title: task.title,
      daily_day: context.day,
      scheduling_timezone: context.timezone,
      scheduled_today: scheduledToday,
      can_complete_dated: undated || Boolean(task.task_date && (task.task_tentative || task.task_date_role === 'deadline' || task.task_date <= context.day || task.task_completed_at)),
      due_label: undated ? 'No date' : task.task_date ? (task.task_tentative ? 'Tentative ' + (task.task_date_role === 'deadline' ? 'deadline' : 'plan')
        : task.task_date_role === 'scheduled' ? 'Scheduled' : overdue && !task.task_completed_at ? 'Overdue' : 'Due') + ' · ' + task.task_date + (clock ? ' · ' + clock : '')
        : task.preferred_time || task.task_schedules?.find((s:any)=>s.start_date && s.start_date===s.end_date)?.start_date?.slice(0,10),
      today_status: (undated || task.task_date) ? (task.task_completed_at ? 'completed' : 'pending') : scheduledToday ? (daily?.status || todayOccurrence?.status || 'pending') : 'not_scheduled',
      today_occurrence_id: daily?.compatibility_occurrence_id || todayOccurrence?.id || null,
      streak: calculateStreak(weekdays, taskOccurrences, todayKey),
    };
  }));
  } catch (error) { return dailyFailure(error,'read-tasks'); }
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
  const body = await request.json();
  if (body?.kind === 'one_off') {
    const parsed = z.object({
      kind: z.literal('one_off'),
      title: z.string().trim().min(1).max(255),
      date: dayKeySchema.nullish(),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
      dateRole: z.enum(['scheduled', 'deadline']).nullish(),
      category: z.string().trim().max(100).optional(),
      description: z.string().trim().max(10000).optional(),
    }).strict().safeParse(body);
    if (!parsed.success || Boolean(parsed.data.date) !== Boolean(parsed.data.dateRole)) return NextResponse.json({ error: 'Check the task name, date and timing.' }, { status: 400 });
    const task = parsed.data;
    const {timezone}=await dailyContext(supabase);
    let instant=null;
    if(task.time){
      if(!task.date) return NextResponse.json({error:'Select a date for this time.'},{status:400});
      try { instant=resolveLocalDeadline(task.date+'T'+task.time,timezone); }
      catch { return NextResponse.json({error:'Select an unambiguous local time.'},{status:400}); }
    }
    // Same dated definition and completion RPC as 0034. No weekly schedule or daily occurrence.
    const { data, error } = await supabase.from('recurring_tasks').insert({
      user_id: user.id, title: task.title, category: task.category || null, description: task.description || null,
      task_at: instant, task_timezone:instant?timezone:null, task_date: task.date ?? null, task_date_role: task.dateRole ?? null, task_undated: !task.date, active: true, reminder_config: { enabled: false },
    }).select('id, title, task_date, task_date_role, task_undated, task_revision').single();
    if (error) throw error;
    return NextResponse.json(data, { status: 201 });
  }
  const { data, error } = await supabase.rpc('daily_create_routine', {p_payload: {
    title:body.title, description:body.description || null, preferredTime:body.preferredTime || null,
    category:body.category || null, schedules:body.schedules, reminderConfig:normaliseReminderConfig(body.reminderConfig),
  }});
  if (error) throw error;
  return NextResponse.json(data,{status:201});
  } catch (error) { return dailyFailure(error,'create-routine'); }
}

export async function PATCH(request: Request) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const input = z.object({ id: z.string().uuid(), revision: z.number().int().nonnegative(), done: z.boolean() })
    .strict().safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: 'Invalid task change' }, { status: 400 });
  const { id, revision, done } = input.data;
  const { error } = await client.rpc('set_dated_task', { p_id: id, p_revision: revision, p_done: done });
  if (error) return NextResponse.json({ error: 'Task change not confirmed. Refresh and try again.' }, { status: 409 });
  return NextResponse.json({ id, done });
}
