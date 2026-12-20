import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import webPush from 'web-push';
import { createAdminClient } from '@/lib/supabase/admin';
import { assertRealServicesAllowed } from '@/lib/preview/mode';
import { clockMinutes, localClock, dueAssignmentOffset } from '@/lib/reminders';
import { groupReminderPayloads, notificationChannels, notificationPolicy, quietAssignmentOffset, remindersAllowed, type NotificationChannel, type ReminderPayload } from '@/lib/notification-policy';
import { isSupportedPushEndpoint } from '@/lib/push-subscription';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Reuse existing assignment/bill claims and delivery-key reservations.
const MAX_DELIVERY_ATTEMPTS = 3;

type Admin = ReturnType<typeof createAdminClient>;
type Candidate = { entityType: 'task' | 'assignment' | 'class' | 'bill' | 'goal'; id: string; version?: number; offset?: number };
type Claim = { id: string; userId: string; deliveryKey: string; priorSent: NotificationChannel[]; channelsToAttempt: NotificationChannel[]; payload: ReminderPayload; entityType: Candidate['entityType']; entityId: string };

function authorised(request: Request) {
  const expected = process.env.CRON_SECRET;
  const value = request.headers.get('x-cron-secret') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  if (!expected) return false;
  const suppliedBytes = Buffer.from(value), expectedBytes = Buffer.from(expected);
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
}


const PROCESSING_STALE_MS = 5 * 60 * 1000;
const RETRY_DELAY_MS = 45 * 1000;
type DeliveryPayload = ReminderPayload;
async function reserveDelivery(
  admin: ReturnType<typeof createAdminClient>,
  input: { userId: string; entityType: string; entityId: string; deliveryKey: string; scheduledFor: string; channels: string[]; payload: DeliveryPayload; assignmentVersion?: number; assignmentOffset?: number; billRevision?: number },
) {
  const { data: inserted, error: insertError } = await admin
    .from('reminder_deliveries')
    .insert({
      user_id: input.userId,
      entity_type: input.entityType,
      entity_id: input.entityId,
      delivery_key: input.deliveryKey,
      scheduled_for: input.scheduledFor,
      channels: input.channels,
      payload: input.payload,
      status: 'processing',
    })
    .select('id')
    .single();

  if (!insertError && inserted) {
    return { duplicate: false, id: inserted.id as string, priorSent: [] as string[], channelsToAttempt: input.channels };
  }

  if (insertError?.code !== '23505') throw insertError;

  const { data: existing, error: existingError } = await admin
    .from('reminder_deliveries')
    .select('id, status, attempt_count, sent_channels, updated_at')
    .eq('delivery_key', input.deliveryKey)
    .eq('user_id', input.userId)
    .maybeSingle();

  if (existingError) throw existingError;
  if (!existing) return { duplicate: true, id: null, priorSent: [] as string[], channelsToAttempt: [] as string[] };

  const priorSent = Array.isArray(existing.sent_channels) ? existing.sent_channels : [];
  const channelsToAttempt = input.channels.filter((channel) => !priorSent.includes(channel));
  if (!channelsToAttempt.length || existing.status === 'sent') {
    return { duplicate: true, id: existing.id, priorSent, channelsToAttempt: [] as string[] };
  }

  const updatedAt = new Date(existing.updated_at || 0).getTime();
  const ageMs = Date.now() - updatedAt;
  const attempts = Number(existing.attempt_count || 1);

  if (existing.status === 'processing' && ageMs < PROCESSING_STALE_MS) {
    return { duplicate: true, id: existing.id, priorSent, channelsToAttempt: [] as string[] };
  }

  if ((existing.status === 'failed' || existing.status === 'partial') && ageMs < RETRY_DELAY_MS) {
    return { duplicate: true, id: existing.id, priorSent, channelsToAttempt: [] as string[] };
  }

  if (attempts >= MAX_DELIVERY_ATTEMPTS) {
    return { duplicate: true, id: existing.id, priorSent, channelsToAttempt: [] as string[] };
  }

  let claim = admin
    .from('reminder_deliveries')
    .update({
      scheduled_for: input.scheduledFor,
      channels: input.channels,
      payload: input.payload,
      status: 'processing',
      failed_channels: [],
      last_error: null,
      attempt_count: attempts + 1,
    })
    .eq('id', existing.id).eq('user_id', input.userId);

  if (existing.updated_at) claim = claim.eq('updated_at', existing.updated_at);

  const { data: claimed, error: claimError } = await claim.select('id').maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return { duplicate: true, id: existing.id, priorSent, channelsToAttempt: [] as string[] };

  return { duplicate: false, id: claimed.id as string, priorSent, channelsToAttempt };
}

