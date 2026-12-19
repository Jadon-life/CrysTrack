import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sourceMoneySchema } from '@/lib/wealth-source-money';

const flow = z.enum(['income', 'expense', 'saving', 'savings_release', 'transfer']);
const submission = z.object({
  flowKind: flow.optional(),
  type: flow.optional(),
  amount: z.union([z.string(), z.number()]).transform(String)
    .pipe(z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/)).refine(value => /[1-9]/.test(value)),
  requestId: z.string().uuid().nullish(),
  id: z.string().uuid().nullish(), // Legacy /api/finance submission ID.
  targetId: z.union([z.string().uuid(), z.literal('')]).nullish(),
  target_id: z.union([z.string().uuid(), z.literal('')]).nullish(),
  date: z.union([z.string().datetime({ offset: true }), z.string().date(), z.literal('')]).nullish(),
  source: z.string().max(255).nullish(),
  category: z.string().max(100).nullish(),
  note: z.string().max(10000).nullish(),
  sourceMoney: sourceMoneySchema.nullish(),
});

const noStore = { 'Cache-Control': 'private, no-store' };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return fail('Unauthorized', 401);
  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner !== null && replayOwner !== user.id) return fail('Offline workspace account changed', 403);

  const parsed = submission.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail('Invalid money entry. Check the amount and entry details.', 400);
  const body = parsed.data;
  const kind = body.flowKind ?? body.type;
  if (!kind) return fail('Invalid money entry type', 400);
  if ((body.id && body.requestId && body.id !== body.requestId) ||
      (body.target_id && body.targetId && body.target_id !== body.targetId)) return fail('Conflicting entry identifiers', 400);
  if ('sourceMoney' in body && !body.requestId && !body.id) return fail('A stable request ID is required for this entry.', 400);

  const { data, error } = 'sourceMoney' in body ? await supabase.rpc('wealth_currency_submit', {
    p_request_id: body.requestId ?? body.id,
    p_operation: 'entry',
    p_input: {
      flowKind: kind, amount: body.amount, date: body.date || null,
      source: body.source || null, category: body.category || null, note: body.note || null,
      targetId: body.targetId || body.target_id || null,
    },
    p_source_money: body.sourceMoney ?? null,
  }) : await supabase.rpc('finance_entry_submit', {
    p_request_id: body.requestId ?? body.id ?? null,
    p_flow: kind,
    p_amount: body.amount,
    p_date: body.date || null,
    p_source: body.source || null,
    p_category: body.category || null,
    p_note: body.note || null,
    p_target_id: body.targetId || body.target_id || null,
  });
  if (error) {
    if (error.code === 'PT409' || error.code === '23505') return fail('This entry submission changed or is unavailable.', 409);
    if (error.code === 'PT404') return fail('Savings target not found', 404);
    if (error.code === 'PT422') return fail('Release amount exceeds the recorded savings or target balance', 422);
    if (['22023', '22003', '22007', '22008', '22P02'].includes(error.code)) return fail('Invalid money entry', 400);
    return fail('Could not save the money entry', 503);
  }
  if (!data?.entry) return fail('Could not verify the money entry', 503);
  return NextResponse.json(data.entry, { status: data.replayed ? 200 : 201, headers: noStore });
}
