'use client';

import React, { useEffect, useState } from 'react';
import { Copy, CircleNotch as Loader2, ShieldCheck, DeviceMobile as Smartphone, Trash as Trash2 } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';

// Android listener + iPhone parity, inside the WhatsApp digest card.
//
// Android: the companion listener app captures SELECTED groups only
// (friends/family and unselected groups keep normal popups and are never
// read), alerts ASAP on venue changes, and syncs batches here with a
// scoped token created below. The token is shown once; only its hash is
// stored on the server, and it can be revoked any time.
//
// iPhone: iOS gives no app a notification-listener API and Safari PWAs get
// no share target, so there is no honest silent-capture path. Parity is
// the same digest: Export Chat (Without Media) -> Save to Files -> import
// above, or copy messages and paste them. Nothing is faked.

type TokenRecord = {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  /** Computed when the list loads, so render stays pure. */
  dead?: boolean;
};

function markDead(rows: TokenRecord[]): TokenRecord[] {
  const now = Date.now();
  return rows.map((row) => ({
    ...row,
    dead: Boolean(row.revoked_at) ||
      (row.expires_at !== null && new Date(row.expires_at).getTime() <= now),
  }));
}

export function WhatsAppListenerPanel() {
  const [tokens, setTokens] = useState<TokenRecord[]>([]);
  const [storageReady, setStorageReady] = useState<boolean | null>(null);
  const [name, setName] = useState('Android listener');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fresh, setFresh] = useState<{ token: string; endpoint: string } | null>(null);
  const [copied, setCopied] = useState('');

  async function load() {
    try {
      const res = await fetch('/api/whatsapp/listener-tokens');
      const data = res.ok ? await res.json() : null;
      if (!data) return;
      setTokens(markDead(Array.isArray(data.tokens) ? data.tokens : []));
      setStorageReady(Boolean(data.storageReady));
    } catch {
      // Offline/slow network: leave the section quiet, digest still works.
    }
  }

  useEffect(() => {
    let active = true;
    void fetch('/api/whatsapp/listener-tokens')
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setTokens(markDead(Array.isArray(data.tokens) ? data.tokens : []));
        setStorageReady(Boolean(data.storageReady));
        })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  async function createToken() {
    setBusy(true);
    setError('');
    setFresh(null);
    try {
      const res = await fetch('/api/whatsapp/listener-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() || 'Android listener' }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token) throw new Error(data?.error || 'Could not create a token.');
      setFresh({
        token: data.token as string,
        endpoint: `${window.location.origin}${data.endpointPath as string}`,
      });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create a token.');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/whatsapp/listener-tokens?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Could not revoke that token.');
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not revoke that token.');
    } finally {
      setBusy(false);
    }
  }

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setCopied('');
    }
  }

  const inputClass =
    'min-h-11 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-sm text-white placeholder:text-white/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]';
  const buttonClass =
    'inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]';

  return (
    <section aria-label="Android listener and iPhone" className="space-y-4 border-t border-white/[0.08] pt-4">
      <header>
        <p className="flex items-center gap-2 text-sm font-semibold text-white">
          <Smartphone className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
          Live capture (Android) & iPhone
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--theme-text-muted)]">
          <span className="text-white/90">Android (MacroDroid, no APK):</span> install MacroDroid from Play Store,
          allow notification access, then one macro — Trigger: Notification Received → WhatsApp, only the group names
          you choose. Action: HTTP Request POST to the endpoint below, header{' '}
          <span className="text-white/90">Authorization: Bearer YOUR_TOKEN</span>, content type{' '}
          <span className="text-white/90">application/x-www-form-urlencoded</span>, body{' '}
          <span className="text-white/90">title={'{not_title}'}&amp;text={'{notification}'}</span>. Friends/family and
          unselected groups keep normal popups. Selected groups must post silently, not be muted inside WhatsApp.
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--theme-text-muted)]">
          <span className="text-white/90">iPhone:</span> iOS does not let any app read WhatsApp notifications, so
          silent capture is not possible there. Same digest instead: group → Export Chat →{' '}
          <span className="text-white/90">Without Media</span> → Save to Files → import above. Or copy the messages
          and paste them above — plain pasted lines work too.
        </p>
      </header>

      {storageReady === false && (
        <p className="rounded-xl border border-[#4DB6D6]/25 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#E6F8FF]">
          Listener sync storage is not set up on the server yet, so tokens cannot be created. The listener still
          alerts on your phone and keeps its queue safely until sync is switched on.
        </p>
      )}

      <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--theme-text-muted)]">Token name (which phone)</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={inputClass} />
        </label>
        <button type="button" disabled={busy || storageReady === false} onClick={() => void createToken()} className={buttonClass}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />}
          Create listener token
        </button>
      </div>
      <p className="text-xs leading-relaxed text-[var(--theme-text-muted)]">
        The token can only sync WhatsApp notifications into your account — nothing else. It is shown once; the server
        keeps only a hash. Put the endpoint + token into MacroDroid’s HTTP Request action. Revoke it here any time and
        that phone stops syncing immediately.
      </p>

      {fresh && (
        <div className="space-y-2 rounded-xl border border-[#4DB6D6]/25 bg-[#1E7EA0]/10 px-4 py-3">
          <p className="text-sm font-semibold text-[#E6F8FF]">Copy these into MacroDroid now — the token will not be shown again.</p>
          {(
            [
              ['Endpoint', fresh.endpoint],
              ['Token', fresh.token],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex flex-wrap items-center gap-2">
              <span className="w-20 text-xs text-[#E6F8FF]/80">{label}</span>
              <code className="min-w-0 flex-1 break-all rounded-lg bg-black/30 px-2 py-1.5 text-xs text-white">{value}</code>
              <button
                type="button"
                onClick={() => void copy(label, value)}
                className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-white/15 px-3 text-xs font-semibold text-white hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                {copied === label ? 'Copied' : 'Copy'}
              </button>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-[#4DB6D6]/25 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#A9E4F7]">
          {error}
        </div>
      )}

      {tokens.length > 0 && (
        <ul className="space-y-1.5" aria-label="Listener tokens">
          {tokens.map((token) => {
            const dead = Boolean(token.dead);
            return (
              <li
                key={token.id}
                className={cn(
                  'flex min-h-11 flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-black/15 px-3 py-2 text-sm text-white',
                  dead && 'opacity-60',
                )}
              >
                <span className="font-medium">{token.name}</span>
                <span className="text-xs text-[var(--theme-text-muted)]">
                  created {new Date(token.created_at).toLocaleDateString()}
                  {token.last_used_at
                    ? ` · last sync ${new Date(token.last_used_at).toLocaleString()}`
                    : ' · never synced'}
                  {token.revoked_at ? ' · revoked' : token.expires_at ? ` · expires ${new Date(token.expires_at).toLocaleDateString()}` : ''}
                </span>
                {!dead && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void revoke(token.id)}
                    className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-lg border border-[#4DB6D6]/25 px-3 text-xs font-semibold text-[#A9E4F7] hover:bg-[#1E7EA0]/10 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
