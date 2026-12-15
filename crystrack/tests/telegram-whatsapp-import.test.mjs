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
  classifyTelegramDocument,
  groupNameFromExportFileName,
  telegramSourceFileName,
  formatDigestSummary,
  handleTelegramDocumentImport,
  TELEGRAM_IMPORT_HELP,
  TELEGRAM_MAX_DOWNLOAD_BYTES,
} = load('src/lib/telegram-whatsapp-import.ts');

const CHAT = [
  '14/12/2026, 7:42 am - Adaeze Class Rep: Please note: PHY 101 venue has changed, class now holding at the Main Auditorium by 9am',
  '14/12/2026, 7:43 am - Bola: noted, thanks',
  '14/12/2026, 7:44 am - Chidi: MTH101 assignment due Friday, submit before 4pm',
].join('\n');

function mockAdmin({ linked = true, existing = null } = {}) {
  const inserts = [];
  const admin = {
    from(table) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'telegram_connections')
            return { data: linked ? { user_id: 'user-1' } : null };
          if (table === 'whatsapp_digests') return { data: existing };
          return { data: null };
        },
        insert: async (row) => {
          inserts.push({ table, row });
          return { error: null };
        },
      };
      return chain;
    },
  };
  return { admin, inserts };
}

function mockFetch(fileText = CHAT) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes('/sendMessage')) {
      sent.push(JSON.parse(init.body).text);
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (u.includes('/getFile')) {
      return {
        ok: true,
        json: async () => ({ ok: true, result: { file_path: 'documents/chat.txt', file_size: fileText.length } }),
      };
    }
    if (u.includes('/file/bot')) {
      return { ok: true, arrayBuffer: async () => new TextEncoder().encode(fileText).buffer };
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  return { fetchImpl, sent };
}

const doc = (over = {}) => ({
  file_id: 'file-1',
  file_unique_id: 'uniq-1',
  file_name: 'WhatsApp Chat with CPE 31.txt',
  mime_type: 'text/plain',
  file_size: CHAT.length,
  ...over,
});

test('classify: zip/txt ok, other files and >20MB rejected plainly', () => {
  assert.equal(classifyTelegramDocument(doc()).kind, 'txt');
  assert.equal(classifyTelegramDocument(doc({ file_name: 'chat.zip', mime_type: 'application/zip' })).kind, 'zip');
  const pdf = classifyTelegramDocument(doc({ file_name: 'notes.pdf', mime_type: 'application/pdf' }));
  assert.equal(pdf.ok, false);
  assert.match(pdf.reply, /Export chat/);
  const big = classifyTelegramDocument(doc({ file_size: TELEGRAM_MAX_DOWNLOAD_BYTES + 1 }));
  assert.equal(big.ok, false);
  assert.match(big.reply, /20MB/);
  assert.match(big.reply, /Without media/);
});

test('group name + dedupe source name from export file name', () => {
  assert.equal(groupNameFromExportFileName('WhatsApp Chat with CPE 31.zip'), 'CPE 31');
  assert.equal(groupNameFromExportFileName('chat.txt'), null);
  assert.equal(telegramSourceFileName('chat.zip', 'abc'), 'chat.zip [tg:abc]');
});

test('help explains export without media -> send zip here', () => {
  assert.match(TELEGRAM_IMPORT_HELP, /Export chat → Without media/);
  assert.match(TELEGRAM_IMPORT_HELP, /send the \.zip/);
  assert.match(TELEGRAM_IMPORT_HELP, /not stored/);
});

test('import: linked chat txt export digested, saved for linked user, summary replied', async () => {
  const { admin, inserts } = mockAdmin();
  const { fetchImpl, sent } = mockFetch();
  const result = await handleTelegramDocumentImport(admin, 12345, doc(), {
    botToken: 'test-token',
    historyUrl: 'https://example.test/history',
    fetchImpl,
  });
  assert.equal(result, 'imported');
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].table, 'whatsapp_digests');
  assert.equal(inserts[0].row.user_id, 'user-1');
  assert.equal(inserts[0].row.group_name, 'CPE 31');
  assert.equal(inserts[0].row.source, 'export');
  assert.match(inserts[0].row.source_file_name, /\[tg:uniq-1\]/);
  assert.ok(inserts[0].row.message_count >= 3);
  assert.ok(inserts[0].row.urgent_count >= 1);
  const summary = sent.at(-1);
  assert.match(summary, /CrysTrack digest ready/);
  assert.match(summary, /CPE 31 recently: 3 messages/);
  assert.match(summary, /Last 24 hours of this export/);
  assert.match(summary, /What you need to do/);
  assert.match(summary, /Go to the Main Auditorium/);
  assert.match(summary, /14\/12\/2026, 7:42 am · Adaeze Class Rep · confirmed/);
  assert.match(summary, /Urgent recent/);
  assert.match(summary, /venue has changed/);
  assert.match(summary, /Saved to CrysTrack History/);
  assert.match(summary, /example\.test\/history/);
});

