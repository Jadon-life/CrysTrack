import { matchesOrigin } from '@/lib/entry-origin';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const VALID_FLOW_KINDS = new Set([
  'income',
  'expense',
  'saving',
  'savings_release',
  'transfer',
]);

function storageTypeFor(flowKind: string) {
  if (flowKind === 'savings_release') return 'transfer';
  return flowKind;
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner !== null && replayOwner !== user.id) {
    return NextResponse.json({error:'Offline account changed.'},{status:403});
  }

  const body = await request.json().catch(() => null);
  if (!body || (body.currency!=null && body.currency!=='NGN') || !matchesOrigin(body.origin,body.amount) || !['number','string'].includes(typeof body.amount) ||
      !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(body.amount))) {
    return NextResponse.json({ error: 'Enter an exact amount with up to two decimal places.' }, { status: 400 });
  }
  const amount = Number(body.amount);
  const requested = String(body.flowKind || body.type || '');
  const flowKind = requested === 'transfer' ? 'transfer' : requested;

  if (!VALID_FLOW_KINDS.has(flowKind)) {
    return NextResponse.json({ error: 'Invalid money entry type' }, { status: 400 });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'Amount must be greater than zero' }, { status: 400 });
  }

  // The ledger guards check releases under the owner lock. A client-side
  // sum here was capped by PostgREST and rejected legitimate retries.
  const category = body.category || (flowKind === 'saving' || flowKind === 'savings_release' ? 'Savings' : null);

  // Required receipt ID for every flow kind. Replays return the real
  // persisted entry; clients cannot pass shard values or create a second
  // entry (or a second target adjustment) for the same submission. This
  // is what makes offline outbox replay safe for money.
  const parsedRequest = z.string().uuid().safeParse(body.requestId);
  if (!parsedRequest.success) return NextResponse.json({ error: 'Invalid entry submission ID' }, { status: 400 });
  const expenseId = parsedRequest.data;
  const targetId: string | null = body.targetId || null;
  const replay = async () => {
    const { data: existing, error: readError } = await supabase.from('money_entries').select('*').eq('id', expenseId!).eq('user_id', user.id).maybeSingle();
    if (readError) return NextResponse.json({ error: 'Could not verify this entry submission' }, { status: 503 });
    if (!existing) return null;
    // Decimal text comparison only: no rounding or financial arithmetic is added.
    const decimalKey = (value: unknown) => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    const same = (existing.entry_origin?.currency ?? null)===(body.origin?.currency ?? null) &&
      (existing.entry_origin?.amount ?? null)===(body.origin?.amount ?? null) &&
      (existing.entry_origin?.rate ?? null)===(body.origin?.rate ?? null) && existing.type === storageTypeFor(flowKind) && (existing.flow_kind || existing.type) === flowKind &&
      decimalKey(existing.amount) === decimalKey(amount) && existing.source === (body.source || null) &&
      existing.category === category && existing.note === (body.note || null) && existing.target_id === targetId &&
      (!body.date || new Date(existing.date).getTime() === new Date(body.date).getTime());
    return same ? NextResponse.json(existing) : NextResponse.json({ error: 'This entry submission changed. Start a new entry.' }, { status: 409 });
  };
  if (expenseId) { const existing = await replay(); if (existing) return existing; }

  if (targetId) {
    const { data: target } = await supabase
      .from('finance_targets')
      .select('id, current_amount')
      .eq('id', targetId)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (!target) return NextResponse.json({ error: 'Savings target not found' }, { status: 404 });
  }

  const { data: entry, error } = await supabase
    .from('money_entries')
    .insert({
      id:expenseId,
      entry_origin:body.origin ?? null,
      user_id: user.id,
      type: storageTypeFor(flowKind),
      flow_kind: flowKind,
      amount,
      date: body.date || new Date().toISOString(),
      source: body.source || null,
      category,
      note: body.note || null,
      target_id: targetId,
    })
    .select()
    .single();

  if (error && expenseId) {
    const existing = await replay();
    if (existing) return existing;
    if (error.code === '23505') return NextResponse.json({ error: 'Entry submission is unavailable' }, { status: 409 });
  }
  if (error?.code === '23514') return NextResponse.json({
    error: flowKind === 'savings_release' ? 'Check the available balance and lock on the selected savings goal or General savings.' : 'Check the amount, entry date and account.',
  }, { status: 409 });
  if (error) return NextResponse.json({ error: 'Could not confirm this entry. Retry the same submission.' }, { status: 500 });

  // The money_entries database triggers own target-balance deltas and finance
  // activity events. Mirroring either write here applies the same contribution
  // twice (and creates duplicate activity rows).
  return NextResponse.json(entry, { status: 201 });
}
