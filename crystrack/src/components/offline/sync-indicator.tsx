'use client';

import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { failedCaptures, offlineOwner, OUTBOX_SIGNAL_KEY, outboxStatus, resolveFailedCapture, syncOutbox, type OutboxEntry } from '@/lib/offline-first';
import { isRestrictedPreview } from '@/lib/preview/mode';

/**
 * The only routine offline UI: a small, calm pill that appears solely
 * while changes are waiting to sync. No banner, no blocking state, no
 * action required — syncing is automatic; tapping just retries sooner.
 */
export function SyncIndicator() {
  const [{ pending, failed }, setStatus] = useState({ pending: 0, failed: 0 });
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<OutboxEntry[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isRestrictedPreview()) return;
    let alive = true;
    const refresh = () => {
      void outboxStatus().then((status) => {
        if (alive) setStatus(status);
      });
      if (open) void failedCaptures().then(entries => {
        if (alive) setRows(entries);
      }).catch(() => { if (alive) setError('This device’s offline storage is unavailable.'); });
    };
    const crossTabUpdate = (event: StorageEvent) => { if (event.key === OUTBOX_SIGNAL_KEY) refresh(); };
    refresh();
    window.addEventListener('crystrack-outbox-changed', refresh);
    window.addEventListener('storage', crossTabUpdate);
    return () => {
      alive = false;
      window.removeEventListener('crystrack-outbox-changed', refresh);
      window.removeEventListener('storage', crossTabUpdate);
    };
  }, [open]);

  if (isRestrictedPreview() || (!open && pending === 0 && failed === 0)) return null;
  const finish = async (entry: OutboxEntry, action: 'retry' | 'dismiss', correction?: string) => {
    setError('');
    try { await resolveFailedCapture(entry, action, correction); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the capture.'); }
  };
  return (
    <Dialog.Root open={open} onOpenChange={value => { setOpen(value); setRows([]); setError(''); }}>
    {(pending > 0 || failed > 0) && <button
      type="button"
      onClick={() => failed ? setOpen(true) : void syncOutbox()}
      className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-1/2 z-[71] -translate-x-1/2 rounded-full border border-white/15 bg-[#0B2A3D]/85 px-4 py-2 text-xs text-[#E6F8FF] shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7] min-[761px]:bottom-4"
      aria-live="polite"
      aria-haspopup={failed ? 'dialog' : undefined}
    >
      {failed > 0 && `${failed} unsynced ${failed === 1 ? 'change needs' : 'changes need'} review. `}
      {pending > 0 && `Saved on this device · ${pending} ${pending === 1 ? 'change' : 'changes'} will sync automatically`}
    </button>}
    <Dialog.Portal>
      <Dialog.Overlay className="arctic-utility-overlay" />
      <Dialog.Content className="arctic-utility-dialog">
        <Dialog.Title>Review offline captures</Dialog.Title>
        <Dialog.Description>Check rejected changes before retrying or removing them from this device.</Dialog.Description>
        {error && <p role="alert">{error}</p>}
        {rows.filter(entry => entry.owner === offlineOwner()).map(entry => (
          <CaptureRow key={`${entry.id}:${entry.attempts}`} entry={entry} finish={finish} />
        ))}
        {!rows.length && <p>No rejected captures to review.</p>}
        <Dialog.Close className="arctic-btn">Close</Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
    </Dialog.Root>
  );
}

function CaptureRow({ entry, finish }: { entry: OutboxEntry; finish: (entry: OutboxEntry, action: 'retry' | 'dismiss', correction?: string) => Promise<void> }) {
  const dump = entry.kind === 'dump';
  const original = String(dump ? entry.body.text ?? '' : entry.body.amount ?? '');
  const [value, setValue] = useState(original);
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [busy, setBusy] = useState(false);
  const conflict = entry.failure === 'conflict';
  const run = async (action: 'retry' | 'dismiss') => {
    setBusy(true);
    try { await finish(entry, action, action === 'retry' && value !== original ? value : undefined); }
    finally { setBusy(false); }
  };
  return <section className="my-4 space-y-2 rounded-lg border border-white/15 p-3">
    <h3>{dump ? 'Dump capture' : `Money entry · ${String(entry.body.flowKind ?? entry.body.type ?? '')}`}</h3>
    <p>{String(entry.body.capturedAt || entry.body.date || new Date(entry.createdAt).toISOString())} {String(entry.body.timezone ?? '')}</p>
    {!dump && <p>{[entry.body.source, entry.body.category, entry.body.note].filter(Boolean).map(String).join(' · ')}</p>}
    {conflict && <p>A record may already exist. Check before dismissing or submitting a separate entry.</p>}
    <label className="block">
      {dump ? 'Capture text' : 'Amount (NGN)'}
      {dump ? <textarea className="block w-full bg-transparent" value={value} readOnly={conflict} maxLength={10000} onChange={event => setValue(event.target.value)} />
        : <input className="block w-full bg-transparent" inputMode="decimal" value={value} readOnly={conflict} onChange={event => setValue(event.target.value)} />}
    </label>
    <button type="button" className="arctic-btn" disabled={busy} onClick={() => void run('retry')}>Retry</button>{' '}
    <button type="button" className="arctic-btn" disabled={busy} onClick={() => confirmDismiss ? void run('dismiss') : setConfirmDismiss(true)}>
      {confirmDismiss ? 'Confirm local dismissal' : 'Dismiss from this device'}
    </button>
  </section>;
}
