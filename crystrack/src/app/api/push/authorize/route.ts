import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { notificationChannels, notificationPolicy } from '@/lib/notification-policy';

export const dynamic = 'force-dynamic';
// The worker must not display old-account content after logout, even when all
// local storage/revocation operations failed. No reminder content is returned.
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const headers = { 'Cache-Control': 'no-store, private' };
  if (!user) return NextResponse.json({ enabled: false }, { status: 401, headers });
  const { data, error } = await supabase.from('user_preferences').select('reminder_defaults, default_reminder_channels').eq('user_id', user.id).maybeSingle();
  if (error) return NextResponse.json({ enabled: false }, { status: 503, headers });
  const enabled = notificationPolicy(data?.reminder_defaults?.notifications).enabled && notificationChannels(data?.default_reminder_channels).includes('push');
  return NextResponse.json({ enabled, ownerId: user.id }, { headers });
}
