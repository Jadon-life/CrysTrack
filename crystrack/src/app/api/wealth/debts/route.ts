import { submitCommitment } from '@/lib/wealth-commitment-server';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner!==null && replayOwner!==user.id) return NextResponse.json({error:'Account changed.'},{status:403});
  const body = await request.json().catch(() => null);
  if (!body || (body.currency != null && body.currency!=='NGN')) return NextResponse.json({error:'Invalid request.'},{status:400});
  const kind = String(body.kind || '');
  const counterparty = String(body.counterparty || '').trim();
  const amount = Number(body.amount);

  if (!['receivable', 'liability'].includes(kind)) {
    return NextResponse.json({ error: 'Debt kind must be receivable or liability' }, { status: 400 });
  }
  if (!counterparty) return NextResponse.json({ error: 'Name is required' }, { status: 400 });
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'Amount must be greater than zero' }, { status: 400 });
  }

  if (body.movement !== undefined && !['existing','new'].includes(body.movement)) {
    return NextResponse.json({ error: 'Specify whether money changed hands.' }, { status: 400 });
  }
  return submitCommitment(supabase, body.requestId, body.movement === 'existing' ? 'declare' : 'borrow_lend',
    { kind, counterparty, amount, due: body.dueDate || null, note: body.note || null });
}

export async function PATCH(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner!==null && replayOwner!==user.id) return NextResponse.json({error:'Account changed.'},{status:403});
  const body = await request.json().catch(() => null);
  if (!body || (body.currency != null && body.currency!=='NGN')) return NextResponse.json({error:'Invalid request.'},{status:400});
  const debtId = String(body.debtId || '');
  const amount = Number(body.amount);

  if (!debtId) return NextResponse.json({ error: 'Debt id is required' }, { status: 400 });
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'Repayment amount must be greater than zero' }, { status: 400 });
  }

  return submitCommitment(supabase, body.requestId, 'repay', { id: debtId, amount });
}
