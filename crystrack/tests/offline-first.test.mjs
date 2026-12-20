import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';

const native = createRequire(import.meta.url);
const cache = new Map();
function load(file) {
  file = path.resolve(file);
  if (cache.has(file)) return cache.get(file).exports;
  const m = { exports: {} };
  cache.set(file, m);
  new Function('require', 'module', 'exports',
    ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )((name) => name.startsWith('.')
    ? load(path.resolve(path.dirname(file), name + '.ts'))
    : native(name), m, m.exports);
  return m.exports;
}
const o = load('src/lib/offline-first.ts');
const uuid = (n) => `${String(n).padStart(8, '0')}-1234-4234-8234-123456789abc`;
const outcomeBody = { desiredStatus: 'completed', expectedRevision: 3, requestId: uuid(7) };
const outcomeUrl = `/api/tasks/${uuid(3)}/occurrences/2026-12-14/toggle`;

test('only replay-safe mutations with server-deduped keys can queue', () => {
  assert.deepEqual(o.classifyMutation('POST', outcomeUrl, outcomeBody),
    { kind: 'routine-outcome', coalesceKey: `outcome:${uuid(3)}:2026-12-14` });
  assert.equal(o.classifyMutation('POST', '/api/finance/entries',
    { flowKind: 'saving', amount: 500, requestId: uuid(8) }).kind, 'finance-entry');
  assert.equal(o.classifyMutation('POST', '/api/dumps',
    { text: 'paid 2k printing', idempotencyKey: uuid(9) }).kind, 'dump');
  assert.deepEqual(o.classifyMutation('POST', '/api/attendance',
    { day: '2026-12-14', timetableId: uuid(4), requestId: uuid(9), attended: true, revision: 0 }),
    { kind: 'class-attendance', coalesceKey: null });
  // No idempotency key, wrong method, or unknown endpoint: online-only,
  // so a replay can never double-count.
  for (const [method, url, body] of [
    ['POST', '/api/finance/entries', { flowKind: 'expense', amount: 5 }],
    ['POST', '/api/dumps', { text: 'hello' }],
    ['POST', outcomeUrl, { desiredStatus: 'completed', expectedRevision: 3 }],
    ['POST', outcomeUrl, { ...outcomeBody, expectedRevision: 0 }],
    ['POST', outcomeUrl, { ...outcomeBody, desiredStatus: 'missed' }],
    ['PATCH', '/api/wealth/debts', { debtId: uuid(1), amount: 5 }],
    ['POST', '/api/goals', { title: 'x' }],
    ['POST', '/api/attendance', { day: '2026-12-14', timetableId: uuid(4), attended: false, revision: 0 }],
    ['DELETE', `/api/tasks/${uuid(3)}`, {}],
    ['POST', '/api/finance/entries', null],
  ]) assert.equal(o.classifyMutation(method, url, body), null, `${method} ${url}`);
});

test('unsent routine changes coalesce under the original key; attempted entries are immutable', () => {
  const base = {
    id: 'a', owner: uuid(1), kind: 'routine-outcome', method: 'POST',
    url: outcomeUrl, body: { ...outcomeBody },
    coalesceKey: `outcome:${uuid(3)}:2026-12-14`,
    createdAt: 1, attempts: 0, attempted: false, nextAttemptAt: 0,
  };
  const next = {
    ...base, id: 'b',
    url: outcomeUrl.replace('toggle', 'skip'),
    body: { desiredStatus: 'skipped', expectedRevision: 99, requestId: uuid(10) },
  };
  const merged = o.coalesceEntry(base, next);
  assert.equal(merged.body.desiredStatus, 'skipped');
  assert.equal(merged.body.requestId, uuid(7), 'original idempotency key kept');
  assert.equal(merged.body.expectedRevision, 3, 'original revision kept');
  assert.match(merged.url, /\/skip$/);
  const attempted = { ...base, attempted: true };
  assert.equal(o.coalesceEntry(attempted, next), next, 'attempted entry never mutates');
});

