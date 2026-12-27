import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const [{ data: targets }, { data: entries }] = await Promise.all([
    supabase.from('finance_targets').select('*').eq('user_id', user.id).eq('status', 'active'),
    supabase.from('money_entries').select('*').is('deleted_at', null).eq('user_id', user.id).order('date', { ascending: false }).limit(20),
  ]);

  return NextResponse.json({ targets: targets || [], entries: entries || [] });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json();
  const { data: entry, error } = await supabase
    .from('money_entries')
    .insert({ ...body, user_id: user.id })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // The money_entries database trigger already applies the target delta.
  // Do not increment the same goal again in this compatibility endpoint.
  return NextResponse.json(entry);
}
