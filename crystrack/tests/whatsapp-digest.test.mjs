import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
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
const { buildWhatsAppDigest, parseWhatsAppExport } = load('src/lib/whatsapp-digest.ts');
const { readWhatsAppZip, isZipBuffer } = load('src/lib/whatsapp-zip.ts');

// Synthetic UNILAG group export (no real chats, no real people).
const EXPORT = `13/12/2026, 6:58 am - Messages and calls are end-to-end encrypted. No one outside of this chat can read them.
13/12/2026, 7:01 am - Tunde: Morning house, who don wake?
13/12/2026, 7:02 am - Chiamaka: I never sleep sef, this MTH 101 past questions hard
13/12/2026, 7:03 am - Seun: MTH 101 past questions number 4 na integration, check the tutorial
13/12/2026, 7:04 am - Bola: Abeg who get MTH 101 past questions PDF?
13/12/2026, 7:05 am - Adaeze Class Rep: Good morning everyone. Please note: PHY 101 venue has changed. The class is now holding at the New Lecture Theatre, not LT 2. Come by 8am.
13/12/2026, 7:06 am - Tunde: Confirmed, lecturer just told us at LT 2, everybody move to New Lecture Theatre
13/12/2026, 7:07 am - Chiamaka: <Media omitted>
13/12/2026, 7:08 am - Seun: PHY101_kinematics_notes.pdf (file attached)
13/12/2026, 7:09 am - Femi: GST 111 test is tomorrow by 7am o, everybody read!!
13/12/2026, 7:10 am - Bola: 😂😂😂
13/12/2026, 7:10 am - Tunde: lol Femi don start
13/12/2026, 7:11 am - Chiamaka: 🤣🤣
13/12/2026, 7:12 am - Femi: Sorry, false alarm, na joke. GST 111 test is not tomorrow.
13/12/2026, 7:15 am - Adaeze Class Rep: Reminder: departmental dues of ₦2,500, pay by Friday. Transfer to the account number pinned above.
13/12/2026, 7:16 am - Seun: I don pay my ₦2,500 dues, who remain?
13/12/2026, 7:20 am - Random Guy: Heard CHM 101 assignment submission deadline is tonight, submit by 11pm
13/12/2026, 7:25 am - Bola: The hostel water no dey run since yesterday
13/12/2026, 7:26 am - Tunde: Hostel people don suffer, accommodation wahala
13/12/2026, 7:27 am - Chiamaka: My hostel roommate moved out, bed space dey
[13/12/2026, 7:30:05 am] Seun: iOS export line works too, MTH 101 tutorial by 4pm
13/12/2026, 7:31 am - Tunde: multi line message starts here
and continues on the next line about transport fare`;

test('parses Android DMY + iOS lines, system messages and multi-line bodies', () => {
  const messages = parseWhatsAppExport(EXPORT);
  assert.equal(messages[0].system, true);
  assert.equal(messages[0].sender, null);
  const ios = messages.find((m) => m.text.includes('iOS export line'));
  assert.equal(ios.sender, 'Seun');
  // 13/12 is 13 December (Nigeria DMY), 7:30 Lagos = 06:30 UTC.
  assert.equal(ios.at, '2026-12-13T06:30:05.000Z');
  const multi = messages[messages.length - 1];
  assert.ok(multi.text.includes('continues on the next line'));
});

test('venue change is urgent, confirmed via class-rep authority, quote kept verbatim', () => {
  const digest = buildWhatsAppDigest(EXPORT, { groupName: 'CPE 100 Level' });
  assert.equal(digest.urgent.length, 1);
  const [urgent] = digest.urgent;
  assert.equal(urgent.kind, 'venue_change');
  assert.equal(urgent.label, 'confirmed');
  assert.equal(urgent.courseCode, 'PHY 101');
  assert.ok(urgent.quote.includes('venue has changed'));
  assert.ok(urgent.venue && /lecture theatre/i.test(urgent.venue));
  assert.ok(digest.authoritativeSenders.some((a) => a.sender === 'Adaeze Class Rep'));
});

test('false alarm: joke test corrected afterwards is flagged, not urgent, correction quoted', () => {
  const digest = buildWhatsAppDigest(EXPORT);
  const joke = digest.announcements.find((a) => a.quote.includes('GST 111 test is tomorrow'));
  assert.ok(joke, 'joke announcement present');
  assert.equal(joke.falseAlarm, true);
  assert.equal(joke.label, 'unverified');
  assert.equal(joke.urgent, false);
  assert.ok(joke.correction.quote.includes('false alarm'));
  assert.ok(!digest.urgent.some((a) => a.quote.includes('GST 111')));
});

