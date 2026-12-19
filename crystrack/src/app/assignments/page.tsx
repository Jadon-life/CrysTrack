'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Clock, Loader2, Plus, Pencil, Trash2, CheckCircle2 } from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { AssignmentEditor } from '@/components/assignments/assignment-editor';
import { fetcher, patch, post } from '@/lib/api';
import { AssignmentList, AssignmentRow, assignmentDate } from '@/lib/assignments';
import { cn } from '@/lib/utils';
import { isRestrictedPreview } from '@/lib/preview/mode';

const labels = {
  overdue: 'Ready to pick back up',
  due_today: 'Due today',
  due_soon: 'Due soon',
  upcoming: 'Upcoming',
  completed_on_time: 'Completed on time',
  finished_late: 'Finished Late',
  completion_unknown: 'Finished · time unavailable',
};
const priorityColors = {
  low: 'border-l-[#4DB6D6]',
  medium: 'border-l-[#4DB6D6]',
  high: 'border-l-[#A9E4F7]',
  urgent: 'border-l-[#A9E4F7]',
};
const filterClass =
  '[color-scheme:dark] min-h-10 min-w-0 rounded-lg border border-white/20 bg-[#0B2A3D]/40 px-3 py-2 text-sm text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]';
const deadlineDay = (value: string, timeZone: string) => new Intl.DateTimeFormat('en-GB', {
  timeZone, weekday: 'short', day: 'numeric', month: 'short',
}).format(new Date(value));
type WatchlistItem = { id: string; title: string; course_code?: string; legacy_review_version?: string | null };

