import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';

export async function DELETE(_request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data: goal, error: lookupError } = await supabase
    .from('goals')
    .select('id, title')
    .eq('id', params.id)
    .eq('user_id', user.id)
    .maybeSingle();

  if (lookupError) return NextResponse.json({ error: lookupError.message }, { status: 500 });
  if (!goal) return NextResponse.json({ error: 'Goal not found' }, { status: 404 });

  const { error: deleteError } = await supabase
    .from('goals')
    .delete()
    .eq('id', goal.id)
    .eq('user_id', user.id);
  if (deleteError) return NextResponse.json({ error: deleteError.message }, { status: 500 });

  const cleanup = await Promise.all([
    supabase.from('reminders').delete().eq('user_id', user.id).eq('entity_type', 'goal').eq('entity_id', goal.id),
    // Keep historical check-in events. The FK removes private check-in details.
  ]);
  const cleanupWarning = cleanup.some((result) => Boolean(result.error));
  if (cleanupWarning) console.error('Goal deleted, but related non-FK cleanup was incomplete.');

  return NextResponse.json({ ok: true, deletedId: goal.id, cleanupWarning });
}

export async function PATCH(request:Request, props:{params:Promise<{id:string}>}) {
  const client=await createClient();
  const {data:{user}}=await client.auth.getUser();
  if(!user) return NextResponse.json({error:'Unauthorized'},{status:401});
  const input=z.object({title:z.string().trim().min(1).max(255),revision:z.number().int().nonnegative(),
    done:z.boolean()}).strict().safeParse(await request.json().catch(()=>null));
  if(!input.success) return NextResponse.json({error:'Review the details.'},{status:400});
  const {title,revision}=input.data;
  const {data,error}=await client.rpc('set_goal_details',{p_id:(await props.params).id,p_revision:revision,p_title:title,p_done:input.data.done});
  if(error) return NextResponse.json({error:'Check the details or refresh to see the latest version.'},{status:error.code==='22023'?400:409});
  return NextResponse.json(data);
}
