import type { DailySnapshot } from './daily-streak';

export function shift(day:string, by:number) {
  const d=new Date(day+'T12:00Z');
  d.setUTCDate(d.getUTCDate()+by);
  return d.toISOString().slice(0,10);
}
export type Fact={id:string; kind:string; day:string};
export function activityYear(today:string, snapshots:DailySnapshot[], facts:Fact[]) {
  const seen=new Set<string>();
  const history=new Map(snapshots.map(s=>[s.date,s]));
  const days=Array.from({length:365},(_,i)=>{
    const day=shift(today,i-364);
    const snapshot=history.get(day);
    const verified=snapshot?.evidence==='verified';
    const counts:Record<string,number>={};
    if(verified) {
      const completed=new Set(snapshot.outcomes.filter(o=>o.status==='completed').map(o=>o.routineId));
      if(completed.size) counts.routines=completed.size;
    }
    return {day,verified,counts,total:0};
  });
  const index=new Map(days.map(d=>[d.day,d]));
  for(const f of facts){
    const d=index.get(f.day), key=f.kind+':'+f.id;
    if(!d||seen.has(key)) continue;
    seen.add(key);
    d.counts[f.kind]=(d.counts[f.kind]||0)+1;
  }
  let total=0,active=0,current=0,best=0;
  for(const d of days){
    d.total=Object.values(d.counts).reduce((a,b)=>a+b,0);
    total+=d.total;
    if(d.total){active++;current++;best=Math.max(best,current);}
    else if(d.day!==today) current=0;
  }
  return {days,total,active,current,best};
}
export function habit(today:string,id:string,snapshots:DailySnapshot[]){
  let current=0,best=0,done=0,missed=0;
  const byDay=new Map(snapshots.map(s=>[s.date,s]));
  const days=Array.from({length:365},(_,i)=>{
    const day=shift(today,i-364), s=byDay.get(day);
    const status=s?.evidence!=='verified'?'unknown':s.outcomes.find(o=>o.routineId===id)?.status??'off';
    if(status==='completed'){done++;current++;best=Math.max(current,best);}
    else if(status==='unknown') current=0;
    else if(status==='missed'||(status==='pending'&&day<today)){current=0;missed++;return {day,status:'missed'};}
    return {day,status};
  });
  return {days,current,best,rate:done+missed?Math.round(100*done/(done+missed)):null};
}
