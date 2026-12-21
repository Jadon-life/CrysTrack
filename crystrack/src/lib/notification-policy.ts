import { isWithinDnd, localClock } from './reminders';

export type NotificationChannel = 'push' | 'telegram';
export type NotificationPolicy = {
  enabled: boolean;
  classes: boolean;
  assignments: boolean;
  tasks: boolean;
  bills: boolean;
  goals: boolean;
};

// Connecting a destination never opts an owner into reminders.
export const DEFAULT_NOTIFICATION_POLICY: NotificationPolicy = {
  enabled: false, classes: true, assignments: true, tasks: true, bills: true, goals: false,
};

export function notificationPolicy(value: unknown): NotificationPolicy {
  const input = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(DEFAULT_NOTIFICATION_POLICY).map(([key, fallback]) =>
    [key, typeof input[key] === 'boolean' ? input[key] : fallback])) as NotificationPolicy;
}

export function validNotificationPolicy(value: unknown): value is NotificationPolicy {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => Object.hasOwn(DEFAULT_NOTIFICATION_POLICY, key))
    && Object.values(value).every(item => typeof item === 'boolean'));
}

export function notificationChannels(value: unknown): NotificationChannel[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((item): item is NotificationChannel => item === 'push' || item === 'telegram'))]
    : [];
}

export function remindersAllowed(preferences: any, now: Date, timezone: string): boolean {
  const policy = notificationPolicy(preferences?.reminder_defaults?.notifications);
  if (!policy.enabled || !notificationChannels(preferences?.default_reminder_channels).length) return false;
  return !isWithinDnd(localClock(now, timezone).minuteOfDay, preferences?.dnd_enabled !== false,
    preferences?.dnd_start_time, preferences?.dnd_end_time);
}

export type ReminderPayload = { title: string; body: string; url: string; tag: string };
export function groupReminderPayloads(payloads: ReminderPayload[], tag: string): ReminderPayload {
  if (payloads.length === 1) return { ...payloads[0], tag };
  const lines = payloads.slice(0, 4).map(item => `${item.title}: ${item.body}`);
  if (payloads.length > 4) lines.push(`And ${payloads.length - 4} more. Open CrysTrack to review.`);
  return {
    title: `${payloads.length} reminders`, body: lines.join('\n').slice(0, 1600),
    url: payloads.every(item => item.url === payloads[0]?.url) ? payloads[0].url : '/', tag,
  };
}

/** One advance reminder, even when legacy records have several offsets. */
export function quietAssignmentOffset(value: unknown): number | null {
  if (!Array.isArray(value)) return 1440;
  const offsets = value.filter((item): item is number => typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 43200);
  return offsets.length ? Math.max(...offsets) : null;
}