async function candidatesFor(admin: Admin, userId: string, preferences: any, timezone: string, now: Date): Promise<Candidate[]> {
  const policy = notificationPolicy(preferences?.reminder_defaults?.notifications);
  const clock = localClock(now, timezone);
  const candidates: Candidate[] = [];
  const requireRows = (response: { data: any; error: any }) => { if (response.error) throw response.error; return response.data || []; };
  if (policy.tasks) {
    const tasks = requireRows(await admin.from('recurring_tasks').select('id, preferred_time, reminder_config, task_schedules(weekday)').eq('user_id', userId).eq('active', true).is('archived_at', null));
    for (const task of tasks) {
      const config = task.reminder_config;
      const preferred = clockMinutes(task.preferred_time?.slice(0, 5));
      const advance = Math.min(180, Math.max(0, Number(config?.beforeMinutes ?? 15) || 0));
      if (config?.enabled !== true || preferred == null || clock.minuteOfDay < preferred - advance || clock.minuteOfDay > preferred
        || !(task.task_schedules || []).some((item: any) => item.weekday === clock.weekday)) continue;
      candidates.push({ entityType: 'task', id: task.id });
    }
  }
  if (policy.assignments) {
    const assignments = requireRows(await admin.from('assignments').select('id, deadline, reminder_config, reminder_version').eq('user_id', userId).neq('status', 'completed'));
    for (const assignment of assignments) {
      const offset = quietAssignmentOffset(assignment.reminder_config?.offsetMinutes);
      const diff = (new Date(assignment.deadline).getTime() - now.getTime()) / 60_000;
      if (assignment.reminder_config?.enabled === false || offset === null || !Number.isFinite(diff)) continue;
      if ((offset > 0 && dueAssignmentOffset(diff, offset)) || (offset === 0 && diff <= 0 && diff > -5)) candidates.push({ entityType: 'assignment', id: assignment.id, version: assignment.reminder_version, offset });
    }
  }
  if (policy.classes) {
    const classes = requireRows(await admin.from('timetable_entries').select('id, start_time').eq('user_id', userId).eq('weekday', clock.weekday));
    for (const lesson of classes) {
      const start = clockMinutes(lesson.start_time?.slice(0, 5));
      if (start != null && start > clock.minuteOfDay && start - clock.minuteOfDay <= 30) candidates.push({ entityType: 'class', id: lesson.id });
    }
  }
  if (policy.bills) {
    const bills = requireRows(await admin.rpc('bill_reminder_candidates', { p_user: userId }));
    for (const bill of bills) candidates.push({ entityType: 'bill', id: bill.id, version: bill.revision });
  }
  if (policy.goals) {
    const goals = requireRows(await admin.from('goals').select('id, deadline, deadline_reminder_config').eq('user_id', userId).eq('status', 'active'));
    for (const goal of goals) {
      const offset = quietAssignmentOffset(goal.deadline_reminder_config?.offsetMinutes);
      const diff = goal.deadline ? (new Date(goal.deadline).getTime() - now.getTime()) / 60_000 : NaN;
      if (goal.deadline_reminder_config?.enabled === true && offset != null && diff > 0 && diff <= offset) candidates.push({ entityType: 'goal', id: goal.id });
    }
  }
  return candidates;
}


const categoryFor = { task: 'tasks', assignment: 'assignments', class: 'classes', bill: 'bills', goal: 'goals' } as const;

async function alreadyReminded(admin: Admin, userId: string, candidate: Candidate, prefixes: string[], exact: string) {
  const { data, error } = await admin.from('reminder_deliveries').select('delivery_key, sent_channels')
    .eq('user_id', userId).eq('entity_type', candidate.entityType).eq('entity_id', candidate.id);
  if (error) throw error;
  return (data || []).some(row => row.delivery_key !== exact
    && prefixes.some(prefix => row.delivery_key.startsWith(prefix))
    && Array.isArray(row.sent_channels) && row.sent_channels.length > 0);
}

