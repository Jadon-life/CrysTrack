import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sourceMoneySchema } from '@/lib/wealth-source-money';

const targetSchema = z.object({
  title: z.string().trim().min(1).max(255),
  targetAmount: z.union([z.string(), z.number()]).transform(String)
    .pipe(z.string().regex(/^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/)).refine(value => /[1-9]/.test(value)),
  deadline: z.union([z.string().date(), z.string().datetime({ offset: true }), z.literal('')]).nullish(),
  description: z.string().max(10000).nullish(),
  requestId: z.string().uuid().optional(),
  sourceMoney: sourceMoneySchema.nullish(),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const owner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (owner !== null && owner !== user.id) return NextResponse.json({ error: 'Offline workspace account changed' }, { status: 403 });
  const parsed = targetSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Check the target name, exact amount and date.' }, { status: 400 });
  const body = parsed.data;
  const title = body.title;
  const targetAmount = body.targetAmount;
  if ('sourceMoney' in body) {
    if (!body.requestId) return NextResponse.json({ error: 'A stable request ID is required for this savings goal.' }, { status: 400 });
    const { data, error } = await supabase.rpc('wealth_currency_submit', {
      p_request_id: body.requestId, p_operation: 'target',
      p_input: { title, targetAmount, deadline: body.deadline || null, description: body.description || null },
      p_source_money: body.sourceMoney ?? null,
    });
    if (error) return NextResponse.json({ error: 'Could not verify this savings goal. Retry the same submission.' },
      { status: error.code === 'PT409' || error.code === '23505' ? 409 : error.code?.startsWith('22') ? 400 : 503 });
    return NextResponse.json(data, { status: 201 });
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

  if (error) return NextResponse.json({ error: 'Could not save the savings goal.' }, { status: 503 });
  return NextResponse.json(target, { status: 201 });
}
