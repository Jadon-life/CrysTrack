import { interpret } from '@/lib/dump/decide';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sortDump, resolveDumpTimezone, type DumpCorrection } from '@/lib/dump-sorter';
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
    capturedAt: z.string().datetime().optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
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
    .select('*')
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
  return NextResponse.json({ items: (data ?? []).map(stripShadow), watchlist: (watchlist ?? []).map(stripShadow) }, noStore);
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner !== null && replayOwner !== user.id) {
    return NextResponse.json({error:'Offline account changed.'},{status:403});
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Dump some text first.' }, { status: 400 });
  const { text, idempotencyKey, source } = parsed.data;

  // A received parent may survive an interrupted batch insert. A sorted
  // capture (including a legitimate zero-action result) must never be refiled.
  let interrupted: {id:string;created_at:string} | undefined;
  if (idempotencyKey) {
    const { data: existing, error } = await supabase
      .from('dumps')
      .select('*')
      .eq('user_id', user.id)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (error) return unavailable();
    if (existing) {
      if (existing.raw_text !== text || existing.source !== source) {
        return NextResponse.json({error:'This capture ID already has different content.'},{status:409,...noStore});
      }
      const { data: items, error: itemsError } = await supabase
        .from('dump_items')
        .select('*')
        .eq('dump_id', existing.id)
        .eq('user_id', user.id)
        .order('position');
      if (itemsError || !items) return unavailable();
      // Check all statuses, since an empty pending list can mean every
      // item was already confirmed or dismissed before the retry.
      if (existing.status !== 'received' || items.length) {
        const pending = items.filter(row => row.status === 'proposed' || row.status === 'needs_review');
        return NextResponse.json({ dump: existing, items: pending.map(stripShadow), replayed: true }, noStore);
      }
      interrupted = existing;
    }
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
    shadowState = stateFromRow(stateRow ?? null, user.id);
    if (!stateRow) {
      await supabase.from('dump_model_state').upsert(stateToRow(shadowState), { onConflict: 'user_id' });
    }
  } catch { /* shadow storage not set up yet — live sorting continues */ }
  const now = new Date(parsed.data.capturedAt ?? interrupted?.created_at ?? Date.now());
  // Manual relative dates mean the calendar day at capture, not UTC midnight.
  // Do not overwrite the owner's saved home or scheduling timezone.
  const { data: profile } = await supabase.from('profiles').select('timezone,scheduling_timezone').eq('user_id', user.id).maybeSingle();
  const timezone = resolveDumpTimezone(parsed.data.timezone, profile?.scheduling_timezone, profile?.timezone);
  const liveWeights = modelWeights(shadowState.liveVersion) ?? undefined;
  const semantic = process.env.DUMP_LEGACY_PARSER !== '1'
    ? interpret(text, now, corrections, { model: liveWeights, timezone }) : null;
  const proposals = semantic?.cards ?? sortDump(text, now, corrections, { model: liveWeights, timezone });
  const shadowProposals = shadowState.status === 'shadowing' && shadowState.shadowVersion
    ? (semantic ? interpret(text, now, corrections, {model:modelWeights(shadowState.shadowVersion) ?? undefined, timezone}).cards
      : sortDump(text, now, corrections, { model: modelWeights(shadowState.shadowVersion) ?? undefined, timezone }))
    : null;
  const { data: dump, error: dumpError } = interrupted ? {data:interrupted, error:null} : await supabase
    .from('dumps')
    .insert({ user_id: user.id, raw_text: text, source, idempotency_key: idempotencyKey ?? null,
      status: proposals.length ? 'received' : 'sorted' })
    .select('*')
    .single();
  if (dumpError || !dump) return unavailable();

  const notice = semantic?.held.join(' ') || (proposals.length ? undefined : 'Saved in history. No action to confirm.');
  if (interrupted && !proposals.length) return unavailable();
  if (!proposals.length) return NextResponse.json({ dump, items: [], notice }, noStore);
  const rows = proposals.map((p, position) => {
    const sp = shadowProposals?.[position] ?? null;
    return {
    dump_id: dump.id,
    user_id: user.id,
    position,
    raw_segment: p.raw,
    proposed_type: p.type,
    title: p.title,
    amount: p.amount,
    currency: p.currency,
    course_code: p.courseCode,
    event_date: p.date,
    date_certainty: p.dateCertainty,
    confidence: p.confidence,
    reasons: p.reasons,
    extracted: {
      dateRole: p.dateRole, needsReview: p.needsReview, confidenceLabel: p.confidenceLabel, amountApproximate: p.amountApproximate,
      category: p.category, frequency: p.frequency, weekday: p.weekday, counterparty: p.counterparty, debtKind: p.debtKind,
      direction: p.direction, wealthCategory: p.wealthCategory, venue: p.venue, durationHours: p.durationHours,
      question: p.question, semantic: semantic ? {...semantic.cards[position].semantic, model:shadowState.liveVersion} : undefined,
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
    status: p.needsReview ? 'needs_review' : 'proposed',
    };
  });
  const { data: items, error: itemsError } = await supabase.from('dump_items').insert(rows).select('*');
  // UNIQUE(dump_id,position) makes concurrent recovery all-or-nothing.
  // A losing insert retries against the original cards, never a new parent.
  if (itemsError) return unavailable();
  const {error: markError} = await supabase.from('dumps').update({status:'sorted'})
    .eq('id', dump.id).eq('user_id',user.id).eq('status','received');
  if (markError) return unavailable();
  return NextResponse.json(
    { dump: {...dump,status:'sorted'}, notice, items: (items ?? []).map(stripShadow), model: { live: shadowState.liveVersion, shadow: shadowState.shadowVersion, status: shadowState.status } },
    { status: 201, ...noStore },
  );
}
