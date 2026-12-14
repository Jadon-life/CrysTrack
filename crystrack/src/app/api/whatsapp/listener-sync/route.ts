import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  bearerListenerToken,
  buildListenerDigests,
  hashListenerToken,
  listenerDedupeHash,
  parseListenerSyncBody,
  timestampPlausible,
  LISTENER_SCOPE,
  MAX_SYNC_BODY_BYTES,
  type ListenerMessage,
} from '@/lib/whatsapp-listener';
import { sendUrgentTelegramAlert } from '@/lib/whatsapp-telegram';

// Android listener sync. The phone captures SELECTED WhatsApp groups only
// (friends/family and unselected groups never leave the device) and posts
// batches here with a per-user, scoped, revocable bearer token.
//
//   - Only the token's SHA-256 hash is stored/looked up (migration 0029).
//   - The owner comes from the token row, never from the request body;
//     strict schema rejects any extra fields (including a forged user_id).
//   - Raw captured text is digested in memory and NOT stored; only the
//     digest + salted dedupe hashes persist. Urgency/false alarms are
//     re-judged server-side — the client's `urgent` flag is not trusted.
//   - Rate limiting, dedupe and digest insert are atomic in the
//     whatsapp_listener_ingest RPC (service_role only).
//   - 2xx tells the phone to clear those items from its queue, so an
//     all-duplicates retry is also 2xx. 401 = token dead (phone stops
//     retrying until settings change); 429 = back off, queue kept.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

function fail(error: string, status: number, extraHeaders: Record<string, string> = {}) {
  return NextResponse.json(
    { error },
    { status, headers: { 'Cache-Control': 'private, no-store', ...extraHeaders } },
  );
}

interface TokenRow {
  id: string;
  user_id: string;
  scopes: string[] | null;
  revoked_at: string | null;
  expires_at: string | null;
}

