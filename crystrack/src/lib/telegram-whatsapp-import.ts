// WhatsApp export -> Telegram bot -> CrysTrack digest.
//
// The listener/MacroDroid route proved unreliable on Emmanuel's tablet, so
// the dependable path is manual export: WhatsApp group -> Export chat
// (Without media) -> send the .zip/.txt to the CrysTrack Telegram bot.
// Only a chat already linked to a CrysTrack account (telegram_connections,
// active) may import; the digest is saved for that user only. The raw
// export is parsed in memory and never stored — only the digest (short
// quotes, topics, material pointers) is saved, same as History import.
import { buildWhatsAppDigest, type WhatsAppDigest } from './whatsapp-digest';
import { isZipBuffer, readWhatsAppZip } from './whatsapp-zip';

/** Telegram bots can download files up to 20MB via getFile. */
export const TELEGRAM_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

export const TELEGRAM_IMPORT_HELP = [
  '📥 CrysTrack WhatsApp digest',
  '',
  'Send me a WhatsApp chat export and I will digest it for you:',
  '1. Open the WhatsApp group',
  '2. ⋮ → More → Export chat → Without media',
  '3. Share/send the .zip (or .txt) file here',
  '',
  'I reply with urgent items, announcements, topics and materials, and save the digest to CrysTrack History. The raw export is not stored.',
  'Export without media — it is smaller and faster. Files over 20MB cannot be downloaded by a Telegram bot.',
].join('\n');

export interface TelegramDocument {
  file_id?: string;
  file_unique_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export function classifyTelegramDocument(
  doc: TelegramDocument | null | undefined,
): { ok: true; kind: 'zip' | 'txt'; fileName: string } | { ok: false; reply: string } {
  if (!doc?.file_id) return { ok: false, reply: 'That file could not be read. Send the WhatsApp export .zip or .txt again.' };
  const fileName = (doc.file_name || '').trim();
  const isZip = /\.zip$/i.test(fileName) || doc.mime_type === 'application/zip';
  const isTxt = /\.txt$/i.test(fileName) || (doc.mime_type || '').startsWith('text/');
  if (!isZip && !isTxt) {
    return {
      ok: false,
      reply: 'Only WhatsApp export files work here: the .zip WhatsApp gives you, or its .txt. In WhatsApp: group → ⋮ → More → Export chat → Without media, then send that file here.',
    };
  }
  if (typeof doc.file_size === 'number' && doc.file_size > TELEGRAM_MAX_DOWNLOAD_BYTES) {
    return {
      ok: false,
      reply: 'That file is over 20MB, and Telegram bots cannot download files that large. Export the chat Without media (much smaller) and send it again.',
    };
  }
  return { ok: true, kind: isZip ? 'zip' : 'txt', fileName: fileName || (isZip ? 'chat.zip' : 'chat.txt') };
}

export function groupNameFromExportFileName(fileName: string): string | null {
  const m = /whatsapp chat with (.+?)(?:\.(?:zip|txt))?$/i.exec(fileName.trim());
  return m ? m[1].trim().slice(0, 200) : null;
}

/**
 * Dedupe marker stored in source_file_name: Telegram retries a webhook
 * update when it does not get a fast 200, and file_unique_id is stable
 * for the same file, so a retry finds the earlier digest instead of
 * saving a duplicate.
 */
export function telegramSourceFileName(fileName: string, fileUniqueId?: string): string {
  const base = fileName.slice(0, 200);
  if (!fileUniqueId) return base.slice(0, 255);
  return `${base} [tg:${fileUniqueId}]`.slice(0, 255);
}

const MAX_TELEGRAM_TEXT = 3900;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function formatDigestSummary(
  digest: WhatsAppDigest,
  opts: { saved: boolean; alreadyImported?: boolean; historyUrl?: string | null },
): string {
  const lines: string[] = [];
  lines.push(opts.alreadyImported ? '✅ Already imported — digest from before:' : '✅ CrysTrack digest ready');
  lines.push(`Group: ${digest.groupName || 'WhatsApp group'}`);
  lines.push(`Messages: ${digest.stats.totalMessages} · senders: ${digest.stats.senderCount}`);

  if (digest.urgent.length) {
    lines.push('', `🚨 Urgent (${digest.urgent.length})`);
    for (const a of digest.urgent.slice(0, 5)) {
      lines.push(`• "${clip(a.quote, 300)}" — ${a.label}${a.sender ? `, ${a.sender}` : ''}`);
    }
    if (digest.urgent.length > 5) lines.push(`+${digest.urgent.length - 5} more urgent in History.`);
  } else {
    lines.push('', '🚨 Urgent: none found.');
  }

  const rest = digest.announcements.filter((a) => !a.urgent);
  if (rest.length) {
    lines.push('', `📢 Announcements (${rest.length})`);
    for (const a of rest.slice(0, 5)) {
      lines.push(`• "${clip(a.quote, 220)}" — ${a.label}${a.sender ? `, ${a.sender}` : ''}`);
    }
    if (rest.length > 5) lines.push(`+${rest.length - 5} more in History.`);
  }

  if (digest.topics.length) {
    lines.push('', `💬 Topics: ${digest.topics.slice(0, 6).map((t) => `${t.topic} (${t.messageCount})`).join(' · ')}`);
  }
  if (digest.materials.length) {
    const names = digest.materials.slice(0, 6).map((m) => m.name || `${m.kind} shared`);
    lines.push(`📎 Materials (${digest.materials.length}): ${names.join(' · ')}`);
  }

  lines.push(
    '',
    opts.saved
      ? 'Saved to CrysTrack History. Raw export not stored.'
      : 'Digest ready, but saving to History failed — raw export not stored.',
  );
  if (opts.historyUrl) lines.push(`History: ${opts.historyUrl}`);
  const text = lines.join('\n');
  return text.length > MAX_TELEGRAM_TEXT ? `${text.slice(0, MAX_TELEGRAM_TEXT - 1)}…` : text;
}

// Minimal structural shape of the Supabase admin client used here.
type TelegramAdmin = { from(table: string): any };

export type TelegramImportResult =
  | 'imported'
  | 'already_imported'
  | 'not_linked'
  | 'rejected'
  | 'too_large'
  | 'not_export'
  | 'download_failed'
  | 'no_bot_token';

async function sendMessage(fetchImpl: typeof fetch, token: string, chatId: string | number, text: string) {
  try {
    await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
  } catch {
    // Reply is best-effort; the webhook still answers 200 so Telegram
    // does not retry and duplicate the import.
  }
}

export async function handleTelegramDocumentImport(
  admin: TelegramAdmin,
  chatId: string | number,
  doc: TelegramDocument,
  opts: { botToken?: string; historyUrl?: string | null; fetchImpl?: typeof fetch } = {},
): Promise<TelegramImportResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const token = opts.botToken ?? process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return 'no_bot_token';
  const reply = (text: string) => sendMessage(fetchImpl, token, chatId, text);

