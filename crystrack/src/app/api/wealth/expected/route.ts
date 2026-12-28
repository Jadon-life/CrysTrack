import { submitCommitment } from '@/lib/wealth-commitment-server';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

const DIRECTIONS = new Set(['income', 'expense']);
const FREQUENCIES = new Set(['one_off', 'weekly', 'monthly', 'quarterly', 'yearly', 'irregular']);

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner!==null && replayOwner!==user.id) return NextResponse.json({error:'Account changed.'},{status:403});
  const body = await request.json().catch(() => null);
  if (!body || (body.currency != null && body.currency!=='NGN')) return NextResponse.json({error:'Invalid request.'},{status:400});
  const title = String(body.title || '').trim();
  const direction = String(body.direction || '');
  const frequency = String(body.frequency || 'monthly');
  const amountMin = Number(body.amountMin);
  const amountMax = body.amountMax === '' || body.amountMax == null ? null : Number(body.amountMax);

  if (!title) return NextResponse.json({ error: 'Title is required' }, { status: 400 });
  if (!DIRECTIONS.has(direction)) return NextResponse.json({ error: 'Direction must be income or expense' }, { status: 400 });
  if (!FREQUENCIES.has(frequency)) return NextResponse.json({ error: 'Invalid frequency' }, { status: 400 });
  if (!Number.isFinite(amountMin) || amountMin <= 0) return NextResponse.json({ error: 'Minimum amount must be greater than zero' }, { status: 400 });
  if (amountMax != null && (!Number.isFinite(amountMax) || amountMax < amountMin)) {
    return NextResponse.json({ error: 'Maximum amount must be at least the minimum amount' }, { status: 400 });
  }

  return submitCommitment(supabase, body.requestId, 'plan', {
    direction, title, category: body.category || null, amount: amountMin, maximum: amountMax,
    frequency, due: body.expectedOn || null, timing: body.timingHint || null, note: body.note || null,
  });
}

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner!==null && replayOwner!==user.id) return NextResponse.json({error:'Account changed.'},{status:403});
  const body = await request.json().catch(() => null);
  if (!body || (body.currency != null && body.currency!=='NGN')) return NextResponse.json({error:'Invalid request.'},{status:400});
  const flowId = String(body.flowId || '');
  const action = String(body.action || 'confirm');

  if (!flowId) return NextResponse.json({ error: 'Expected-flow id is required' }, { status: 400 });

  if (action === 'confirm') {
    const actualAmount = Number(body.actualAmount);
    if (!Number.isFinite(actualAmount) || actualAmount <= 0) {
      return NextResponse.json({ error: 'Actual amount must be greater than zero' }, { status: 400 });
    }

    return submitCommitment(supabase, body.requestId, 'confirm', {id: flowId, amount: actualAmount});
  }

  if (action === 'pause' || action === 'resume') {
    const { data, error } = await supabase
      .from('wealth_expected_flows')
      .update({ status: action === 'pause' ? 'paused' : 'active' })
      .eq('id', flowId)
      .eq('user_id', user.id)
      .neq('status','completed')
      .select()
      .maybeSingle();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({error:'This forecast is no longer active.'},{status:409});
    return NextResponse.json(data);
  }

  return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
}
