import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Offline-first shell worker: network-first navigations (cached shell only
// when fetch actually fails), never intercepts /api/, no push handler.
// Detailed worker behaviour is exercised in offline-first.test.mjs.
test('shell worker cannot wall a navigation while online', () => {
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  assert.match(sw, /NETWORK-FIRST/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)\) return/);
  assert.match(sw, /request\.method !== 'GET'\) return/);
  assert.doesNotMatch(sw, /addEventListener\('push'/);
  assert.doesNotMatch(sw, /registration\.unregister/);
  assert.doesNotMatch(sw, /client\.navigate/);
});

test('app registers the shell worker from the sync engine; push stays paused', () => {
  const engine = fs.readFileSync('src/lib/offline-first.ts', 'utf8');
  assert.match(engine, /serviceWorker\.register\('\/sw\.js'/);
  assert.match(engine, /updateViaCache: 'none'/);
  const layout = fs.readFileSync('src/components/layout/app-layout.tsx', 'utf8');
  assert.doesNotMatch(layout, /registration\.unregister|caches\.delete/);
  const push = fs.readFileSync('src/lib/push.ts', 'utf8');
  assert.doesNotMatch(push, /serviceWorker\.register/);
  assert.doesNotMatch(push, /registration\.unregister/);
  assert.match(push, /temporarily paused/);
  assert.doesNotMatch(push, /await navigator.serviceWorker.ready/);
});

test('offline page is a calm try-again page with no unlock form', () => {
  const html = fs.readFileSync('public/offline.html', 'utf8');
  assert.match(html, /Try again/);
  assert.match(html, /will sync automatically/);
  assert.doesNotMatch(html, /unlock-form|offline-workspace\.js|type="password"/i);
  assert.deepEqual([...html.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]), ['/api/health']);
  const proxy = fs.readFileSync('src/proxy.ts', 'utf8');
  assert.ok(proxy.indexOf('previewRequest(request)') < proxy.indexOf("path === '/offline.html'"),
    'Preview must still block worker and protect public fallback');
  const preview = fs.readFileSync('src/lib/preview/request.ts', 'utf8');
  assert.match(preview, /pathname === '\/sw.js'/);
  assert.match(preview, /self\.registration\.unregister\(\)/);
});