// Preserve existing assignment/bill source-row locks and delivery identities.
// For other categories, never claim if an owner/completion read fails.
async function legacyClaim(admin: Admin, userId: string, candidate: Candidate, channels: NotificationChannel[], timezone: string, now: Date): Promise<Claim | null> {
  const clock = localClock(now, timezone);
  if (candidate.entityType === 'assignment' || candidate.entityType === 'bill') {
    if (candidate.entityType === 'assignment') {
      const prefix = 'assignment:' + candidate.id + ':v' + candidate.version + ':offset:';
      const prefixes = candidate.version === 1 ? [prefix, 'assignment:' + candidate.id + ':offset:'] : [prefix];
      if (await alreadyReminded(admin, userId, candidate, prefixes, prefix + candidate.offset)) return null;
    }
    const result = candidate.entityType === 'assignment'
      ? await admin.rpc('assignment_claim_reminder', { p_id: candidate.id, p_version: candidate.version, p_offset: candidate.offset })
      : await admin.rpc('bill_claim_reminder', { p_id: candidate.id, p_revision: candidate.version });
    if (result.error) throw result.error;
    const data = result.data;
    if (!data || data.userId !== userId || !data.id || !data.payload) return null;
    const priorSent = notificationChannels(data.priorSent);
    // A legacy assignment may still contain the old per-item channel.
    // Delivery must follow the owner's currently saved channel choice.
    return { ...data, entityType: candidate.entityType, entityId: candidate.id, priorSent, channelsToAttempt: channels.filter(channel => !priorSent.includes(channel)) };
  }

  let deliveryKey: string, payload: ReminderPayload;
  if (candidate.entityType === 'task') {
    const { data: task, error } = await admin.from('recurring_tasks').select('id,title,preferred_time,reminder_config,task_schedules(weekday)')
      .eq('id', candidate.id).eq('user_id', userId).eq('active', true).is('archived_at', null).maybeSingle();
    if (error || !task || task.reminder_config?.enabled !== true
      || !(task.task_schedules || []).some((item: any) => item.weekday === clock.weekday)) return null;
    const preferred = clockMinutes(task.preferred_time?.slice(0,5));
    const advance = Math.min(180, Math.max(0, Number(task.reminder_config?.beforeMinutes ?? 15) || 0));
    if (preferred == null || clock.minuteOfDay < preferred - advance || clock.minuteOfDay > preferred) return null;
    const daily = await admin.from('daily_routine_records').select('status').eq('user_id', userId)
      .eq('routine_key', candidate.id).eq('day_key', clock.dateKey).maybeSingle();
    if (daily.error) return null; // Fail closed when managed permissions forbid completion reads.
    const start = clock.dateKey + 'T00:00:00.000Z', end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    if (daily.data && daily.data.status !== 'pending') return null;
    if (!daily.data) {
      const occurrence = await admin.from('task_occurrences').select('status').eq('task_id', candidate.id)
        .gte('date', start).lt('date', end.toISOString()).maybeSingle();
      if (occurrence.error || (occurrence.data && occurrence.data.status !== 'pending')) return null;
    }
    const prefix = 'task:' + candidate.id + ':' + clock.dateKey + ':';
    deliveryKey = prefix + 'quiet';
    if (await alreadyReminded(admin, userId, candidate, [prefix], deliveryKey)) return null;
    payload = { title: task.title, body: 'Your planned time is ' + task.preferred_time.slice(0,5) + '.', url: '/tasks', tag: deliveryKey };
  } else if (candidate.entityType === 'class') {
    const { data: lesson, error } = await admin.from('timetable_entries').select('id,course_id,weekday,start_time,venue')
      .eq('id', candidate.id).eq('user_id', userId).maybeSingle();
    if (error || !lesson || lesson.weekday !== clock.weekday) return null;
    const start = clockMinutes(lesson.start_time?.slice(0,5));
    if (start == null || start <= clock.minuteOfDay || start - clock.minuteOfDay > 30) return null;
    const attendance = await admin.from('class_attendance').select('attended').eq('user_id', userId)
      .eq('timetable_id', candidate.id).eq('day', clock.dateKey).maybeSingle();
    if (attendance.error || attendance.data?.attended) return null;
    const course = await admin.from('courses').select('code').eq('id', lesson.course_id).eq('user_id', userId).maybeSingle();
    if (course.error || !course.data) return null;
    deliveryKey = 'class:' + candidate.id + ':' + clock.dateKey + ':' + lesson.start_time;
    payload = { title: course.data.code, body: 'Starts at ' + lesson.start_time.slice(0,5) + (lesson.venue ? ' · ' + lesson.venue : '') + '.', url: '/calendar', tag: deliveryKey };
  } else {
    const { data: goal, error } = await admin.from('goals').select('id,title,deadline,deadline_reminder_config')
      .eq('id', candidate.id).eq('user_id', userId).eq('status','active').maybeSingle();
    if (error || !goal || goal.deadline_reminder_config?.enabled !== true || !goal.deadline) return null;
    const offset = quietAssignmentOffset(goal.deadline_reminder_config.offsetMinutes);
    const diff = (new Date(goal.deadline).getTime() - now.getTime()) / 60000;
    if (offset == null || diff <= 0 || diff > offset) return null;
    deliveryKey = 'goal:' + candidate.id + ':deadline:' + offset;
    if (await alreadyReminded(admin, userId, candidate, ['goal:' + candidate.id + ':deadline:'], deliveryKey)) return null;
    payload = { title: goal.title, body: 'Your goal deadline is coming up.', url: '/goals', tag: deliveryKey };
  }
  const reservation = await reserveDelivery(admin, { userId, entityType: candidate.entityType,
    entityId: candidate.id, deliveryKey, scheduledFor: now.toISOString(), channels, payload });
  if (reservation.duplicate || !reservation.id) return null;
  return { id: reservation.id, userId, entityType: candidate.entityType, entityId: candidate.id, deliveryKey, payload,
    priorSent: notificationChannels(reservation.priorSent), channelsToAttempt: notificationChannels(reservation.channelsToAttempt) };
}

