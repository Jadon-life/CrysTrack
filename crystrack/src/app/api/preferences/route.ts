import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { notificationPolicy, notificationChannels, validNotificationPolicy } from '@/lib/notification-policy';
import { clockMinutes } from '@/lib/reminders';

const DEFAULTS = {
  theme_preference: 'adaptive',
  reduced_motion: false,
  weather_enabled: true,
  dnd_enabled: true,
  dnd_start_time: '22:00',
  dnd_end_time: '07:00',
  default_reminder_channels: [] as string[],
  untimed_task_reminder_time: '10:00',
  incomplete_task_reminder_time: '19:00',
  location_enabled: true,
};

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data, error } = await supabase
    .from('user_preferences')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ...DEFAULTS, ...data, user_id: user.id, dnd_enabled: data?.reminder_defaults?.notifications ? data.dnd_enabled !== false : true, notification_policy: notificationPolicy(data?.reminder_defaults?.notifications) });
}

export async function PUT(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Invalid preferences' }, { status: 400 });
  for (const key of ['dndStart', 'dndEnd', 'untimedTaskReminderTime', 'incompleteTaskReminderTime']) {
    if (key in body && (typeof body[key] !== 'string' || clockMinutes(body[key]) === null)) return NextResponse.json({ error: 'Use a valid 24-hour time' }, { status: 400 });
  }
  if ('notificationPolicy' in body && !validNotificationPolicy(body.notificationPolicy)) return NextResponse.json({ error: 'Invalid notification settings' }, { status: 400 });
  if ('defaultReminderChannels' in body && (!Array.isArray(body.defaultReminderChannels) || body.defaultReminderChannels.some((value: unknown) => value !== 'push' && value !== 'telegram'))) return NextResponse.json({ error: 'Choose Push, Telegram or Off' }, { status: 400 });
  const updates: Record<string, unknown> = { user_id: user.id };

  if (['adaptive', 'light', 'dark'].includes(body.themePreference)) updates.theme_preference = body.themePreference;
  if (typeof body.reducedMotion === 'boolean') updates.reduced_motion = body.reducedMotion;
  if (typeof body.weatherEnabled === 'boolean') updates.weather_enabled = body.weatherEnabled;
  if (typeof body.locationEnabled === 'boolean') updates.location_enabled = body.locationEnabled;
  if (typeof body.dndEnabled === 'boolean') updates.dnd_enabled = body.dndEnabled;
  if (typeof body.dndStart === 'string') updates.dnd_start_time = body.dndStart.slice(0, 5);
  if (typeof body.dndEnd === 'string') updates.dnd_end_time = body.dndEnd.slice(0, 5);
  if (typeof body.untimedTaskReminderTime === 'string') updates.untimed_task_reminder_time = body.untimedTaskReminderTime.slice(0, 5);
  if (typeof body.incompleteTaskReminderTime === 'string') updates.incomplete_task_reminder_time = body.incompleteTaskReminderTime.slice(0, 5);
  if (Array.isArray(body.defaultReminderChannels)) {
    updates.default_reminder_channels = notificationChannels(body.defaultReminderChannels);
  }
  if ('notificationPolicy' in body) {
    const { data: current, error: readError } = await supabase.from('user_preferences').select('reminder_defaults').eq('user_id', user.id).maybeSingle();
    if (readError) return NextResponse.json({ error: 'Could not read reminder preferences' }, { status: 500 });
    updates.reminder_defaults = { ...(current?.reminder_defaults || {}), notifications: notificationPolicy(body.notificationPolicy) };
  }

  const { data, error } = await supabase
    .from('user_preferences')
    .upsert(updates, { onConflict: 'user_id' })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ...data, notification_policy: notificationPolicy(data?.reminder_defaults?.notifications) });
}
