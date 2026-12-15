import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  buildDigestFromMessages,
  buildWhatsAppDigest,
  previousDigestEndIso,
  type WhatsAppMessage,
} from '@/lib/whatsapp-digest';
import { isZipBuffer, readWhatsAppZip } from '@/lib/whatsapp-zip';

// WhatsApp digest. POST a chat export (.txt or .zip, multipart) or paste
// text (JSON); get back urgent venue changes/cancellations, announcements
// with original quotes + trust labels, clustered topics and material
// pointers. The raw export is parsed in memory and NEVER stored; only the
// digest may be saved, and only once migration 0029_whatsapp_digests.sql
// is applied through the approved gate — until then the digest still
// returns with saved:false, honestly labelled.
//
// iPhone parity: iOS has no notification-listener API and Safari PWAs get
// no share target, so the iPhone path is this same digest via Export Chat
// (Without Media) -> Save to Files -> import here, or copy messages and
// paste them. Pasted plain lines (no export timestamps) are accepted as
// messages too, labelled source='paste' with narrower honest limits.
export const runtime = 'nodejs';

const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_TEXT_CHARS = 12 * 1024 * 1024;

const jsonSchema = z
  .object({
    text: z.string().min(1).max(MAX_TEXT_CHARS),
    groupName: z.string().trim().max(200).optional(),
    authoritativeSenders: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  })
  .strict();

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400, ...noStore });
}

/**
 * Plain pasted lines (copied messages from iPhone/Android share or copy):
 * "Sender: text" when a short sender prefix is present, else the line is
 * the message from an honestly-labelled unknown sender. Capped so a paste
 * cannot become a second raw-export channel.
 */
function pastedMessages(text: string): WhatsAppMessage[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 500)
    .map((line, index) => {
      const colon = line.indexOf(': ');
      const hasSender = colon > 0 && colon <= 60 && !/[.!?]/.test(line.slice(0, colon));
      return {
        index,
        at: null,
        atText: 'pasted',
        sender: hasSender ? line.slice(0, colon).trim() : 'Unknown sender',
        text: (hasSender ? line.slice(colon + 2) : line).slice(0, 2000),
        system: false,
      };
    });
}

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase
    .from('whatsapp_digests')
    .select('id, group_name, source_file_name, source, message_count, urgent_count, announcement_count, digest, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(10);
  if (error) {
    // Migration not applied yet: digesting still works, history does not.
    return NextResponse.json({ digests: [], storageReady: false }, noStore);
  }
  return NextResponse.json({ digests: data ?? [], storageReady: true }, noStore);
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let text = '';
  let groupName: string | null = null;
  let sourceFileName: string | null = null;
  let authoritativeSenders: string[] = [];
  let zipMaterialNames: string[] = [];
  let source: 'export' | 'paste' = 'export';

  const contentType = request.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) return badRequest('Choose a WhatsApp export file (.txt or .zip) first.');
      if (file.size === 0) return badRequest('That file is empty.');
      if (file.size > MAX_UPLOAD_BYTES) {
        return badRequest('That export is too large. Export without media, or a shorter period.');
      }
      sourceFileName = file.name.slice(0, 255);
      const groupField = form.get('groupName');
      if (typeof groupField === 'string' && groupField.trim()) groupName = groupField.trim().slice(0, 200);
      const trustedField = form.get('authoritativeSenders');
      if (typeof trustedField === 'string' && trustedField.trim()) {
        authoritativeSenders = trustedField.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
      }
      const buf = Buffer.from(await file.arrayBuffer());
      if (isZipBuffer(buf) || /\.zip$/i.test(file.name)) {
        const zip = readWhatsAppZip(buf);
        text = zip.text;
        zipMaterialNames = zip.materialNames;
        if (!groupName) {
          // WhatsApp names exports like "WhatsApp Chat with CPE 100 Level.zip"
          const m = /whatsapp chat with (.+?)(?:\.zip)?$/i.exec(file.name);
          if (m) groupName = m[1].trim();
        }
      } else if (/\.txt$/i.test(file.name) || file.type.startsWith('text/')) {
        text = buf.toString('utf8');
        if (!groupName) {
          const m = /whatsapp chat with (.+?)(?:\.txt)?$/i.exec(file.name);
          if (m) groupName = m[1].trim();
        }
      } else {
        return badRequest('Only WhatsApp export files work here: .txt, or the .zip WhatsApp gives you.');
      }
    } else {
      const body: unknown = await request.json().catch(() => null);
      const parsed = jsonSchema.safeParse(body);
      if (!parsed.success) return badRequest('Paste the exported chat text, or upload the .txt/.zip file.');
      text = parsed.data.text;
      groupName = parsed.data.groupName ?? null;
      authoritativeSenders = parsed.data.authoritativeSenders ?? [];
      source = 'paste';
    }
  } catch (reason) {
    return badRequest(reason instanceof Error ? reason.message : 'That export could not be read.');
  }

  if (!text.trim()) return badRequest('That export had no chat text in it.');
  let sinceIso: string | null = null;
  if (groupName) {
    const { data: previous } = await supabase
      .from('whatsapp_digests')
      .select('digest')
      .eq('user_id', user.id)
      .eq('group_name', groupName)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    sinceIso = previousDigestEndIso(previous?.digest);
  }
  let digest = buildWhatsAppDigest(text, { groupName, authoritativeSenders, zipMaterialNames, source, sinceIso });
  if (digest.stats.totalMessages === 0 && source === 'paste') {
    // Copied plain messages (the iPhone share/copy path) carry no export
    // timestamps. Digest them as pasted lines instead of rejecting.
    digest = buildDigestFromMessages(pastedMessages(text), {
      groupName,
      authoritativeSenders,
      source: 'paste',
      sinceIso,
    });
  }
  if (digest.stats.totalMessages === 0) {
    return badRequest(
      'No WhatsApp messages recognised in that file. In WhatsApp: group → ⋮ → More → Export chat → Without media.',
    );
  }

  // Save the digest only (never the raw export). If migration 0029 is not
  // applied yet, say so plainly instead of pretending it saved.
  let saved = false;
  let savedId: string | null = null;
  const { data: row, error: saveError } = await supabase
    .from('whatsapp_digests')
    .insert({
      user_id: user.id,
      group_name: digest.groupName,
      source_file_name: sourceFileName,
      source,
      message_count: digest.stats.totalMessages,
      urgent_count: digest.urgent.length,
      announcement_count: digest.announcements.length,
      digest,
    })
    .select('id')
    .single();
  if (!saveError && row) {
    saved = true;
    savedId = row.id;
  }

  return NextResponse.json(
    {
      digest,
      saved,
      savedId,
      saveNote: saved
        ? 'Digest saved to History. The raw export was not stored.'
        : 'Digest ready, but not saved yet — WhatsApp digest storage is not set up on the server. The raw export was not stored.',
    },
    { status: 201, ...noStore },
  );
}

/** Delete one saved digest. Owner-scoped in the query and by RLS. */
export async function DELETE(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return badRequest('Which digest?');
  const { data, error } = await supabase
    .from('whatsapp_digests')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)
    .select('id')
    .maybeSingle();
  if (error) {
    return NextResponse.json(
      { error: 'WhatsApp digest storage is not set up on the server yet.' },
      { status: 503, ...noStore },
    );
  }
  if (!data) return NextResponse.json({ error: 'Digest not found.' }, { status: 404, ...noStore });
  return NextResponse.json({ deleted: true, id: data.id }, noStore);
}
