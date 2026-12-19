import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { NextResponse } from 'next/server';
import { rollbackShadow, stateFromRow, stateToRow } from '@/lib/dump-shadow';

// Roll the live dump model back to the previous version (per user only).
// History is preserved, so rolling forward again stays possible.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data: row, error } = await supabase
    .from('dump_model_state').select('*').eq('user_id', user.id).maybeSingle();
  if (error || !row?.verified_scores) {
    return NextResponse.json({ error: 'No model state recorded yet.' }, { status: 404, ...noStore });
  }
  try {
    const rolled = rollbackShadow(stateFromRow(row, user.id));
    const { error: upsertError } = await createAdminClient()
      .from('dump_model_state').upsert({ ...stateToRow(rolled), verified_scores: true }, { onConflict: 'user_id' });
    if (upsertError) throw upsertError;
    return NextResponse.json(
      { live: rolled.liveVersion, reason: rolled.decisionReason },
      noStore,
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Rollback failed.' },
      { status: 400, ...noStore },
    );
  }
}
