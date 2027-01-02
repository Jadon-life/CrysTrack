'use client';

import { MomentField } from '@/components/shared/moment-field';
import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CalendarDots as CalendarClock, Check, Gauge, GraduationCap, HandCoins, ClockCounterClockwise as History, Repeat, ListChecks as ListTodo, CircleNotch as Loader2, PiggyBank, Receipt, Note as StickyNote, Target, Wallet, X } from '@phosphor-icons/react';
import { fetcher, isQueued, post } from '@/lib/api';

// Dump brain UI: one box, dump anything in your own words (one item or many
// at once), CrysTrack sorts it, then ONE popup sheet shows every card before
// anything is saved. Each card: editable type, per-card confirm/dismiss,
// "Not sure" highlighted. "Confirm all" files each item to its place.
// Closing the popup saves nothing; items stay waiting. Manual entry stays
// untouched everywhere else in the app. Simple front, heavy backend.
type Item = {
  id: string;
  raw_segment: string;
  proposed_type: string;
  title: string;
  amount: number | string | null;
  course_code: string | null;
  event_date: string | null;
  date_certainty: 'confirmed' | 'tentative' | 'unknown';
  confidence: number | string;
  currency?: string | null;
  extracted?: {
    confidenceLabel?: string; amountApproximate?: boolean; category?: string | null;
    frequency?: string | null; counterparty?: string | null; debtKind?: string | null; debtMovement?: string | null;
    direction?: string | null; wealthCategory?: string | null; venue?: string | null; durationHours?: number | null;
    dateRole?: "deadline" | "scheduled" | null;
    question?: string | null;
    semantic?: { disposition: string; role: string; timezone?: string; temporal?: { clockTime?: string } };
  } | null;
  final_type?: string | null;
  created_record_type?: string | null;
  created_at?: string;
  reasons: string[];
  status: string;
};

const TYPES = ['task', 'assignment', 'expense', 'income', 'goal', 'note', 'bill', 'budget', 'expected', 'debt'] as const;
const CURRENCY_SYMBOL: Record<string, string> = { NGN: '₦', USD: '$', GBP: '£', EUR: '€' };

// Every type is differentiated four ways so cards are scannable at a
// glance: icon, plain label, destination in CrysTrack, and colour.
const TYPE_META: Record<
  string,
  { label: string; destination: string; icon: typeof ListTodo; chip: string; edge: string }
> = {
  task: {
    label: 'Task',
    destination: 'Tasks / Today',
    icon: ListTodo,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#4DB6D6]',
  },
  assignment: {
    label: 'Assignment / test',
    destination: 'Assignments / Calendar',
    icon: GraduationCap,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#4DB6D6]',
  },
  expense: {
    label: 'Expense',
    destination: 'Wealth · money out',
    icon: Receipt,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#4DB6D6]',
  },
  income: {
    label: 'Income',
    destination: 'Wealth · money in',
    icon: Wallet,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#A9E4F7]',
  },
  goal: {
    label: 'Goal',
    destination: 'Goals',
    icon: Target,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#4DB6D6]',
  },
  note: {
    label: 'Note',
    destination: 'Notes (searchable)',
    icon: StickyNote,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#A9E4F7]',
  },
  bill: {
    label: 'Bill',
    destination: 'Wealth · recurring bill',
    icon: Repeat,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#4DB6D6]',
  },
  budget: {
    label: 'Budget',
    destination: 'Wealth · monthly limit',
    icon: Gauge,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#A9E4F7]',
  },
  expected: {
    label: 'Expected money',
    destination: 'Wealth · expected',
    icon: CalendarClock,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#A9E4F7]',
  },
  debt: {
    label: 'Debt',
    destination: 'Wealth · debts',
    icon: HandCoins,
    chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7]',
    edge: 'border-l-4 border-l-[#4DB6D6]',
  },
};

