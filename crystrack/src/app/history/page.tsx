'use client';

import React, { useDeferredValue, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { Calendar, CheckCircle2, ChevronDown, CircleSlash2, ClipboardList, Loader2, Target, Wallet, XCircle } from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
import { fetcher } from '@/lib/api';
import { cn } from '@/lib/utils';
import { type HistoryEvent } from '@/lib/history-timeline';
import { WhatsAppDigestPanel } from '@/components/whatsapp/whatsapp-digest-panel';

const entityIcons: Record<string, React.ReactNode> = {
  task: <CheckCircle2 className="h-4 w-4" />,
  goal: <Target className="h-4 w-4" />,
  assignment: <ClipboardList className="h-4 w-4" />,
  finance: <Wallet className="h-4 w-4" />,
  attendance: <Calendar className="h-4 w-4" />,
};

type Category = 'task' | 'study' | 'finance' | 'goal';
type PageResult = { items: HistoryEvent[]; hasMore: boolean; nextPage: number; total?: number | null };
const categories: Category[] = ['task','study','finance','goal'];
const categoryLabels:Record<Category,string>={task:'Tasks',study:'Study',finance:'Money',goal:'Goals'};
const eventCategory=(type:string)=>type==='assignment'||type==='attendance'?'Study':type==='task'?'Tasks':type==='finance'?'Money':type==='goal'?'Goals':'Activity';

function taskOutcome(item: HistoryEvent) {
  if (item.type === 'task_completed') return { label: 'Completed', icon: <CheckCircle2 className="h-3.5 w-3.5" />, tone: 'text-[#A9E4F7] bg-[#1E7EA0]/10 border-[#1E7EA0]/20' };
  if (item.type === 'task_missed') return { label: 'Missed', icon: <XCircle className="h-3.5 w-3.5" />, tone: 'text-[#A9E4F7] bg-[#1E7EA0]/10 border-[#1E7EA0]/20' };
  if (item.type === 'task_skipped') return { label: 'Skipped', icon: <CircleSlash2 className="h-3.5 w-3.5" />, tone: 'text-[#A9E4F7] bg-[#1E7EA0]/10 border-[#1E7EA0]/20' };
  return null;
}

function formatRecordedTime(date: Date, timezone: string): string {
  try {
    return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12:false,timeZone: timezone });
  } catch {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  }
}

function historyUrl(page: number, filter: Category | null, search: string) {
  const query = new URLSearchParams({ page: String(page) });
  if (filter) query.set('type', filter);
  if (search) query.set('search', search);
  return '/api/history?' + query;
}

