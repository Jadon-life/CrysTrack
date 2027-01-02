'use client';
import * as Dialog from '@radix-ui/react-dialog';
import { CalendarBlank, Clock, CaretLeft, CaretRight, X } from '@phosphor-icons/react';
import { useState } from 'react';
import { shift } from '@/lib/activity';
import { fetcher } from '@/lib/api';

const pad=(n:number)=>String(n).padStart(2,'0');
const asDate=(s:string)=>new Date(s+'T12:00Z');
const readable=(s:string)=>asDate(s).toLocaleString('en-GB',{day:'numeric',month:'short',weekday:'short',year:'numeric',timeZone:'UTC'});
const valid=(s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(+asDate(s))&&shift(s,0)===s;
const months=Array.from({length:12},(_,i)=>new Date(2024,i,1).toLocaleString('en',{month:'long'}));

export function MomentField(props:{
  type:'time'|'date'|'datetime-local'; value?:string|null; required?:boolean;
  onChange:(e:{target:{value:string}})=>void; id?:string; className?:string; 'aria-label'?:string;
  disabled?:boolean; min?:string; max?:string;
}){
  const {type,required,id,onChange}=props;
  const value=props.value||'';
  const [open,setOpen]=useState(false);
  const [today,setToday]=useState('');
  const [cursor,move]=useState('');
  const [day,setDay]=useState('');
  const [hour,H]=useState('');
  const [minute,M]=useState('');
  const [pm,P]=useState(false);
  const [error,setError]=useState('');
  const hasDate=type!=='time', hasTime=type!=='date';
  const time=type==='time'?value:value.split('T')[1];
  const clock=time?Number(time.slice(0,2)):'';
  const text=[hasDate&&value&&readable(value.slice(0,10)),time&&((Number(clock)%12||12)+time.slice(2,5)+(Number(clock)>=12?' PM':' AM'))].filter(Boolean).join(' · ');
  function change(next:boolean){
    setOpen(next);
    if(!next)return;
    const saved=hasDate?value.slice(0,10):'';
    move(saved);setDay(saved);setToday('');setError('');
    H(time?String(Number(clock)%12||12):'');M(time?.slice(3,5)||'');P(Number(clock)>=12);
    if(hasDate)fetcher('/api/daily-records/context').then(c=>{setToday(c.day);move(old=>old||c.day);}).catch(()=>setError('Calendar unavailable. Enter the date directly.'));
  }
  const allowed=(v:string)=>valid(v)&&(!props.min||v>=props.min)&&(!props.max||v<=props.max);
  function commit(v:string){onChange({target:{value:v}});setOpen(false);}
  function save(){
    if(hasDate&&!allowed(day))return setError('Enter a valid date as YYYY-MM-DD.');
    if(hasTime&&(!/^(0?[1-9]|1[012])$/.test(hour)||!/^([0-5]?\d)$/.test(minute)))return setError('Use hours 1–12 and minutes 00–59.');
    commit([hasDate&&day,hasTime&&pad(Number(hour)%12+(pm?12:0))+':'+pad(+minute)].filter(Boolean).join('T'));
  }
  const first=cursor.slice(0,7)+'-01';
  const month=Number(cursor.slice(5,7));
  const year=Number(cursor.slice(0,4));
  const navigate=(n:number)=>move(shift(first,n<0?-1:32));
  return <Dialog.Root open={open} onOpenChange={change}>
    <Dialog.Trigger type="button" id={id} aria-label={props['aria-label']} disabled={props.disabled} className="moment-trigger">
      {hasDate?<CalendarBlank/>:<Clock/>}{text||(hasDate?'Choose date':'Choose time')}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="moment-overlay"/>
      <Dialog.Content className="moment-panel" aria-describedby={undefined}>
        <header><Dialog.Title>{hasDate?(hasTime?'Date and time':'Choose date'):'Choose time'}</Dialog.Title><Dialog.Close type="button" aria-label="Close picker"><X/></Dialog.Close></header>
        {hasDate&&<>
          {cursor&&<>
            <div className="month-nav">
              <button type="button" aria-label="Previous month" onClick={()=>navigate(-1)}><CaretLeft/></button>
              <select aria-label="Month" value={month} onChange={e=>move(year+'-'+pad(+e.target.value)+'-01')}>{months.map((m,i)=><option key={m} value={i+1}>{m}</option>)}</select>
              <select aria-label="Year" value={year} onChange={e=>move(e.target.value+first.slice(4))}>{Array.from({length:101},(_,i)=><option key={i}>{year-50+i}</option>)}</select>
              <button type="button" aria-label="Next month" onClick={()=>navigate(1)}><CaretRight/></button>
            </div>
            <div className="month-days">
              {'MTWTFSS'.split('').map((w,i)=><small key={i}>{w}</small>)}
              {Array.from({length:42},(_,i)=>{
                const key=shift(first,i-(asDate(first).getUTCDay()+6)%7);
                return <button type="button" key={key} aria-label={readable(key)} aria-pressed={day===key} aria-current={key===today?'date':undefined}
                  disabled={!allowed(key)} data-adjacent={key.slice(0,7)!==first.slice(0,7)} tabIndex={cursor===key?0:-1}
                  onKeyDown={e=>{
                    const n=({ArrowRight:1,ArrowLeft:-1,ArrowDown:7,ArrowUp:-7} as Record<string,number>)[e.key];
                    if(n){e.preventDefault();const date=shift(key,n);move(date);requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('.month-days [tabindex="0"]')?.focus());}
                  }}
                  onClick={()=>{setDay(key);move(key);if(!hasTime)commit(key);}}>{+key.slice(-2)}</button>;
              })}
            </div>
          </>}
          {today&&<div className="moment-options">{['Today','Tomorrow','Next week'].map((t,i)=><button type="button" key={t} disabled={!allowed(shift(today,[0,1,7][i]))} onClick={()=>{const d=shift(today,[0,1,7][i]);setDay(d);move(d);if(!hasTime)commit(d);}}>{t}</button>)}</div>}
          <input aria-label="Date YYYY-MM-DD" placeholder="YYYY-MM-DD" value={day} onChange={e=>{setDay(e.target.value);if(valid(e.target.value))move(e.target.value);}}/>
        </>}
        {hasTime&&<>
          <div className="digits"><input aria-label="Hour" inputMode="numeric" maxLength={2} placeholder="hh" value={hour} onChange={e=>H(e.target.value)}/>:<input aria-label="Minute" inputMode="numeric" maxLength={2} placeholder="mm" value={minute} onChange={e=>M(e.target.value)}/>
            {['AM','PM'].map((s,i)=><button type="button" key={s} aria-pressed={pm===!!i} onClick={()=>P(!!i)}>{s}</button>)}
          </div>
          <div className="moment-options">{['8 AM','Noon','6 PM'].map((t,i)=><button type="button" key={t} onClick={()=>{H(['8','12','6'][i]);M('00');P(i>0);}}>{t}</button>)}</div>
        </>}
        {error&&<p role="alert">{error}</p>}
        <footer>{!required&&<button type="button" onClick={()=>commit('')}>Clear</button>}<button type="button" onClick={save}>Apply</button></footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
