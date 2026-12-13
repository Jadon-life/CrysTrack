'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '@/components/layout/auth-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';

type VaultAPI = {
  saveSnapshot(data: unknown, passphrase: string): Promise<{savedAt: string;taskCount: number}>;
  hasVault(): Promise<boolean>;
  hasLocalRecord(): Promise<boolean>;
  deleteVault(passphrase: string, owner: string): Promise<void>;
  removeLocalWorkspace(): Promise<boolean>;
};
declare global {
  interface Window { CrysTrackOfflineVault?: VaultAPI }
}
async function loadVaultScript(): Promise<VaultAPI> {
  if (window.CrysTrackOfflineVault) return window.CrysTrackOfflineVault;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-crys-offline]');
    const script = existing || document.createElement('script');
    const done = () => resolve();
    const fail = () => reject(new Error('Offline workspace code is unavailable. Reconnect and try again.'));
    script.addEventListener('load', done, { once: true });
    script.addEventListener('error', fail, { once: true });
    if (!existing) {
      script.src = '/offline-workspace.js';
      script.async = true;
      script.dataset.crysOffline = 'true';
      document.head.appendChild(script);
    }
  });
  if (!window.CrysTrackOfflineVault) throw new Error('Offline setup is unavailable in this browser.');
  return window.CrysTrackOfflineVault;
}
export function OfflineWorkspaceControls() {
  const {user} = useAuth();
  const [passphrase, setPassphrase] = useState('');
  const [, setReady] = useState(false);
  const [exists, setExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const preview = isRestrictedPreview();
  useEffect(() => {
    if (preview || !user) return;
    let alive = true;
    void loadVaultScript().then(async api => {
      const found = await api.hasLocalRecord();
      if (alive) { setReady(true); setExists(found); }
    }).catch(e=>{if (alive) setMessage(e.message);});
    return () => {alive = false;};
  }, [preview, user?.id]);

  const prepare = async () => {
    setMessage('Offline access is temporarily paused while CrysTrack access is fixed. Your online account is unaffected.');
  };
  const remove = async () => {
    if (!user || preview || busy) return;
    if (!window.confirm(passphrase.length >= 12
      ? 'Remove this device’s encrypted offline workspace?'
      : 'Remove the local offline workspace without its passphrase? Your CrysTrack account and online data stay safe. Any unsynced offline edits or device-only notes in that local copy will be lost.')) return;
    setBusy(true);
    try {
      const api=await loadVaultScript();
      if (passphrase.length >= 12) await api.deleteVault(passphrase,user.id);
      else await api.removeLocalWorkspace();
      setExists(await api.hasLocalRecord());
      setPassphrase('');
      setMessage('Offline workspace removed from this device (if no pending edits were kept).');
    }catch(e){setMessage(e instanceof Error?e.message:'Could not remove the encrypted workspace.');}
    finally{setBusy(false);}
  };
  return (
    <section aria-label="Secure offline workspace" className="rounded-2xl border border-cyan-100/20 bg-cyan-950/20 p-4 space-y-3">
      <h3 className="text-lg font-semibold text-white">Offline workspace</h3>
      <p className="text-sm text-slate-200">
        Offline access is temporarily paused: the service worker that installed it could strand users on an offline page, so it has been removed. Your online CrysTrack account and data are unaffected. An existing device copy can still be removed below.
      </p>
      <p className="text-xs text-amber-100">
        Do not forget the passphrase; CrysTrack cannot recover it. Shared device? Remove this copy when finished.
        Your main CrysTrack database is not replaced by this device snapshot.
      </p>
      <label className="block text-sm text-slate-200" htmlFor="offline-vault-password">Offline passphrase (at least 12 characters)</label>
      <input id="offline-vault-password" type="password" minLength={12} maxLength={200}
        autoComplete="new-password" value={passphrase} onChange={e=>setPassphrase(e.target.value)}
        disabled={busy||preview} placeholder="Create or enter your saved passphrase"
        className="w-full rounded-xl border border-white/20 bg-slate-950/70 p-3 text-white" />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled onClick={()=>void prepare()}
          className="min-h-11 rounded-xl border border-cyan-300/50 px-4 text-cyan-100 disabled:opacity-40">
          Offline access paused
        </button>
        {exists && <button type="button" disabled={busy||preview} onClick={()=>void remove()}
          className="min-h-11 rounded-xl border border-red-300/40 px-4 text-sm text-red-200 disabled:opacity-40">Remove device copy</button>}
      </div>
      {message && <p role="status" className="text-sm text-cyan-100">{message}</p>}
    </section>
  );
}