function typeMeta(item: Item, effectiveType: string) {
  const meta = TYPE_META[effectiveType] ?? TYPE_META.note;
  if (effectiveType === 'goal' && item.extracted?.category === 'savings_target') {
    return { ...meta, label: 'Savings goal', destination: 'Wealth · goal only, no money moved', icon: PiggyBank };
  }
  if (effectiveType === 'goal' && item.extracted?.category === 'savings') {
    return { ...meta, label: 'Savings contribution', destination: 'Wealth · matching savings goal', icon: PiggyBank };
  }
  if (effectiveType === 'debt') {
    return {
      ...meta,
      label: item.extracted?.debtKind === 'receivable' ? 'Owed to you' : 'You owe',
      destination: item.extracted?.counterparty
        ? `Wealth · debts (${item.extracted.counterparty})`
        : 'Wealth · debts',
    };
  }
  if (effectiveType === 'expected') {
    return { ...meta, label: item.extracted?.direction === 'expense' ? 'Expected out' : 'Expected in' };
  }
  return meta;
}

function confidenceLabel(item: Item): string {
  return (
    item.extracted?.confidenceLabel ??
    (Number(item.confidence) >= 0.8 ? 'Sure' : Number(item.confidence) >= 0.55 ? 'Fairly sure' : 'Not sure — check me')
  );
}
const isNotSure = (item: Item) => confidenceLabel(item).startsWith('Not sure');

interface DumpBoxProps {
  variant?: 'hero' | 'command';
  compactOpen?: boolean;
  onCompactOpenChange?: (open: boolean) => void;
}

