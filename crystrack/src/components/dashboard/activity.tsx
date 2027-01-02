'use client';

import {useEffect,useState,useRef} from 'react';
import {fetcher} from '@/lib/api';
import {habit,shift,type activityYear} from '@/lib/activity';
import {routineOnDay} from '@/lib/calendar-date';
import type {DailySnapshot} from '@/lib/daily-streak';
import {useAuth} from '@/components/layout/auth-provider';

const date=(key:string)=>new Date(key+'T12:00Z');
const label=(key:string)=>date(key).toLocaleDateString('en-GB',{dateStyle:'full',timeZone:'UTC'});
const weekday=(key:string)=>(date(key).getUTCDay()+6)%7;
const week=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
type Year=ReturnType<typeof activityYear>;

export function useHistoryWindow(today:string,annual=false){
  const {user}=useAuth();
  const key=user?.id+'-'+today;
  const [result,setResult]=useState<{key:string;days?:Year['days'];year?:Year;snapshots?:DailySnapshot[]}>();
  useEffect(()=>{
    if(!today||!user) return;
    let sequence=0;
    const read=()=>{
      const version=++sequence;
      const query=annual?'activity=year':'from='+shift(today,-364)+'&to='+today;
      fetcher('/api/daily-records?'+query).then(data=>{
        if(sequence===version) setResult({key,year:data.days?data:undefined,snapshots:data.snapshots});
      }).catch(()=>{if(sequence===version)setResult({key});});
    };
    read();
    window.addEventListener('crystrack-activity-updated',read);
    return ()=>{sequence++;window.removeEventListener('crystrack-activity-updated',read);};
  },[key,today,annual,user]);
  return result?.key===key?result:undefined;
}

export function AnnualActivity({today}:{today:string}){
  const result=useHistoryWindow(today,true);
  const year=result?.year;
  const scroll=useRef<HTMLDivElement>(null);
  const [selected,select]=useState(364);
  const visible=!!year;
  useEffect(()=>{if(scroll.current) scroll.current.scrollLeft=scroll.current.scrollWidth;},[visible,today]);
  if(!year) return <p className="sub">{result?'Activity history unavailable':'Loading activity…'}</p>;
  const offset=weekday(year.days[0].day);
  const picked=year.days[selected];
  const detail=(d:Year['days'][number])=>[label(d.day),d.verified||d.total?d.total+(d.total===1?' activity':' activities'):'',...Object.entries(d.counts).map(([k,v])=>v+' '+k),!d.verified?'Incomplete history':''].filter(Boolean).join(' · ');
  return <section className="panel annual" aria-label="Activity over the last 365 days">
    <h2>Activity <small>Last 365 days</small></h2>
    <div className="annual-stats">{Object.entries({'Completed':year.total,'Active days':year.active,'Current streak':year.current,'Longest streak':year.best}).map(([k,v])=><span key={k}><strong>{v}</strong>{k}</span>)}</div>
    <div className="year-scroll" ref={scroll}><div className="year-grid">
      {week.map((name,i)=><small key={name} style={{gridRow:i+2,gridColumn:1}}>{i%2===0?name:''}</small>)}
      {year.days.map((d,i)=>{
        const col=2+Math.floor((offset+i)/7);
        return <div key={d.day} style={{display:'contents'}}>
          {d.day.endsWith('-01')&&i<354&&<small style={{gridColumn:col,gridRow:1}}>{date(d.day).toLocaleString('en-GB',{month:'short',timeZone:'UTC'})}</small>}
          <button className={'cell tone'+(d.total?Math.min(d.total,4):d.verified?0:'X')} style={{gridColumn:col,gridRow:2+(offset+i)%7}}
            aria-label={detail(d)} aria-pressed={selected===i} tabIndex={selected===i?0:-1}
            onKeyDown={e=>{const step=({ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1} as Record<string,number>)[e.key];if(step){e.preventDefault();scroll.current?.querySelectorAll('button')[i+step]?.focus();}}}
            onFocus={()=>select(i)} onMouseEnter={()=>select(i)} onClick={()=>select(i)}/>
        </div>;
      })}
    </div></div>
    <div className="year-key">Unavailable <i className="toneX"/> Less {[0,1,2,3,4].map(n=><i key={n} className={'tone'+n}/>)} More</div>
    <p className="sub" aria-live="polite">{detail(picked)}</p>
  </section>;
}

export function RoutineStats({task,today,snapshots}:{task:any;today:string;snapshots?:DailySnapshot[]}){
  const schedules=task.task_schedules||[];
  if(!today||task.task_date||task.task_undated||!schedules.length) return null;
  const start=shift(today,-weekday(today));
  const stats=habit(today,task.id,snapshots??[]);
  const days=week.map((name,i)=>{
    const day=shift(start,i);
    const scheduled=schedules.some((s:any)=>routineOnDay(s,day,date(day).getUTCDay(),task.scheduling_timezone));
    const status=day>today?(scheduled?'future':'off'):stats.days.at(-1-(weekday(today)-i))?.status??'unknown';
    return {day,name,status};
  });
  const count=days.filter(d=>!['off','unknown'].includes(d.status)).length;
  return <details className="routine-stats">
    <summary><span>{schedules.length===7?'Every day':week.filter((_,i)=>schedules.some((s:any)=>s.weekday===(i+1)%7)).join(', ')} {task.preferred_time?.slice(0,5)} · {snapshots?'Streak: '+stats.current:'History unavailable'}</span>
      <span className="routine-week">{days.map(d=><span key={d.day} title={label(d.day)+' · '+d.status}>{d.name}<b aria-label={d.status} data-state={d.status}>{({completed:'✓',missed:'×',off:'–',pending:'○',future:'·',unknown:'?',skipped:'↷'} as Record<string,string>)[d.status]}</b></span>)}</span>
      {days.filter(d=>d.status==='completed').length} of {count} scheduled this week{days.some(d=>d.status==='unknown')?' · partial history':''}
    </summary>
    <p>Last 365 days · Longest verified streak {stats.best} · {stats.rate===null?'No settled days':stats.rate+'% completed'}</p>
    <p>Skips pause the streak. Missing evidence ends the verified run.</p>
    {stats.days.slice(-14).reverse().map(d=><div key={d.day}>{d.day} · {d.status}</div>)}
  </details>;
}
