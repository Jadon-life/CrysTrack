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
const VERSION = 'v3';
const SHELL_CACHE = `crystrack-shell-${VERSION}`;
const STATIC_CACHE = `crystrack-static-${VERSION}`;
const KNOWN_CACHES = [SHELL_CACHE, STATIC_CACHE];
let shellGeneration = 0;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(STATIC_CACHE);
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

async function handleNavigation(event, url) {
  const { request } = event;
  const generation = shellGeneration;
  const cacheable = !url.search && !url.pathname.startsWith('/auth');
  try {
    const response = await fetch(request);
    // Remember the shell for this exact URL so an offline reload of a
    // page the user actually visited opens the app, not a dead end.
    // Auth pages and non-200 responses are never stored.
    if (response.ok && !response.redirected && cacheable && generation === shellGeneration) {
      const copy = response.clone();
      event.waitUntil(caches.open(SHELL_CACHE)
        .then(cache => generation === shellGeneration ? cache.put(request, copy) : undefined)
        .catch(() => null));
    }
    return response;
  } catch {
    // Cache Storage can be unavailable or evicted independently of the worker.
    const exact = cacheable ? await caches.match(request, { cacheName: SHELL_CACHE }).catch(() => undefined) : undefined;
    if (exact && generation === shellGeneration) return exact;
    const fallback = await caches.match('/offline.html', { cacheName: STATIC_CACHE }).catch(() => undefined);
    if (fallback) return fallback;
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>CrysTrack is offline</title><main><h1>CrysTrack is offline</h1>
      <p>Reconnect to open this page.</p><a href="/">Try again</a></main></html>`, {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}

async function handleStatic(event) {
  const { request } = event;
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    event.waitUntil(cache.put(request, response.clone()).catch(() => null));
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
    event.respondWith(handleNavigation(event, url));
    return;
  }
  if (isStaticAsset(url)) {
    event.respondWith(handleStatic(event));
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
    shellGeneration += 1;
    event.waitUntil(caches.delete(SHELL_CACHE));
  }
});
