'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '@/components/layout/auth-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';
import {
  clearDeviceData,
  lastSyncAt,
  lockOfflineProtection,
  offlineProtectionStatus,
  pendingCount,
  syncOutbox,
  unlockOfflineProtection,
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
 * The script is loaded only to check/remove that old copy. Active device
 * protection uses the separate outbox and read-cache stores.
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
  const [protection, setProtection] = useState<'off' | 'locked' | 'unlocked'>('off');
  const [passphrase, setPassphrase] = useState('');

  useEffect(() => {
    if (preview || !userId) return;
    let alive = true;
    const refresh = () => {
      void pendingCount().then((count) => { if (alive) setPending(count); });
      void offlineProtectionStatus().then((status) => { if (alive) setProtection(status); }).catch(() => {});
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

  const unlock = async () => {
    if (busy || preview) return;
    setBusy(true);
    try {
      await unlockOfflineProtection(passphrase);
      setPassphrase('');
      setMessage('Offline device copy unlocked.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not unlock the device copy.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Offline and sync" className="rounded-2xl border border-[#E6F8FF]/20 bg-[#0B2A3D]/20 p-4 space-y-3">
      <h3 className="text-lg font-semibold text-white">Offline &amp; sync</h3>
      <p className="text-sm text-[#A9E4F7]">
        Routines, money entries and dumps can wait on this device for reconnection.
        Use a device passphrase to encrypt pending captures and saved reads and keep them after sign-out.
      </p>
      <p className="text-sm text-[#A9E4F7]" role="status">
        {protection === 'locked' ? 'Unlock this device copy to review or sync its pending changes.' : pending > 0
          ? `${pending} change${pending === 1 ? '' : 's'} waiting to sync.`
          : 'Everything on this device is synced.'}
        {lastSync ? ` Last synced ${new Date(lastSync).toLocaleString()}.` : ''}
      </p>
      <p className="text-xs text-[#A9E4F7]">
        {protection === 'off'
          ? 'Pending changes stay on this device without encryption until you enable protection. Sign out after encrypting them on shared devices.'
          : 'The device copy locks on sign-out and stays on this device. Your device passphrase is required after reopening and cannot be recovered by CrysTrack.'}
      </p>
      {protection !== 'unlocked' && (
        <div className="flex flex-wrap items-center gap-2">
          <input type="password" aria-label="Offline device passphrase" value={passphrase} autoComplete="off"
            disabled={preview || busy} onChange={event => setPassphrase(event.target.value)}
            className="min-h-11 min-w-0 rounded-xl border border-[#A9E4F7]/50 bg-transparent px-3 text-white" />
          <button type="button" disabled={preview || busy || !passphrase} onClick={() => void unlock()}
            className="min-h-11 rounded-xl border border-[#A9E4F7]/50 px-4 text-[#E6F8FF] disabled:opacity-40">
            {protection === 'off' ? 'Encrypt device copy' : 'Unlock device copy'}
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {protection === 'unlocked' && <button type="button" onClick={lockOfflineProtection}
          className="min-h-11 rounded-xl border border-[#A9E4F7]/50 px-4 text-[#E6F8FF]">Lock device copy</button>}
        {pending > 0 && protection !== 'locked' && (
          <button type="button" disabled={busy || preview}
            onClick={() => void syncOutbox()}
            className="min-h-11 rounded-xl border border-[#A9E4F7]/50 px-4 text-[#E6F8FF] disabled:opacity-40">
            Sync now
          </button>
        )}
        <button type="button" disabled={busy || preview || protection === 'locked'} onClick={() => void clear()}
          className="min-h-11 rounded-xl border border-[#A9E4F7]/40 px-4 text-sm text-[#A9E4F7] disabled:opacity-40">
          Clear device copy
        </button>
      </div>
      {message && <p role="status" className="text-sm text-[#E6F8FF]">{message}</p>}
    </section>
  );
}
