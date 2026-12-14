'use client';

import React, { useEffect, useState } from 'react';
import { pendingCount, syncOutbox } from '@/lib/offline-first';
import { isRestrictedPreview } from '@/lib/preview/mode';

/**
 * The only routine offline UI: a small, calm pill that appears solely
 * while changes are waiting to sync. No banner, no blocking state, no
 * action required — syncing is automatic; tapping just retries sooner.
 */
export function SyncIndicator() {
  const [pending, setPending] = useState(0);

  useEffect(() => {
    if (isRestrictedPreview()) return;
    let alive = true;
    const refresh = (event?: Event) => {
      const detail = (event as CustomEvent<{ pending?: number }> | undefined)?.detail;
      if (typeof detail?.pending === 'number') {
        if (alive) setPending(detail.pending);
        return;
      }
      void pendingCount().then((count) => {
        if (alive) setPending(count);
      });
    };
    refresh();
    window.addEventListener('crystrack-outbox-changed', refresh);
    return () => {
      alive = false;
      window.removeEventListener('crystrack-outbox-changed', refresh);
    };
  }, []);

  if (isRestrictedPreview() || pending === 0) return null;
  return (
    <button
      type="button"
      onClick={() => void syncOutbox()}
      className="fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-full border border-white/15 bg-slate-950/85 px-4 py-2 text-xs text-slate-100 shadow-lg backdrop-blur focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-200"
      role="status"
      aria-live="polite"
    >
      Saved on this device · {pending} change{pending === 1 ? '' : 's'} will sync automatically
    </button>
  );
}
