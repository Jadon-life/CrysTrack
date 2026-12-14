'use client';

import { isRestrictedPreview, assertRealServicesAllowed } from '@/lib/preview/mode';

export type PushSetupStatus =
  | 'unsupported'
  | 'permission-required'
  | 'permission-denied'
  | 'subscription-missing'
  | 'subscription-unsynced'
  | 'subscribed';

export interface PushSetupResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  status: PushSetupStatus;
  error?: string;
}

const DISABLED_MESSAGE =
  'Push notifications are temporarily paused. The offline shell worker ' +
  'deliberately has no push handler, so nothing can strand you on an offline page.';

/**
 * Push stays paused. /sw.js is the offline shell worker (network-first
 * navigations, never intercepts /api/); it has no push handler and must
 * not be unregistered by push code.
 */
export async function registerCrysTrackServiceWorker(): Promise<never> {
  assertRealServicesAllowed();
  throw new Error(DISABLED_MESSAGE);
}

export async function getPushSetupStatus(): Promise<PushSetupResult> {
  if (isRestrictedPreview()) {
    return { ok: false, permission: 'unsupported', status: 'unsupported', error: 'Push is disabled in the synthetic demo.' };
  }
  return { ok: false, permission: 'unsupported', status: 'unsupported', error: DISABLED_MESSAGE };
}

export async function enablePushNotifications(): Promise<PushSetupResult> {
  if (isRestrictedPreview()) {
    return { ok: false, permission: 'unsupported', status: 'unsupported', error: 'Push is disabled in the synthetic demo.' };
  }
  return { ok: false, permission: 'unsupported', status: 'unsupported', error: DISABLED_MESSAGE };
}

export async function disablePushNotifications() {
  if (isRestrictedPreview()) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  // Remove only any push subscription; the offline shell worker stays.
  const registrations = await navigator.serviceWorker.getRegistrations().catch(() => []);
  for (const registration of registrations) {
    const subscription = await registration.pushManager?.getSubscription().catch(() => null);
    if (subscription) {
      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      }).catch(() => null);
      await subscription.unsubscribe().catch(() => null);
    }
  }
}
