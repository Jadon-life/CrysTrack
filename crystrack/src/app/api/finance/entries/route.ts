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

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid money entry' }, { status: 400 });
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

  // Optional receipt ID for every flow kind. Replays return the real
  // persisted entry; clients cannot pass shard values or create a second
  // entry (or a second target adjustment) for the same submission. This
  // is what makes offline outbox replay safe for money.
  const parsedRequest = body.requestId == null ? null : z.string().uuid().safeParse(body.requestId);
  if (parsedRequest && !parsedRequest.success) return NextResponse.json({ error: 'Invalid entry submission ID' }, { status: 400 });
  const expenseId = parsedRequest?.success ? parsedRequest.data : null;
  const targetId: string | null = body.targetId || null;
  const category = body.category || (flowKind === 'saving' || flowKind === 'savings_release' ? 'Savings' : null);
  const replay = async () => {
    const { data: existing, error: readError } = await supabase.from('money_entries').select('*').eq('id', expenseId!).eq('user_id', user.id).maybeSingle();
    if (readError) return NextResponse.json({ error: 'Could not verify this entry submission' }, { status: 503 });
    if (!existing) return null;
    // Decimal text comparison only: no rounding or financial arithmetic is added.
    const decimalKey = (value: unknown) => String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    const same = existing.type === storageTypeFor(flowKind) && (existing.flow_kind || existing.type) === flowKind &&
      decimalKey(existing.amount) === decimalKey(amount) && existing.source === (body.source || null) &&
      existing.category === category && existing.note === (body.note || null) && existing.target_id === targetId &&
      (!body.date || new Date(existing.date).getTime() === new Date(body.date).getTime());
    return same ? NextResponse.json(existing) : NextResponse.json({ error: 'This entry submission changed. Start a new entry.' }, { status: 409 });
  };
  if (expenseId) { const existing = await replay(); if (existing) return existing; }

  if (flowKind === 'savings_release') {
    const { data: savingsEntries, error: savingsError } = await supabase
      .from('money_entries')
      .select('amount, type, flow_kind')
      .eq('user_id', user.id);

    if (savingsError) return NextResponse.json({ error: 'Could not verify your savings balance' }, { status: 503 });

    const savedBalance = (savingsEntries || []).reduce((sum: number, item: any) => {
      const kind = String(item.flow_kind || item.type || '');
      const value = Number(item.amount || 0);
      if (kind === 'saving') return sum + value;
      if (kind === 'savings_release') return sum - value;
      return sum;
    }, 0);

    if (amount > savedBalance) {
      return NextResponse.json({ error: 'Release amount exceeds your recorded savings balance' }, { status: 400 });
    }
  }

  if (targetId) {
    const { data: target } = await supabase
      .from('finance_targets')
      .select('id, current_amount')
      .eq('id', targetId)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (!target) return NextResponse.json({ error: 'Savings target not found' }, { status: 404 });
    if (flowKind === 'savings_release' && Number(target.current_amount || 0) < amount) {
      return NextResponse.json({ error: 'Release amount exceeds this target balance' }, { status: 400 });
    }
  }

  const { data: entry, error } = await supabase
    .from('money_entries')
    .insert({
      ...(expenseId ? { id: expenseId } : {}),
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

  if (error?.code === '23505' && expenseId) {
    const existing = await replay();
    return existing || NextResponse.json({ error: 'Entry submission is unavailable' }, { status: 409 });
  }
  if (error) return NextResponse.json({ error: 'Could not save the money entry' }, { status: 503 });

  if (targetId && (flowKind === 'saving' || flowKind === 'savings_release')) {
    const delta = flowKind === 'saving' ? amount : -amount;
    const { error: targetError } = await supabase.rpc('adjust_target', {
      target_uuid: targetId,
      amount_delta: delta,
    });

    if (targetError) {
      await supabase.from('money_entries').delete().eq('id', entry.id).eq('user_id', user.id);
      return NextResponse.json({ error: 'Could not update the linked savings target' }, { status: 500 });
    }
  }

  const availableImpact =
    flowKind === 'income' || flowKind === 'savings_release'
      ? amount
      : flowKind === 'expense' || flowKind === 'saving'
        ? -amount
        : 0;

  await supabase.from('activity_events').insert({
    user_id: user.id,
    type: 'finance_entry',
    entity_type: 'finance',
    entity_id: entry.id,
    metadata_json: {
      title: entry.source || entry.category || `${flowKind} entry`,
      amount: availableImpact,
      type: flowKind,
    },
  });

  return NextResponse.json(entry, { status: 201 });
}
