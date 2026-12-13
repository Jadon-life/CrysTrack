/* CrysTrack service worker: public offline fallback plus signed-in push.
   NEVER cache authenticated API, finance, task, owner or Next.js HTML data. */
const CACHE_PREFIX = 'crystrack-public-offline-';
const SHELL_CACHE = CACHE_PREFIX + 'v5';
const OFFLINE_SCRIPT = '/offline-workspace.js';
const OFFLINE_PAGE = '/offline.html';

function safeAppPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') ||
      value.startsWith('//') || value.includes('\\') || value.length > 1024) return '/';
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin ||
        url.username || url.password ||
        url.pathname === '/sw.js' || url.pathname === '/offline.html' ||
        url.pathname === '/api' || url.pathname.startsWith('/api/') ||
        url.pathname === '/_next' || url.pathname.startsWith('/_next/')) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

self.addEventListener('install', event => {
  // Failing to fetch this generic public page leaves the previous SW intact.
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(cache => cache.addAll([OFFLINE_PAGE, OFFLINE_SCRIPT].map(
        path => new Request(path, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', event => {
  event.waitUntil(
    // Navigation preload lets the browser start the page fetch in parallel
    // with service-worker startup instead of waiting for this worker.
    (self.registration.navigationPreload
      ? self.registration.navigationPreload.enable().catch(() => null)
      : Promise.resolve()).then(() =>
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())),
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const path = new URL(request.url).pathname;
  // Only public generic offline files use CacheStorage. Private API/HTML never do.
  if (request.method === 'GET' && new URL(request.url).origin === self.location.origin &&
      (path === OFFLINE_SCRIPT || (path === OFFLINE_PAGE && request.mode === 'navigate'))) {
    const publicAsset = path;
    // Network-first so a fixed offline page replaces any stale cached copy
    // immediately; cache is only the truly-offline fallback.
    event.respondWith(caches.open(SHELL_CACHE).then(async cache => {
      try {
        const fresh = await fetch(new Request(publicAsset, { cache: 'no-store' }));
        if (fresh.ok) await cache.put(publicAsset, fresh.clone());
        return fresh;
      } catch {
        return (await cache.match(publicAsset)) || fetch(request);
      }
    }));
    return;
  }
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  // Never intercept API, unsafe methods, other origins or the fallback itself.
  if (url.origin !== self.location.origin ||
      url.pathname === '/api' || url.pathname.startsWith('/api/') ||
      url.pathname === '/_next' || url.pathname.startsWith('/_next/') ||
      url.pathname === '/sw.js') return;
  // Slow-but-online must never land on the offline page. A single dropped
  // connection on a flaky network rejects the navigation fetch even though
  // the user is online, so retry twice with a pause before giving up.
  // There is deliberately NO timeout that abandons a slow load: a page that
  // takes 20s on a weak network still beats the offline wall.
  event.respondWith((async () => {
    const preload = event.preloadResponse ? await event.preloadResponse.catch(() => null) : null;
    if (preload) return preload;
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await fetch(request);
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 900 * (attempt + 1)));
      }
    }
    void lastError;
    const shell = await caches.open(SHELL_CACHE);
    return (await shell.match(OFFLINE_PAGE)) ||
      new Response('Offline. Reconnect to load CrysTrack.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
  })());
});

self.addEventListener('push', event => {
  let value = {};
  try { value = event.data ? event.data.json() : {}; }
  catch { value = {}; }
  const data = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const title = typeof data.title === 'string' ? data.title.slice(0, 120) : 'CrysTrack reminder';
  const options = {
    body: typeof data.body === 'string' ? data.body.slice(0, 300) : 'You have something that needs your attention.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: typeof data.tag === 'string' ? data.tag.slice(0, 120) : 'crystrack-' + Date.now(),
    renotify: Boolean(data.renotify),
    data: { url: safeAppPath(data.url) },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  // Revalidate even if notification was created by an older worker version.
  const target = new URL(safeAppPath(event.notification.data?.url), self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
      for (const client of clients) {
        if ('focus' in client) {
          if ('navigate' in client) await client.navigate(target);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    }),
  );
});
