/* CrysTrack offline shell worker.
 *
 * Safety rules (learned from the 2026-12 access failure, where an old
 * worker stranded users on an offline page):
 * - Navigations are NETWORK-FIRST with no timeout race. The cached shell
 *   is served only when the network fetch actually fails, so a slow but
 *   working connection (Nigerian mobile data) always gets the live app.
 * - /api/ is never intercepted or cached. Account data lives in the
 *   owner-scoped IndexedDB read cache managed by the page, not here.
 * - Non-GET requests and cross-origin requests are never intercepted.
 * - Auth pages are never cached.
 * - Only same-origin static assets (hashed /_next/static, icons,
 *   backgrounds, offline.html) are cache-first; they are immutable or
 *   versioned with this worker.
 * - Updates replace only this worker's versioned caches, then claim
 *   clients. A broken update can at worst lose the offline shell; the
 *   network path above keeps working regardless.
 * - No push/notification handlers: push stays paused.
 */
const VERSION = 'v1';
const SHELL_CACHE = `crystrack-shell-${VERSION}`;
const STATIC_CACHE = `crystrack-static-${VERSION}`;
const KNOWN_CACHES = [SHELL_CACHE, STATIC_CACHE];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      await cache.add('/offline.html');
    } catch {
      // Precaching the fallback must never block activation.
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter(key => key.startsWith('crystrack-') && !KNOWN_CACHES.includes(key))
          .map(key => caches.delete(key)),
      );
    } catch {
      // Cache cleanup must never block activation.
    }
    await self.clients.claim();
  })());
});

function isStaticAsset(url) {
  return url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/backgrounds/') ||
    url.pathname === '/offline.html' ||
    url.pathname === '/favicon.ico';
}

async function handleNavigation(request) {
  try {
    const response = await fetch(request);
    // Remember the shell for this exact URL so an offline reload of a
    // page the user actually visited opens the app, not a dead end.
    // Auth pages and non-200 responses are never stored.
    const url = new URL(request.url);
    if (response.ok && !url.pathname.startsWith('/auth')) {
      const copy = response.clone();
      caches.open(SHELL_CACHE)
        .then(cache => cache.put(request, copy))
        .catch(() => null);
    }
    return response;
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const exact = await cache.match(request, { ignoreSearch: true });
    if (exact) return exact;
    const home = await cache.match('/');
    if (home) return home;
    const fallback = await cache.match('/offline.html');
    if (fallback) return fallback;
    return new Response('CrysTrack is offline. Reconnect and try again.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleStatic(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    cache.put(request, response.clone()).catch(() => null);
  }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (isStaticAsset(url)) {
    event.respondWith(handleStatic(request));
  }
  // Everything else (RSC payloads, images, fonts) goes straight to the
  // network untouched.
});

/* Background Sync: wake any open page to drain its outbox. The worker
 * itself never replays account writes — only the page knows the owner. */
self.addEventListener('sync', event => {
  if (event.tag !== 'crystrack-outbox') return;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      client.postMessage({ type: 'crystrack-sync' });
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'crystrack-clear-shell') {
    event.waitUntil(Promise.all(KNOWN_CACHES.map(key => caches.delete(key))));
  }
});
