'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '@/components/layout/auth-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';
import {
  clearDeviceData,
  lastSyncAt,
  pendingCount,
  syncOutbox,
} from '@/lib/offline-first';

type VaultAPI = {
  hasLocalRecord(): Promise<boolean>;
  removeLocalWorkspace(): Promise<boolean>;
};
declare global {
  interface Window { CrysTrackOfflineVault?: VaultAPI }
}

/**
 * Legacy encrypted-vault copies (pre offline-first) can still be removed.
 * The script is loaded only to check/remove that old copy; new offline
 * behaviour needs no passphrase, no setup, and no opt-in.
 */
async function loadVaultScript(): Promise<VaultAPI> {
  if (window.CrysTrackOfflineVault) return window.CrysTrackOfflineVault;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-crys-offline]');
    const script = existing || document.createElement('script');
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', () => reject(new Error('Legacy offline code is unavailable.')), { once: true });
    if (!existing) {
      script.src = '/offline-workspace.js';
      script.async = true;
      script.dataset.crysOffline = 'true';
      document.head.appendChild(script);
    }
  });
  if (!window.CrysTrackOfflineVault) throw new Error('Legacy offline copy is unavailable in this browser.');
  return window.CrysTrackOfflineVault;
}

export function OfflineWorkspaceControls() {
  const { user } = useAuth();
  const userId = user?.id;
  const preview = isRestrictedPreview();
  const [pending, setPending] = useState(0);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [legacyExists, setLegacyExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (preview || !userId) return;
    let alive = true;
    const refresh = () => {
      void pendingCount().then((count) => { if (alive) setPending(count); });
      if (alive) setLastSync(lastSyncAt());
    };
    refresh();
    window.addEventListener('crystrack-outbox-changed', refresh);
    void loadVaultScript()
      .then((api) => api.hasLocalRecord())
      .then((found) => { if (alive) setLegacyExists(found); })
      .catch(() => null);
    return () => {
      alive = false;
      window.removeEventListener('crystrack-outbox-changed', refresh);
    };
  }, [preview, userId]);

  const clear = async () => {
    if (busy || preview) return;
    if (!window.confirm(pending > 0
      ? `Remove this device's saved copy? ${pending} change${pending === 1 ? '' : 's'} waiting to sync will be lost. Your account and synced data stay safe.`
      : "Remove this device's saved copy? Your account and synced data stay safe; CrysTrack will simply download fresh data next time.")) return;
    setBusy(true);
    try {
      await clearDeviceData();
      if (legacyExists) {
        const api = await loadVaultScript();
        await api.removeLocalWorkspace();
        setLegacyExists(await api.hasLocalRecord());
      }
      setPending(0);
      setLastSync(null);
      setMessage('Device copy removed.');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not remove the device copy.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Offline and sync" className="rounded-2xl border border-[#E6F8FF]/20 bg-[#0B2A3D]/20 p-4 space-y-3">
      <h3 className="text-lg font-semibold text-white">Offline &amp; sync</h3>
      <p className="text-sm text-[#A9E4F7]">
        CrysTrack works offline automatically — no setup and no passphrase.
        Routines, money entries and dumps you save without a connection are
        kept on this device and sync by themselves when the connection
        returns. Your last saved copy also opens offline.
      </p>
      <p className="text-sm text-[#A9E4F7]" role="status">
        {pending > 0
          ? `${pending} change${pending === 1 ? '' : 's'} waiting to sync.`
          : 'Everything on this device is synced.'}
        {lastSync ? ` Last synced ${new Date(lastSync).toLocaleString()}.` : ''}
      </p>
      <p className="text-xs text-[#A9E4F7]">
        The device copy belongs to your account only: signing out or
        switching accounts removes it. On a shared device, clear it below
        when you finish.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {pending > 0 && (
          <button type="button" disabled={busy || preview}
            onClick={() => void syncOutbox()}
            className="min-h-11 rounded-xl border border-[#A9E4F7]/50 px-4 text-[#E6F8FF] disabled:opacity-40">
            Sync now
          </button>
        )}
        <button type="button" disabled={busy || preview} onClick={() => void clear()}
          className="min-h-11 rounded-xl border border-[#A9E4F7]/40 px-4 text-sm text-[#A9E4F7] disabled:opacity-40">
          Clear device copy
        </button>
      </div>
      {message && <p role="status" className="text-sm text-[#E6F8FF]">{message}</p>}
    </section>
  );
}
