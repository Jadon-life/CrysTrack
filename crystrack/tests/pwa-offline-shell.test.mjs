import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Emergency access fix: /sw.js is a kill switch, not an offline shell.
// It must never intercept navigation, clear caches, unregister itself,
// and reload open windows once. The app must never register it again.
test('kill-switch worker unregisters, clears all caches, reloads clients, intercepts nothing', async () => {
  const events = {};
  const deleted = [];
  const navigations = [];
  let skipped = 0;
  let unregistered = 0;
  const sandbox = {
    Promise,
    caches: {
      keys: async () => ['crystrack-public-offline-v5', 'anything-else'],
      delete: async key => { deleted.push(key); return true; },
    },
    self: {
      addEventListener: (name, callback) => { events[name] = callback; },
      skipWaiting: () => { skipped += 1; return Promise.resolve(); },
      registration: { unregister: async () => { unregistered += 1; return true; } },
      clients: {
        matchAll: async () => [{ url: 'https://crystrack.invalid/', navigate: async url => { navigations.push(url); } }],
      },
    },
  };
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), sandbox, { timeout: 1000 });
  assert.deepEqual(Object.keys(events).sort(), ['activate', 'install'],
    'kill switch must have no fetch/push/notification handlers');
  events.install({});
  assert.equal(skipped, 1);
  let work;
  events.activate({ waitUntil: value => { work = value; } });
  await work;
  assert.deepEqual(deleted, ['crystrack-public-offline-v5', 'anything-else']);
  assert.equal(unregistered, 1);
  assert.deepEqual(navigations, ['https://crystrack.invalid/']);
});

test('app never registers a service worker and removes leftovers on load', () => {
  const layout = fs.readFileSync('src/components/layout/app-layout.tsx', 'utf8');
  assert.doesNotMatch(layout, /serviceWorker\.register|registerCrysTrackServiceWorker/);
  assert.match(layout, /getRegistrations\(\)/);
  assert.match(layout, /registration\.unregister\(\)/);
  assert.match(layout, /caches\.delete/);
  const push = fs.readFileSync('src/lib/push.ts', 'utf8');
  assert.doesNotMatch(push, /serviceWorker\.register/);
  assert.match(push, /temporarily paused/);
  assert.doesNotMatch(push, /await navigator.serviceWorker.ready/);
});

test('offline page is a neutral Continue-online page with no unlock form', () => {
  const html = fs.readFileSync('public/offline.html', 'utf8');
  assert.match(html, /Continue online/);
  assert.match(html, /No passphrase is needed/);
  assert.doesNotMatch(html, /unlock-form|offline-workspace\.js|type="password"/i);
  assert.deepEqual([...html.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]), ['/api/health']);
  const proxy = fs.readFileSync('src/proxy.ts', 'utf8');
  assert.ok(proxy.indexOf('previewRequest(request)') < proxy.indexOf("path === '/offline.html'"),
    'Preview must still block worker and protect public fallback');
  const preview = fs.readFileSync('src/lib/preview/request.ts', 'utf8');
  assert.match(preview, /pathname === '\/sw.js'/);
  assert.match(preview, /self\.registration\.unregister\(\)/);
});