export async function POST(request: Request) {
  const token = bearerListenerToken(request.headers.get('authorization'));
  if (!token) return fail('Unauthorized', 401);

  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (declaredLength > MAX_SYNC_BODY_BYTES) return fail('Batch too large', 413);
  const raw = await request.text().catch(() => '');
  if (!raw || Buffer.byteLength(raw, 'utf8') > MAX_SYNC_BODY_BYTES) return fail('Batch too large or empty', 413);
  const now = Date.now();
  // Batch JSON from the listener app, or MacroDroid form/simple payload:
  // title={not_title}&text={notification} (form-encoded, quote-safe).
  const parsedData = parseListenerSyncBody(raw, request.headers.get('content-type'), now);
  if (!parsedData) return fail('Invalid sync batch', 400);
  const parsed = { data: parsedData };
  if (parsed.data.messages.some((m) => !timestampPlausible(m.timestamp_ms, now))) {
    return fail('Message timestamp out of range', 400);
  }

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    // Preview mode or missing service key: say so, keep the phone's queue.
    return fail('Listener sync is not configured on the server yet', 503);
  }

  const tokenHash = hashListenerToken(token);
  const { data: tokenRow, error: tokenError } = await admin
    .from('whatsapp_listener_tokens')
    .select('id, user_id, scopes, revoked_at, expires_at')
    .eq('token_hash', tokenHash)
    .maybeSingle<TokenRow>();
  if (tokenError) {
    // Most likely migration 0029 not applied yet. 503 (not 401) so the
    // phone keeps its queue and retries later instead of giving up.
    console.error('whatsapp listener token lookup failed', { code: tokenError.code });
    return fail('Listener sync storage is not set up on the server yet', 503);
  }
  if (
    !tokenRow ||
    tokenRow.revoked_at ||
    (tokenRow.expires_at && new Date(tokenRow.expires_at).getTime() <= now) ||
    !(tokenRow.scopes ?? []).includes(LISTENER_SCOPE)
  ) {
    return fail('Unauthorized', 401);
  }
  const userId = tokenRow.user_id;

  // Dedupe within the batch first (same announcement reposted by WhatsApp),
  // then against stored hashes. Hashes are salted with the owner id.
  const byHash = new Map<string, ListenerMessage>();
  for (const message of parsed.data.messages) {
    const hash = listenerDedupeHash(userId, message);
    if (!byHash.has(hash)) byHash.set(hash, message);
  }
  const batchDuplicates = parsed.data.messages.length - byHash.size;

  for (let attempt = 0; attempt < 2; attempt++) {
    const hashes = [...byHash.keys()];
    const { data: existing, error: existingError } = await admin
      .from('whatsapp_listener_dedupe')
      .select('dedupe_hash')
      .eq('user_id', userId)
      .in('dedupe_hash', hashes);
    if (existingError) {
      console.error('whatsapp listener dedupe lookup failed', { code: existingError.code });
      return fail('Listener sync storage is not set up on the server yet', 503);
    }
    const seen = new Set((existing ?? []).map((row) => row.dedupe_hash as string));
    const fresh = [...byHash.entries()].filter(([hash]) => !seen.has(hash));
    const duplicates = batchDuplicates + (byHash.size - fresh.length);
    if (fresh.length === 0) {
      return NextResponse.json(
        { accepted: 0, duplicates, digests: [], urgentTotal: 0, telegramSent: 0 },
        { status: 200, ...noStore },
      );
    }

    const groupDigests = buildListenerDigests(fresh.map(([, message]) => message));
    const { data: result, error: rpcError } = await admin.rpc('whatsapp_listener_ingest', {
      p_token_hash: tokenHash,
      p_dedupe_hashes: fresh.map(([hash]) => hash),
      p_digests: groupDigests.map(({ groupName, messageCount, digest }) => ({
        group_name: groupName,
        message_count: messageCount,
        urgent_count: digest.urgent.length,
        announcement_count: digest.announcements.length,
        digest,
      })),
      p_message_count: fresh.length,
    });
    if (rpcError) {
      console.error('whatsapp listener ingest failed', { code: rpcError.code });
      return fail('Listener sync could not be saved; queue kept for retry', 503);
    }
    const outcome = result as {
      ok?: boolean;
      reason?: string;
      retry_after_seconds?: number;
      digest_ids?: string[];
    } | null;
    if (outcome?.ok) {
      // Server-judged urgent items only; duplicates never reach here, so
      // retries cannot re-alert. Best-effort: failure never fails sync.
      const telegramSent = await sendUrgentTelegramAlert(
        admin,
        userId,
        groupDigests.flatMap(({ groupName, digest }) =>
          digest.urgent.map((announcement) => ({ groupName, announcement })),
        ),
      );
      return NextResponse.json(
        {
          accepted: fresh.length,
          duplicates,
          telegramSent,
          digests: groupDigests.map(({ groupName, messageCount, digest }, index) => ({
            id: outcome.digest_ids?.[index] ?? null,
            group: groupName,
            messages: messageCount,
            urgent: digest.urgent.length,
            announcements: digest.announcements.length,
          })),
          urgentTotal: groupDigests.reduce((sum, g) => sum + g.digest.urgent.length, 0),
        },
        { status: 201, ...noStore },
      );
    }
    if (outcome?.reason === 'duplicate_race' && attempt === 0) continue; // re-filter, retry once
    if (outcome?.reason === 'rate_limited') {
      const retryAfter = Math.max(1, Number(outcome.retry_after_seconds ?? 60));
      return fail('Too many sync batches; back off and retry', 429, {
        'Retry-After': String(retryAfter),
      });
    }
    if (outcome?.reason === 'invalid_token') return fail('Unauthorized', 401);
    return fail('Listener sync could not be saved; queue kept for retry', 503);
  }
  // Lost the dedupe race twice: everything is already stored by the other
  // sync, so the phone may safely clear its queue.
  return NextResponse.json(
    { accepted: 0, duplicates: parsed.data.messages.length, digests: [], urgentTotal: 0, telegramSent: 0 },
    { status: 200, ...noStore },
  );
}