test('deadline/payment extracted verbatim; lone unconfirmed claim stays unverified', () => {
  const digest = buildWhatsAppDigest(EXPORT);
  const dues = digest.announcements.find((a) => a.kind === 'payment');
  assert.ok(dues);
  assert.equal(dues.amountText, '₦2,500');
  assert.ok(/friday/i.test(dues.dueText));
  assert.equal(dues.label, 'confirmed'); // class rep sent it
  const rumour = digest.announcements.find((a) => a.sender === 'Random Guy');
  assert.ok(rumour);
  assert.equal(rumour.label, 'unverified');
  assert.ok(rumour.reasons.some((r) => r.includes('nobody confirmed')));
});

test('materials are pointers only: media omitted + named PDF, no file content', () => {
  const digest = buildWhatsAppDigest(EXPORT, {
    zipMaterialNames: ['IMG-20261213-WA0007.jpg', 'CHM101_slides.pptx'],
  });
  const pdf = digest.materials.find((m) => m.name === 'PHY101_kinematics_notes.pdf');
  assert.ok(pdf);
  assert.equal(pdf.kind, 'pdf');
  assert.ok(pdf.pointerNote.includes('NotebookLM'));
  const omitted = digest.materials.find((m) => m.name === null);
  assert.ok(omitted);
  assert.equal(omitted.sender, 'Chiamaka');
  assert.ok(digest.materials.some((m) => m.name === 'IMG-20261213-WA0007.jpg' && m.kind === 'image'));
  assert.ok(digest.materials.some((m) => m.name === 'CHM101_slides.pptx'));
});

test('discussion topics cluster by course and campus lexicon', () => {
  const digest = buildWhatsAppDigest(EXPORT);
  const mth = digest.topics.find((t) => t.topic === 'MTH 101 discussion');
  assert.ok(mth && mth.messageCount >= 3);
  assert.ok(mth.participants.length >= 3);
  assert.ok(digest.topics.some((t) => t.topic === 'Hostel & accommodation'));
});

test('trusted sender names supplied by Emmanuel sharpen labels', () => {
  const text = `13/12/2026, 7:00 am - Ngozi: Please note all students, CSC 101 class will hold by 10am in the engineering block`;
  const plain = buildWhatsAppDigest(text);
  assert.equal(plain.announcements[0].label, 'unverified');
  const trusted = buildWhatsAppDigest(text, { authoritativeSenders: ['ngozi'] });
  assert.equal(trusted.announcements[0].label, 'confirmed');
  assert.ok(trusted.authoritativeSenders[0].why.includes('you marked them trusted'));
});

// --- zip fixtures: stored + deflated, built by hand (no new deps) ---
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(data);
    const stored = deflate ? zlib.deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + stored.length;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('zip export: only _chat.txt is read; media entries become name pointers', () => {
  const zip = makeZip([
    { name: '_chat.txt', data: EXPORT, deflate: true },
    { name: 'IMG-20261213-WA0001.jpg', data: 'not really a jpeg', deflate: false },
    { name: 'PHY101 notes.pdf', data: '%PDF-fake', deflate: true },
  ]);
  assert.equal(isZipBuffer(zip), true);
  const result = readWhatsAppZip(zip);
  assert.ok(result.text.includes('venue has changed'));
  assert.deepEqual(result.materialNames.sort(), ['IMG-20261213-WA0001.jpg', 'PHY101 notes.pdf']);
  const digest = buildWhatsAppDigest(result.text, { zipMaterialNames: result.materialNames });
  assert.equal(digest.urgent.length, 1);
  assert.ok(digest.materials.some((m) => m.name === 'PHY101 notes.pdf'));
});

test('zip without a chat txt fails with a plain instruction', () => {
  const zip = makeZip([{ name: 'photo.jpg', data: 'x', deflate: false }]);
  assert.throws(() => readWhatsAppZip(zip), /No chat \.txt/);
});

test('999+ messages digest fast and still surface the buried venue change', () => {
  const lines = [];
  const people = ['Tunde', 'Chiamaka', 'Seun', 'Bola', 'Femi', 'Ngozi', 'Ibrahim', 'Funke'];
  const banter = [
    'who don chop?',
    'this data don finish again, mtn wahala',
    'transport fare don increase for gate',
    'MTH 101 past questions dey hard o',
    'hostel light no dey since morning',
    'abeg send the handout money',
    'lol una too dey talk',
    'who get charger?',
  ];
  for (let i = 0; i < 1200; i++) {
    const hour = 6 + Math.floor(i / 200);
    const minute = String(i % 60).padStart(2, '0');
    lines.push(
      `13/12/2026, ${hour}:${minute} am - ${people[i % people.length]}: ${banter[i % banter.length]} (${i})`,
    );
  }
  lines.splice(
    900,
    0,
    '13/12/2026, 10:15 am - Adaeze Class Rep: Urgent please note: CPE 115 venue has changed, class now holding at the Main Auditorium by 11am',
  );
  const started = Date.now();
  const digest = buildWhatsAppDigest(lines.join('\n'));
  const elapsed = Date.now() - started;
  assert.equal(digest.stats.totalMessages, 1201);
  assert.ok(elapsed < 2000, `digest took ${elapsed}ms for 1201 messages`);
  assert.equal(digest.urgent.length, 1);
  assert.equal(digest.urgent[0].courseCode, 'CPE 115');
  assert.ok(digest.topics.length > 0);
});