export function DumpBox({ variant = 'hero', compactOpen = false, onCompactOpenChange }: DumpBoxProps = {}) {
  const command = variant === 'command';
  const [text, setText] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reviewIds, setReviewIds] = useState<string[] | null>(null);
  const reviewItems = reviewIds === null ? items : items.filter(item => reviewIds.includes(item.id));
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const actionLock = useRef(false);
  const removedIds = useRef(new Set<string>());
  const pendingRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<Item[]>([]);
  const [counterparties, setCounterparties] = useState<Record<string, string>>({});
  const [fieldEdits, setFieldEdits] = useState<Record<string, {
    title?: string; amount?: string; eventDate?: string; timing?: string; debtKind?: 'liability' | 'receivable'; debtMovement?: 'existing' | 'new';
  }>>({});
  const [history, setHistory] = useState<Array<{ id: string; raw_text: string; created_at: string; items: Item[] }> | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const learnedRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    fetcher('/api/dumps')
      .then((data) => {
        if (active) {
          const waiting: Item[] = Array.isArray(data?.items) ? data.items : [];
          setItems(prev => [...prev, ...waiting.filter(item => !removedIds.current.has(item.id) && !prev.some(existing => existing.id === item.id))]);
          setWatchlist(Array.isArray(data?.watchlist) ? data.watchlist : []);
        }
      })
      .catch(() => {
        /* storage not migrated yet: stay quiet until the user dumps */
      });
    return () => {
      active = false;
    };
  }, []);

  function openPendingReview() {
    setReviewIds(null);
    setReviewMessage(null);
    setSheetOpen(true);
  }

  async function submit() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const data = await post('/api/dumps', {
        text: text.trim(),
        idempotencyKey: crypto.randomUUID(),
        capturedAt: new Date().toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Lagos',
      });
      if (isQueued(data)) {
        // Captured offline: sorting happens when it syncs, nothing is lost.
        setText('');
        onCompactOpenChange?.(false);
        setMessage('Saved on this device. It will be sorted automatically when the connection returns.');
        return;
      }
      const fresh: Item[] = (data.items ?? []).filter((item: Item) => ['proposed', 'needs_review'].includes(item.status) && !removedIds.current.has(item.id));
      if (fresh.length === 0) {
        if (data.notice) { setMessage(data.notice); setText(''); return; }
        setMessage('No reviewable items were returned. Your input is still here; try again.');
        return;
      }
      setItems(prev => [...fresh, ...prev.filter(item => !fresh.some(created => created.id === item.id))]);
      setReviewIds(fresh.map(item => item.id));
      setReviewMessage(data.notice ?? null);
      setText('');
      onCompactOpenChange?.(false);
      setSheetOpen(true);
      setMessage(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not sort that dump.');
    } finally {
      setBusy(false);
    }
  }

  async function discard(itemIds: string[]) {
    // Online-only acknowledgement: never hide a cancelled batch on a failed write.
    const data = await post('/api/dumps/cancel', { itemIds });
    if (isQueued(data) || data?.cancelled !== true) throw new Error('Cancellation could not be verified. Please retry.');
    for (const id of itemIds) removedIds.current.add(id);
    setItems(prev => prev.filter(item => !removedIds.current.has(item.id)));
    setHistory(null);
    setHistoryOpen(false);
  }

  async function cancelReview() {
    if (actionLock.current || reviewItems.length === 0) return;
    actionLock.current = true;
    setActingId('cancel');
    setReviewMessage(null);
    try {
      await discard(reviewItems.map(item => item.id));
      setSheetOpen(false);
      setMessage('Dump cancelled. Unconfirmed items discarded.');
    } catch (error) {
      setReviewMessage(error instanceof Error ? error.message : 'Could not cancel. Please retry.');
    } finally {
      actionLock.current = false;
      setActingId(null);
    }
  }

  function needsAnswer(item: Item) {
    if (item.extracted?.question === 'Choose a date for this time before confirming.') return !fieldEdits[item.id]?.eventDate;
    return Boolean(item.extracted?.question && (item.extracted.category === 'savings_target'
      ? !fieldEdits[item.id]?.amount?.trim() : !edits[item.id]));
  }

  async function act(item: Item, action: 'confirm' | 'dismiss'): Promise<'filed' | 'queued' | 'failed'> {
    const correctedType = item.extracted?.category === 'savings_target' ? 'goal' : edits[item.id] ?? (item.extracted?.question === 'Choose a date for this time before confirming.' && fieldEdits[item.id]?.eventDate ? item.proposed_type : undefined);
    // Always-ask cards (e.g. bare "collected 3k from Faith") cannot file
    // on a default: the owner must choose the type first.
    if (action === 'confirm' && item.extracted?.semantic?.disposition === 'blocked') {
      setReviewMessage(item.extracted.question ?? 'This operation requires manual review.');
      return 'failed';
    }
    if (action === 'confirm' && item.extracted?.question && needsAnswer(item)) {
      setReviewMessage(item.extracted.question);
      return 'failed';
    }
    try {
      if (action === 'dismiss') {
        await discard([item.id]);
        return 'filed';
      }
      const counterparty = counterparties[item.id]?.trim();
      const fe = fieldEdits[item.id] ?? {};
      const debtKind = fe.debtKind ?? (item.extracted?.debtKind === 'receivable' ? 'receivable' : 'liability');
      const amountEdit = fe.amount?.trim() ? Number(fe.amount.replace(/,/g, '')) : null;
      {
        if (fe.title !== undefined && !fe.title.trim()) {
          setReviewMessage('Add a title for this item before confirming.');
          return 'failed';
        }
        if (fe.amount?.trim() && (amountEdit == null || !Number.isFinite(amountEdit) || amountEdit <= 0 || amountEdit > 100_000_000)) {
          setReviewMessage('Enter a valid positive amount (up to 100,000,000).');
          return 'failed';
        }
      }
      const data = await post(`/api/dumps/items/${item.id}/confirm`, {
        action,
        ...(correctedType
          && (correctedType !== item.proposed_type || item.extracted?.question)
          ? { correctedType }
          : {}),
        ...(counterparty ? { counterparty } : {}),
        ...((correctedType ?? item.proposed_type) === 'debt' ? {
          debtKind,
          ...(fe.debtMovement ? { debtMovement: fe.debtMovement } : {}),
        } : {}),
        ...(fe.title?.trim() && fe.title.trim() !== item.title
          ? { title: fe.title.trim() } : {}),
        ...(fe.amount !== undefined && amountEdit !== (item.amount == null ? null : Number(item.amount))
          ? { amount: amountEdit } : {}),
        ...((correctedType ?? item.proposed_type) === 'task' && fe.timing ? {
          dateRole: fe.timing.includes('deadline') ? 'deadline' : 'scheduled',
          eventDate: (fe.eventDate ?? item.event_date) || null,
          dateCertainty: (fe.eventDate ?? item.event_date) ? (fe.timing.startsWith('tentative') ? 'tentative' : 'confirmed') : 'unknown',
        } : fe.eventDate !== undefined
          ? { eventDate: fe.eventDate || null, dateCertainty: fe.eventDate ? 'confirmed' : 'unknown' } : {}),
      });
      removedIds.current.add(item.id);
      setItems(prev => prev.filter(i => i.id !== item.id));
      setHistory(null);
      setHistoryOpen(false);
      if (isQueued(data)) {
        setReviewMessage('Queued on this device. Not filed on the server yet.');
        return 'queued';
      }
      // Show the learning immediately: "Learned — similar dumps will come
      // back as Debt." Filed-note follows when there is one.
      if (data?.learned) {
        learnedRef.current = data.learned;
        setReviewMessage(data.note ? `${data.learned} ${data.note}` : data.learned);
      } else if (data?.note) setReviewMessage(data.note);
      return 'filed';
    } catch (error) {
      setReviewMessage(error instanceof Error ? error.message : 'That did not save. Try again.');
      return 'failed';
    }
  }

  async function actOne(item: Item, action: 'confirm' | 'dismiss') {
    if (actionLock.current) return;
    actionLock.current = true;
    setActingId(item.id);
    setReviewMessage(null);
    try {
      const result = await act(item, action);
      if (result !== 'failed') {
        const summary = result === 'queued' ? 'Queued on this device — awaiting sync.' : action === 'dismiss' ? 'Item dismissed.' : 'Item filed.';
        setMessage(learnedRef.current ? `${learnedRef.current} ${summary}` : summary);
        learnedRef.current = null;
        if (reviewItems.length === 1) setSheetOpen(false);
      }
    } finally {
      actionLock.current = false;
      setActingId(null);
    }
  }

  async function confirmAll() {
    if (actionLock.current || reviewItems.length === 0) return;
    const unanswered = reviewItems.find(needsAnswer);
    if (unanswered) {
      setReviewMessage(unanswered.extracted?.question ?? 'Choose a type for the highlighted card first.');
      return;
    }
    actionLock.current = true;
    setConfirmingAll(true);
    setReviewMessage(null);
    let filed = 0;
    let queued = 0;
    try {
      for (const item of [...reviewItems]) {
        const result = await act(item, 'confirm');
        if (result === 'failed') break;
        if (result === 'queued') queued += 1;
        else filed += 1;
      }
      const summary = `Filed ${filed} item(s).${queued ? ` ${queued} queued, awaiting sync.` : ''}`;
      if (filed + queued > 0) setMessage(learnedRef.current ? `${learnedRef.current} ${summary}` : summary);
      if (filed + queued === reviewItems.length) setSheetOpen(false);
      else if (filed + queued > 0) setReviewMessage(previous => `${summary} ${previous ?? 'Remaining items still need review.'}`);
      learnedRef.current = null;
    } finally {
      actionLock.current = false;
      setConfirmingAll(false);
    }
  }

  return (
    <section className={command ? 'dump-command-wrap' : 'proto-hero min-w-0 p-6 sm:p-7'} aria-label="Dump it here">
      {command && <Dialog.Root open={compactOpen} onOpenChange={open => { if (!open && busy) return; if (!open) { setText(''); setMessage(null); } onCompactOpenChange?.(open); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[89] bg-black/60" />
          <Dialog.Content className="class-sheet" aria-modal="true" onOpenAutoFocus={event => {
            event.preventDefault();
            composerRef.current?.focus();
          }} onCloseAutoFocus={event => {
            event.preventDefault();
            if (!sheetOpen) document.getElementById('arctic-dump-trigger')?.focus();
          }}>
            <div className="flex items-center justify-between gap-3">
              <Dialog.Title className="text-xl font-semibold">Dump it here.</Dialog.Title>
              <Dialog.Close disabled={busy} className="grid h-11 w-11 place-items-center" aria-label="Close composer"><X size={20} /></Dialog.Close>
            </div>
            <Dialog.Description className="text-sm text-[var(--muted)]">A task, a money moment, a thought.</Dialog.Description>
            <form className="mt-4 space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
              <textarea ref={composerRef} aria-label="Dump it here." className="w-full resize-y rounded-xl border border-white/15 bg-black/30 p-3" rows={4}
                value={text} maxLength={2000} onChange={event => setText(event.target.value)} />
              <p className="text-xs text-[var(--muted)]" aria-live="polite">{message || 'Review and confirm before anything saves.'}</p>
              <button type="submit" className="arctic-btn" disabled={busy || !text.trim()}>Check my reading</button>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>}
      {!command && <div className="proto-hero__stream" aria-hidden="true" />}
      <div className="relative">
      {!command && <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="proto-pin is-live">Dump</span>
        <span className="proto-pin">Nothing saved until you confirm</span>
      </div>
      <p className="mt-4 text-3xl font-extrabold tracking-tight text-white">Dump it <span className="proto-serif">here.</span></p>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--theme-text-muted)]">
        Type anything in your own words. CrysTrack sorts it, shows you the cards, and saves nothing until you confirm.
      </p></>}
      <form className={command ? 'dump-command' : ''} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="sr-only" htmlFor="dump-box-input">Dump it here.</label>
      {command && <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>}
      {command ? (
        <input id="dump-box-input" type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Dump it here." autoComplete="off" maxLength={2000} aria-describedby="dump-help" />
      ) : (
        <textarea id="dump-box-input" value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Dump it here." className="mt-4 w-full rounded-3xl border border-white/15 bg-black/40 px-5 py-4 text-base text-white placeholder:text-white/40" />
      )}
      <span id="dump-help" className="sr-only">Type tasks, assignments or money in plain words. Review and confirm before anything saves.</span>
      {command ? (
        <button type="submit" disabled={busy || !text.trim()} className="dump-read" title="Check my reading" aria-label="Check my reading">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 4H6a2 2 0 0 0-2 2v2m12-4h2a2 2 0 0 1 2 2v2M4 16v2a2 2 0 0 0 2 2h2m12-4v2a2 2 0 0 1-2 2h-2M8 10h8m-8 4h5"/></svg>}
          <span>Check my reading</span>
        </button>
      ) : (
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="text-xs text-[var(--theme-text-muted)]" aria-live="polite">{message ?? 'No date? It stays tentative — nothing is invented.'}</p>
        <button type="submit" disabled={busy || !text.trim()} className="glass-button-primary inline-flex min-h-12 shrink-0 items-center gap-2 px-6 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null} Check my reading
        </button>
      </div>)}
      </form>
      {command && message && <p className="dump-command-msg" aria-live="polite">{message}</p>}

      {items.length > 0 && !sheetOpen && (
        <button
          type="button"
          ref={pendingRef}
          onClick={openPendingReview}
          className={command ? 'dump-pending-trigger' : 'mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#4DB6D6]/15 px-3 text-xs font-semibold text-[#E6F8FF]'}
        >
          {items.length} sorted item{items.length === 1 ? '' : 's'} waiting — review before saving
        </button>
      )}

      {!command && watchlist.length > 0 && (
        <div className="mt-3 rounded-lg bg-[#4DB6D6]/10 px-3 py-2 text-xs text-[#E6F8FF]" aria-label="Watchlist, no date announced yet">
          <p className="font-semibold">Watchlist — no date announced yet</p>
          <ul className="mt-1 list-disc pl-4">
            {watchlist.map((w) => <li key={w.id}>{w.title}{w.course_code ? ` (${w.course_code})` : ''}</li>)}
          </ul>
        </div>
      )}

      {!command && <button
        type="button"
        aria-expanded={historyOpen}
        onClick={async () => {
          const next = !historyOpen;
          setHistoryOpen(next);
          if (next && history === null) {
            try {
              const data = await fetcher('/api/dumps?view=history');
              setHistory(Array.isArray(data?.dumps) ? data.dumps : []);
            } catch {
              setHistory([]);
            }
          }
        }}
        className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-white/5 px-3 text-xs font-semibold text-white/80"
      >
        <History className="h-3.5 w-3.5" aria-hidden="true" /> Dump inbox &amp; history
      </button>}
      {historyOpen && (
        <div className="mt-2 rounded-lg bg-black/20 px-3 py-2 text-xs text-white/85" aria-label="Dump history">
          {history === null ? (
            <p>Loading your dumps…</p>
          ) : history.length === 0 ? (
            <p>No dumps yet. Everything you dump will show here with where it was filed.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((dump) => (
                <li key={dump.id} className="border-b border-white/5 pb-2 last:border-0">
                  <p className="text-white/60">
                    {new Date(dump.created_at).toLocaleString('en-NG')} · “{dump.raw_text.slice(0, 90)}”
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {dump.items.map((item) => {
                const meta = typeMeta(item, item.final_type ?? item.proposed_type);
                      const fate =
                        item.status === 'confirmed'
                          ? `filed → ${meta.destination}`
                          : item.status === 'dismissed'
                            ? 'dismissed'
                            : 'waiting for your review';
                      return (
                        <li key={item.id} className="flex flex-wrap items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${meta.chip}`}>
                            {meta.label}
                          </span>
                          <span className="min-w-0 truncate">{item.title}</span>
                          <span className="text-white/50">· {fate}</span>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Dialog.Root open={sheetOpen && reviewItems.length > 0} onOpenChange={open => { if (!open) void cancelReview(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="dump-review-overlay" />
          <Dialog.Content className="dump-review-dialog"
            onInteractOutside={event => event.preventDefault()}
            onOpenAutoFocus={event => { event.preventDefault(); closeRef.current?.focus(); }}
            onCloseAutoFocus={event => {
              event.preventDefault();
              (pendingRef.current ?? document.getElementById('dump-box-input') ?? document.getElementById('arctic-dump-trigger'))?.focus();
            }}>
            <div className="dump-review-header flex items-start justify-between gap-3">
              <div>
                <Dialog.Title className="text-2xl font-semibold tracking-tight text-white">
                  Review your Dump
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-[var(--muted)]">
                  {reviewItems.length} item{reviewItems.length === 1 ? '' : 's'} {reviewIds === null ? 'waiting for your review' : 'from this dump'}.
                </Dialog.Description>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => void cancelReview()}
                disabled={confirmingAll || actingId !== null}
                aria-label="Cancel dump and close" title="Cancel and discard unconfirmed items"
                className="inline-flex min-h-10 items-center rounded-lg bg-white/5 px-2 text-xs text-white/70"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <ul className="dump-review-list space-y-3" aria-label="Dump items">
              {reviewItems.map((item, itemIndex) => {
                const notSure = isNotSure(item);
                const effectiveType = edits[item.id] ?? item.proposed_type;
                const savingsTarget = item.extracted?.category === 'savings_target';
                const contribution = item.extracted?.semantic?.role === 'contribution';
                const timing = fieldEdits[item.id]?.timing ?? ((item.date_certainty === 'tentative' && item.event_date ? 'tentative-' : '') + (item.extracted?.dateRole ?? 'scheduled'));
                const datedTask = effectiveType === 'task' && (!item.extracted?.frequency || item.extracted.frequency === 'one_off');
                const meta = typeMeta(item, effectiveType);
                const TypeIcon = meta.icon;
                return (
                  <li
                    key={item.id}
                    style={{ animationDelay: `${Math.min(itemIndex, 4) * 60}ms` }}
                    className={`proto-dump-card flex flex-wrap items-center gap-2 rounded-2xl border bg-black/30 px-4 py-3 ${meta.edge} ${
                      notSure
                        ? 'dump-card-uncertain'
                        : 'border-white/10'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-sm text-white">
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${meta.chip}`}
                        >
                          <TypeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          {meta.label}
                        </span>
                        <span className="min-w-0 break-words">{fieldEdits[item.id]?.title ?? item.title}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--theme-text-muted)]">
                        {`→ ${meta.destination}`}
                        {effectiveType !== 'task' && (item.amount != null || fieldEdits[item.id]?.amount)
                          ? ` · ${item.extracted?.amountApproximate ? 'about ' : ''}${CURRENCY_SYMBOL[item.currency ?? 'NGN'] ?? '₦'}${Number((fieldEdits[item.id]?.amount||String(item.amount)).replace(/,/g,'')).toLocaleString('en-NG',{maximumFractionDigits:2})}`
                          : ''}
                        {item.course_code ? ` · ${item.course_code}` : ''}
                        {item.extracted?.frequency ? ` · ${item.extracted.frequency.replace('_', ' ')}` : ''}
                        {item.extracted?.wealthCategory ? ` · ${item.extracted.wealthCategory}` : ''}
                        {item.extracted?.counterparty ? ` · with ${item.extracted.counterparty}` : ''}
                        {item.extracted?.venue ? ` · ${item.extracted.venue}` : ''}
                        {item.extracted?.durationHours != null ? ` · ${item.extracted.durationHours}h` : ''}
                        {(fieldEdits[item.id]?.eventDate ?? item.event_date)
                          ? ` · ${fieldEdits[item.id]?.eventDate ?? item.event_date}${(datedTask ? timing.startsWith('tentative') : fieldEdits[item.id]?.eventDate === undefined && item.date_certainty !== 'confirmed') ? ' (tentative)' : ''}`
                          : ' · no date stated'}
                        {item.extracted?.semantic?.temporal?.clockTime && ` · ${item.extracted.semantic.temporal.clockTime} ${item.extracted.semantic.timezone}`}

                      </p>
                      {item.extracted?.question && (
                        <p className="mt-1 rounded-lg bg-[#A9E4F7]/15 px-2 py-1 text-xs font-semibold leading-snug text-[#E6F8FF]">
                          {item.extracted.question}
                        </p>
                      )}
                      {datedTask && (fieldEdits[item.id]?.eventDate??item.event_date)&&<p className="sub">{timing.includes('deadline')?'Deadline':'Scheduled'}</p>}
                      {item.extracted?.semantic?.disposition==='blocked'&&<p className="dump-review-uncertainty">Cannot file this item. Check the original wording.</p>}
                      {notSure&&<p className="dump-review-uncertainty">Check this interpretation</p>}
                      {effectiveType==='debt'&&<p className="dump-review-uncertainty">{fieldEdits[item.id]?.debtMovement||'Choose debt status in Edit'}</p>}
                      <details className="dump-edit"><summary>Edit</summary>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <label className="sr-only" htmlFor={`dump-title-${item.id}`}>Correct title for {item.title}</label>
                        <input
                          id={`dump-title-${item.id}`}
                          readOnly={contribution}
                          value={fieldEdits[item.id]?.title ?? item.title}
                          onChange={(e) => setFieldEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], title: e.target.value } }))}
                          className="min-h-10 min-w-36 flex-1 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white"
                        />
                        {effectiveType !== 'task' && <>
                        <label className="sr-only" htmlFor={`dump-amount-${item.id}`}>Correct amount for {item.title}</label>
                        <input
                          id={`dump-amount-${item.id}`}
                          inputMode="decimal"
                          value={fieldEdits[item.id]?.amount ?? (item.amount != null ? String(item.amount) : '')}
                          onChange={(e) => setFieldEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], amount: e.target.value } }))}
                          placeholder={savingsTarget ? 'Target ₦' : 'Amount'}
                          className="min-h-10 w-24 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white placeholder:text-white/40"
                        />
                        </>}
                        {datedTask && <select aria-label={'Date meaning for ' + item.title} value={timing}
                          className="min-h-10 rounded-lg bg-black/30 px-2 text-xs text-white"
                          onChange={e => setFieldEdits(prev => ({...prev, [item.id]: {...prev[item.id], timing:e.target.value}}))}>
                          <option value="deadline">Due by</option><option value="scheduled">Scheduled for</option>
                          <option value="tentative-deadline">Tentative deadline</option><option value="tentative-scheduled">Tentative plan</option>
                        </select>}
                        <label className="sr-only" htmlFor={`dump-date-${item.id}`}>Correct date for {item.title}</label>
                        <MomentField
                          id={`dump-date-${item.id}`}
                          type="date"
                          value={fieldEdits[item.id]?.eventDate ?? item.event_date ?? ''}
                          onChange={(e) => setFieldEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], eventDate: e.target.value, ...(datedTask ? { timing } : {}) } }))}
                          className="min-h-10 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white"
                        />
                      </div>
                    {effectiveType === 'debt' && (
                      <>
                        <label className="sr-only" htmlFor={`dump-counterparty-${item.id}`}>
                          Who is this debt with?
                        </label>
                        <input
                          id={`dump-counterparty-${item.id}`}
                          value={counterparties[item.id] ?? item.extracted?.counterparty ?? ''}
                          onChange={(e) =>
                            setCounterparties((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Who with?"
                          className="min-h-10 w-28 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white placeholder:text-white/40"
                        />
                        <label className="sr-only" htmlFor={`dump-debt-kind-${item.id}`}>Debt direction for {item.title}</label>
                        <select id={`dump-debt-kind-${item.id}`}
                          value={fieldEdits[item.id]?.debtKind ?? (item.extracted?.debtKind === 'receivable' ? 'receivable' : 'liability')}
                          className="min-h-10 rounded-lg bg-black/30 px-2 text-xs text-white"
                          onChange={e => setFieldEdits(prev => ({ ...prev, [item.id]: { ...prev[item.id], debtKind: e.target.value as 'liability' | 'receivable' } }))}>
                          <option value="liability">You owe</option>
                          <option value="receivable">Owed to you</option>
                        </select>
                        <label className="sr-only" htmlFor={`dump-debt-movement-${item.id}`}>Debt status for {item.title}</label>
                        <select id={`dump-debt-movement-${item.id}`}
                          value={fieldEdits[item.id]?.debtMovement ?? ''}
                          className="min-h-10 rounded-lg bg-black/30 px-2 text-xs text-white"
                          onChange={e => setFieldEdits(prev => ({ ...prev, [item.id]: { ...prev[item.id], debtMovement: e.target.value as 'existing' | 'new' } }))}>
                          <option value="" disabled>Choose debt status</option>
                          <option value="existing">Existing obligation · no new cash</option>
                          <option value="new">New borrowing/lending · cash moved</option>
                        </select>
                      </>
                    )}
                    {!savingsTarget && !contribution && <><label className="sr-only" htmlFor={`dump-type-${item.id}`}>
                      Correct type for {item.title}
                    </label>
                    <select
                      id={`dump-type-${item.id}`}
                      value={edits[item.id] ?? (item.extracted?.question ? '' : item.proposed_type)}
                      onChange={(e) =>
                        setEdits((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      className="min-h-10 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white"
                    >
                      {item.extracted?.question && !edits[item.id] && (
                        <option value="" disabled>Choose type</option>
                      )}
                      {TYPES.map((t) => (
                        <option key={t} value={t}>
                          {TYPE_META[t].label}
                        </option>
                      ))}
                    </select></>}
                      </details>
                      <details className="dump-source"><summary>Original and interpretation</summary><p className="sub">CrysTrack learns from your correction.</p>
                      <p className="dump-review-original">Original: {item.raw_segment}</p>
                      {item.reasons?.length > 0 && (
                        <details className="mt-1 text-xs leading-snug text-[var(--muted)]"><summary className="cursor-pointer">Why CrysTrack read it this way</summary><p className="mt-1">
                          {[...item.reasons]
                            .sort((a, b) => Number(b.startsWith('Learned from your correction')) - Number(a.startsWith('Learned from your correction')))
                            .slice(0, 3)
                            .join(' · ')}
                        </p></details>
                      )}
                      </details>
                    </div>
                    <button
                      type="button"
                      onClick={() => void actOne(item, 'confirm')}
                      disabled={item.extracted?.semantic?.disposition === 'blocked' || needsAnswer(item) || confirmingAll || actingId !== null}
                      aria-label={`Confirm ${item.title}`}
                      className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#1E7EA0]/20 px-3 text-xs font-semibold text-[#E6F8FF] disabled:opacity-40"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" /> Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => void actOne(item, 'dismiss')}
                      disabled={confirmingAll || actingId !== null}
                      aria-label={`Dismiss ${item.title}`}
                      className="inline-flex min-h-10 items-center rounded-lg bg-white/5 px-2 text-xs text-white/70"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="dump-review-footer">
              {reviewMessage && <p role="status" className="dump-review-message">{reviewMessage}</p>}
              <button
                type="button"
                onClick={confirmAll}
                disabled={confirmingAll || actingId !== null}
                className="dump-review-confirm flex min-h-12 w-full items-center justify-center gap-2 disabled:opacity-50"
              >
                {confirmingAll ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-4 w-4" aria-hidden="true" />
                )}
                Confirm all ({reviewItems.length})
              </button>
              <button type="button" onClick={() => void cancelReview()} disabled={confirmingAll || actingId !== null} className="mt-2 min-h-11 w-full rounded-lg text-sm text-[var(--text)] underline underline-offset-4">Cancel dump</button>
              <p className="mt-2 text-center text-xs text-[var(--theme-text-muted)]">
                Cancel discards the unconfirmed items in this review.
              </p>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      </div>
    </section>
  );
}
