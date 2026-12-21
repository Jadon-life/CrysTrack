import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRequire } from 'node:module';
const native = createRequire(import.meta.url),
  cache = new Map();
function load(f) {
  f = path.resolve(f);
  if (cache.has(f)) return cache.get(f).exports;
  const mod = { exports: {} };
  cache.set(f, mod);
  new Function(
    'require',
    'module',
    'exports',
    ts.transpileModule(fs.readFileSync(f, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )(
    (n) => (n.startsWith('.') ? load(path.resolve(path.dirname(f), n + '.ts')) : native(n)),
    mod,
    mod.exports,
  );
  return mod.exports;
}
const {
  generateListenerToken,
  isListenerTokenFormat,
  hashListenerToken,
  bearerListenerToken,
  listenerSyncSchema,
  parseListenerSyncBody,
  timestampPlausible,
  listenerDedupeHash,
  buildListenerDigests,
  lagosAtText,
} = load('src/lib/whatsapp-listener.ts');

const NOW = Date.UTC(2026, 11, 14, 8, 0, 0);
const msg = (over = {}) => ({
  group: 'CPE 100 Level',
  sender: 'Adaeze Class Rep',
  text: 'Please note: PHY 101 venue has changed, class now holding at the Main Auditorium by 9am',
  timestamp_ms: NOW,
  urgent: true,
  dedupe_key: '12345',
  ...over,
});

test('tokens: ctw_ + 256-bit secret, only the SHA-256 hash is stored/looked up', () => {
  const a = generateListenerToken();
  const b = generateListenerToken();
  assert.ok(isListenerTokenFormat(a));
  assert.notEqual(a, b);
  assert.match(hashListenerToken(a), /^[0-9a-f]{64}$/);
  assert.notEqual(hashListenerToken(a), a);
  assert.equal(bearerListenerToken(`Bearer ${a}`), a);
  assert.equal(bearerListenerToken(a), null, 'bare token without Bearer is rejected');
  assert.equal(bearerListenerToken('Bearer hunter2'), null);
  assert.equal(bearerListenerToken(null), null);
  assert.equal(isListenerTokenFormat('ctw_short'), false);
});

test('sync schema is strict: forged user_id / extra fields / oversize batches rejected', () => {
  assert.ok(listenerSyncSchema.safeParse({ messages: [msg()] }).success);
  assert.equal(
    listenerSyncSchema.safeParse({ messages: [msg()], user_id: 'someone-else' }).success,
    false,
  );
  assert.equal(
    listenerSyncSchema.safeParse({ messages: [msg({ user_id: 'someone-else' })] }).success,
    false,
  );
  assert.equal(listenerSyncSchema.safeParse({ messages: [] }).success, false);
  assert.equal(
    listenerSyncSchema.safeParse({ messages: Array.from({ length: 101 }, () => msg()) }).success,
    false,
  );
  assert.equal(listenerSyncSchema.safeParse({ messages: [msg({ text: 'x'.repeat(2001) })] }).success, false);
  assert.equal(listenerSyncSchema.safeParse({ messages: [msg({ group: '  ' })] }).success, false);
  // Control characters are stripped, sender may be null (unknown, not invented).
  const parsed = listenerSyncSchema.parse({
    messages: [msg({ sender: null, text: 'venue\u0007 changed' })],
  });
  assert.equal(parsed.messages[0].sender, null);
  assert.equal(parsed.messages[0].text, 'venue changed');
});

test('MacroDroid form payload: title/text, quotes/newlines safe, sender split', () => {
  const body = new URLSearchParams({
    title: 'CPE 100 Level',
    text: 'Adaeze Class Rep: Venue changed to "LT2"\ncome by 9am & bring ID',
  }).toString();
  const parsed = parseListenerSyncBody(body, 'application/x-www-form-urlencoded', NOW);
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.messages[0].group, 'CPE 100 Level');
  assert.equal(parsed.messages[0].sender, 'Adaeze Class Rep');
  assert.match(parsed.messages[0].text, /"LT2"/);
  assert.equal(parsed.messages[0].timestamp_ms, NOW);
  // Simple JSON shape also works; forged fields do not.
  assert.ok(parseListenerSyncBody(JSON.stringify({ title: 'GST 111', text: 'test tomorrow' }), 'application/json', NOW));
  assert.equal(
    parseListenerSyncBody('title=G&text=x&user_id=someone-else', 'application/x-www-form-urlencoded', NOW),
    null,
  );
  assert.equal(parseListenerSyncBody('title=&text=x', 'application/x-www-form-urlencoded', NOW), null);
  // Original batch JSON still works.
  assert.ok(parseListenerSyncBody(JSON.stringify({ messages: [msg()] }), 'application/json', NOW));
});

test('timestamp sanity: queued days-old messages pass, far future/past fail', () => {
  assert.ok(timestampPlausible(NOW - 3 * 24 * 3600 * 1000, NOW));
  assert.ok(timestampPlausible(NOW + 3600 * 1000, NOW));
  assert.equal(timestampPlausible(NOW + 2 * 24 * 3600 * 1000, NOW), false);
  assert.equal(timestampPlausible(NOW - 200 * 24 * 3600 * 1000, NOW), false);
});

test('dedupe hash: salted per owner, content-based, client key cannot suppress text', () => {
  const base = listenerDedupeHash('user-a', msg());
  assert.equal(base, listenerDedupeHash('user-a', msg({ dedupe_key: 'different' })));
  assert.notEqual(base, listenerDedupeHash('user-b', msg()), 'not comparable across users');
  assert.notEqual(
    base,
    listenerDedupeHash('user-a', msg({ text: 'PHY 101 venue has changed to LT2 instead' })),
    'same client dedupe_key with different text is a different message',
  );
  assert.match(base, /^[0-9a-f]{64}$/);
});

test('listener batch digests per group, urgent re-judged, false alarm not urgent', () => {
  const groups = buildListenerDigests([
    msg({ timestamp_ms: NOW }),
    msg({
      sender: 'Tunde',
      text: 'Confirmed, lecturer confirmed Main Auditorium for PHY 101',
      timestamp_ms: NOW + 60_000,
      dedupe_key: '2',
    }),
    msg({
      group: 'GST 111 Group',
      sender: 'Femi',
      text: 'GST 111 test is tomorrow by 7am o everybody read!!',
      timestamp_ms: NOW,
      dedupe_key: '3',
    }),
    msg({
      group: 'GST 111 Group',
      sender: 'Femi',
      text: 'Sorry false alarm na joke, GST 111 test is not tomorrow',
      timestamp_ms: NOW + 60_000,
      dedupe_key: '4',
    }),
    msg({ sender: null, text: 'who get charger abeg', timestamp_ms: NOW + 120_000, dedupe_key: '5' }),
  ]);
  assert.equal(groups.length, 2);
  const cpe = groups.find((g) => g.groupName === 'CPE 100 Level');
  assert.equal(cpe.messageCount, 3);
  assert.equal(cpe.digest.urgent.length, 1);
  assert.equal(cpe.digest.urgent[0].kind, 'venue_change');
  assert.ok(cpe.digest.limits.some((l) => l.includes('selected groups only')));
  const gst = groups.find((g) => g.groupName === 'GST 111 Group');
  assert.equal(gst.digest.urgent.length, 0, 'corrected joke never stays urgent');
  assert.ok(gst.digest.announcements.some((a) => a.falseAlarm));
});

test('lagosAtText renders Africa/Lagos wall clock', () => {
  // 2026-12-14T08:00Z is 9:00am in Lagos.
  assert.equal(lagosAtText(NOW), '14/12/2026, 9:00 am');
});

test('wiring: sync route auth/rate-limit, token route show-once, migration RLS + RPC', () => {
  const sync = fs.readFileSync('src/app/api/whatsapp/listener-sync/route.ts', 'utf8');
  assert.ok(sync.includes('bearerListenerToken'));
  assert.ok(sync.includes('hashListenerToken'));
  assert.ok(sync.includes('whatsapp_listener_ingest'));
  assert.ok(sync.includes('429') && sync.includes('Retry-After'));
  assert.ok(!sync.includes('console.log'), 'captured text/tokens are never logged');
  const tokens = fs.readFileSync('src/app/api/whatsapp/listener-tokens/route.ts', 'utf8');
  assert.ok(tokens.includes('auth.getUser'));
  assert.ok(tokens.includes('hashListenerToken(token)'));
  assert.ok(!tokens.includes("select('id, name, scopes, created_at, last_used_at, expires_at, revoked_at, token_hash')"));

  const migration = fs.readFileSync('src/db/migrations/0029_whatsapp_digests.sql', 'utf8');
  for (const table of [
    'whatsapp_digests',
    'whatsapp_listener_tokens',
    'whatsapp_listener_dedupe',
    'whatsapp_listener_sync_log',
  ]) {
    assert.ok(migration.includes(`CREATE TABLE public.${table}`), table);
    assert.ok(migration.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`), table);
  }
  assert.ok(migration.includes('auth.uid() = user_id'), 'owner isolation policy');
  assert.ok(migration.includes("scopes <@ ARRAY['whatsapp:sync']"), 'scope is pinned in the DB');
  assert.ok(migration.includes('SECURITY DEFINER') && migration.includes("SET search_path = ''"));
  assert.ok(migration.includes('GRANT EXECUTE ON FUNCTION public.whatsapp_listener_ingest'));
  assert.ok(migration.includes('TO service_role'));
  assert.ok(/REVOKE ALL ON public\.whatsapp_listener_dedupe FROM anon, authenticated/.test(migration));
  assert.ok(!/raw_text|chat_text|media_bytes|^\s*token\s+text/mi.test(migration));
  assert.ok(!/DROP TABLE|DELETE FROM public\.(?!whatsapp_listener_)/.test(migration), 'additive only');
});

const { formatUrgentTelegramText, sendUrgentTelegramAlert } = load('src/lib/whatsapp-telegram.ts');
const urgentItem = (over = {}) => ({
  groupName: 'CPE 31',
  announcement: {
    kind: 'venue_change', urgent: true, sender: 'Class Rep', at: null, atText: '',
    quote: 'PHY 101 venue has changed to Main Auditorium by 9am',
    courseCode: 'PHY 101', venue: 'Main Auditorium', dueText: '9am', amountText: null,
    label: 'likely', falseAlarm: false, correction: null, corroborators: [], reasons: [],
    ...over,
  },
});

test('telegram alert: urgent only, group+quote+trust, false alarm excluded', () => {
  const text = formatUrgentTelegramText([urgentItem()]);
  assert.match(text, /CrysTrack urgent/);
  assert.match(text, /Group: CPE 31/);
  assert.match(text, /venue has changed to Main Auditorium/);
  assert.match(text, /Trust: likely/);
  assert.equal(formatUrgentTelegramText([urgentItem({ urgent: false })]), null);
  assert.equal(formatUrgentTelegramText([urgentItem({ falseAlarm: true })]), null);
  assert.equal(formatUrgentTelegramText([]), null);
});

const telegramPreferences = (over = {}) => ({
  default_reminder_channels: ['telegram'], dnd_enabled: false,
  dnd_start_time: '22:00', dnd_end_time: '07:00',
  reminder_defaults: { notifications: { enabled: true } }, ...over,
});
function telegramAdmin(prefs = telegramPreferences(), connection = { chat_id: 123 }, error = null) {
  return { from(table) {
    const query = { select() { return query; }, eq(column, value) { if (column === 'user_id') assert.equal(value, 'user-a'); return query; },
      async maybeSingle() { return { data: table === 'user_preferences' ? prefs : table === 'profiles' ? { scheduling_timezone: 'Africa/Lagos', timezone: 'UTC' } : connection, error }; } };
    return query;
  } };
}

test('telegram send: opted-in linked chat gets one silent message; failures return 0, never throw', async () => {
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  try {
    const admin = telegramAdmin();
    let sentBody = null;
    const okFetch = async (url, init) => { sentBody = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; };
    assert.equal(await sendUrgentTelegramAlert(admin, 'user-a', [urgentItem()], okFetch), 1);
    assert.equal(sentBody.chat_id, 123);
    assert.match(sentBody.text, /CPE 31/);
    assert.equal(sentBody.disable_notification, true);
    assert.equal(sentBody.link_preview_options.is_disabled, true);
    assert.equal(await sendUrgentTelegramAlert(admin, 'user-a', [], okFetch), 0, 'no urgent, no send');
    const failFetch = async () => { throw new Error('network down'); };
    assert.equal(await sendUrgentTelegramAlert(admin, 'user-a', [urgentItem()], failFetch), 0);
    assert.equal(await sendUrgentTelegramAlert(telegramAdmin(telegramPreferences(), null), 'user-a', [urgentItem()], okFetch), 0);
    assert.equal(await sendUrgentTelegramAlert(telegramAdmin(telegramPreferences(), { chat_id: -123 }), 'user-a', [urgentItem()], okFetch), 0, 'never send private alerts to a group');
    delete process.env.TELEGRAM_BOT_TOKEN;
    assert.equal(await sendUrgentTelegramAlert(admin, 'user-a', [urgentItem()], okFetch), 0, 'no bot token, no send');
  } finally { delete process.env.TELEGRAM_BOT_TOKEN; }
});

test('automatic urgent digests honor Off, Push-only, missing consent and saved-zone quiet hours', async () => {
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  try {
    let blockedSends = 0;
    const neverSend = async () => { blockedSends++; return { ok: true, json: async () => ({ ok: true }) }; };
    for (const prefs of [telegramPreferences({ default_reminder_channels: [] }), telegramPreferences({ default_reminder_channels: ['push'] }), telegramPreferences({ reminder_defaults: { notifications: { enabled: false } } }), telegramPreferences({ reminder_defaults: {} }), null]) {
      assert.equal(await sendUrgentTelegramAlert(telegramAdmin(prefs), 'user-a', [urgentItem()], neverSend), 0);
    }
    const quiet = telegramPreferences({ dnd_enabled: true });
    assert.equal(await sendUrgentTelegramAlert(telegramAdmin(quiet), 'user-a', [urgentItem()], neverSend, new Date('2026-12-21T21:00:00Z')), 0, '22:00 Lagos starts quiet hours even for urgent items');
    assert.equal(await sendUrgentTelegramAlert(telegramAdmin(quiet), 'user-a', [urgentItem()], neverSend, new Date('2026-12-22T05:59:00Z')), 0);
    let sent = 0;
    const okFetch = async () => { sent++; return { ok: true, json: async () => ({ ok: true }) }; };
    assert.equal(await sendUrgentTelegramAlert(telegramAdmin(quiet), 'user-a', [urgentItem()], okFetch, new Date('2026-12-22T06:00:00Z')), 1);
    assert.equal(sent, 1);
    assert.equal(await sendUrgentTelegramAlert(telegramAdmin(quiet, { chat_id: 123 }, { code: 'unavailable' }), 'user-a', [urgentItem()], neverSend), 0, 'unreadable preferences fail closed');
    assert.equal(blockedSends, 0, 'blocked alerts never reach the provider');
  } finally { delete process.env.TELEGRAM_BOT_TOKEN; }
});

test('wiring: telegram alert only after successful ingest, duplicates return telegramSent 0', () => {
  const sync = fs.readFileSync('src/app/api/whatsapp/listener-sync/route.ts', 'utf8');
  assert.ok(sync.includes('sendUrgentTelegramAlert'));
  assert.ok(sync.lastIndexOf('sendUrgentTelegramAlert') > sync.indexOf('outcome?.ok'));
  assert.ok((sync.match(/telegramSent: 0/g) ?? []).length >= 2, 'duplicate paths never re-alert');
});
