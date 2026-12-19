import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import webPush from 'web-push';
import { createAdminClient } from '@/lib/supabase/admin';
import { assertRealServicesAllowed } from '@/lib/preview/mode';
import { clockMinutes, localClock } from '@/lib/reminders';
import { groupReminderPayloads, notificationChannels, notificationPolicy, quietAssignmentOffset, remindersAllowed, type NotificationChannel, type ReminderPayload } from '@/lib/notification-policy';
import { isSupportedPushEndpoint } from '@/lib/push-subscription';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// The SQL claim enforces MAX_DELIVERY_ATTEMPTS = 3 and 45-second retry spacing.
const MAX_DELIVERY_ATTEMPTS = 3;

type Admin = ReturnType<typeof createAdminClient>;
type Candidate = { entityType: 'task' | 'assignment' | 'class' | 'bill' | 'goal'; id: string; version?: number; offset?: number };
type Claim = { id: string; userId: string; deliveryKey: string; priorSent: NotificationChannel[]; channelsToAttempt: NotificationChannel[]; payload: ReminderPayload; entityType: Candidate['entityType'] };

function authorised(request: Request) {
  const expected = process.env.CRON_SECRET;
  const value = request.headers.get('x-cron-secret') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  if (!expected) return false;
  const suppliedBytes = Buffer.from(value), expectedBytes = Buffer.from(expected);
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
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
      if ((offset > 0 && diff > 0 && diff <= offset) || (offset === 0 && diff <= 0 && diff > -5)) candidates.push({ entityType: 'assignment', id: assignment.id, version: assignment.reminder_version, offset });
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
    let lease: string | null = null;
    try {
      const { data: preferences, error: preferenceError } = await admin.from('user_preferences').select('*').eq('user_id', userId).maybeSingle();
      if (preferenceError) throw preferenceError;
      // Recovery is separate from notification consent, as in the existing dispatcher.
      const { error: recoveryError } = await admin.rpc('recover_daily_records', { p_user_id: userId, p_limit: 31 });
      if (recoveryError) throw recoveryError;
      if (!remindersAllowed(preferences, now, timezone)) continue;
      if (!await destinationsReady(admin, userId, notificationChannels(preferences.default_reminder_channels))) continue;
      const { data: token, error: leaseError } = await admin.rpc('claim_notification_dispatch', { p_user: userId });
      if (leaseError) throw leaseError;
      if (!token) continue;
      lease = token;
      summary.users++;
      const claims: Claim[] = [];
      for (const candidate of await candidatesFor(admin, userId, preferences, timezone, now)) {
        const { data: claim, error: claimError } = await admin.rpc('quiet_claim_reminder', {
          p_user: userId, p_lease: lease, p_type: candidate.entityType, p_id: candidate.id, p_version: candidate.version ?? null, p_offset: candidate.offset ?? null,
        });
        if (claimError) throw claimError;
        if (claim && claim.userId === userId) claims.push({ ...claim, entityType: candidate.entityType });
      }
      if (!claims.length) continue;
      // Recheck consent after claims, before any external call. No quiet-hour bypass.
      const { data: latest, error: latestError } = await admin.from('user_preferences').select('*').eq('user_id', userId).maybeSingle();
      if (latestError || !remindersAllowed(latest, new Date(), timezone)) continue;
      const allowedChannels = notificationChannels(latest.default_reminder_channels);
      const results = new Map<NotificationChannel, boolean>();
      for (const channel of allowedChannels) {
        const channelClaims = claims.filter(claim => claim.channelsToAttempt.includes(channel));
        if (!channelClaims.length) continue;
        const payload = groupReminderPayloads(channelClaims.map(claim => claim.payload), `crystrack-${userId}-${Math.floor(now.getTime() / 300_000)}`);
        summary.batches++;
        results.set(channel, await sendBatch(admin, userId, channel, payload));
      }
      for (const claim of claims) {
        const sent = [...new Set([...claim.priorSent, ...claim.channelsToAttempt.filter(channel => results.get(channel) === true)])];
        const failed = claim.channelsToAttempt.filter(channel => results.get(channel) !== true);
        const { error: finishError } = await admin.rpc('quiet_finish_reminder', { p_user: userId, p_lease: lease, p_delivery: claim.id, p_sent: sent, p_failed: failed, p_error: failed.length ? `A selected destination did not acknowledge delivery (maximum ${MAX_DELIVERY_ATTEMPTS} attempts).` : null });
        if (finishError) throw finishError;
        summary.attempted++;
        if (sent.length) summary.sent++; else summary.failed++;
      }
    } catch (reason: any) {
      console.error('Reminder batch could not be confirmed', { code: reason?.code || 'dispatch_failed' });
      summary.failed++;
    } finally {
      if (lease) await admin.rpc('release_notification_dispatch', { p_user: userId, p_token: lease });
    }
  }
  return NextResponse.json({ ok: true, ...summary, at: now.toISOString() });
}

// Vercel cron uses GET; both methods require the same scheduler secret.
export const GET = POST;
