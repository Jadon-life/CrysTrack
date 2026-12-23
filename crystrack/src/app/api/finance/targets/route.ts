import { createClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { NextResponse } from 'next/server';

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json();
  const title = String(body.title || '').trim();
  const targetAmount = Number(body.targetAmount);

  if (!title) return NextResponse.json({ error: 'Target name is required' }, { status: 400 });
  if (!Number.isFinite(targetAmount) || targetAmount <= 0) {
    return NextResponse.json({ error: 'Target amount must be greater than zero' }, { status: 400 });
  }

  const { data: target, error } = await supabase
    .from('finance_targets')
    .insert({
      user_id: user.id,
      title,
      target_amount: targetAmount,
      deadline: body.deadline || null,
      description: body.description || null,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(target, { status: 201 });
}

export async function DELETE(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = z.string().uuid().safeParse(new URL(request.url).searchParams.get('id'));
  if (!id.success) return NextResponse.json({ error: 'Invalid savings goal.' }, { status: 400 });

  // The target FK releases the link. The ledger is never edited by this endpoint.
  const { data, error } = await supabase.from('finance_targets').delete()
    .eq('user_id', user.id).eq('id', id.data).select('id').maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not delete this savings goal.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Savings goal not found. Refresh your goals.' }, { status: 404 });
  return NextResponse.json({ deleted: data.id });
}
