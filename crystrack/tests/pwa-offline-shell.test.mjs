import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function harness(fetcher = async () => { throw Error('offline'); }) {
  const events = {};
  const added = [];
  const deleted = [];
  const notifications = [];
  const navigations = [];
  const opens = [];
  let claims = 0;
  let skipped = 0;
  let fetches = 0;
  const stored = new Map();
  const cache = {
    addAll: async paths => { for(const item of paths){ const path=typeof item==='string'?item:new URL(item.url).pathname; added.push(path); stored.set(path,new Response(path==='/offline.html'?'GENERIC OFFLINE DOCUMENT':'PUBLIC OFFLINE SCRIPT',{headers:{'Content-Type':path.endsWith('.js')?'text/javascript':'text/html'}})); } },
    match: async path => stored.get(path)?.clone(),
    put: async (path,response) => { stored.set(path,response); },
  };
  const sandbox = {
    URL, Response, Date, Promise,
    Request: class extends Request { constructor(input, init) { super(typeof input==='string' ? new URL(input,'https://crystrack.invalid').href : input, init); } }, setTimeout: (fn) => { fn(); return 0; },
    caches: {
      open: async key => { assert.equal(key, 'crystrack-public-offline-v5'); return cache; },
      keys: async () => ['crystrack-public-offline-v1', 'crystrack-public-offline-v4', 'crystrack-public-offline-v5', 'third-party-cache'],
      delete: async key => { deleted.push(key); return true; },
    },
    fetch: request => { fetches += 1; return fetcher(request); },
    self: {
      location: { origin: 'https://crystrack.invalid' },
      addEventListener: (name, callback) => { events[name] = callback; },
      skipWaiting: () => { skipped += 1; return Promise.resolve(); },
      clients: {
        claim: () => { claims += 1; return Promise.resolve(); },
        matchAll: async () => [{ navigate: async path => { navigations.push(path); }, focus: async () => undefined }],
        openWindow: async path => { opens.push(path); },
      },
      registration: {
        showNotification: async (title, options) => { notifications.push({ title, options }); },
      },
    },
  };
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), sandbox, { timeout: 1000 });
  const run = async (name, event) => {
    let work;
    let responded = false;
    events[name]({
      ...event,
      waitUntil: value => { work = value; },
      respondWith: value => { responded = true; work = value; },
    });
    return { result: work ? await work : undefined, responded };
  };
  return { events, sandbox, run, added, deleted, notifications, navigations, opens, stored,
    metrics: () => ({ claims, skipped, fetches }) };
}

test('public-only install caches generic page and public unlock script and activates without deleting unrelated caches', async () => {
  const h = harness();
  await h.run('install', {});
  assert.deepEqual(h.added, ['/offline.html', '/offline-workspace.js']);
  assert.equal(h.metrics().skipped, 1);
  await h.run('activate', {});
  assert.deepEqual(h.deleted, ['crystrack-public-offline-v1', 'crystrack-public-offline-v4']);
  assert.equal(h.metrics().claims, 1);
});

test('only genuine same-origin navigation failures use public offline document; private responses never cached', async () => {
  const offline = harness();
  await offline.run('install', {});
  const nav = await offline.run('fetch', { request: { method: 'GET', mode: 'navigate', url: 'https://crystrack.invalid/finance' } });
  assert.equal(nav.responded, true);
  assert.equal(await nav.result.text(), 'GENERIC OFFLINE DOCUMENT');
  // Slow-but-online protection: navigation is retried before the offline
  // page is ever served.
  assert.equal(offline.metrics().fetches, 3);
  const direct = await offline.run('fetch', { request: { method: 'GET', mode: 'navigate', url: 'https://crystrack.invalid/offline.html' } });
  assert.equal(direct.responded, true);
  assert.equal(await direct.result.text(), 'GENERIC OFFLINE DOCUMENT');
  // Network-first: one fresh-fetch attempt, then cached copy when offline.
  assert.equal(offline.metrics().fetches, 4);
  assert.deepEqual([...offline.stored.keys()], ['/offline.html', '/offline-workspace.js']);
  for (const req of [
    { method: 'POST', mode: 'navigate', url: 'https://crystrack.invalid/finance' },
    { method: 'GET', mode: 'cors', url: 'https://crystrack.invalid/api/finance' },
    { method: 'GET', mode: 'navigate', url: 'https://crystrack.invalid/api/finance' },
    { method: 'GET', mode: 'navigate', url: 'https://external.invalid/' },

    { method: 'GET', mode: 'navigate', url: 'https://crystrack.invalid/_next/app.js' },
  ]) assert.equal((await offline.run('fetch', { request: req })).responded, false);
  // Still 4: only the retried navigation + offline-page refresh fetched.
  assert.equal(offline.metrics().fetches, 4);
});

