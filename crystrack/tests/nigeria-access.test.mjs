import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Regression tests for the 2026-12-13 Nigeria access failure: CrysTrack
// opened in the US but not in Nigeria. Root causes: functions pinned to
// US-East (iad1), a Supabase Auth network round-trip in the proxy before
// any HTML could return (doubled on API routes), and a ~450KB decorative
// background at high fetch priority competing with the app bundle.

test('functions run in the Vercel region closest to Nigeria', () => {
  const config = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  assert.deepEqual(config.regions, ['fra1']);
});

test('proxy decides signed-out navigations locally, no Auth round-trip', () => {
  const middleware = fs.readFileSync('src/lib/supabase/middleware.ts', 'utf8');
  assert.match(middleware, /hasSessionCookie\(request\)/);
  assert.match(middleware, /getClaims\(\)/);
  // getUser (network) only as the expired/invalid-token fallback.
  assert.ok(middleware.indexOf('getClaims()') < middleware.indexOf('await supabase.auth.getUser()'));
  const proxy = fs.readFileSync('src/proxy.ts', 'utf8');
  // API routes verify the user themselves; proxy must not double the hop.
  assert.match(proxy, /path\.startsWith\('\/api\/'\)\) return NextResponse\.next\(\)/);
  assert.match(proxy, /'\/api\/health'/);
  assert.match(proxy, /'\/diagnostics\.html'/);
});

test('health endpoint is public, cheap and reports subsystem checks', () => {
  const route = fs.readFileSync('src/app/api/health/route.ts', 'utf8');
  assert.match(route, /supabaseAuth/);
  assert.match(route, /AbortSignal\.timeout\(4000\)/);
  assert.doesNotMatch(route, /getUser|SERVICE_ROLE/);
  const page = fs.readFileSync('public/diagnostics.html', 'utf8');
  assert.match(page, /\/api\/health/);
  assert.match(page, /arctic \(good\)/);
  // Standalone: no app bundle needed for the diagnostics page to load.
  assert.doesNotMatch(page, /_next\/static/);
});

test('decorative Three.js background is lazy and never blocks first paint', () => {
  const bg = fs.readFileSync('src/components/layout/environment-background.tsx', 'utf8');
  assert.match(bg, /dynamic\(/);
  assert.match(bg, /ssr: false/);
  assert.doesNotMatch(bg, /fetchPriority="high"/);
  const config = fs.readFileSync('next.config.js', 'utf8');
  assert.match(config, /\/backgrounds\/\(\.\*\)/);
  assert.match(config, /immutable/);
});

test('client API calls time out and GETs retry once on flaky networks', () => {
  const api = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.match(api, /AbortSignal\.timeout\(8000\)/);
  assert.match(api, /const isRead = method === 'GET'/);
  assert.match(api, /attempts = isRead \? 2 : 1/);
});

test('exchange-rate provider call is timed out and edge-cached', () => {
  const route = fs.readFileSync('src/app/api/exchange-rate/route.ts', 'utf8');
  assert.match(route, /AbortSignal\.timeout\(4000\)/);
  assert.match(route, /revalidate: 3600/);
});
