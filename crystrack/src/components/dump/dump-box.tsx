'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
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
  const [busy, setBusy] = useState(false);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<Item[]>([]);
  const [counterparties, setCounterparties] = useState<Record<string, string>>({});
  const [fieldEdits, setFieldEdits] = useState<Record<string, { title?: string; amount?: string; eventDate?: string }>>({});
  const [history, setHistory] = useState<Array<{ id: string; raw_text: string; created_at: string; items: Item[] }> | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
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
        onCompactOpenChange?.(false);
        setMessage('Saved on this device. It will be sorted automatically when the connection returns.');
        return;
      }
      const fresh: Item[] = data.items ?? [];
      setItems((prev) => [...fresh, ...prev]);
      setText('');
      onCompactOpenChange?.(false);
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
    // on a default: the owner must choose the type first.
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
    <section className={command ? 'dump-command-wrap' : 'proto-hero min-w-0 p-6 sm:p-7'} aria-label="Dump it here">
      {command && <Dialog.Root open={compactOpen} onOpenChange={onCompactOpenChange}>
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
              <Dialog.Close className="grid h-11 w-11 place-items-center" aria-label="Close composer"><X size={20} /></Dialog.Close>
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
        <span className="proto-pin is-live"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Dump brain</span>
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

      {!command && items.length > 0 && !sheetOpen && (
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#4DB6D6]/15 px-3 text-xs font-semibold text-[#E6F8FF]"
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

      {sheetOpen && items.length > 0 && (
        <div
          className="proto-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dump-sheet-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSheetOpen(false);
          }}
        >
          <div className="proto-sheet" style={{ maxWidth: 640 }}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="dump-sheet-title" className="text-2xl font-extrabold tracking-tight text-white">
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
              {items.map((item, itemIndex) => {
                const notSure = isNotSure(item);
                const effectiveType = edits[item.id] ?? item.proposed_type;
                const meta = typeMeta(item, effectiveType);
                const TypeIcon = meta.icon;
                return (
                  <li
                    key={item.id}
                    style={{ animationDelay: `${itemIndex * 90}ms` }}
                    className={`proto-dump-card flex flex-wrap items-center gap-2 rounded-2xl border bg-black/30 px-4 py-3 ${meta.edge} ${
                      notSure
                        ? 'border-[#A9E4F7]/70 shadow-[0_0_0_2px_rgba(169,228,247,0.35)]'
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
                        <p className="mt-1 rounded-lg bg-[#A9E4F7]/15 px-2 py-1 text-xs font-semibold leading-snug text-[#E6F8FF]">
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
                        <span className="mt-1 inline-block rounded-full bg-[#A9E4F7] px-2 py-0.5 text-[11px] font-bold text-[#0B2A3D]">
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
                      className="inline-flex min-h-10 items-center gap-1 rounded-lg bg-[#1E7EA0]/20 px-3 text-xs font-semibold text-[#E6F8FF] disabled:opacity-40"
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

            <div className="sticky bottom-0 mt-4 bg-transparent pb-1 pt-2">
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
      </div>
    </section>
  );
}
