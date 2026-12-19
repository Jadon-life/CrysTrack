import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url);

function fakeIndexedDB(initialOwner = null) {
  const stored = new Map(initialOwner ? [['current', { ownerId: initialOwner, enabled: true }]] : []);
  const database = { createObjectStore() {}, close() {}, transaction() {
    const transaction = {};
    transaction.objectStore = () => ({
      get(key) { const request = {}; queueMicrotask(() => { request.result = stored.get(key); request.onsuccess?.(); queueMicrotask(() => transaction.oncomplete?.()); }); return request; },
      put(value, key) { stored.set(key, value); }, delete(key) { stored.delete(key); },
    });
    return transaction;
  } };
  return { stored, open() { const request = { result: database }; queueMicrotask(() => { request.onupgradeneeded?.(); request.onsuccess?.(); }); return request; } };
}

function loader(stubs = {}, environment = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    const names = Object.keys(environment);
    new Function('require', 'module', 'exports', ...names, js)(name => {
      if (name in stubs) return stubs[name];
      if (name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`);
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), `${name}.ts`));
      return native(name);
    }, mod, mod.exports, ...Object.values(environment));
    return mod.exports;
  }
  return load;
}
const policy = loader()('src/lib/notification-policy.ts');
const keys = loader()('src/lib/push-subscription.ts');
const preferences = (over = {}) => ({ default_reminder_channels: ['telegram'], dnd_enabled: true, dnd_start_time: '22:00', dnd_end_time: '07:00', reminder_defaults: { notifications: { ...policy.DEFAULT_NOTIFICATION_POLICY, enabled: true } }, ...over });

test('notification opt-in is explicit, an empty channel list means Off', () => {
  assert.equal(policy.notificationPolicy(null).enabled, false);
  assert.equal(policy.remindersAllowed({}, new Date('2026-12-21T10:00:00Z'), 'Africa/Lagos'), false);
  assert.equal(policy.remindersAllowed(preferences({ default_reminder_channels: [] }), new Date('2026-12-21T10:00:00Z'), 'Africa/Lagos'), false);
  assert.deepEqual(policy.notificationChannels(['telegram', 'telegram', 'email', 'push']), ['telegram', 'push']);
  assert.equal(policy.validNotificationPolicy({ enabled: 'true' }), false);
  assert.equal(policy.validNotificationPolicy({ enabled: true, unknown: true }), false);
});

test('quiet hours use the saved timezone, including midnight and daytime intervals', () => {
  const p = preferences();
  assert.equal(policy.remindersAllowed(p, new Date('2026-12-21T21:00:00Z'), 'Africa/Lagos'), false);
  assert.equal(policy.remindersAllowed(p, new Date('2026-12-22T05:59:00Z'), 'Africa/Lagos'), false);
  assert.equal(policy.remindersAllowed(p, new Date('2026-12-22T06:00:00Z'), 'Africa/Lagos'), true);
  assert.equal(policy.remindersAllowed(preferences({ dnd_start_time: '10:00', dnd_end_time: '12:00' }), new Date('2026-12-21T10:00:00Z'), 'Africa/Lagos'), false);
  assert.equal(policy.remindersAllowed(preferences({ dnd_start_time: '10:00', dnd_end_time: '10:00' }), new Date('2026-12-21T10:00:00Z'), 'Africa/Lagos'), false);
});

test('batching combines due items and collapses old repeated offsets to one', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ title: `Class ${i}`, body: 'Starts soon.', url: '/calendar', tag: `item-${i}` }));
  const batch = policy.groupReminderPayloads(items, 'batch');
  assert.equal(batch.title, '6 reminders');
  assert.equal(batch.url, '/calendar');
  assert.match(batch.body, /And 2 more/);
  assert.equal(policy.groupReminderPayloads([items[0]], 'batch').title, items[0].title);
  assert.equal(policy.quietAssignmentOffset([0, 120, 1440]), 1440);
  assert.equal(policy.quietAssignmentOffset([]), null);
});

test('push subscriptions reject server-local, arbitrary or disguised endpoints and malformed keys', () => {
  for (const url of ['http://fcm.googleapis.com/test', 'https://127.0.0.1/api', 'https://example.com/', 'https://fcm.googleapis.com.evil.test/', 'https://user@fcm.googleapis.com/test', 'https://fcm.googleapis.com:8443/test']) assert.equal(keys.isSupportedPushEndpoint(url), false, url);
  for (const url of ['https://fcm.googleapis.com/fcm/send/test', 'https://updates.push.services.mozilla.com/wpush/v2/test', 'https://web.push.apple.com/test']) assert.equal(keys.isSupportedPushEndpoint(url), true);
  const p256dh = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url');
  assert.equal(keys.validPushKeys({ p256dh, auth: Buffer.alloc(16).toString('base64url') }), true);
  assert.equal(keys.validPushKeys({ p256dh: 'abc', auth: 'secret' }), false);
});

test('worker displays silent, non-renotifying reminders and confines clicks to app routes', async () => {
  const events = {}, shown = [], opened = [];
  const self = { location: { origin: 'https://crystrack.example' }, addEventListener: (name, callback) => { events[name] = callback; }, registration: { showNotification: async (...args) => shown.push(args) }, clients: { matchAll: async () => [], openWindow: async url => opened.push(url) } };
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), { self, URL, Set, AbortSignal, indexedDB: fakeIndexedDB('owner-1'), fetch: async () => new Response(JSON.stringify({ enabled: true, ownerId: 'owner-1' })) });
  let work;
  events.push({ data: { json: () => ({ title: 'Two reminders', body: 'Synthetic only', ownerId: 'owner-1', tag: 'same', url: 'https://evil.example' }) }, waitUntil: promise => { work = promise; } });
  await work;
  assert.equal(shown.length, 1);
  assert.equal(shown[0][1].renotify, false);
  assert.equal(shown[0][1].silent, true);
  assert.equal(shown[0][1].data.url, '/');
  events.notificationclick({ notification: { data: { url: 'javascript:alert(1)', ownerId: 'owner-1' }, close() {} }, waitUntil: promise => { work = promise; } });
  await work;
  assert.deepEqual(opened, ['https://crystrack.example/']);
  events.push({ data: { json: () => { throw new Error('bad payload'); } }, waitUntil() { throw new Error('must not show'); } });
  assert.equal(shown.length, 1);
});

function dispatcherFixture({ prefs = preferences(), alreadyClaimed = false } = {}) {
  const sent = [], calls = [], persisted = new Set(alreadyClaimed ? ['assignment-1', 'assignment-2'] : []);
  const admin = {
    from(table) {
      let owner;
      const query = { select() { return query; }, eq(key, value) { if (key === 'user_id') owner = value; return query; }, neq() { return query; }, is() { return query; }, limit() { return query; }, update() { return query; }, maybeSingle() { return Promise.resolve(result(true)); }, then(resolve, reject) { return Promise.resolve(result(false)).then(resolve, reject); } };
      function result(single) {
        const tables = {
          profiles: [{ user_id: 'owner-1', timezone: 'Africa/Lagos' }],
          user_preferences: prefs,
          recurring_tasks: [], timetable_entries: [], goals: [],
          assignments: [1, 2].map(i => ({ id: `assignment-${i}`, deadline: '2026-12-21T12:00:00Z', reminder_config: { enabled: true, offsetMinutes: [1440, 120, 0] }, reminder_version: 1 })),
          telegram_connections: { chat_id: '12345' },
        };
        if (table !== 'profiles') assert.equal(owner, 'owner-1');
        return { data: tables[table] ?? (single ? null : []), error: null };
      }
      return query;
    },
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'claim_notification_dispatch') return { data: 'lease', error: null };
      if (name === 'quiet_claim_reminder') {
        if (persisted.has(args.p_id)) return { data: null, error: null };
        persisted.add(args.p_id);
        return { data: { id: args.p_id, userId: args.p_user, deliveryKey: args.p_id, priorSent: [], channelsToAttempt: ['telegram'], payload: { title: args.p_id, body: 'Due soon', url: '/assignments', tag: args.p_id } }, error: null };
      }
      return { data: name === 'bill_reminder_candidates' ? [] : null, error: null };
    },
  };
  class FixedDate extends Date { constructor(value) { super(value ?? '2026-12-21T10:00:00Z'); } static now() { return new Date('2026-12-21T10:00:00Z').getTime(); } }
  const route = loader({
    'next/server': { NextResponse: { json: (body, init) => new Response(JSON.stringify(body), init) } },
    '@/lib/supabase/admin': { createAdminClient: () => admin },
    '@/lib/preview/mode': { assertRealServicesAllowed() {} },
    'web-push': { setVapidDetails() {}, async sendNotification() { throw new Error('Push not selected'); } },
  }, { Date: FixedDate, process: { env: { CRON_SECRET: 'abcdef', TELEGRAM_BOT_TOKEN: 'synthetic' } }, fetch: async (url, init) => { assert.equal(url, 'https://api.telegram.org/botsynthetic/sendMessage'); sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true })); } })('src/app/api/reminders/dispatch/route.ts');
  return { route, sent, calls };
}

test('scheduler rejects missing, wrong and non-ASCII secrets without touching owners', async () => {
  const { route, calls } = dispatcherFixture();
  for (const secret of ['', 'wrong!', 'ébcdef']) {
    const result = await route.POST(new Request('https://crystrack.example/api/reminders/dispatch', { method: 'POST', headers: { 'x-cron-secret': secret } }));
    assert.equal(result.status, 401);
  }
  assert.equal(calls.length, 0);
});

test('two due assignments produce one Telegram message and retry cannot replay acknowledged claims', async () => {
  const { route, sent, calls } = dispatcherFixture();
  const request = () => new Request('https://crystrack.example/api/reminders/dispatch', { method: 'POST', headers: { authorization: 'Bearer abcdef' } });
  const result = await (await route.POST(request())).json();
  assert.equal(result.sent, 2);
  assert.equal(result.batches, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /2 reminders/);
  assert.equal(sent[0].disable_notification, true);
  assert.equal(sent[0].chat_id, '12345');
  assert.equal(calls.filter(call => call.name === 'quiet_finish_reminder').length, 2);
  await route.POST(request());
  assert.equal(sent.length, 1);
});

test('Off and quiet hours stop external delivery, including previously available channels', async () => {
  for (const prefs of [preferences({ default_reminder_channels: [] }), preferences({ dnd_start_time: '10:00', dnd_end_time: '12:00' }), preferences({ reminder_defaults: { notifications: { enabled: false } } })]) {
    const { route, sent, calls } = dispatcherFixture({ prefs });
    await route.GET(new Request('https://crystrack.example/api/reminders/dispatch', { headers: { 'x-cron-secret': 'abcdef' } }));
    assert.equal(sent.length, 0);
    assert.equal(calls.some(call => call.name === 'quiet_claim_reminder'), false);
  }
});

function pushClientFixture({ permission = 'default', marker = null, responseOk = true, missingSubscription = false, failedRevocation = false } = {}) {
  const calls = [], storage = new Map(marker ? [['crystrack-push-owner', JSON.stringify(marker)]] : []);
  const indexedDB = fakeIndexedDB(marker?.owner || null);
  let subscribed = false;
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/device', toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'synthetic', auth: 'synthetic' } }; }, async unsubscribe() { calls.push('unsubscribe'); if (failedRevocation) throw new Error('offline'); subscribed = false; return true; } };
  const registration = { active: { postMessage(value) { calls.push(['worker-message', value]); } }, pushManager: { async getSubscription() { return !missingSubscription && (subscribed || marker) ? subscription : null; }, async subscribe() { calls.push('subscribe'); subscribed = true; return subscription; } }, async getNotifications() { return [{ close() { calls.push('close-notification'); } }]; } };
  const Notification = { permission, async requestPermission() { calls.push('permission'); this.permission = 'granted'; return 'granted'; } };
  const navigator = { serviceWorker: { async register(url, options) { calls.push(['register', url, options]); return registration; }, async getRegistration() { calls.push('get-registration'); return registration; } } };
  const api = loader({ '@/lib/preview/mode': { isRestrictedPreview: () => false, assertRealServicesAllowed() {} } }, {
    window: { isSecureContext: true, Notification, PushManager: {} }, navigator, Notification, indexedDB,
    process: { env: { NEXT_PUBLIC_VAPID_PUBLIC_KEY: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url') } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    fetch: async (url, init) => { calls.push(['fetch', url, init?.method || 'GET']); if (failedRevocation && init?.method === 'DELETE') throw new Error('offline'); return new Response(JSON.stringify(responseOk ? { active: true, ownerId: 'owner-1' } : { error: 'Could not save this browser' }), { status: responseOk ? 200 : 503 }); },
  })('src/lib/push.ts');
  return { api, calls, storage, indexedDB };
}

test('reading Push status never prompts, registers or subscribes; the Enable gesture does', async () => {
  const { api, calls, storage } = pushClientFixture();
  assert.equal((await api.getPushSetupStatus()).status, 'permission-required');
  assert.deepEqual(calls, []);
  assert.equal((await api.enablePushNotifications()).status, 'subscribed');
  assert.equal(calls[0], 'permission');
  assert.equal(calls.find(value => Array.isArray(value) && value[0] === 'register')[1], '/sw.js');
  assert.ok(calls.includes('subscribe'));
  assert.equal(JSON.parse(storage.get('crystrack-push-owner')).owner, 'owner-1');
});

test('Push server failures stay unsynced and blocked permission cannot subscribe', async () => {
  const failed = pushClientFixture({ responseOk: false });
  const result = await failed.api.enablePushNotifications();
  assert.equal(result.ok, false);
  assert.equal(result.status, 'subscription-unsynced');
  assert.equal(failed.storage.has('crystrack-push-owner'), false);
  const blocked = pushClientFixture({ permission: 'denied' });
  assert.equal((await blocked.api.enablePushNotifications()).status, 'permission-denied');
  assert.equal(blocked.calls.length, 0);
});

test('sign-out unsubscribes the former owner only, closes notices, and preserves the shell worker', async () => {
  const fixture = pushClientFixture({ permission: 'granted', marker: { owner: 'owner-2', endpoint: 'https://fcm.googleapis.com/fcm/send/device' } });
  await fixture.api.disablePushNotifications('owner-1');
  assert.deepEqual(fixture.calls, []);
  await fixture.api.disablePushNotifications('owner-2');
  assert.ok(fixture.calls.includes('unsubscribe'));
  assert.ok(fixture.calls.includes('close-notification'));
  assert.ok(!fixture.calls.some(call => Array.isArray(call) && call[0] === 'register'));
  assert.equal(fixture.storage.size, 0);
});

test('Telegram webhook ignores a group chat even when it carries a personal connection token', async () => {
  const route = loader({
    'next/server': { NextResponse: { json: (body, init) => new Response(JSON.stringify(body), init) } },
    '@/lib/supabase/admin': { createAdminClient() { throw new Error('must not link a group'); } },
    '@/lib/preview/mode': { assertRealServicesAllowed() { throw new Error('must not send'); } },
    '@/lib/telegram-whatsapp-import': { TELEGRAM_IMPORT_HELP: 'help', handleTelegramDocumentImport() { throw new Error('must not import'); } },
  }, { process: { env: { TELEGRAM_WEBHOOK_SECRET: 'synthetic' } } })('src/app/api/telegram/webhook/route.ts');
  const result = await route.POST(new Request('https://crystrack.example/api/telegram/webhook', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'synthetic', 'content-type': 'application/json' }, body: JSON.stringify({ message: { chat: { id: -12345, type: 'group' }, text: '/start secret' } }) }));
  assert.equal(result.status, 200);
});


test('logout closes displayed notifications even after the browser subscription expired', async () => {
  const fixture = pushClientFixture({ permission: 'granted', missingSubscription: true, marker: { owner: 'owner-1', endpoint: 'https://fcm.googleapis.com/fcm/send/device' } });
  await fixture.api.disablePushNotifications('owner-1');
  assert.ok(fixture.calls.includes('close-notification'));
  assert.equal(fixture.indexedDB.stored.has('current'), false);
});

test('logout clears local consent before failed remote revocation; queued and wrong-owner pushes stay hidden', async () => {
  const fixture = pushClientFixture({ permission: 'granted', failedRevocation: true, marker: { owner: 'owner-1', endpoint: 'https://fcm.googleapis.com/fcm/send/device' } });
  await fixture.api.disablePushNotifications('owner-1');
  assert.equal(fixture.indexedDB.stored.has('current'), false);
  const events = {}, shown = [];
  const self = { location: { origin: 'https://crystrack.example' }, addEventListener: (name, callback) => { events[name] = callback; }, registration: { showNotification: async (...args) => shown.push(args) } };
  vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), { self, URL, Set, AbortSignal, indexedDB: fixture.indexedDB, fetch: async () => new Response(JSON.stringify({ enabled: true, ownerId: 'owner-2' })) });
  async function push(ownerId) { let work; events.push({ data: { json: () => ({ title: 'Private reminder', body: 'Only for its owner', ownerId }) }, waitUntil: promise => { work = promise; } }); await work; }
  await push('owner-1');
  assert.equal(shown.length, 0);
  fixture.indexedDB.stored.set('current', { enabled: true, ownerId: 'owner-2' });
  await push('owner-1'); await push(undefined);
  assert.equal(shown.length, 0);
  await push('owner-2');
  assert.equal(shown.length, 1);
  events.message({ data: { type: 'crystrack-push-disabled', ownerId: 'owner-2' } });
  await push('owner-2');
  assert.equal(shown.length, 1);
});

test('incomplete channel setup does not consume source claims or retry attempts', async () => {
  const fixture = dispatcherFixture({ prefs: preferences({ default_reminder_channels: ['push', 'telegram'] }) });
  await fixture.route.POST(new Request('https://crystrack.example/api/reminders/dispatch', { method: 'POST', headers: { 'x-cron-secret': 'abcdef' } }));
  assert.equal(fixture.sent.length, 0);
  assert.equal(fixture.calls.some(call => call.name === 'quiet_claim_reminder'), false);
});

test('existing subscription without matching device consent remains unsynced until explicit Enable', async () => {
  const fixture = pushClientFixture({ permission: 'granted', marker: { owner: 'owner-1', endpoint: 'https://fcm.googleapis.com/fcm/send/device' } });
  fixture.indexedDB.stored.delete('current');
  assert.equal((await fixture.api.getPushSetupStatus()).status, 'subscription-unsynced');
  assert.equal(fixture.indexedDB.stored.has('current'), false);
  fixture.indexedDB.stored.set('current', { enabled: true, ownerId: 'owner-2' });
  assert.equal((await fixture.api.getPushSetupStatus()).status, 'subscription-unsynced');
  fixture.indexedDB.stored.set('current', { enabled: true, ownerId: 'owner-1' });
  assert.equal((await fixture.api.getPushSetupStatus()).status, 'subscribed');
});


test('a restarted worker with stale local consent cannot display signed-out or foreign-account content', async () => {
  for (const authorization of [{ enabled: false }, { enabled: true, ownerId: 'owner-2' }, null]) {
    const events = {}, shown = [];
    const self = { location: { origin: 'https://crystrack.example' }, addEventListener: (name, callback) => { events[name] = callback; }, registration: { showNotification: async (...args) => shown.push(args) } };
    vm.runInNewContext(fs.readFileSync('public/sw.js', 'utf8'), { self, URL, Set, AbortSignal, indexedDB: fakeIndexedDB('owner-1'), fetch: async (url, options) => {
      assert.equal(url, '/api/push/authorize'); assert.equal(options.cache, 'no-store');
      if (authorization === null) throw new Error('offline');
      return new Response(JSON.stringify(authorization));
    } });
    let work;
    events.push({ data: { json: () => ({ title: 'Private', body: 'Old owner', ownerId: 'owner-1' }) }, waitUntil: promise => { work = promise; } });
    await work;
    assert.equal(shown.length, 0);
  }
});

test('Push display authorization checks the authenticated owner and current saved choice without caching', async () => {
  for (const scenario of [{ user: null, prefs: preferences(), enabled: false, status: 401 }, { user: { id: 'owner-1' }, prefs: preferences(), enabled: false, status: 200 }, { user: { id: 'owner-1' }, prefs: preferences({ default_reminder_channels: ['push'] }), enabled: true, status: 200 }]) {
    const route = loader({
      'next/server': { NextResponse: { json: (body, init) => new Response(JSON.stringify(body), init) } },
      '@/lib/supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: scenario.user } }) }, from: () => ({ select: () => ({ eq: (key, value) => { assert.equal(key, 'user_id'); assert.equal(value, scenario.user.id); return { maybeSingle: async () => ({ data: scenario.prefs, error: null }) }; } }) }) }) },
    })('src/app/api/push/authorize/route.ts');
    const response = await route.GET();
    assert.equal(response.status, scenario.status);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal((await response.json()).enabled, scenario.enabled);
  }
});