export default function HistoryPage() {
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [filterType, setFilterType] = useState<Category | null>(null);
  const [search, setSearch] = useState('');
  const searchTerm = useDeferredValue(search.trim());
  const [total, setTotal] = useState<number | null>(null);
  const [summary,setSummary]=useState<{total:number|null;latest:string|null;tasks:number|null;assignments:number|null}|null>(null);
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextPage, setNextPage] = useState(1);
  const [error, setError] = useState('');
  const [digestOpen,setDigestOpen]=useState(false);
  const versionRef = useRef(0);

  useEffect(() => {
    let active = true;
    void fetcher('/api/profile')
      .then((profile) => {
        if (active && typeof profile?.timezone === 'string' && profile.timezone) setTimezone(profile.timezone);
      })
      .catch(() => null);
    return () => { active = false; };
  }, []);

  useEffect(()=>{
    let active=true;
    const load=async()=>{
      const [all,taskList,assignmentList]=await Promise.all([
        fetcher('/api/history?page=0').catch(()=>null),
        fetcher('/api/tasks').catch(()=>null),
        fetcher('/api/assignments?page=0&state=completed&limit=1').catch(()=>null),
      ]);
      if(active)setSummary({
        total:all?.total??null,latest:all?.items?.[0]?.created_at??null,
        tasks:Array.isArray(taskList)?taskList.filter(item=>item.today_status==='completed').length:null,
        assignments:assignmentList?.counts?['completed_on_time','finished_late','completion_unknown'].reduce((sum,key)=>sum+Number(assignmentList.counts[key]??0),0):null,
      });
    };
    void load();return()=>{active=false;};
  },[]);

  useEffect(() => {
    const version = ++versionRef.current;
    // Defer reset until after the effect; React's lint rule disallows
    // synchronous state cascades within effects.
    queueMicrotask(() => {
      if (version !== versionRef.current) return;
      setLoading(true);
      setLoadingMore(false);
      setHistory([]);
      setTotal(null);
      setHasMore(false);
      setNextPage(1);
      setError('');
    });
    void fetcher(historyUrl(0, filterType, searchTerm))
      .then((result: PageResult) => {
        if (version !== versionRef.current) return;
        if (!Array.isArray(result?.items)) throw new Error('History response was incomplete');
        setHistory(result.items);
        setTotal(result.total ?? null);
        setHasMore(Boolean(result.hasMore));
        setNextPage(result.nextPage);
      })
      .catch((reason: unknown) => {
        if (version === versionRef.current) setError(reason instanceof Error ? reason.message : 'Could not load history.');
      })
      .finally(() => {
        if (version === versionRef.current) setLoading(false);
      });
    return () => { if (version === versionRef.current) versionRef.current += 1; };
  }, [filterType, searchTerm]);

  const loadOlder = async () => {
    if (loading || loadingMore || !hasMore) return;
    const version = versionRef.current;
    setLoadingMore(true);
    setError('');
    try {
      const result: PageResult = await fetcher(historyUrl(nextPage, filterType, searchTerm));
      if (version !== versionRef.current) return;
      if (!Array.isArray(result?.items)) throw new Error('History response was incomplete');
      setHistory((current) => {
        const known = new Set(current.map((item) => item.id));
        return [...current, ...result.items.filter((item) => !known.has(item.id))];
      });
      setHasMore(Boolean(result.hasMore));
      setTotal(result.total ?? null);
      setNextPage(result.nextPage);
    } catch (reason) {
      if (version === versionRef.current) setError(reason instanceof Error ? reason.message : 'Could not load older activity.');
    } finally {
      if (version === versionRef.current) setLoadingMore(false);
    }
  };

  return (
    <div className="arctic-secondary arctic-history space-y-6">
      <header className="page-head">
        <span className="proto-eyebrow">The little things add up</span>
        <h1>History, as recorded.</h1>
        <p>A quiet record of what you confirmed, completed and checked in.</p>
      </header>
      {!loading && !error && (
        <section className="panel arctic-history-summary" aria-label="Activity summary">
          <div className="history-summary-lead">
            <strong className="history-total">{summary?.total??(!filterType&&!searchTerm?total:null)??'—'}</strong>
            <div><h2>recorded moments</h2>
              <p className="sub">{summary?.latest?'Latest · '+new Date(summary.latest).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:timezone})+' · '+formatRecordedTime(new Date(summary.latest),timezone):summary?.total===0?'No recorded activity yet':'Checking recorded activity…'}</p></div>
          </div>
          <div className="history-summary-counts">
            <p><span>tasks complete today</span><strong>{summary?.tasks??'—'}</strong></p>
            <p><span>assignments submitted</span><strong>{summary?.assignments??'—'}</strong></p>
          </div>
        </section>
      )}
      <section className="panel arctic-history-panel"><div className="arctic-history-toolbar">
        <div className="history-filter-pills">
          <button type="button" aria-pressed={filterType === null} onClick={() => setFilterType(null)}
            className={cn('min-h-10 rounded-full border px-3 py-1.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]', !filterType ? 'border-white/20 bg-white/10 text-white' : 'border-white/10 text-[var(--theme-text-muted)] hover:bg-white/5')}>All</button>
          {categories.map((category) => (
            <button key={category} type="button" aria-pressed={filterType === category}
              onClick={() => setFilterType(filterType === category ? null : category)}
              className={cn('min-h-10 rounded-full border px-3 py-1.5 text-xs capitalize focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]', filterType === category ? 'border-[var(--theme-border)] bg-white/10 text-white' : 'border-white/10 text-[var(--theme-text-muted)] hover:bg-white/5')}>{categoryLabels[category]}</button>
          ))}
        </div>
        <label className="history-search-wrap min-w-0">
          <span className="sr-only">Search activity</span>
          <input type="search" aria-label="Search activity" placeholder="Find a moment…" value={search} maxLength={120} onChange={event => setSearch(event.target.value)}
            className="history-search block w-full border px-3" />
        </label>
      </div>

      {loading && <div className="flex justify-center py-12" role="status">
        <Loader2 className="h-8 w-8 animate-spin text-[var(--theme-primary)]" aria-hidden="true" />
        <span className="sr-only">Loading history</span>
      </div>}

      {!loading && error && <div role="alert" className="rounded-xl border border-[#4DB6D6]/25 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#A9E4F7]">{error}</div>}

      {!loading && history.length === 0 && !error && (
        <GlassCard padding="lg" className="py-8 text-center">
          <Calendar className="mx-auto mb-3 h-8 w-8 text-[var(--theme-primary)]" aria-hidden="true" />
          <p className="text-base font-semibold text-white">
            {searchTerm ? 'No matching activity' : filterType ? 'No activity in this category' : 'Your activity history starts here'}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-[var(--theme-text-muted)]">
            {filterType ? 'Choose another category or show all records.' : 'Completed routines, goal check-ins and other recorded progress will appear here.'}
          </p>
          {filterType ? (
            <button type="button" onClick={() => setFilterType(null)} className="mt-4 inline-flex min-h-10 items-center rounded-lg border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">Show all activity</button>
          ) : (
            <Link href="/tasks" className="mt-4 inline-flex min-h-10 items-center rounded-lg border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]">Explore Tasks</Link>
          )}
        </GlassCard>
      )}

      {!loading&&history.length>0&&<section className="history-timeline" aria-label="Recorded activity"><p className="history-result-count sub" role="status">{total??history.length} matching {(total??history.length)===1?'entry':'entries'}</p>
        {history.map(item=>{const date=new Date(item.created_at),outcome=taskOutcome(item);return <article key={item.id} className="arctic-history-entry"><div className="history-time"><time dateTime={item.created_at}>{formatRecordedTime(date,timezone)}</time><span className="sub">{Number.isNaN(date.getTime())?'Date unavailable':date.toLocaleDateString('en-CA',{timeZone:timezone})===new Date().toLocaleDateString('en-CA',{timeZone:timezone})?'Today':date.toLocaleDateString('en-GB',{timeZone:timezone,day:'numeric',month:'short'})}</span></div><div className="history-message"><p className="history-message-title">{item.metadata_json?.title||item.type?.replaceAll('_',' ')||'Activity'}</p><p className="sub capitalize">{eventCategory(item.entity_type)}{outcome?' · '+outcome.label:''}</p></div></article>;})}
        {hasMore&&<button type="button" className="arctic-btn" disabled={loadingMore} onClick={()=>void loadOlder()}>{loadingMore?'Loading older activity…':'Load older activity'}</button>}
      </section>}</section>
      <Dialog.Root open={digestOpen} onOpenChange={setDigestOpen}><Dialog.Trigger asChild><button className="arctic-btn" type="button">WhatsApp digest</button></Dialog.Trigger><Dialog.Portal><Dialog.Overlay className="arctic-utility-overlay"/><Dialog.Content className="arctic-utility-dialog" aria-describedby={undefined}><div className="flex items-center justify-between gap-3 mb-4"><Dialog.Title className="text-lg">WhatsApp digest</Dialog.Title><Dialog.Close className="arctic-btn" aria-label="Close WhatsApp digest">×</Dialog.Close></div><WhatsAppDigestPanel historyOnly/></Dialog.Content></Dialog.Portal></Dialog.Root>
    </div>
  );
}
