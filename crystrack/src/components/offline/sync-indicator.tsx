'use client';

import React, { useEffect, useState } from 'react';
import { outboxStatus, syncOutbox } from '@/lib/offline-first';
import { isRestrictedPreview } from '@/lib/preview/mode';

/**
 * The only routine offline UI: a small, calm pill that appears solely
 * while changes are waiting to sync. No banner, no blocking state, no
 * action required — syncing is automatic; tapping just retries sooner.
 */
export function SyncIndicator() {
  const [{ pending, failed }, setStatus] = useState({ pending: 0, failed: 0 });

  useEffect(() => {
    if (isRestrictedPreview()) return;
    let alive = true;
    const refresh = () => {
      void outboxStatus().then((status) => {
        if (alive) setStatus(status);
      });
    };
    refresh();
    window.addEventListener('crystrack-outbox-changed', refresh);
    return () => {
      alive = false;
      window.removeEventListener('crystrack-outbox-changed', refresh);
    };
  }, []);

  if (isRestrictedPreview() || (pending === 0 && failed === 0)) return null;
  return (
    <button
      type="button"
      onClick={() => void syncOutbox()}
      className="fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-full border border-white/15 bg-[#0B2A3D]/85 px-4 py-2 text-xs text-[#E6F8FF] shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]"
      role="status"
      aria-live="polite"
    >
      {failed > 0 && `${failed} unsynced ${failed === 1 ? 'change needs' : 'changes need'} review. `}
      {pending > 0 && `Saved on this device · ${pending} ${pending === 1 ? 'change' : 'changes'} will sync automatically`}
    </button>
  );
}