test('read cache serves connectivity failures only, never auth errors', () => {
  assert.equal(o.shouldServeCache(null), true);
  assert.equal(o.shouldServeCache(503), true);
  assert.equal(o.shouldServeCache(429), true);
  for (const status of [400, 401, 403, 404, 409]) {
    assert.equal(o.shouldServeCache(status), false, String(status));
  }
  assert.equal(o.isCacheableRead('/api/tasks?date=2026-12-14'), true);
  assert.equal(o.isCacheableRead('/api/wealth'), true);
  for (const url of ['/api/auth/callback', '/api/health', '/api/ai/chat', '/api/account/export', '/api/whatsapp/digest', '/api/whatsapp/listener-tokens', '/api/wealth/csv/export', '/api/wealth/csv/context']) {
    assert.equal(o.isCacheableRead(url), false, url);
  }
});

test('pending outcomes overlay cached tasks without inventing server state', () => {
  const tasks = [
    { id: uuid(3), today_status: 'pending', daily_revision: 3, streak: 4 },
    { id: uuid(4), today_status: 'pending', daily_revision: 1, streak: 0 },
  ];
  const entries = [{
    id: 'a', owner: uuid(1), kind: 'routine-outcome', method: 'POST',
    url: outcomeUrl, body: { ...outcomeBody }, coalesceKey: 'x',
    createdAt: 1, attempts: 0, attempted: false, nextAttemptAt: 0,
  }];
  const view = o.overlayPendingOutcomes(tasks, entries);
  assert.equal(view[0].today_status, 'completed');
  assert.equal(view[0].daily_revision, 3);
  assert.equal(view[0].streak, 4, 'streak/rewards never optimistically invented');
  assert.equal(view[1].today_status, 'pending');
  assert.equal(tasks[0].today_status, 'pending', 'cached record itself untouched');
  assert.equal(o.overlayPendingOutcomes(tasks, entries, '2026-12-13')[0].today_status, 'pending',
    'pending outcome never overlays a different day');
});

test('entries are owner-bound and revalidated before replay', () => {
  const entry = {
    id: 'a', owner: uuid(1), kind: 'finance-entry', method: 'POST',
    url: '/api/finance/entries',
    body: { flowKind: 'income', amount: 100, requestId: uuid(8) },
    coalesceKey: null, createdAt: 1, attempts: 0, attempted: false, nextAttemptAt: 0,
  };
  assert.equal(o.validEntry(entry, uuid(1)), true);
  assert.equal(o.validEntry(entry, uuid(2)), false, 'other owner never replays');
  assert.equal(o.validEntry({ ...entry, body: { flowKind: 'income', amount: 100 } }, uuid(1)), false);
  assert.equal(o.validEntry({ ...entry, url: '/api/goals' }, uuid(1)), false);
});

test('backoff grows and caps', () => {
  const noJitter = () => 0.5;
  assert.ok(o.backoffMs(0, noJitter) >= 1500);
  assert.ok(o.backoffMs(3, noJitter) > o.backoffMs(0, noJitter));
  assert.ok(o.backoffMs(50, noJitter) <= 5 * 60_000);
});

test('no routine offline probe, provider, status card, or opt-in remains', () => {
  for (const gone of [
    'src/components/offline/offline-today-provider.tsx',
    'src/components/offline/offline-today-status.tsx',
    'src/app/api/tasks/offline/source/route.ts',
    'src/app/api/tasks/offline/replay/route.ts',
    'src/app/api/tasks/offline/receipt/route.ts',
  ]) assert.equal(fs.existsSync(gone), false, gone);
  const src = ['src/app/page.tsx', 'src/app/tasks/page.tsx', 'src/app/layout.tsx']
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(src, /OfflineToday|useOfflineToday|tasks\/offline\/source|Today unavailable/);
  const engine = fs.readFileSync('src/lib/offline-first.ts', 'utf8');
  // The only legacy references are the one-time queue migration.
  assert.match(engine, /migrateLegacyQueue/);
  assert.doesNotMatch(engine, /crystrack-offline-enabled-v1'\) === 'yes'[\s\S]{0,200}source\(/);
});

test('finance receipt id covers every flow kind server-side', () => {
  const route = fs.readFileSync('src/app/api/finance/entries/route.ts', 'utf8');
  assert.doesNotMatch(route, /flowKind !== 'expense' \|\| body\.requestId/);
  assert.match(route, /existing\.type === storageTypeFor\(flowKind\)/);
  const page = fs.readFileSync('src/app/finance/page.tsx', 'utf8');
  assert.match(page, /requestId: expenseIntent\.current\.id/);
  assert.doesNotMatch(page, /flowKind === 'expense' \? \{requestId/);
});

/* Service worker behaviour, exercised in a VM sandbox. */
function loadWorker({ fetchImpl, cachesImpl }) {
  const events = {};
  const sandbox = {
    Promise, URL, Response,
    fetch: fetchImpl,
    caches: cachesImpl,
    self: {
      location: { origin: 'https://crystrack.invalid' },
      addEventListener: (name, cb) => { events[name] = cb; },
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] },
    },
  };
  sandbox.self.caches = cachesImpl;
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), sandbox, { timeout: 1000 });
  return events;
}
function fakeCaches(store = new Map()) {
  return {
    store,
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const entries = store.get(name);
      return {
        async add(url) { entries.set(url, new Response('offline page')); },
        async put(request, response) {
          entries.set(typeof request === 'string' ? request : request.url, response);
        },
        async match(request) {
          const key = typeof request === 'string' ? request : request.url;
          return entries.get(key) ?? entries.get(new URL(key, 'https://crystrack.invalid').pathname);
        },
      };
    },
    async keys() { return [...store.keys()]; },
    async match(request, { cacheName }) { return (await this.open(cacheName)).match(request); },
    async delete(name) { return store.delete(name); },
  };
}
const navRequest = (url) => ({ method: 'GET', mode: 'navigate', url });

