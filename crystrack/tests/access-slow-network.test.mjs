import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Regression tests for the 2026-12-13 access failure: on a slow/flaky
// network CrysTrack showed a long spinner, then the offline page, on
// phone, tablet and laptop even though the server was healthy.

test('service worker is network-first and can never wall a navigation', () => {
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  assert.match(sw, /NETWORK-FIRST/);
  assert.match(sw, /startsWith\('\/api\/'\)\) return/);
  assert.doesNotMatch(sw, /registration\.unregister/);
  assert.doesNotMatch(sw, /client\.navigate/);
  const layout = fs.readFileSync('src/components/layout/app-layout.tsx', 'utf8');
  assert.doesNotMatch(layout, /registration\.unregister|caches\.delete/);
});

test('offline page auto-returns online when served for an app URL', () => {
  const page = fs.readFileSync('public/offline.html', 'utf8');
  assert.match(page, /addEventListener\('online', probe\)/);
  assert.match(page, /Try again/);
  assert.doesNotMatch(page, /unlock-form|type="password"/i);
});

test('auth renders from local session before network validation', () => {
  const auth = fs.readFileSync('src/components/layout/auth-provider.tsx', 'utf8');
  const sessionAt = auth.indexOf('getSession()');
  const loadingOffAt = auth.indexOf('setLoading(false)');
  const refreshAt = auth.indexOf('void refreshUser()');
  assert.ok(sessionAt > -1 && loadingOffAt > sessionAt && refreshAt > loadingOffAt);
});

test('location never prompts on load and weather fetches time out', () => {
  const layout = fs.readFileSync('src/components/layout/app-layout.tsx', 'utf8');
  assert.doesNotMatch(layout, /prompt: true/);
  assert.match(layout, /requestLocation\(\{ prompt: false \}\)/);
  const theme = fs.readFileSync('src/components/layout/theme-provider.tsx', 'utf8');
  assert.match(theme, /enableHighAccuracy: false/);
  assert.doesNotMatch(theme, /timeout: 20000/);
  const env = fs.readFileSync('src/lib/environment.ts', 'utf8');
  assert.equal(env.match(/AbortSignal\.timeout\(4000\)/g)?.length, 2);
});
