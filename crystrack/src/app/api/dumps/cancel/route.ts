import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

const schema = z.object({ itemIds: z.array(z.string().uuid()).min(1).max(500) }).strict();
const headers = { 'Cache-Control': 'private, no-store' };

// Cancel is not confirmation or correction feedback. Only pending items
// belonging to this authenticated user may transition to dismissed.
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid dump cancellation.' }, { status: 400, headers });
  const itemIds = [...new Set(parsed.data.itemIds)];
  const { error } = await supabase.rpc('dump_items_cancel', { p_ids: itemIds });
  if (error?.code === 'PT404') return NextResponse.json({ error: 'Review item not found.' }, { status: 404, headers });
  if (error?.code === 'PT409') return NextResponse.json({ error: 'An item has already been filed. Refresh the review before cancelling.' }, { status: 409, headers });
  if (error) return NextResponse.json({ error: 'Could not cancel the dump. Please retry.' }, { status: 503, headers });
  return NextResponse.json({ cancelled: true }, { headers });
}
