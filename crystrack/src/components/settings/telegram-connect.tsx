'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle as CheckCircle2, ArrowSquareOut as ExternalLink, CircleNotch as Loader2, PaperPlaneTilt as Send } from '@phosphor-icons/react';

// Visible Telegram connection surface (Settings → Reminders and
// History → WhatsApp digest). The bot link is personal and short-lived:
// it is generated server-side for the signed-in user by
// POST /api/telegram/connect and only ever shown to that user here.

type TelegramStatus = {
  connected: boolean;
  canConnect: boolean;
  deliveryReady: boolean;
  connection: { username?: string | null; first_name?: string | null } | null;
};

export function TelegramConnectPanel({ compact = false, selected = false, onBusy }: { compact?: boolean; selected?: boolean; onBusy?: (busy: boolean) => void }) {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/telegram/status', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setStatus(await res.json());
      setUnavailable(false);
    } catch {
      setStatus(null);
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
    const refresh = () => void load();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [load]);

  const connect = async () => {
    setBusy(true);
    onBusy?.(true);
    setNote('');
    try {
      const res = await fetch('/api/telegram/connect', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.url) {
        throw new Error(data?.error || 'Telegram link could not be created. Try again.');
      }
      setLink(data.url);
      window.open(data.url, '_blank', 'noopener,noreferrer');
      setNote('Telegram opened — tap Start in the bot, then come back here. The link expires in 15 minutes.');
    } catch (reason) {
      setNote(reason instanceof Error ? reason.message : 'Telegram link could not be created.');
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    onBusy?.(true);
    setNote('');
    try {
      const res = await fetch('/api/telegram/status', { method: 'DELETE' });
      if (!res.ok) throw new Error('Could not disconnect Telegram. Try again.');
      setLink('');
      await load();
      setNote('Telegram disconnected.');
    } catch (reason) {
      setNote(reason instanceof Error ? reason.message : 'Could not disconnect Telegram.');
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };

  const connected = Boolean(status?.connected);
  const who = status?.connection?.username
    ? `@${status.connection.username}`
    : status?.connection?.first_name || '';

  return (
    <section aria-label="Telegram connection" className="rounded-xl border border-white/10 bg-black/10 p-4">
      <div className="flex items-center gap-2">
        <Send className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
        <p className="text-sm font-semibold text-white">Telegram bot</p>
        {!status && <span role="status" className="sub">{unavailable ? 'Status unavailable' : 'Checking…'}</span>}
        {status && (
          <span
            className={
              connected
                ? 'inline-flex items-center gap-1 rounded-full border border-[#4DB6D6]/25 bg-[#4DB6D6]/15 px-2 py-0.5 text-[11px] font-semibold text-[#A9E4F7]'
                : 'rounded-full border border-white/15 bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-white/80'
            }
          >
            {connected && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
            {connected ? `Connected${who ? ` · ${who}` : ''}` : 'Not connected'}
          </span>
        )}
      </div>
      <p className="mt-2 text-sm leading-relaxed text-[var(--theme-text-muted)]">
        {compact ? <>Connect your bot to receive selected reminders. Tap Start in Telegram after connecting.
          {status && <span className="block mt-1">{!status.canConnect && !connected ? 'Connection setup is unavailable.' :
            !connected ? 'Connect first to receive reminders.' : !status.deliveryReady ? 'Delivery is currently unavailable.' :
            !selected ? 'Telegram is off for reminders.' : 'Telegram is set up. All selected channels must be ready for delivery.'}</span>}</> : <>Connect Telegram, then send your WhatsApp export zip to the bot: WhatsApp group → ⋮ → More →
        Export chat → <span className="text-white/90">Without media</span> → share the .zip to the bot.
        CrysTrack sorts it and the bot replies with urgent items, announcements, topics and materials.
        The digest also lands in History.</>}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || status?.canConnect === false}
          onClick={() => void connect()}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ExternalLink className="h-4 w-4" aria-hidden="true" />}
          {connected ? 'Reconnect Telegram' : 'Connect Telegram'}
        </button>
        {connected && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void disconnect()}
            className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold text-[#A9E4F7] hover:bg-[#1E7EA0]/10 disabled:opacity-50"
          >
            Disconnect
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void load()}
          className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold text-[var(--theme-primary)] hover:bg-white/5 disabled:opacity-50"
        >
          Refresh status
        </button>
      </div>
      {link && (
        <p className="mt-3 break-all text-sm text-[var(--theme-text-muted)]">
          Your personal bot link:{' '}
          <a href={link} target="_blank" rel="noopener noreferrer" className="font-semibold text-[var(--theme-primary)] underline">
            Open the CrysTrack Telegram bot
          </a>{' '}
          — tap Start there to finish connecting.
        </p>
      )}
      {note && <p className="mt-2 text-sm text-white/90">{note}</p>}
    </section>
  );
}