test('worker is network-first for navigations and only falls back when fetch fails', async () => {
  const cachesImpl = fakeCaches();
  let online = true;
  const events = loadWorker({
    cachesImpl,
    fetchImpl: async () => {
      if (!online) throw new Error('offline');
      return new Response('live app', { status: 200 });
    },
  });
  assert.deepEqual(Object.keys(events).sort(), ['activate', 'fetch', 'install', 'message', 'notificationclick', 'push', 'sync']);
  let installWork;
  events.install({ waitUntil: (p) => { installWork = p; } });
  await installWork;

  const navigate = async (url) => {
    let result;
    const writes = [];
    events.fetch({ request: navRequest(url), respondWith: (p) => { result = p; }, waitUntil: (p) => writes.push(p) });
    const response = await result;
    await Promise.all(writes);
    return response;
  };
  assert.equal(await (await navigate('https://crystrack.invalid/tasks')).text(), 'live app');
  online = false;
  // Exact visited URL opens from the shell cache offline...
  assert.equal(await (await navigate('https://crystrack.invalid/tasks')).text(), 'live app');
  // ...an unvisited page gets the calm offline page, never a wall of errors.
  assert.equal(await (await navigate('https://crystrack.invalid/goals')).text(), 'offline page');
});

test('worker never intercepts API, non-GET, cross-origin, or caches auth pages', async () => {
  const cachesImpl = fakeCaches();
  const events = loadWorker({
    cachesImpl,
    fetchImpl: async () => new Response('live', { status: 200 }),
  });
  const intercepted = (request) => {
    let called = false;
    events.fetch({ request, respondWith: () => { called = true; }, waitUntil: () => {} });
    return called;
  };
  assert.equal(intercepted({ method: 'GET', mode: 'cors', url: 'https://crystrack.invalid/api/tasks' }), false);
  assert.equal(intercepted({ method: 'POST', mode: 'navigate', url: 'https://crystrack.invalid/tasks' }), false);
  assert.equal(intercepted({ method: 'GET', mode: 'navigate', url: 'https://other.invalid/tasks' }), false);
  assert.equal(intercepted({ method: 'GET', mode: 'cors', url: 'https://crystrack.invalid/_next/static/chunk.js' }), true);

  let result;
  events.fetch({
    request: navRequest('https://crystrack.invalid/auth'),
    respondWith: (p) => { result = p; },
  });
  await result;
  await new Promise((resolve) => setTimeout(resolve, 10));
  for (const entries of cachesImpl.store.values()) {
    for (const key of entries.keys()) assert.doesNotMatch(String(key), /\/auth/);
  }
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /pushDisplayAllowed/);
  assert.match(sw, /renotify: false/);
  assert.doesNotMatch(sw, /registration\.unregister/);
});

test('dump review is online-only; cancellation is never a queued write', () => {
  assert.equal(o.isCacheableRead('/api/dumps'), false);
  assert.equal(o.isCacheableRead('/api/dumps?view=history'), false);
  assert.equal(o.classifyMutation('POST', '/api/dumps/cancel', {itemIds:['00000000-0000-4000-8000-000000000001']}), null);
});
