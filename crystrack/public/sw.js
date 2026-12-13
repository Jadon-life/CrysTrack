/* CrysTrack service-worker KILL SWITCH.
 *
 * Emergency access fix: older workers could strand users (especially on
 * slow Nigerian networks) on the offline/unlock fallback. This worker
 * deliberately has NO fetch, push or notification handlers, so it can
 * never intercept a navigation. On activation it clears every Cache
 * Storage entry for this origin, unregisters itself, and reloads open
 * CrysTrack windows once so they continue with no worker in control.
 * The app no longer registers a service worker; do not re-enable one
 * until offline behaviour is redesigned and proven on slow networks.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map(key => caches.delete(key)));
    } catch {
      // Cache cleanup must never block unregistration.
    }
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    await Promise.all(clients.map(client => {
      try {
        return client.navigate(client.url).catch(() => null);
      } catch {
        return null;
      }
    }));
  })());
});