test('wiring: History hosts the panel, nav stays eight doors, migration is additive + RLS', () => {
  const history = fs.readFileSync('src/app/history/page.tsx', 'utf8');
  assert.ok(history.includes('WhatsAppDigestPanel'));
  const nav = fs.readFileSync('src/components/navigation/nav-items.tsx', 'utf8');
  assert.equal((nav.match(/label: '/g) ?? []).length, 8);
  assert.ok(!nav.toLowerCase().includes('whatsapp'));
  const migration = fs.readFileSync('src/db/migrations/0029_whatsapp_digests.sql', 'utf8');
  assert.ok(migration.includes('CREATE TABLE public.whatsapp_digests'));
  assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(!/raw_text|chat_text|media_bytes/i.test(migration), 'raw export/media must never be stored');
  const route = fs.readFileSync('src/app/api/whatsapp/digest/route.ts', 'utf8');
  assert.ok(route.includes('auth.getUser'));
  assert.ok(route.includes('saved'));
});

test('recent window: multi-day export focuses last 24h, old announcement excluded', () => {
  const text = [
    '12/12/2026, 8:00 am - Adaeze Class Rep: Please note: PHY 101 venue has changed, class now holding at the Old Hall by 9am',
    '12/12/2026, 8:05 am - Bola: MTH 101 past questions number 2 hard o',
    '13/12/2026, 8:00 am - Chidi: MTH 101 past questions tutorial moved, who get past questions PDF?',
    '15/12/2026, 7:00 am - Tunde: Morning house, MTH 101 past questions still dey worry me',
    '15/12/2026, 7:05 am - Adaeze Class Rep: Reminder: MTH101 assignment due Friday, submit before 4pm. Departmental dues of ₦2,500, pay by Friday.',
    '15/12/2026, 7:10 am - Seun: MTH101_notes.pdf (file attached)',
    '15/12/2026, 7:15 am - Bola: MTH 101 past questions, I don finish number 4, na integration by parts',
  ].join('\n');
  const digest = buildWhatsAppDigest(text, { groupName: 'CPE 31' });
  assert.equal(digest.window.mode, 'last_24h');
  assert.match(digest.window.label, /Last 24 hours of this export: 14 Dec 2026, 7:15 am → 15 Dec 2026, 7:15 am/);
  assert.equal(digest.window.recentCount, 4);
  assert.equal(digest.window.olderCount, 3);
  // Old (12 Dec) venue change is context only, not recent urgent.
  assert.equal(digest.urgent.length, 0);
  assert.ok(!digest.announcements.some((a) => a.quote.includes('Old Hall')));
  assert.equal(digest.olderContext.announcementCount, 1);
  // Recent assignment/payment present with timestamp + sender + quote.
  const recent = digest.announcements.find((a) => a.quote.includes('assignment due Friday'));
  assert.ok(recent);
  assert.equal(recent.sender, 'Adaeze Class Rep');
  assert.match(recent.atText, /15\/12\/2026, 7:05 am/);
  // Headline + actions in plain English.
  assert.match(digest.headline, /CPE 31 recently: 4 messages/);
  assert.ok(digest.actions.some((a) => /assignment/i.test(a.text) || /Pay ₦2,500/.test(a.text)));
  assert.ok(digest.actions.some((a) => a.text.includes('Download MTH101_notes.pdf')));
  // Topics are recent-only with a latest-word quote.
  const mth = digest.topics.find((t) => t.topic === 'MTH 101 discussion');
  assert.ok(mth);
  assert.ok(mth.latestSample.quote.includes('integration by parts'));
  assert.match(mth.latestSample.atText, /15\/12\/2026/);
  // Recent material only.
  assert.deepEqual(digest.materials.map((m) => m.name), ['MTH101_notes.pdf']);
});

test('recent window: since previous digest only new messages count', () => {
  const text = [
    '14/12/2026, 7:00 am - Adaeze Class Rep: Please note: PHY 101 venue has changed, class now holding at the Main Auditorium by 9am',
    '15/12/2026, 7:00 am - Adaeze Class Rep: Please note: CHM 101 venue has changed, class now holding at the Science Block by 10am',
  ].join('\n');
  const first = buildWhatsAppDigest(text.split('\n')[0], { groupName: 'CPE 31' });
  const second = buildWhatsAppDigest(text, {
    groupName: 'CPE 31',
    sinceIso: first.window.toAt,
  });
  assert.equal(second.window.mode, 'since_previous');
  assert.match(second.window.label, /Since your last digest/);
  assert.equal(second.window.recentCount, 1);
  assert.equal(second.urgent.length, 1);
  assert.ok(second.urgent[0].quote.includes('CHM 101'));
  assert.ok(second.actions.some((a) => /Science Block/.test(a.text)));
});
