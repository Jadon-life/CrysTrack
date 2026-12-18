import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sortDump, resolveDumpTimezone, type DumpCorrection } from '@/lib/dump-sorter';
import { dumpProposalRow } from '@/lib/dump-proposal-row';
import { modelWeights, stateFromRow, stateToRow } from '@/lib/dump-shadow';

// Dump brain v1. Requires migration 0026_dump_brain.sql to be applied through
// the approved hosted-migration gate; until then this returns a clear 503
// instead of pretending the dump was saved.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

// The shadow proposal is never shown to the user.
function stripShadow<T extends { extracted?: Record<string, unknown> | null }>(item: T): T {
  if (!item?.extracted || !('shadow' in item.extracted)) return item;
  const extracted = { ...item.extracted };
  delete extracted.shadow;
  return { ...item, extracted };
}

const createSchema = z
  .object({
    text: z.string().trim().min(1).max(10000),
    idempotencyKey: z.string().uuid().optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
    capturedAt: z.string().datetime().optional(),
    source: z.enum(['manual_dump', 'whatsapp_export', 'share', 'voice']).default('manual_dump'),
  })
  .strict();

function unavailable() {
  return NextResponse.json(
    { error: 'Dump brain storage is not set up yet. Your text was not saved; use manual entry for now.' },
    { status: 503, ...noStore },
  );
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase
    .from('dump_items')
    .select('*, dumps(verified_proposals)')
    .eq('user_id', user.id)
    .in('status', ['proposed', 'needs_review'])
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return unavailable();
  // Inbox/history surface: recent dumps with every item's fate, so nothing
  // dumped disappears into a popup and is forgotten.
  if (new URL(request.url).searchParams.get('view') === 'history') {
    const { data: dumps, error: dumpsError } = await supabase
      .from('dumps').select('*').eq('user_id', user.id)
      .order('created_at', { ascending: false }).limit(50);
    if (dumpsError) return unavailable();
    const ids = (dumps ?? []).map((d) => d.id);
    const { data: historyItems } = ids.length
      ? await supabase.from('dump_items').select('*').eq('user_id', user.id).in('dump_id', ids).order('position')
      : { data: [] };
    const byDump = new Map<string, unknown[]>();
    for (const item of historyItems ?? []) {
      const list = byDump.get(item.dump_id) ?? [];
      list.push(stripShadow(item));
      byDump.set(item.dump_id, list);
    }
    const counts = { waiting: 0, confirmed: 0, dismissed: 0 };
    for (const item of historyItems ?? []) {
      if (item.status === 'confirmed') counts.confirmed += 1;
      else if (item.status === 'dismissed') counts.dismissed += 1;
      else counts.waiting += 1;
    }
    return NextResponse.json(
      { dumps: (dumps ?? []).map((d) => ({ ...d, items: byDump.get(d.id) ?? [] })), counts },
      noStore,
    );
  }
  // Confirmed assignments without a firm date stay on the Watchlist.
  const { data: watchlist } = await supabase
    .from('dump_items').select('*').eq('user_id', user.id)
    .eq('status', 'confirmed').eq('created_record_type', 'dump_item_watchlist')
    .order('created_at', { ascending: false }).limit(50);
  return NextResponse.json({ items: (data ?? []).map(({ dumps, ...item }) => ({
    ...stripShadow(item), needsReclassification: (Array.isArray(dumps) ? dumps[0] : dumps)?.verified_proposals === false && !item.legacy_review_version,
  })), watchlist: (watchlist ?? []).map(stripShadow) }, noStore);
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, ...noStore });
  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner !== null && replayOwner !== user.id) return NextResponse.json({ error: 'Offline workspace account changed' }, { status: 403, ...noStore });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Dump some text first.' }, { status: 400 });
  const { text, idempotencyKey, source, capturedAt } = parsed.data;
  const receivedAt = new Date();
  const captureTime = capturedAt ? new Date(capturedAt) : receivedAt;
  if (!Number.isFinite(captureTime.getTime()) || captureTime.getTime() > receivedAt.getTime() + 300_000) {
    return NextResponse.json({ error: 'Check the capture time on your device.' }, { status: 400, ...noStore });
  }
  if (idempotencyKey) {
    const { data: original, error } = await supabase.from('dumps').select('*')
      .eq('user_id', user.id).eq('idempotency_key', idempotencyKey).eq('verified_proposals', false).maybeSingle();
    if (error) return unavailable();
    if (original) {
      if (original.raw_text !== text || original.source !== source
        || (original.captured_at && (!capturedAt || Date.parse(original.captured_at) !== captureTime.getTime()))
        || (original.capture_timezone && original.capture_timezone !== parsed.data.timezone)) {
        return NextResponse.json({ error: 'This capture changed. Open the original card in Dump.' }, { status: 409, ...noStore });
      }
      const { data: waiting, error: waitingError } = await supabase.from('dump_items').select('*')
        .eq('user_id', user.id).eq('dump_id', original.id)
        .in('status', ['proposed', 'needs_review']).order('position');
      if (waitingError) return unavailable();
      if (!waiting?.length) {
        const { count, error: countError } = await supabase.from('dump_items').select('id', { count: 'exact', head: true })
          .eq('user_id', user.id).eq('dump_id', original.id);
        if (countError) return unavailable();
        if (!count) return NextResponse.json({ error: 'The original capture was preserved, but its review cards are missing. Keep this capture for recovery.' }, { status: 409, ...noStore });
      }
      return NextResponse.json({
        dump: original, replayed: true,
        items: (waiting ?? []).map(item => ({
          ...stripShadow(item), needsReclassification: !item.legacy_review_version,
        })),
      }, noStore);
    }
  }
  let trustedWriter: ReturnType<typeof createAdminClient>;
  try {
    trustedWriter = createAdminClient();
  } catch {
    return unavailable();
  }

  // Personal correction memory: past corrected cards adapt similar-fashion
  // dumps immediately. Private to this user; failure here never blocks sorting.
  let corrections: DumpCorrection[] = [];
  const { data: correctionRows } = await supabase
    .from('dump_corrections')
    .select('proposed_type,corrected_type,proposed,corrected,created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(200);
  if (correctionRows) {
    corrections = correctionRows
      .filter((r) => typeof r.proposed?.rawSegment === 'string')
      .map((r) => ({
        rawSegment: r.proposed.rawSegment as string,
        proposedType: r.proposed_type,
        correctedType: r.corrected_type,
        proposed: r.proposed,
        corrected: r.corrected,
        createdAt: r.created_at,
      }));
  }
  // Automatic shadow comparison (Emmanuel, 2026-12-16): the live model's
  // proposal is shown; the shadow candidate sorts the same dump quietly
  // and is scored later against the user's confirm/correction. Shadow
  // failures never block dumping. State is strictly per user_id.
  let shadowState = stateFromRow(null, user.id);
  try {
    const { data: stateRow } = await supabase
      .from('dump_model_state').select('*').eq('user_id', user.id).maybeSingle();
    if (stateRow?.verified_scores) {
      shadowState = stateFromRow(stateRow, user.id);
    } else {
      await trustedWriter.from('dump_model_state').upsert({
        ...stateToRow(shadowState), verified_scores: true,
      }, { onConflict: 'user_id' });
    }
  } catch { /* shadow storage not set up yet — live sorting continues */ }
  // Manual relative dates mean the calendar day at capture, not UTC midnight.
  // Do not overwrite the owner's saved home or scheduling timezone.
  const { data: profile } = await supabase.from('profiles').select('timezone,scheduling_timezone').eq('user_id', user.id).maybeSingle();
  const timezone = resolveDumpTimezone(parsed.data.timezone, profile?.scheduling_timezone, profile?.timezone);
  const liveWeights = modelWeights(shadowState.liveVersion) ?? undefined;
  const proposals = sortDump(text, captureTime, corrections, { model: liveWeights, timezone });
  const shadowProposals = shadowState.status === 'shadowing' && shadowState.shadowVersion
    ? sortDump(text, captureTime, corrections, { model: modelWeights(shadowState.shadowVersion) ?? undefined, timezone })
    : null;
  const rows = proposals.map((p, position) => {
    const sp = shadowProposals?.[position] ?? null;
    const row = dumpProposalRow(p);
    return {
      ...row,
      position,
      extracted: {
        ...row.extracted,
        // Hidden shadow proposal: scored on confirm, stripped from responses.
        shadow: sp ? {
          liveVersion: shadowState.liveVersion, shadowVersion: shadowState.shadowVersion,
          proposal: {
            type: sp.type, title: sp.title, amount: sp.amount, currency: sp.currency,
            courseCode: sp.courseCode, date: sp.date, dateCertainty: sp.dateCertainty,
            confidence: sp.confidence, category: sp.category, frequency: sp.frequency,
            weekday: sp.weekday, counterparty: sp.counterparty, debtKind: sp.debtKind,
            direction: sp.direction, wealthCategory: sp.wealthCategory, venue: sp.venue,
            durationHours: sp.durationHours,
          },
        } : null,
      },
    };
  });
  const { data, error } = await trustedWriter.rpc('dump_capture_classified', {
    p_owner: user.id,
    p_request_id: idempotencyKey ?? null, p_text: text, p_source: source,
    p_captured_at: capturedAt ?? null, p_timezone: parsed.data.timezone ?? null, p_proposals: rows,
  });
  if (error?.code === 'PT409') return NextResponse.json({ error: 'This capture changed or its original review cards are unavailable.' }, { status: 409, ...noStore });
  if (error?.code === '22023') return NextResponse.json({ error: 'Could not create review cards for this capture.' }, { status: 400, ...noStore });
  if (error || !data?.dump) return unavailable();
  if (data.replayed) return NextResponse.json({ ...data, items: data.items.map(stripShadow) }, noStore);
  return NextResponse.json(
    { dump: data.dump, items: data.items.map(stripShadow), model: { live: shadowState.liveVersion, shadow: shadowState.shadowVersion, status: shadowState.status } },
    { status: 201, ...noStore },
  );
}
