'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  Gauge,
  GraduationCap,
  HandCoins,
  History,
  Repeat,
  ListTodo,
  Loader2,
  PiggyBank,
  Receipt,
  Sparkles,
  StickyNote,
  Target,
  Wallet,
  X,
} from 'lucide-react';
import { GlassCard } from '@/components/shared/glass-card';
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
    frequency?: string | null; counterparty?: string | null; debtKind?: string | null;
    direction?: string | null; wealthCategory?: string | null; venue?: string | null; durationHours?: number | null;
    question?: string | null;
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
    chip: 'bg-emerald-400/15 text-emerald-200',
    edge: 'border-l-4 border-l-emerald-400',
  },
  assignment: {
    label: 'Assignment / test',
    destination: 'Assignments / Calendar',
    icon: GraduationCap,
    chip: 'bg-amber-400/15 text-amber-200',
    edge: 'border-l-4 border-l-amber-400',
  },
  expense: {
    label: 'Expense',
    destination: 'Wealth · money out',
    icon: Receipt,
    chip: 'bg-rose-400/15 text-rose-200',
    edge: 'border-l-4 border-l-rose-400',
  },
  income: {
    label: 'Income',
    destination: 'Wealth · money in',
    icon: Wallet,
    chip: 'bg-teal-400/15 text-teal-200',
    edge: 'border-l-4 border-l-teal-300',
  },
  goal: {
    label: 'Goal',
    destination: 'Goals',
    icon: Target,
    chip: 'bg-violet-400/15 text-violet-200',
    edge: 'border-l-4 border-l-violet-400',
  },
  note: {
    label: 'Note',
    destination: 'Notes (searchable)',
    icon: StickyNote,
    chip: 'bg-sky-400/15 text-sky-200',
    edge: 'border-l-4 border-l-sky-300',
  },
  bill: {
    label: 'Bill',
    destination: 'Wealth · recurring bill',
    icon: Repeat,
    chip: 'bg-orange-400/15 text-orange-200',
    edge: 'border-l-4 border-l-orange-400',
  },
  budget: {
    label: 'Budget',
    destination: 'Wealth · monthly limit',
    icon: Gauge,
    chip: 'bg-cyan-400/15 text-cyan-200',
    edge: 'border-l-4 border-l-cyan-300',
  },
  expected: {
    label: 'Expected money',
    destination: 'Wealth · expected',
    icon: CalendarClock,
    chip: 'bg-lime-400/15 text-lime-200',
    edge: 'border-l-4 border-l-lime-300',
  },
  debt: {
    label: 'Debt',
    destination: 'Wealth · debts',
    icon: HandCoins,
    chip: 'bg-fuchsia-400/15 text-fuchsia-200',
    edge: 'border-l-4 border-l-fuchsia-400',
  },
};

