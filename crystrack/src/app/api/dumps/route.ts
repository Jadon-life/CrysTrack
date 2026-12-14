import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sortDump } from '@/lib/dump-sorter';

// Dump brain v1. Requires migration 0026_dump_brain.sql to be applied through
// the approved hosted-migration gate; until then this returns a clear 503
// instead of pretending the dump was saved.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

const createSchema = z
  .object({
    text: z.string().trim().min(1).max(10000),
    idempotencyKey: z.string().uuid().optional(),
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
      list.push(item);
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
  // Watchlist: confirmed dateless assignments stay visible, no invented date.
  const { data: watchlist } = await supabase
    .from('dump_items').select('*').eq('user_id', user.id)
    .eq('status', 'confirmed').eq('created_record_type', 'dump_item_watchlist')
    .order('created_at', { ascending: false }).limit(50);
  return NextResponse.json({ items: data ?? [], watchlist: watchlist ?? [] }, noStore);
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Dump some text first.' }, { status: 400 });
  const { text, idempotencyKey, source } = parsed.data;

  // Idempotent replay: same key returns the original dump + proposals.
  if (idempotencyKey) {
    const { data: existing, error } = await supabase
      .from('dumps')
      .select('*')
      .eq('user_id', user.id)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (error) return unavailable();
    if (existing) {
      const { data: items } = await supabase
        .from('dump_items')
        .select('*')
        .eq('dump_id', existing.id)
        .order('position');
      return NextResponse.json({ dump: existing, items: items ?? [], replayed: true }, noStore);
    }
  }

  const proposals = sortDump(text);
  const { data: dump, error: dumpError } = await supabase
    .from('dumps')
    .insert({ user_id: user.id, raw_text: text, source, idempotency_key: idempotencyKey ?? null })
    .select('*')
    .single();
  if (dumpError || !dump) return unavailable();

  const rows = proposals.map((p, position) => ({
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
      needsReview: p.needsReview, confidenceLabel: p.confidenceLabel, amountApproximate: p.amountApproximate,
      category: p.category, frequency: p.frequency, weekday: p.weekday, counterparty: p.counterparty, debtKind: p.debtKind,
      direction: p.direction, wealthCategory: p.wealthCategory,
    },
    status: p.needsReview ? 'needs_review' : 'proposed',
  }));
  const { data: items, error: itemsError } = await supabase.from('dump_items').insert(rows).select('*');
  if (itemsError) return unavailable();
  return NextResponse.json({ dump, items: items ?? [] }, { status: 201, ...noStore });
}
