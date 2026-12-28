'use client';

import React, { useEffect, useState } from 'react';
import { ArcticDialog } from '@/components/shared/arctic-dialog';
import { failedCaptures, offlineOwner, OUTBOX_SIGNAL_KEY, outboxStatus, resolveFailedCapture, syncOutbox, type OutboxEntry } from '@/lib/offline-first';
import { isRestrictedPreview } from '@/lib/preview/mode';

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
      if (!offlineOwner()) setRows([]);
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
  const finish = async (entry: OutboxEntry, action: 'retry' | 'dismiss') => {
    setError('');
    try { await resolveFailedCapture(entry, action); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the capture.'); }
  };
  const summary = <span aria-live="polite">
    {failed > 0 && `${failed} unsynced ${failed === 1 ? 'change needs' : 'changes need'} review. `}
    {pending > 0 && `Saved on this device · ${pending} ${pending === 1 ? 'change' : 'changes'} will sync automatically`}
  </span>;
  return <>
    {(pending > 0 || failed > 0) && <button type="button"
      className="fixed bottom-24 left-1/2 z-40 -translate-x-1/2 rounded-full border border-white/15 bg-[#0B2A3D] px-4 py-2 text-xs text-[#E6F8FF]"
      onClick={() => failed ? setOpen(true) : void syncOutbox()}>{summary}</button>}
    {open && <ArcticDialog title="Review offline captures"
      description="Check for an existing record before retrying. Dismissal only removes the local copy."
      onClose={() => { setOpen(false); setRows([]); setError(''); }}>
      {error && <p role="alert">{error}</p>}
      {rows.filter(entry => entry.owner === offlineOwner()).map(entry => (
        <CaptureRow key={entry.id + ':' + entry.attempts} entry={entry} finish={finish} />
      ))}
      {!rows.length && <p>No rejected captures to review.</p>}
    </ArcticDialog>}
  </>;
}

function CaptureRow({ entry, finish }: { entry: OutboxEntry; finish: (entry: OutboxEntry, action: 'retry' | 'dismiss') => Promise<void> }) {
  const dump = entry.kind === 'dump';
  const original = String(dump ? entry.body.text ?? '' : entry.body.amount ?? entry.body.actualAmount ?? entry.body.amountMin ?? '');
  const label = entry.url.endsWith('/allocate') ? 'Savings allocation'
    : entry.url.endsWith('/debts') ? entry.method==='PATCH' ? 'Debt repayment' : 'Debt'
    : entry.url.endsWith('/expected') ? entry.method==='PATCH' ? 'Expected money confirmation' : 'Expected money'
    : 'Money entry';
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: 'retry' | 'dismiss') => {
    setBusy(true);
    try { await finish(entry, action); }
    finally { setBusy(false); }
  };
  return <section className="my-4 space-y-2 rounded-lg border border-white/15 p-3">
    <h3>{dump ? 'Dump capture' : `${label} · ${String(entry.body.flowKind ?? entry.body.type ?? '')}`}</h3>
    {entry.failure==='uncertain' && <p role="alert">Outcome uncertain. Check Wealth first. Retry resends this exact transaction once.</p>}
    <p>{String(entry.body.capturedAt || entry.body.date || new Date(entry.createdAt).toISOString())} {String(entry.body.timezone ?? '')}</p>
    {!dump && <p>{[entry.body.source,entry.body.counterparty,entry.body.title,entry.body.category,entry.body.note].filter(Boolean).map(String).join(' · ')}</p>}
    <p className="whitespace-pre-wrap">{dump ? original : 'Amount (NGN) ' + original}</p>
    <button type="button" className="arctic-btn" disabled={busy} onClick={() => void run('retry')}>Retry</button>{' '}
    <button type="button" className="arctic-btn" disabled={busy} onClick={() => confirmDismiss ? void run('dismiss') : setConfirmDismiss(true)}>
      {confirmDismiss ? 'Confirm local dismissal' : 'Dismiss from this device'}
    </button>
  </section>;
}
