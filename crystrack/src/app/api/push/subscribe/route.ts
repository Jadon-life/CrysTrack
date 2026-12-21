import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { isSupportedPushEndpoint, validPushKeys } from '@/lib/push-subscription';

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const endpoint = new URL(request.url).searchParams.get('endpoint') || '';
  if (!endpoint) return NextResponse.json({ error: 'Endpoint is required' }, { status: 400 });

  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('is_active, last_seen_at')
    .eq('user_id', user.id)
    .eq('endpoint', endpoint)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ active: Boolean(data?.is_active), lastSeenAt: data?.last_seen_at || null, ownerId: user.id });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const endpoint = String(body.endpoint || '');
  const keys = body.keys || {};
  if (!isSupportedPushEndpoint(endpoint) || !validPushKeys(keys)) return NextResponse.json({ error: 'Invalid push subscription' }, { status: 400 });

  const { data, error } = await supabase
    .from('push_subscriptions')
    .upsert({
      user_id: user.id,
      endpoint,
      keys_p256dh: keys.p256dh,
      keys_auth: keys.auth,
      is_active: true,
      last_seen_at: new Date().toISOString(),
      device_label: request.headers.get('user-agent')?.slice(0, 255) || 'Browser',
    }, { onConflict: 'endpoint' })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, active: Boolean(data?.is_active), ownerId: user.id });
}

export async function DELETE(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const endpoint = String(body.endpoint || '');
  if (!endpoint) return NextResponse.json({ error: 'Endpoint is required' }, { status: 400 });

  const { error } = await supabase
    .from('push_subscriptions')
    .update({ is_active: false, last_seen_at: new Date().toISOString() })
    .eq('user_id', user.id)
    .eq('endpoint', endpoint);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