async function finishClaim(admin: Admin, claim: Claim, sent: NotificationChannel[], failed: NotificationChannel[]) {
  const errorText = failed.length ? 'Selected destination did not acknowledge delivery.' : null;
  if (claim.entityType === 'assignment' || claim.entityType === 'bill') {
    const { error } = await admin.rpc(claim.entityType === 'assignment' ? 'assignment_finish_delivery' : 'bill_finish_delivery',
      { p_delivery: claim.id, p_sent: sent, p_failed: failed, p_error: errorText });
    if (error) throw error;
    return;
  }
  const { error } = await admin.from('reminder_deliveries').update({ sent_channels: sent, failed_channels: failed,
    status: !failed.length ? 'sent' : sent.length ? 'partial' : 'failed', last_error: errorText }).eq('id', claim.id).eq('user_id', claim.userId);
  if (error) throw error;
  const newlySent = sent.filter(channel => !claim.priorSent.includes(channel));
  if (newlySent.length) {
    const { error: eventError } = await admin.from('activity_events').insert({ user_id: claim.userId, type: 'reminder_sent',
      entity_type: claim.entityType, entity_id: claim.entityId, metadata_json: { title: claim.payload.title, delivery_key: claim.deliveryKey, channels: newlySent } });
    if (eventError) console.error('Reminder history could not be confirmed', { code: eventError.code });
  }
}

// Do not burn a source's bounded delivery attempts while setup is incomplete.
async function destinationsReady(admin: Admin, userId: string, channels: NotificationChannel[]) {
  for (const channel of channels) {
    if (channel === 'push') {
      if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY || !process.env.VAPID_SUBJECT) return false;
      const { data, error } = await admin.from('push_subscriptions').select('endpoint').eq('user_id', userId).eq('is_active', true).limit(20);
      if (error || !data?.some(subscription => isSupportedPushEndpoint(subscription.endpoint))) return false;
    } else {
      if (!process.env.TELEGRAM_BOT_TOKEN) return false;
      const { data, error } = await admin.from('telegram_connections').select('chat_id').eq('user_id', userId).eq('is_active', true).maybeSingle();
      if (error || !/^[1-9]\d*$/.test(String(data?.chat_id || ''))) return false;
    }
  }
  return channels.length > 0;
}

async function sendBatch(admin: Admin, userId: string, channel: NotificationChannel, payload: ReminderPayload): Promise<boolean> {
  if (channel === 'push') {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, privateKey = process.env.VAPID_PRIVATE_KEY, subject = process.env.VAPID_SUBJECT;
    if (!publicKey || !privateKey || !subject) return false;
    webPush.setVapidDetails(subject, publicKey, privateKey);
    const { data: subscriptions, error } = await admin.from('push_subscriptions').select('id, endpoint, keys_p256dh, keys_auth').eq('user_id', userId).eq('is_active', true).limit(20);
    if (error || !subscriptions?.length) return false;
    const outcomes = await Promise.all(subscriptions.map(async subscription => {
      if (!isSupportedPushEndpoint(subscription.endpoint)) return false;
      try {
        assertRealServicesAllowed();
        await webPush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.keys_p256dh, auth: subscription.keys_auth } }, JSON.stringify({ ...payload, ownerId: userId }), { TTL: 300, urgency: 'normal', timeout: 5000 });
        return true;
      } catch (reason: any) {
        if (reason?.statusCode === 404 || reason?.statusCode === 410) await admin.from('push_subscriptions').update({ is_active: false }).eq('id', subscription.id).eq('user_id', userId);
        return false;
      }
    }));
    // One acknowledged browser is enough; retrying successful devices is noisy.
    return outcomes.some(Boolean);
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  const { data: connection, error } = await admin.from('telegram_connections').select('chat_id').eq('user_id', userId).eq('is_active', true).maybeSingle();
  if (error || !connection?.chat_id || !/^[1-9]\d*$/.test(String(connection.chat_id))) return false;
  try {
    assertRealServicesAllowed();
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ chat_id: connection.chat_id, text: `${payload.title}\n${payload.body}`, disable_notification: true, link_preview_options: { is_disabled: true } }),
    });
    const result = await response.json().catch(() => null);
    return response.ok && result?.ok === true;
  } catch { return false; }
}


