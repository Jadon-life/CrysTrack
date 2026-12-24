import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await supabase.from('telegram_connections').select('chat_id, username, first_name, is_active, connected_at').eq('user_id', user.id).maybeSingle();
  if (error) return NextResponse.json({ error: 'Telegram status unavailable.' }, { status: 500 });
  const connected = Boolean(data?.is_active);
  return NextResponse.json({
    connected,
    canConnect: Boolean(process.env.TELEGRAM_BOT_USERNAME && process.env.TELEGRAM_BOT_TOKEN),
    deliveryReady: connected && Boolean(process.env.TELEGRAM_BOT_TOKEN) && /^[1-9]\d*$/.test(String(data?.chat_id || '')),
    connection: connected && data ? { username: data.username, first_name: data.first_name, connected_at: data.connected_at, is_active: true } : null,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function DELETE() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { error } = await supabase.from('telegram_connections').update({ is_active: false }).eq('user_id', user.id);
  if (error) return NextResponse.json({ error: 'Telegram status unavailable.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