  const classified = classifyTelegramDocument(doc);
  if (!classified.ok) {
    await reply(classified.reply);
    return classified.reply.includes('20MB') ? 'too_large' : 'rejected';
  }

  const { data: connection } = await admin
    .from('telegram_connections')
    .select('user_id')
    .eq('chat_id', String(chatId))
    .eq('is_active', true)
    .maybeSingle();
  if (!connection?.user_id) {
    await reply(
      'This Telegram chat is not linked to CrysTrack yet. Open CrysTrack → Settings → Connect Telegram, then send the export here again.',
    );
    return 'not_linked';
  }
  const userId = connection.user_id as string;
  const sourceFileName = telegramSourceFileName(classified.fileName, doc.file_unique_id);

  // Webhook-retry dedupe: same file_unique_id already digested for this user.
  if (doc.file_unique_id) {
    const { data: existing } = await admin
      .from('whatsapp_digests')
      .select('id, digest')
      .eq('user_id', userId)
      .eq('source_file_name', sourceFileName)
      .maybeSingle();
    if (existing?.digest) {
      await reply(
        formatDigestSummary(existing.digest as WhatsAppDigest, {
          saved: true,
          alreadyImported: true,
          historyUrl: opts.historyUrl,
        }),
      );
      return 'already_imported';
    }
  }

  await reply('📥 Export received — digesting it now…');

  let buf: Buffer;
  try {
    const fileRes = await fetchImpl(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(doc.file_id!)}`,
    );
    const fileJson: any = await fileRes.json().catch(() => null);
    const filePath = fileJson?.result?.file_path;
    const fileSize = fileJson?.result?.file_size;
    if (!fileRes.ok || !filePath) throw new Error('getFile failed');
    if (typeof fileSize === 'number' && fileSize > TELEGRAM_MAX_DOWNLOAD_BYTES) {
      await reply(
        'That file is over 20MB, and Telegram bots cannot download files that large. Export the chat Without media and send it again.',
      );
      return 'too_large';
    }
    const dlRes = await fetchImpl(`https://api.telegram.org/file/bot${token}/${filePath}`);
    if (!dlRes.ok) throw new Error('download failed');
    buf = Buffer.from(await dlRes.arrayBuffer());
  } catch {
    await reply('CrysTrack could not download that file from Telegram. Send the export again.');
    return 'download_failed';
  }
  if (buf.length > TELEGRAM_MAX_DOWNLOAD_BYTES) {
    await reply(
      'That file is over 20MB, and Telegram bots cannot download files that large. Export the chat Without media and send it again.',
    );
    return 'too_large';
  }

  let text = '';
  let zipMaterialNames: string[] = [];
  try {
    if (isZipBuffer(buf) || classified.kind === 'zip') {
      const zip = readWhatsAppZip(buf);
      text = zip.text;
      zipMaterialNames = zip.materialNames;
    } else {
      text = buf.toString('utf8');
    }
  } catch (reason) {
    await reply(reason instanceof Error ? reason.message : 'That export could not be read. Export the chat again and retry.');
    return 'not_export';
  }

  const digest = buildWhatsAppDigest(text, {
    groupName: groupNameFromExportFileName(classified.fileName),
    zipMaterialNames,
    source: 'export',
  });
  if (digest.stats.totalMessages === 0) {
    await reply(
      'No WhatsApp messages recognised in that file. In WhatsApp: group → ⋮ → More → Export chat → Without media, then send the .zip here.',
    );
    return 'not_export';
  }

  const { error: saveError } = await admin.from('whatsapp_digests').insert({
    user_id: userId,
    group_name: digest.groupName,
    source_file_name: sourceFileName,
    source: 'export',
    message_count: digest.stats.totalMessages,
    urgent_count: digest.urgent.length,
    announcement_count: digest.announcements.length,
    digest,
  });

  await reply(formatDigestSummary(digest, { saved: !saveError, historyUrl: opts.historyUrl }));
  return 'imported';
}