export async function POST(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: 'Unauthorized scheduler' }, { status: 401 });
  assertRealServicesAllowed();
  const admin = createAdminClient(), now = new Date();
  const { data: profiles, error } = await admin.from('profiles').select('user_id, timezone, scheduling_timezone');
  if (error) return NextResponse.json({ error: 'Could not read reminder owners' }, { status: 503 });
  const summary = { users: 0, attempted: 0, sent: 0, failed: 0, batches: 0 };
  for (const profile of profiles || []) {
    const userId = profile.user_id, timezone = profile.scheduling_timezone || profile.timezone || 'Africa/Lagos';
    const claims: Claim[] = [];
    const acknowledged = new Map<string, Set<NotificationChannel>>();
    try {
      const { data: preferences, error: preferenceError } = await admin.from('user_preferences').select('*').eq('user_id', userId).maybeSingle();
      if (preferenceError) throw preferenceError;
      // Recovery remains separate from notification consent.
      const { error: recoveryError } = await admin.rpc('recover_daily_records', { p_user_id: userId, p_limit: 31 });
      if (recoveryError) throw recoveryError;
      if (!remindersAllowed(preferences, now, timezone)) continue;
      const channels = notificationChannels(preferences.default_reminder_channels);
      if (!await destinationsReady(admin, userId, channels)) continue;
      summary.users++;
      for (const candidate of await candidatesFor(admin, userId, preferences, timezone, now)) {
        const claim = await legacyClaim(admin, userId, candidate, channels, timezone, now);
        if (claim) { claims.push(claim); acknowledged.set(claim.id, new Set()); }
      }
      for (const channel of channels) {
        // Recheck the latest saved consent, categories and quiet hours before sending.
        const { data: latest, error: latestError } = await admin.from('user_preferences').select('*').eq('user_id', userId).maybeSingle();
        if (latestError || !remindersAllowed(latest, new Date(), timezone)) break;
        if (!notificationChannels(latest.default_reminder_channels).includes(channel)) continue;
        const policy = notificationPolicy(latest.reminder_defaults?.notifications);
        const eligible = claims.filter(claim => claim.channelsToAttempt.includes(channel) && policy[categoryFor[claim.entityType]]);
        if (!eligible.length) continue;
        const payload = groupReminderPayloads(eligible.map(claim => claim.payload), 'crystrack-' + userId + '-' + Math.floor(now.getTime() / 300000));
        summary.batches++;
        try {
          if (await sendBatch(admin, userId, channel, payload)) for (const claim of eligible) acknowledged.get(claim.id)?.add(channel);
        } catch { /* Existing per-source reservations bound retries. */ }
      }
    } catch (reason: any) {
      console.error('Reminder batch could not be confirmed', { code: reason?.code || 'dispatch_failed' });
      summary.failed++;
    } finally {
      // Finish every obtained claim even when a later candidate or transport fails.
      for (const claim of claims) {
        const delivered = acknowledged.get(claim.id) || new Set<NotificationChannel>();
        const sent = [...new Set([...claim.priorSent, ...delivered])];
        const failed = claim.channelsToAttempt.filter(channel => !delivered.has(channel));
        summary.attempted++;
        try {
          await finishClaim(admin, claim, sent, failed);
          if (sent.length) summary.sent++; else summary.failed++;
        } catch (reason: any) {
          summary.failed++;
          console.error('Reminder delivery result could not be confirmed', { code: reason?.code || 'finish_failed' });
        }
      }
    }
  }
  return NextResponse.json({ ok: true, ...summary, at: now.toISOString() });
}
export const GET = POST;
