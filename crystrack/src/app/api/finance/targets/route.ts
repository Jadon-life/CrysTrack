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

  // The invoker view detaches ledger links and deletes atomically.
  const { data, error } = await supabase.from('savings_goal_removals').delete()
    .eq('user_id', user.id).eq('id', id.data).select('id').maybeSingle();
  if (error) {
    // The trigger compares DATE with the owner's local day. Preserve that
    // civil date even if the server or browser is already on another day.
    if ((['P0001', '23514'].includes(error.code) && error.message === 'Protected savings target')
      || (error.code === 'P0001' && /\blocked\b/i.test(error.message))) {
      const { data: target } = await supabase.from('finance_targets').select('locked_until')
        .eq('user_id', user.id).eq('id', id.data).maybeSingle();
      const day = target?.locked_until;
      const until = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
        ? ' until ' + day + ' in your saved timezone' : '';
      return NextResponse.json({ error: `This savings goal is locked${until}. Try again after it unlocks.` }, { status: 409 });
    }
    if (error.code === 'PT409') {
      return NextResponse.json({ error: 'Change the Spend & Save destination before deleting this goal.' }, { status: 409 });
    }
    if (['23503', '23514', '42501'].includes(error.code)) {
      return NextResponse.json({ error: 'This goal is protected or still linked. Check your savings settings and entries.' }, { status: 409 });
    }
    return NextResponse.json({ error: 'Could not delete this savings goal.' }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Savings goal not found. Refresh your goals.' }, { status: 404 });
  return NextResponse.json({ deleted: data.id });
}
