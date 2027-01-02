import {POST as writeEntry} from './entries/route';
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

// Compatibility clients must supply a stable ID. A key generated on the
// server after every retry could silently duplicate a payment.
export async function POST(request: Request) {
  const body=await request.json().catch(()=>null);
  const payload={...body, requestId:body?.requestId ?? body?.id, flowKind:body?.flowKind ?? body?.flow_kind ?? body?.type,
    targetId:body?.targetId ?? body?.target_id};
  const response=await writeEntry(new Request(request.url,{method:'POST',headers:request.headers,body:JSON.stringify(payload)}));
  return response.status===201 ? NextResponse.json(await response.json()) : response;
}
