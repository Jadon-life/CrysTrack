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
 * - Push handlers only display notifications; they never alter navigation caching.
 */
const VERSION = 'v6';
const SHELL_CACHE = `crystrack-shell-${VERSION}`;
const STATIC_CACHE = `crystrack-static-${VERSION}`;
const KNOWN_CACHES = [SHELL_CACHE, STATIC_CACHE];
let shellGeneration = 0;
const blockedPushOwners = new Set();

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
  if (event.data?.type === 'crystrack-push-disabled') blockedPushOwners.add(event.data.ownerId || '*');
  if (event.data?.type === 'crystrack-push-enabled') { blockedPushOwners.delete(event.data.ownerId); blockedPushOwners.delete('*'); }
  if (event.data && event.data.type === 'crystrack-clear-shell') {
    shellGeneration += 1;
    event.waitUntil(caches.delete(SHELL_CACHE));
  }
});

// No private content is displayed without this device's explicit owner consent.
function pushOwnerMatches(ownerId) {
  if (typeof ownerId !== 'string' || !ownerId || blockedPushOwners.has('*') || blockedPushOwners.has(ownerId)) return Promise.resolve(false);
  return new Promise(resolve => {
    try {
      const request = indexedDB.open('crystrack-push-consent', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('owner');
      request.onerror = () => resolve(false);
      request.onsuccess = () => {
        const database = request.result;
        try {
          const transaction = database.transaction('owner', 'readonly');
          const current = transaction.objectStore('owner').get('current');
          current.onsuccess = () => resolve(current.result?.enabled === true && current.result.ownerId === ownerId && !blockedPushOwners.has('*') && !blockedPushOwners.has(ownerId));
          current.onerror = () => resolve(false);
          transaction.oncomplete = transaction.onabort = () => database.close();
        } catch { database.close(); resolve(false); }
      };
    } catch { resolve(false); }
  });
}

async function pushDisplayAllowed(ownerId) {
  if (!await pushOwnerMatches(ownerId)) return false;
  try {
    const response = await fetch('/api/push/authorize', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return false;
    const current = await response.json();
    return current.enabled === true && current.ownerId === ownerId && await pushOwnerMatches(ownerId);
  } catch { return false; }
}

// Push delivery shares this worker without touching the network-first fetch path.
self.addEventListener('push', event => {
  let payload;
  try { payload = event.data?.json(); } catch { return; }
  if (!payload || typeof payload.title !== 'string' || typeof payload.body !== 'string') return;
  const allowed = new Set(['/', '/tasks', '/assignments', '/calendar', '/finance', '/goals']);
  const url = allowed.has(payload.url) ? payload.url : '/';
  event.waitUntil((async () => {
    if (!await pushDisplayAllowed(payload.ownerId)) return;
    await self.registration.showNotification(payload.title.slice(0, 120), {
      body: payload.body.slice(0, 1600), icon: '/icons/arctic-icon-192-v3.png',
      tag: typeof payload.tag === 'string' ? payload.tag.slice(0, 200) : 'crystrack-reminder',
      renotify: false, silent: true, data: { url, ownerId: payload.ownerId },
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const allowed = new Set(['/', '/tasks', '/assignments', '/calendar', '/finance', '/goals']);
  const path = allowed.has(event.notification.data?.url) ? event.notification.data.url : '/';
  const target = new URL(path, self.location.origin).href;
  event.waitUntil((async () => {
    if (!await pushDisplayAllowed(event.notification.data?.ownerId)) return;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url === target);
    if (existing) return existing.focus();
    return self.clients.openWindow(target);
  })());
});
