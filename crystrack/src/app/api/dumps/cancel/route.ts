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
  const { error } = await supabase.from('dump_items')
    .update({ status: 'dismissed', reviewed_at: new Date().toISOString() })
    .eq('user_id', user.id)
    .is('created_record_type', null)
    .in('id', itemIds)
    .in('status', ['proposed', 'needs_review']);
  if (error) return NextResponse.json({ error: 'Could not cancel the dump. Please retry.' }, { status: 503, headers });
  const {data: busy,error: checkError} = await supabase.from('dump_items').select('id')
    .eq('user_id',user.id).in('id',itemIds).like('created_record_type','filing-%').limit(1);
  if (checkError || busy?.length) return NextResponse.json({error:'Filing in progress. Refresh to check the remaining items.'},{status:409,headers});
  return NextResponse.json({ cancelled: true }, { headers });
}
