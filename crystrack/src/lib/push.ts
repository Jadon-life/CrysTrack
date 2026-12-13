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
  'Push notifications are temporarily paused while CrysTrack access is fixed. ' +
  'The service worker that delivered them could strand users on an offline page, so it has been removed.';

/**
 * Emergency access fix: CrysTrack must not register a service worker.
 * /sw.js is a self-unregistering kill switch for devices that still have
 * an older worker. Push stays paused until a worker can be reintroduced
 * without ever intercepting navigation.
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
  // Never await serviceWorker.ready here: with no registration it may
  // never resolve. Inspect existing registrations only, then remove them.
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
    await registration.unregister().catch(() => null);
  }
}
