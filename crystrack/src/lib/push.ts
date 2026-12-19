'use client';

import { isRestrictedPreview, assertRealServicesAllowed } from '@/lib/preview/mode';
import { readPushOwner, setPushOwner } from './push-owner';

export type PushSetupStatus = 'unsupported' | 'permission-required' | 'permission-denied'
  | 'subscription-missing' | 'subscription-unsynced' | 'subscribed';
export interface PushSetupResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  status: PushSetupStatus;
  error?: string;
}

function supported() {
  return !isRestrictedPreview() && typeof window !== 'undefined' && window.isSecureContext
    && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
}
function failure(error: string, status: PushSetupStatus = 'subscription-missing'): PushSetupResult {
  return { ok: false, permission: typeof Notification === 'undefined' ? 'unsupported' : Notification.permission, status, error };
}
function applicationKey(value: string) {
  const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(decoded, character => character.charCodeAt(0));
}

/** Reuse the offline shell worker: never replace its scope, navigation or caches. */
export async function registerCrysTrackServiceWorker(): Promise<ServiceWorkerRegistration> {
  assertRealServicesAllowed();
  const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  if (registration.active) return registration;
  const worker = registration.installing || registration.waiting;
  if (!worker) throw new Error('The reminder worker is not ready. Please try again.');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { worker.removeEventListener('statechange', changed); reject(new Error('Push setup took too long. Please try again.')); }, 10_000);
    const changed = () => {
      if (worker.state === 'activated') { clearTimeout(timer); worker.removeEventListener('statechange', changed); resolve(); }
      if (worker.state === 'redundant') { clearTimeout(timer); worker.removeEventListener('statechange', changed); reject(new Error('The reminder worker could not start.')); }
    };
    worker.addEventListener('statechange', changed);
    changed();
  });
  return registration;
}

export async function getPushSetupStatus(): Promise<PushSetupResult> {
  if (!supported()) return failure(isRestrictedPreview() ? 'Push is disabled in the synthetic demo.' : 'Push needs a supported browser over HTTPS. On iPhone, open CrysTrack from the Home Screen.', 'unsupported');
  if (Notification.permission === 'denied') return failure('Notifications are blocked in your browser settings.', 'permission-denied');
  if (Notification.permission !== 'granted') return failure('Not enabled on this browser yet.', 'permission-required');
  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return failure('Finish push setup on this browser.');
    const response = await fetch(`/api/push/subscribe?endpoint=${encodeURIComponent(subscription.endpoint)}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    const data = await response.json().catch(() => null);
    const consent = await readPushOwner();
    return response.ok && data?.active && consent?.ownerId === data.ownerId
      ? { ok: true, status: 'subscribed', permission: 'granted' }
      : failure('Finish syncing this browser with your account.', 'subscription-unsynced');
  } catch { return failure('Could not check this browser. Try again when connected.', 'subscription-unsynced'); }
}

/** Only call from the owner's Enable button: never prompt on page load. */
export async function enablePushNotifications(): Promise<PushSetupResult> {
  if (!supported()) return getPushSetupStatus();
  const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!vapidKey) return failure('Push is not configured on this CrysTrack installation yet.');
  try {
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') return failure('Allow notifications in your browser to use Push.', permission === 'denied' ? 'permission-denied' : 'permission-required');
    const registration = await registerCrysTrackServiceWorker();
    const subscription = await registration.pushManager.getSubscription()
      || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationKey(vapidKey) });
    const response = await fetch('/api/push/subscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(subscription.toJSON()), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      return failure(data?.error || 'Could not save this browser. Try setup again.', 'subscription-unsynced');
    }
    const saved = await response.json().catch(() => null);
    if (!saved?.ownerId) return failure('Push setup could not confirm the signed-in owner.', 'subscription-unsynced');
    await setPushOwner(saved.ownerId);
    registration.active?.postMessage({ type: 'crystrack-push-enabled', ownerId: saved.ownerId });
    if (saved?.ownerId) {
      try { localStorage.setItem('crystrack-push-owner', JSON.stringify({ owner: saved.ownerId, endpoint: subscription.endpoint })); } catch { /* optional device marker */ }
    }
    return { ok: true, status: 'subscribed', permission: 'granted' };
  } catch (reason) { return failure(reason instanceof Error ? reason.message : 'Push setup failed. Please try again.'); }
}

export async function disablePushNotifications(expectedOwner?: string | null) {
  if (isRestrictedPreview() || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  let marker: { owner: string; endpoint: string } | null = null;
  try { marker = JSON.parse(localStorage.getItem('crystrack-push-owner') || 'null'); } catch { /* marker unavailable */ }
  if (expectedOwner && marker && marker.owner !== expectedOwner) return;
  const registration = await navigator.serviceWorker.getRegistration('/').catch(() => null);
  // Disable display before any remote operation. The worker also drops unknown
  // owners and unreadable consent, so a stale/queued push cannot cross accounts.
  registration?.active?.postMessage({ type: 'crystrack-push-disabled', ownerId: expectedOwner || marker?.owner || null });
  const cleared = await setPushOwner(null, expectedOwner).catch(() => true);
  if (!cleared) return; // A newer account already explicitly enabled its own Push.
  try { localStorage.removeItem('crystrack-push-owner'); } catch { /* optional device marker */ }
  const notifications = await registration?.getNotifications().catch(() => []) || [];
  for (const notification of notifications) notification.close();
  const subscription = await registration?.pushManager?.getSubscription().catch(() => null);
  if (!subscription || (expectedOwner && marker && subscription.endpoint !== marker.endpoint)) return;
  await Promise.allSettled([
    fetch('/api/push/subscribe', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: subscription.endpoint }), signal: AbortSignal.timeout(5000) }),
    subscription.unsubscribe(),
  ]);
}