test('import: unlinked chat rejected, nothing saved', async () => {
  const { admin, inserts } = mockAdmin({ linked: false });
  const { fetchImpl, sent } = mockFetch();
  const result = await handleTelegramDocumentImport(admin, 999, doc(), { botToken: 't', fetchImpl });
  assert.equal(result, 'not_linked');
  assert.equal(inserts.length, 0);
  assert.match(sent.at(-1), /not linked/);
});

test('import: webhook retry with same file_unique_id does not duplicate', async () => {
  const first = mockAdmin();
  const f1 = mockFetch();
  await handleTelegramDocumentImport(first.admin, 12345, doc(), { botToken: 't', fetchImpl: f1.fetchImpl });
  const savedDigest = first.inserts[0].row.digest;
  const retry = mockAdmin({ existing: { id: 'd1', digest: savedDigest } });
  const f2 = mockFetch();
  const result = await handleTelegramDocumentImport(retry.admin, 12345, doc(), {
    botToken: 't',
    fetchImpl: f2.fetchImpl,
  });
  assert.equal(result, 'already_imported');
  assert.equal(retry.inserts.length, 0);
  assert.match(f2.sent.at(-1), /Already imported/);
});

test('import: non-export txt replied plainly, nothing saved', async () => {
  const { admin, inserts } = mockAdmin();
  const { fetchImpl, sent } = mockFetch('just some random notes\nnothing here');
  const result = await handleTelegramDocumentImport(admin, 12345, doc(), { botToken: 't', fetchImpl });
  assert.equal(result, 'not_export');
  assert.equal(inserts.length, 0);
  assert.match(sent.at(-1), /No WhatsApp messages recognised/);
});

test('summary format: urgent quotes, trust labels, topics, materials, cap', () => {
  const digest = {
    groupName: 'CPE 31',
    stats: { totalMessages: 999, senderCount: 40 },
    urgent: [{ quote: 'venue changed', label: 'likely', sender: 'Rep' }],
    announcements: [{ quote: 'venue changed', label: 'likely', sender: 'Rep', urgent: true }],
    topics: [{ topic: 'MTH101', messageCount: 50 }],
    materials: [{ kind: 'pdf', name: 'notes.pdf' }],
  };
  const text = formatDigestSummary(digest, { saved: true, historyUrl: 'https://x/history' });
  assert.match(text, /Messages: 999/);
  assert.match(text, /"venue changed" — Rep · likely/);
  assert.match(text, /MTH101 \(50 messages\)/);
  assert.match(text, /Recent materials \(1\)/);
  assert.match(text, /notes\.pdf/);
  assert.ok(text.length <= 3900);
});

test('wiring: webhook handles document + /help, secret check stays first', () => {
  const route = fs.readFileSync('src/app/api/telegram/webhook/route.ts', 'utf8');
  assert.ok(route.indexOf('x-telegram-bot-api-secret-token') < route.indexOf('message.document'));
  assert.match(route, /handleTelegramDocumentImport/);
  assert.match(route, /TELEGRAM_IMPORT_HELP/);
});