function typeMeta(item: Item, effectiveType: string) {
  const meta = TYPE_META[effectiveType] ?? TYPE_META.note;
  // Savings is a goal contribution with its own face: piggy bank, and the
  // destination says savings so it never reads as spending.
  if (effectiveType === 'goal' && item.extracted?.category === 'savings') {
    return { ...meta, label: 'Savings', destination: 'Wealth target · savings', icon: PiggyBank };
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

export function DumpBox() {
  const [text, setText] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<Item[]>([]);
  const [counterparties, setCounterparties] = useState<Record<string, string>>({});
  const [fieldEdits, setFieldEdits] = useState<Record<string, { title?: string; amount?: string; eventDate?: string }>>({});
  const [history, setHistory] = useState<Array<{ id: string; raw_text: string; created_at: string; items: Item[] }> | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const learnedRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    fetcher('/api/dumps')
      .then((data) => {
        if (active) { setItems(Array.isArray(data?.items) ? data.items : []); setWatchlist(Array.isArray(data?.watchlist) ? data.watchlist : []); }
      })
      .catch(() => {
        /* storage not migrated yet: stay quiet until the user dumps */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!sheetOpen) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheetOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sheetOpen]);

  async function submit() {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const data = await post('/api/dumps', {
        text: text.trim(),
        idempotencyKey: crypto.randomUUID(),
      });
      if (isQueued(data)) {
        // Captured offline: sorting happens when it syncs, nothing is lost.
        setText('');
        setMessage('Saved on this device. It will be sorted automatically when the connection returns.');
        return;
      }
      const fresh: Item[] = data.items ?? [];
      setItems((prev) => [...fresh, ...prev]);
      setText('');
      if (fresh.length > 0) setSheetOpen(true);
      setMessage('Sorted. Check the cards before anything is saved.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not sort that dump.');
    } finally {
      setBusy(false);
    }
  }

  async function act(item: Item, action: 'confirm' | 'dismiss'): Promise<boolean> {
    const correctedType = edits[item.id];
    // Always-ask cards (e.g. bare "collected 3k from Faith") cannot file
    // on a default: Emmanuel must choose the type first.
    if (action === 'confirm' && item.extracted?.question && !correctedType) {
      setMessage(item.extracted.question);
      return false;
    }
    try {
      const counterparty = counterparties[item.id]?.trim();
      const fe = fieldEdits[item.id] ?? {};
      const amountEdit = fe.amount?.trim() ? Number(fe.amount.replace(/,/g, '')) : null;
      const data = await post(`/api/dumps/items/${item.id}/confirm`, {
        action,
        ...(action === 'confirm' && correctedType
          && (correctedType !== item.proposed_type || item.extracted?.question)
          ? { correctedType }
          : {}),
        ...(action === 'confirm' && counterparty ? { counterparty } : {}),
        ...(action === 'confirm' && fe.title?.trim() && fe.title.trim() !== item.title
          ? { title: fe.title.trim() } : {}),
        ...(action === 'confirm' && amountEdit != null && Number.isFinite(amountEdit) && amountEdit > 0
          && amountEdit !== Number(item.amount ?? 0) ? { amount: amountEdit } : {}),
        ...(action === 'confirm' && fe.eventDate && fe.eventDate !== item.event_date
          ? { eventDate: fe.eventDate, dateCertainty: 'confirmed' } : {}),
      });
      setItems((prev) => {
        const next = prev.filter((i) => i.id !== item.id);
        if (next.length === 0) setSheetOpen(false);
        return next;
      });
      // Show the learning immediately: "Learned — similar dumps will come
      // back as Debt." Filed-note follows when there is one.
      if (data?.learned) {
        learnedRef.current = data.learned;
        setMessage(data.note ? `${data.learned} ${data.note}` : data.learned);
      } else if (data?.note) setMessage(data.note);
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'That did not save. Try again.');
      return false;
    }
  }

  async function confirmAll() {
    if (confirmingAll || items.length === 0) return;
    const unanswered = items.find((item) => item.extracted?.question && !edits[item.id]);
    if (unanswered) {
      setMessage(unanswered.extracted?.question ?? 'Choose a type for the highlighted card first.');
      return;
    }
    setConfirmingAll(true);
    let filed = 0;
    for (const item of [...items]) {
      // Sequential on purpose: each confirm files one record; a failure
      // stops the rest so nothing half-files silently.
      const ok = await act(item, 'confirm');
      if (!ok) break;
      filed += 1;
    }
    if (filed > 0) {
      const filedMsg = `Filed ${filed} item${filed === 1 ? '' : 's'} to their places.`;
      setMessage(learnedRef.current ? `${learnedRef.current} ${filedMsg}` : filedMsg);
      learnedRef.current = null;
    }
    setConfirmingAll(false);
  }

  return (
    <GlassCard padding="md" className="min-w-0">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
        <p className="text-sm font-semibold text-white">Dump it here</p>
      </div>
      <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
        Type anything in your own words — one thing or many at once, separated by full stops, commas or new lines. CrysTrack sorts it, shows you
        the cards, and saves nothing until you confirm.
      </p>
      <label className="sr-only" htmlFor="dump-box-input">
        Dump anything
      </label>
      <textarea
        id="dump-box-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="Dump it here"
        className="mt-3 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-sm text-white placeholder:text-white/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300"
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="text-xs text-[var(--theme-text-muted)]" aria-live="polite">
          {message ?? 'No date? It stays tentative — nothing is invented.'}
        </p>
        <button
          type="button"
          onClick={submit}
          disabled={busy || !text.trim()}
          className="glass-button-primary inline-flex min-h-10 items-center gap-2 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          Sort it
        </button>
      </div>

      {items.length > 0 && !sheetOpen && (
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-amber-400/15 px-3 text-xs font-semibold text-amber-100"
        >
          {items.length} sorted item{items.length === 1 ? '' : 's'} waiting — review before saving
        </button>
      )}

      {watchlist.length > 0 && (
        <div className="mt-3 rounded-lg bg-sky-400/10 px-3 py-2 text-xs text-sky-100" aria-label="Watchlist, no date announced yet">
          <p className="font-semibold">Watchlist — no date announced yet</p>
          <ul className="mt-1 list-disc pl-4">
            {watchlist.map((w) => <li key={w.id}>{w.title}{w.course_code ? ` (${w.course_code})` : ''}</li>)}
          </ul>
        </div>
      )}

      <button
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
      </button>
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

      {sheetOpen && items.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dump-sheet-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSheetOpen(false);
          }}
        >
          <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-white/15 bg-[#0a1d33]/95 p-4 shadow-2xl sm:rounded-3xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="dump-sheet-title" className="text-base font-bold text-white">
                  Check before saving
                </h2>
                <p className="mt-0.5 text-xs text-[var(--theme-text-muted)]">
                  {items.length} item{items.length === 1 ? '' : 's'} from your dump. Fix the type, title, amount or date,
                  then Confirm all — each one files to its place. Amber = Not sure, check me.
                </p>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setSheetOpen(false)}
                aria-label="Close without saving"
                className="inline-flex min-h-10 items-center rounded-lg bg-white/5 px-2 text-xs text-white/70"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <ul className="mt-3 space-y-2">
              {items.map((item) => {
                const notSure = isNotSure(item);
                const effectiveType = edits[item.id] ?? item.proposed_type;
                const meta = typeMeta(item, effectiveType);
                const TypeIcon = meta.icon;
                return (
                  <li
                    key={item.id}
                    className={`flex flex-wrap items-center gap-2 rounded-xl border bg-black/20 px-3 py-2 ${meta.edge} ${
                      notSure
                        ? 'border-amber-300/70 shadow-[0_0_0_2px_rgba(255,196,107,0.35)]'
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
                        <span className="truncate">{item.title}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--theme-text-muted)]">
                        {`→ ${meta.destination}`}
                        {item.amount != null
                          ? ` · ${item.extracted?.amountApproximate ? 'about ' : ''}${CURRENCY_SYMBOL[item.currency ?? 'NGN'] ?? '₦'}${Number(item.amount).toLocaleString('en-NG')}`
                          : ''}
                        {item.course_code ? ` · ${item.course_code}` : ''}
                        {item.extracted?.frequency ? ` · ${item.extracted.frequency.replace('_', ' ')}` : ''}
                        {item.extracted?.wealthCategory ? ` · ${item.extracted.wealthCategory}` : ''}
                        {item.extracted?.counterparty ? ` · with ${item.extracted.counterparty}` : ''}
                        {item.extracted?.venue ? ` · ${item.extracted.venue}` : ''}
                        {item.extracted?.durationHours != null ? ` · ${item.extracted.durationHours}h` : ''}
                        {item.event_date
                          ? ` · ${item.event_date}${item.date_certainty !== 'confirmed' ? ' (tentative)' : ''}`
                          : ' · date not announced'}
                        {` · ${confidenceLabel(item)}`}
                      </p>
                      {item.extracted?.question && (
                        <p className="mt-1 rounded-lg bg-amber-300/15 px-2 py-1 text-xs font-semibold leading-snug text-amber-100">
                          {item.extracted.question}
                        </p>
                      )}
                      {item.reasons?.length > 0 && (
                        <p className="mt-0.5 text-[11px] leading-snug text-white/55">
                          {[...item.reasons]
                            .sort((a, b) => Number(b.startsWith('Learned from your correction')) - Number(a.startsWith('Learned from your correction')))
                            .slice(0, 3)
                            .join(' · ')}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <label className="sr-only" htmlFor={`dump-title-${item.id}`}>Correct title for {item.title}</label>
                        <input
                          id={`dump-title-${item.id}`}
                          value={fieldEdits[item.id]?.title ?? item.title}
                          onChange={(e) => setFieldEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], title: e.target.value } }))}
                          className="min-h-10 min-w-36 flex-1 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white"
                        />
                        <label className="sr-only" htmlFor={`dump-amount-${item.id}`}>Correct amount for {item.title}</label>
                        <input
                          id={`dump-amount-${item.id}`}
                          inputMode="decimal"
                          value={fieldEdits[item.id]?.amount ?? (item.amount != null ? String(item.amount) : '')}
                          onChange={(e) => setFieldEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], amount: e.target.value } }))}
                          placeholder="Amount"
                          className="min-h-10 w-24 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white placeholder:text-white/40"
                        />
                        <label className="sr-only" htmlFor={`dump-date-${item.id}`}>Correct date for {item.title}</label>
                        <input
                          id={`dump-date-${item.id}`}
                          type="date"
                          value={fieldEdits[item.id]?.eventDate ?? item.event_date ?? ''}
                          onChange={(e) => setFieldEdits((prev) => ({ ...prev, [item.id]: { ...prev[item.id], eventDate: e.target.value } }))}
                          className="min-h-10 rounded-lg border border-white/10 bg-black/30 px-2 text-xs text-white"
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-white/45">Fix anything wrong — CrysTrack learns from your correction.</p>
                      {notSure && (
                        <span className="mt-1 inline-block rounded-full bg-amber-300 px-2 py-0.5 text-[11px] font-bold text-amber-950">
                          Not sure — check me
                        </span>
                      )}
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
                      </>
                    )}
                    <label className="sr-only" htmlFor={`dump-type-${item.id}`}>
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
                    </select>
                    <button
                      type="button"
                      onClick={() => act(item, 'confirm')}
                      disabled={Boolean(item.extracted?.question && !edits[item.id])}
                      aria-label={`Confirm ${item.title}`}
                      className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-emerald-500/20 px-3 text-xs font-semibold text-emerald-100 disabled:opacity-40"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" /> Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => act(item, 'dismiss')}
                      aria-label={`Dismiss ${item.title}`}
                      className="inline-flex min-h-10 items-center rounded-lg bg-white/5 px-2 text-xs text-white/70"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="sticky bottom-0 mt-4 bg-[#0a1d33]/95 pb-1 pt-2">
              <button
                type="button"
                onClick={confirmAll}
                disabled={confirmingAll}
                className="glass-button-primary flex min-h-12 w-full items-center justify-center gap-2 disabled:opacity-50"
              >
                {confirmingAll ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-4 w-4" aria-hidden="true" />
                )}
                Confirm all ({items.length})
              </button>
              <p className="mt-2 text-center text-xs text-[var(--theme-text-muted)]">
                Nothing is saved until you confirm. Closing keeps them waiting.
              </p>
            </div>
          </div>
        </div>
      )}
    </GlassCard>
  );
}