test('successful private navigations are returned from network without being persisted', async () => {
  const online = harness(async () => new Response('PRIVATE OWNER DATA'));
  await online.run('install', {});
  const result = await online.run('fetch', { request: { method: 'GET', mode: 'navigate', url: 'https://crystrack.invalid/tasks' } });
  assert.equal(result.responded, true);
  assert.equal(await result.result.text(), 'PRIVATE OWNER DATA');
  assert.deepEqual([...online.stored.keys()], ['/offline.html', '/offline-workspace.js']);
});

test('push and click refuse absolute, scheme-relative, API and backslash destinations', async () => {
  const h = harness();
  const safe = h.sandbox.safeAppPath;
  assert.equal(safe('/plan?tab=goals'), '/plan?tab=goals');
  for (const value of [null, '', 'https://external.invalid/', '//external.invalid/', 'javascript:alert(1)', '/api/tasks', '/_next/image', '/offline.html', '/\\evil.invalid', '/sw.js']) {
    assert.equal(safe(value), '/', String(value));
  }
  await h.run('push', { data: { json: () => ({ title: 'Test', body: 'No secret', url: 'https://external.invalid/attack', icon: 'https://external.invalid/tracker.png' }) } });
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0].options.data.url, '/');
  assert.equal(h.notifications[0].options.icon, '/icons/icon-192.png');
  assert.equal(h.notifications[0].options.badge, '/icons/icon-192.png');
  let closed = false;
  await h.run('notificationclick', { notification: { data: { url: '//external.invalid/' }, close: () => { closed = true; } } });
  assert.equal(closed, true);
  assert.deepEqual(h.navigations, ['https://crystrack.invalid/']);
  await h.run('notificationclick', { notification: { data: { url: '/tasks' }, close: () => undefined } });
  assert.deepEqual(h.navigations, ['https://crystrack.invalid/', 'https://crystrack.invalid/tasks']);
});

test('public offline HTML contains no owner data or private requests; Preview SW block stays ahead', () => {
  const html = fs.readFileSync('public/offline.html', 'utf8');
  assert.match(html, /You're offline/);
  assert.match(html, /offline-workspace\.js/);
  assert.match(html, /passphrase/i);
  assert.doesNotMatch(html, /<iframe|localStorage|accounts?\/|token=|api\/finance/i);
  // The only request allowed is the public manifest probe that returns the
  // user online automatically after a network hiccup.
  assert.deepEqual([...html.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]), ['/manifest.webmanifest']);
  const middleware = fs.readFileSync('src/lib/supabase/middleware.ts', 'utf8');
  assert.match(middleware, /'\/offline.html'/);
  assert.match(middleware, /'\/offline-workspace.js'/);
  const proxy = fs.readFileSync('src/proxy.ts', 'utf8');
  assert.match(proxy, /path === '\/offline.html'/);
  assert.match(proxy, /path === '\/offline-workspace.js'/);
  assert.ok(proxy.indexOf('previewRequest(request)') < proxy.indexOf("path === '/offline.html'"), 'Preview must still block worker and protect public fallback');
  const preview = fs.readFileSync('src/lib/preview/request.ts', 'utf8');
  assert.match(preview, /pathname === '\/sw.js'/);
  assert.match(preview, /self\.registration\.unregister\(\)/);
  const manifest = fs.readFileSync('src/app/manifest.ts', 'utf8');
  assert.match(manifest, /shortcuts/);
  assert.match(manifest, /url: '\/finance'/);
  assert.doesNotMatch(manifest, /purpose: 'maskable'/);
});
