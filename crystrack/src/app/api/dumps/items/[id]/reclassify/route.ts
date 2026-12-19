import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { sortDump, resolveDumpTimezone } from '@/lib/dump-sorter';
import { dumpProposalRow } from '@/lib/dump-proposal-row';

const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, ...noStore });

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return fail(400, 'Invalid item.');
  const reader = await createClient();
  const { data: { user }, error: authError } = await reader.auth.getUser();
  if (authError || !user) return fail(401, 'Unauthorized');
  const { data: item, error: readError } = await reader.from('dump_items')
    .select('raw_segment,status,dump_id')
    .eq('id', id.data).eq('user_id', user.id).maybeSingle();
  if (readError) return fail(503, 'Could not load the original reading. Please retry.');
  if (!item) return fail(404, 'Item not found.');
  if (!['proposed', 'needs_review'].includes(item.status)) return fail(409, 'This item is no longer pending.');
  const { data: capture, error: captureError } = await reader.from('dumps')
    .select('raw_text,created_at,captured_at,capture_timezone')
    .eq('id', item.dump_id).eq('user_id', user.id).maybeSingle();
  if (captureError || !capture) return fail(503, 'Could not load the original capture. Please retry.');

  const { data: profile } = await reader.from('profiles').select('timezone,scheduling_timezone').eq('user_id', user.id).maybeSingle();
  const time = new Date(capture.captured_at ?? capture.created_at);
  const timezone = resolveDumpTimezone(capture.capture_timezone, profile?.scheduling_timezone, profile?.timezone);
  // Classify the original capture rather than using the stored client proposal as input.
  const matches = sortDump(capture.raw_text, time, [], { timezone }).filter(proposal => proposal.raw === item.raw_segment);
  if (matches.length !== 1) return fail(409, 'The original text could not be matched to this card safely. This card is still pending.');

  try {
    const { data, error } = await createAdminClient().rpc('dump_reclassify_pending', {
      p_owner: user.id, p_item_id: id.data, p_proposal: dumpProposalRow(matches[0]),
    });
    if (error?.code === 'PT404') return fail(404, 'Item not found.');
    if (error?.code === 'PT409') return fail(409, error.message);
    if (!data?.item || error) return fail(503, 'Could not refresh the reading. The existing card was kept.');
    const extracted = { ...data.item.extracted };
    delete extracted.shadow;
    return NextResponse.json({ item: { ...data.item, extracted }, replayed: data.replayed }, noStore);
  } catch {
    return fail(503, 'Could not refresh the reading. Please retry this card.');
  }
}
