import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import {
  generateListenerToken,
  hashListenerToken,
  LISTENER_SCOPE,
  LISTENER_SYNC_PATH,
} from '@/lib/whatsapp-listener';

// Listener token management for the signed-in owner. The plaintext token is
// returned exactly once (at creation) and only its SHA-256 hash is stored.
// Listing never returns hashes (the column is not even granted to the
// authenticated role — see migration 0029). Until that migration is
// applied through the approved gate, these endpoints answer honestly with
// storageReady:false / 503 instead of pretending.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
const MAX_ACTIVE_TOKENS = 5;
const MAX_CREATES_PER_HOUR = 10;

const createSchema = z
  .object({
    name: z.string().trim().min(1).max(80).default('Android listener'),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

export async function GET() {
  const { supabase, user } = await requireUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase
    .from('whatsapp_listener_tokens')
    .select('id, name, scopes, created_at, last_used_at, expires_at, revoked_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) return NextResponse.json({ tokens: [], storageReady: false }, noStore);
  return NextResponse.json({ tokens: data ?? [], storageReady: true }, noStore);
}

export async function POST(request: Request) {
  const { supabase, user } = await requireUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body: unknown = await request.json().catch(() => ({}));
  const parsed = createSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: 'Give the token a short name.' }, { status: 400, ...noStore });
  }

  const now = Date.now();
  const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
  const [recentResult, activeResult] = await Promise.all([
    supabase
      .from('whatsapp_listener_tokens')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .gt('created_at', hourAgo),
    supabase
      .from('whatsapp_listener_tokens')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .is('revoked_at', null)
      .or(`expires_at.is.null,expires_at.gt.${new Date(now).toISOString()}`),
  ]);
  if (recentResult.error || activeResult.error) {
    return NextResponse.json(
      { error: 'Listener sync storage is not set up on the server yet.' },
      { status: 503, ...noStore },
    );
  }
  if ((recentResult.count ?? 0) >= MAX_CREATES_PER_HOUR) {
    return NextResponse.json(
      { error: 'Too many tokens created this hour. Wait a bit, or revoke an old one.' },
      { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '3600' } },
    );
  }
  if ((activeResult.count ?? 0) >= MAX_ACTIVE_TOKENS) {
    return NextResponse.json(
      { error: `You already have ${MAX_ACTIVE_TOKENS} active listener tokens. Revoke one first.` },
      { status: 409, ...noStore },
    );
  }

  const token = generateListenerToken();
  const expiresAt = parsed.data.expiresInDays
    ? new Date(now + parsed.data.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
    : null;
  const { data: row, error } = await supabase
    .from('whatsapp_listener_tokens')
    .insert({
      user_id: user.id,
      name: parsed.data.name,
      token_hash: hashListenerToken(token),
      scopes: [LISTENER_SCOPE],
      expires_at: expiresAt,
    })
    .select('id, name, scopes, created_at, expires_at')
    .single();
  if (error || !row) {
    console.error('whatsapp listener token create failed', { code: error?.code });
    return NextResponse.json(
      { error: 'Listener sync storage is not set up on the server yet.' },
      { status: 503, ...noStore },
    );
  }
  // Shown once. The endpoint is returned as a path; the UI prefixes the
  // current origin so the same build works on Vercel and the mirror.
  return NextResponse.json(
    { token, endpointPath: LISTENER_SYNC_PATH, record: row },
    { status: 201, ...noStore },
  );
}

export async function DELETE(request: Request) {
  const { supabase, user } = await requireUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Which token?' }, { status: 400, ...noStore });
  }
  const { data, error } = await supabase
    .from('whatsapp_listener_tokens')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
    .is('revoked_at', null)
    .select('id')
    .maybeSingle();
  if (error) {
    return NextResponse.json(
      { error: 'Listener sync storage is not set up on the server yet.' },
      { status: 503, ...noStore },
    );
  }
  if (!data) return NextResponse.json({ error: 'Token not found or already revoked.' }, { status: 404, ...noStore });
  return NextResponse.json({ revoked: true, id: data.id }, noStore);
}
