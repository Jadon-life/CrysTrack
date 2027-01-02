import { createClient } from '@/lib/supabase/server';
import { activityYear, shift, type Fact } from '@/lib/activity';
import { dayInTimezone } from '@/lib/today-progress';
import { dailyContext, dailyWindow, dailyFailure } from '@/lib/daily-records-server';
import { NextResponse } from 'next/server';
export async function GET(request: Request) {
 const client = await createClient();
 const {data:{user}} = await client.auth.getUser();
 if (!user) return NextResponse.json({error:'Unauthorized'},{status:401});
 try {
  const params = new URL(request.url).searchParams;
  if(params.has('activity')){
    const {day,timezone}=await dailyContext(client);
    const start=shift(day,-364);
    const {snapshots}=await dailyWindow(client,start,day);
    const facts:Fact[]=[];
    await Promise.all(['recurring_tasks','assignments','goals','goal_checkins'].map(async table=>{
      const column=table==='recurring_tasks'?'task_completed_at':table==='goal_checkins'?'created_at':'completed_at';
      const extra=table==='goal_checkins'?',goal_id,occurrence_key':table==='goals'?',status':'';
      for(let offset=0;;offset+=500){
        const {data,error}=await client.from(table).select('id,'+column+extra).eq('user_id',user.id)
          .gte(column,shift(start,-1)).order('id').range(offset,offset+499);
        if(error) throw error;
        for(const row of (data??[]) as any[]){
          if(table==='goals'&&row.status!=='completed') continue;
          facts.push({day:dayInTimezone(timezone,new Date(row[column])).dateKey,
            kind:table==='recurring_tasks'?'tasks':table==='goal_checkins'?'check-ins':table,
            id:row.occurrence_key?row.goal_id+':'+row.occurrence_key:row.id});
        }
        if(!data||data.length<500) break;
      }
    }));
    return NextResponse.json(activityYear(day,snapshots,facts),{headers:{'Cache-Control':'private, no-store'}});
  }
  const data = await dailyWindow(client,params.get('from') || '',params.get('to') || '');
  return NextResponse.json({snapshots:data.snapshots,context:data.context},{headers:{'Cache-Control':'private, no-store'}});
 } catch(error) { return dailyFailure(error,'read-daily-window'); }
}
