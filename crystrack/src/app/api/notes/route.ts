import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';

// Searchable notes list (dump notes land here; migration 0027 file-only
// until the hosted gate). ?q= searches title/body.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const q = new URL(request.url).searchParams.get('q')?.trim().slice(0, 100);
  let query = supabase.from('notes').select('*').eq('user_id', user.id)
    .order('created_at', { ascending: false }).limit(100);
  if (q) query = query.or(`title.ilike.%${q.replace(/[%_]/g, '')}%,body.ilike.%${q.replace(/[%_]/g, '')}%`);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: 'Notes storage is not set up yet.' }, { status: 503, ...noStore });
  return NextResponse.json({ notes: data ?? [] }, noStore);
}