export default function AssignmentsPage() {
  const searchParams = useSearchParams();
  const [data, setData] = useState<AssignmentList | null>(null);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [editor, setEditor] = useState<AssignmentRow | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [channels, setChannels] = useState<string[]>(['push']);
  const [remindersEnabled, setRemindersEnabled] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [watchlist, setWatchlist] = useState<WatchlistItem[] | null>(null);
  const [watchlistError, setWatchlistError] = useState(false);
  const [firmDate, setFirmDate] = useState<{ item: WatchlistItem; date: string } | null>(null);
  const [nextAssignment, setNextAssignment] = useState<AssignmentRow | null>(null);
  const [filters, setFilters] = useState({
    search: '',
    category: '',
    priority: '',
    state: 'all',
    from: '',
    to: '',
    sort: 'asc',
    page: 0,
  });
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(async () => {
    setRefresh((n) => n + 1);
    window.dispatchEvent(new Event('crystrack-activity-updated'));
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const result = await fetcher(
          '/api/assignments?' +
            new URLSearchParams(
              Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, String(value)])),
            ),
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setData(result);
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : 'We could not load assignments.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [filters, refresh]);
  useEffect(() => {
    const controller = new AbortController();
    void fetcher('/api/dumps', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && Array.isArray(result.watchlist)) {
        setWatchlist(result.watchlist);
        setWatchlistError(false);
      }
    }).catch(() => { if (!controller.signal.aborted) setWatchlistError(true); });
    void fetcher('/api/assignments?page=0&limit=1&state=active', { signal: controller.signal }).then((result: AssignmentList) => {
      if (!controller.signal.aborted) setNextAssignment(result.items[0] ?? null);
    }).catch(() => null);
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    fetcher('/api/preferences')
      .then((prefs) => {
        const valid = (prefs.default_reminder_channels || []).filter((c: string) =>
          ['push', 'telegram'].includes(c),
        );
        if (valid.length) setChannels(valid);
        setRemindersEnabled(Boolean(prefs.notification_policy?.enabled && prefs.notification_policy?.assignments));
      })
      .catch(() => null);
    const update = () => setRefresh((n) => n + 1);
    window.addEventListener('focus', update);
    const timer = setInterval(update, 60000);
    return () => {
      window.removeEventListener('focus', update);
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (searchParams.get('create') === 'assignment') queueMicrotask(() => setEditor('new'));
    if (searchParams.get('view') === 'watchlist') queueMicrotask(()=>{setWatchlistOpen(true);setSelectedDay(null);});
  }, [searchParams]);
  const change = (key: string, value: string) => {
    setError('');
    setFilters((old) => ({ ...old, [key]: value, page: 0 }));
  };
  const complete = async (assignment: AssignmentRow) => {
    setBusy(assignment.id);
    setError('');
    setNotice('');
    try {
      await patch(`/api/assignments/${assignment.id}/complete`, { revision: assignment.revision });
      setNotice(
        'Finished and recorded. Your effort counts, whenever you finish. Find it in Finished history.',
      );
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Completion was not confirmed. Refresh before trying again.');
      await reload();
    } finally {
      setBusy(null);
    }
  };
  const saveFirmDate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!firmDate?.date || busy) return;
    const { item, date } = firmDate;
    setBusy(item.id);
    setError('');
    try {
      const result = await post(`/api/dumps/items/${item.id}/confirm`, {
        action: 'confirm', eventDate: date, dateCertainty: 'confirmed',
        ...(item.legacy_review_version ? { reviewVersion: item.legacy_review_version } : {}),
      });
      if (result.item?.created_record_type !== 'assignment') throw new Error('The date was not confirmed. Refresh and try again.');
      setFirmDate(null);
      setNotice('Firm date added to your calendar.');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The date was not confirmed. Refresh and try again.');
    } finally {
      setBusy(null);
    }
  };
  const remove = async (assignment: AssignmentRow) => {
    if (
      !window.confirm(
        `Delete "${assignment.title}" permanently? This removes its assignment history and reminders and reverses any earned 30 shards. This cannot be undone.`,
      )
    )
      return;
    setBusy(assignment.id);
    setError('');
    try {
      await fetcher(`/api/assignments/${assignment.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ revision: assignment.revision }),
      });
      setNotice('Assignment removed, with its reminders, activity and any earned shards reconciled.');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Deletion was not confirmed. Refresh before trying again.');
      await reload();
    } finally {
      setBusy(null);
    }
  };
  const zone = data?.timezone;
  const showWatchlist = watchlistOpen || (filters.state === 'all' && !selectedDay);
  const dueCount = data?.week.reduce((sum, day) => sum + day.count, 0);
  const openCount = data ? (data.counts.overdue ?? 0) + (data.counts.due_today ?? 0) + (data.counts.due_soon ?? 0) + (data.counts.upcoming ?? 0) : null;
  const submittedCount = data ? (data.counts.completed_on_time ?? 0) + (data.counts.finished_late ?? 0) + (data.counts.completion_unknown ?? 0) : null;
  const watchCount = watchlist?.length ?? null;
  return (
    <div className="arctic-secondary arctic-assignments space-y-4">
      <header className="page-head">
        <span className="proto-eyebrow">Keep the important dates</span>
        <h1>Assignments, honest dates.</h1>
        <p>A firm day goes on the calendar. A rough date stays on your Watchlist.</p>
      </header>
      <div className="assignment-toolbar">
        <button className="arctic-btn assignment-add" type="button" disabled={!zone || isRestrictedPreview()} onClick={() => setEditor('new')}>
          <Plus className="mr-1.5 h-4 w-4" />
          Add assignment
        </button>
        <div className="assignment-views" aria-label="Assignment views">
          {([
            ['all', 'All', openCount === null || submittedCount === null || watchCount === null ? null : openCount + submittedCount + watchCount],
            ['active', 'Due', openCount],
            ['watchlist', 'Watchlist', watchCount],
            ['completed', 'Submitted', submittedCount],
          ] as const).map(([state, label, count]) => (
            <button type="button" key={state}
              aria-pressed={state === 'watchlist' ? watchlistOpen : filters.state === state && !watchlistOpen}
              onClick={() => {
                setWatchlistOpen(state === 'watchlist');
                setSelectedDay(null);
                if (state !== 'watchlist') setFilters(old => ({ ...old, state, from: '', to: '', page: 0 }));
              }}>
              {label}{count !== null && <small>{count}</small>}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#A9E4F7]/30 bg-[#0B2A3D]/70 px-4 py-3 text-sm text-[#E6F8FF]"
        >
          {error}
          <button
            className="ml-2 min-h-10 underline"
            onClick={() => {
              setError('');
              void reload();
            }}
          >
            Refresh assignments
          </button>
        </div>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-xl border border-[#A9E4F7]/20 bg-[#0B2A3D]/60 px-4 py-3 text-sm text-[#E6F8FF]"
        >
          {notice}
        </p>
      )}
      <section className="assignment-deadline-panel" aria-label="Assignment deadline overview">
        <div className="assignment-deadline-overview">
          <div>
            <h2 className="proto-eyebrow">{selectedDay ? 'Selected day' : nextAssignment?.computed_status === 'overdue' ? 'Needs your attention' : 'Next firm deadline'}</h2>
            <p className="assignment-deadline-date">{selectedDay ? deadlineDay(selectedDay + 'T12:00:00Z', 'UTC')
              : nextAssignment && zone ? deadlineDay(nextAssignment.deadline, zone)
              : data ? 'No firm deadline' : 'Loading deadlines…'}</p>
            {!selectedDay && nextAssignment && <p className="assignment-deadline-detail">{nextAssignment.category ? `${nextAssignment.category} · ` : ''}{nextAssignment.title}</p>}
          </div>
          <div className="assignment-deadline-counts">
            <p>{dueCount !== undefined && <><strong>{dueCount}</strong> due in the next seven days</>}</p>
            <p>{watchCount !== null && <><strong>{watchCount}</strong> on Watchlist</>}</p>
            {data&&data.week.length>0&&<p className="assignment-week-range">{deadlineDay(data.week[0].day+'T12:00:00Z','UTC')} – {deadlineDay(data.week[data.week.length-1].day+'T12:00:00Z','UTC')}</p>}
          </div>
        </div>
        <div className="assignment-week">
          <h2 className="proto-eyebrow">The next seven days</h2>
          <p>Tap a day to see its deadlines.</p>
          <ol className="assignment-horizon" aria-label="Seven-day academic deadlines">
          {data?.week.map((day, index) => (
            <li key={day.day}>
              <button type="button" aria-pressed={selectedDay === day.day && !watchlistOpen} aria-current={index === 0 ? 'date' : undefined}
                aria-label={`${deadlineDay(day.day + 'T12:00:00Z', 'UTC')}, ${day.count} due`}
                onClick={() => {
                  const next = selectedDay === day.day && !watchlistOpen ? null : day.day;
                  setWatchlistOpen(false);
                  setSelectedDay(next);
                  setFilters(old => ({ ...old, state: 'active', from: next || '', to: next || '', page: 0 }));
                }}>
                <span>{new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(new Date(day.day + 'T12:00:00Z'))}</span>
                <strong>{Number(day.day.slice(-2))}</strong>
                <span className="assignment-horizon-dots" aria-hidden="true">{Array.from({ length: Math.min(3, day.count) }, (_, dot) => <i key={dot} />)}</span>
              </button>
            </li>
          ))}
          </ol>
        </div>
      </section>
      <div className={`assignment-board${showWatchlist && !watchlistOpen ? ' has-watchlist' : ''}`}>
      {showWatchlist && <GlassCard padding="md" className="assignment-watchlist">
        <h2 className="text-base font-semibold">Watchlist</h2>
        <p className="sub">Waiting for the class group to be specific.</p>
        {watchlistError ? <p role="alert">The Watchlist could not be loaded.</p>
          : watchlist === null ? <p role="status">Loading Watchlist…</p>
          : watchlist.length ? <ul className="mt-3 space-y-3">{watchlist.map(item => <li key={item.id} className="border-t border-white/15 pt-3">
            {item.course_code && <p className="proto-eyebrow">{item.course_code}</p>}
            <h3 className="text-base">{item.title}</h3>
            <p className="sub mb-2">Waiting for an exact day. Nothing has been added to your calendar.</p>
            {firmDate?.item.id === item.id ? <form className="flex flex-wrap items-end gap-2" onSubmit={saveFirmDate}>
              <label className="text-xs">Firm date<input className={`${filterClass} block`} type="date" required value={firmDate.date}
                onChange={event => setFirmDate({ item: firmDate.item, date: event.target.value })} /></label>
              <button className="arctic-btn" type="submit" disabled={Boolean(busy)}>Save date</button>
              <button className="arctic-btn" type="button" onClick={() => setFirmDate(null)} disabled={Boolean(busy)}>Cancel</button>
            </form> : <button className="arctic-btn" type="button" disabled={isRestrictedPreview()}
              aria-label={`Set a firm date for ${item.title}`} onClick={() => setFirmDate({ item, date: '' })}>Set a firm date</button>}
          </li>)}</ul>
          : <p className="mt-3">Nothing on the Watchlist.</p>}
      </GlassCard>}
      {!watchlistOpen && <div className="assignment-due-list">
      <h2 className="text-lg font-medium">{selectedDay ? deadlineDay(selectedDay + 'T12:00:00Z', 'UTC') : filters.state === 'completed' ? 'Submitted' : 'Due dates'}</h2><p className="sub">{filters.state==='completed'?'Your submitted work.':'The dates you actually know.'}</p>
      {!watchlistOpen && loading && (
        <p role="status" className="flex justify-center gap-2 py-4 text-sm text-white">
          <Loader2 className="h-5 w-5 animate-spin" />
          Updating assignments…
        </p>
      )}
      <div className="space-y-3" aria-busy={loading} hidden={watchlistOpen}>
        {data?.items.map((assignment) => {
          const overdue = assignment.computed_status === 'overdue';
          const finished = assignment.status === 'completed';
          return (
            <article key={assignment.id} className="arctic-assignment-card">
              <div className="flex items-center justify-between gap-3"><span className="course-tag">{assignment.category || 'General'}</span><span className="sub">{finished?'Submitted':overdue?'Overdue':deadlineDay(assignment.deadline,zone!)}</span></div>
              <h3>{assignment.title}</h3>{assignment.description&&<p className="sub break-words">{assignment.description}</p>}
              <div className="flex flex-wrap items-center gap-2 mt-4">
                {!finished&&<button type="button" className="arctic-btn assignment-submit" disabled={Boolean(busy)} onClick={()=>void complete(assignment)} aria-label={overdue?`Finish Late: ${assignment.title}`:`Complete ${assignment.title}`}>{overdue?'Finish Late':'Mark submitted'}</button>}
                {!finished&&<button type="button" className="arctic-btn" disabled={Boolean(busy)} aria-label={`Edit ${assignment.title}`} onClick={()=>setEditor(assignment)}><Pencil className="h-4 w-4"/> Edit deadline</button>}
                <button type="button" className="arctic-btn" disabled={Boolean(busy)} onClick={()=>void remove(assignment)} aria-label={`Delete ${assignment.title} permanently`}><Trash2 className="h-4 w-4"/></button>
              </div>
            </article>
          );
        })}
        {!loading && data?.items.length === 0 && (
          <GlassCard padding="lg" className="text-center">
            <h2 className="text-base font-semibold text-white">No assignments in this view.</h2>
            <p className="mt-2 text-sm text-[#A9E4F7]">Try another filter, or add what is coming next.</p>
          </GlassCard>
        )}
      </div>
      </div>}
      </div>
      {!watchlistOpen && (data?.hasMore || filters.page > 0) && (
      <div className="flex items-center justify-between gap-3 scenic-readable-copy">
        <Button
          variant="ghost"
          disabled={loading || filters.page === 0}
          onClick={() => setFilters((old) => ({ ...old, page: old.page - 1 }))}
        >
          Previous
        </Button>
        <span className="text-sm text-white">Page {filters.page + 1}</span>
        <Button
          variant="ghost"
          disabled={loading || !data?.hasMore}
          onClick={() => setFilters((old) => ({ ...old, page: old.page + 1 }))}
        >
          Next
        </Button>
      </div>
      )}
      {editor && zone && (
        <AssignmentEditor
          assignment={editor === 'new' ? null : editor}
          timezone={zone}
          defaultChannels={channels}
          defaultEnabled={remindersEnabled}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setError('');
            await reload();
          }}
        />
      )}
    </div>
  );
}
