import { createClient } from '@/lib/supabase/server';
import { dailyFailure } from '@/lib/daily-records-server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

export async function DELETE(_request: Request, props: {params: Promise<{taskId:string}>}) {
 const client = await createClient();
 const {data:{user}} = await client.auth.getUser();
 if (!user) return NextResponse.json({error:'Unauthorized'}, {status:401});
 try {
  const {taskId} = await props.params;
  z.string().uuid().parse(taskId);
  const {data,error} = await client.rpc('daily_retire_routine', {p_routine:taskId});
  if (error) throw error;
  return NextResponse.json(data);
 } catch (error) { return dailyFailure(error,'retire-routine'); }
}

export async function PATCH(request:Request, props:{params:Promise<{taskId:string}>}) {
  const client=await createClient();
  const {data:{user}}=await client.auth.getUser();
  if(!user) return NextResponse.json({error:'Unauthorized'},{status:401});
  const input=z.object({title:z.string().trim().min(1).max(255),revision:z.number().int().nonnegative(),
    date:z.string().date().nullable(),role:z.enum(['scheduled','deadline']).nullable()}).strict().safeParse(await request.json().catch(()=>null));
  if(!input.success) return NextResponse.json({error:'Review the details.'},{status:400});
  const {title,revision}=input.data;
  const {data,error}=await client.rpc('edit_task_details',{p_id:(await props.params).taskId,p_revision:revision,p_title:title,p_day:input.data.date,p_role:input.data.role});
  if(error) return NextResponse.json({error:'Check the details or refresh to see the latest version.'},{status:error.code==='22023'?400:409});
  return NextResponse.json(data);
}
