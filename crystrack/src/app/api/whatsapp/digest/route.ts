import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { buildWhatsAppDigest } from '@/lib/whatsapp-digest';
import { isZipBuffer, readWhatsAppZip } from '@/lib/whatsapp-zip';

// WhatsApp digest v1. POST a chat export (.txt or .zip, multipart) or paste
// export text (JSON); get back urgent venue changes/cancellations,
// announcements with original quotes + trust labels, clustered topics and
// material pointers. The raw export is parsed in memory and NEVER stored;
// only the digest may be saved, and only once migration
// 0029_whatsapp_digests.sql is applied through the approved gate — until
// then the digest still returns with saved:false, honestly labelled.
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

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase
    .from('whatsapp_digests')
    .select('id, group_name, source_file_name, message_count, urgent_count, announcement_count, digest, created_at')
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
    }
  } catch (reason) {
    return badRequest(reason instanceof Error ? reason.message : 'That export could not be read.');
  }

  if (!text.trim()) return badRequest('That export had no chat text in it.');
  const digest = buildWhatsAppDigest(text, { groupName, authoritativeSenders, zipMaterialNames });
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
