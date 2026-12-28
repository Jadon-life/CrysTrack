import { entryOrigin, matchesOrigin } from '@/lib/entry-origin';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const amount = z.union([z.string(), z.number()])
  .transform((value) => String(value))
  .refine((value) => /^(0|[1-9]\d*)(\.\d{1,2})?$/.test(value) && Number(value) > 0, {
    message: 'Enter a valid positive amount with at most two decimal places.',
  });

const requestSchema = z.object({
  targetId: z.string().uuid(),
  amount,
  requestId: z.string().uuid(),
  origin: entryOrigin.nullish(),
}).strict();

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const replayOwner = request.headers.get('X-CrysTrack-Offline-Owner');
  if (replayOwner!==null && replayOwner!==user.id) return NextResponse.json({error:'Account changed.'},{status:403});
  const body = await request.json().catch(() => null);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success || !matchesOrigin(parsed.data.origin,parsed.data.amount)) {
    return NextResponse.json({ error: 'Choose a goal and enter a valid allocation amount.' }, { status: 400 });
  }

  const { data, error } = await supabase.rpc('submit_savings_allocation', {
    p_origin:parsed.data.origin ?? null,
    p_target_id: parsed.data.targetId,
    p_amount: parsed.data.amount,
    p_request_id: parsed.data.requestId,
  });

  if (error) {
    const status = error.code === 'PT400' ? 400
      : error.code === 'PT404' ? 404
        : error.code === 'PT409' ? 409
          : error.code === '42501' ? 403 : 500;
    const message = status < 500 ? error.message : 'Could not allocate General savings. No money was moved.';
    return NextResponse.json({ error: message }, { status });
  }

  return NextResponse.json(data, { status: data?.replayed ? 200 : 201 });
}
