'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Warning as AlertTriangle, CalendarDots as CalendarClock, FileText, CircleNotch as Loader2, MapPin, Megaphone, ChatCircle as MessageCircle, ShieldCheck, ShieldWarning as ShieldQuestion, Upload, Users, Wallet } from '@phosphor-icons/react';
import { GlassCard } from '@/components/shared/glass-card';
import { WhatsAppListenerPanel } from '@/components/whatsapp/whatsapp-listener-panel';
import { TelegramConnectPanel } from '@/components/settings/telegram-connect';
import { cn } from '@/lib/utils';
import type { DigestAnnouncement, WhatsAppDigest } from '@/lib/whatsapp-digest';

// WhatsApp digest surface, living in History (eight-door nav unchanged).
// Import a group export (.txt or .zip, without media is best) and get:
// urgent venue changes first, announcements with original quotes and a
// confirmed / likely / unverified label, clustered topics, and material
// pointers only — heavy files stay in NotebookLM/Drive.

const LABEL_META: Record<string, { text: string; chip: string; icon: typeof ShieldCheck }> = {
  confirmed: { text: 'Confirmed', chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7] border-[#4DB6D6]/25', icon: ShieldCheck },
  likely: { text: 'Likely true', chip: 'bg-[#4DB6D6]/15 text-[#A9E4F7] border-[#4DB6D6]/25', icon: ShieldQuestion },
  unverified: { text: 'Unverified', chip: 'bg-white/10 text-white/80 border-white/15', icon: ShieldQuestion },
};

const KIND_META: Record<string, { text: string; icon: typeof Megaphone }> = {
  venue_change: { text: 'Venue change', icon: MapPin },
  cancellation: { text: 'Cancelled / moved', icon: AlertTriangle },
  deadline: { text: 'Deadline', icon: CalendarClock },
  payment: { text: 'Payment', icon: Wallet },
  test_exam: { text: 'Test / exam', icon: CalendarClock },
  assignment: { text: 'Assignment', icon: FileText },
  class_schedule: { text: 'Class schedule', icon: CalendarClock },
  announcement: { text: 'Announcement', icon: Megaphone },
};

function AnnouncementCard({ item }: { item: DigestAnnouncement }) {
  const label = LABEL_META[item.label] ?? LABEL_META.unverified;
  const kind = KIND_META[item.kind] ?? KIND_META.announcement;
  const LabelIcon = label.icon;
  const KindIcon = kind.icon;
  return (
    <article
      className={cn(
        'rounded-xl border bg-black/15 p-3',
        item.urgent ? 'border-[#4DB6D6]/30' : 'border-white/[0.08]',
        item.falseAlarm && 'opacity-100',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-white">
          <KindIcon className="h-3.5 w-3.5 text-[var(--theme-primary)]" aria-hidden="true" />
          {kind.text}
          {item.courseCode ? ` · ${item.courseCode}` : ''}
        </span>
        {item.urgent && (
          <span className="rounded-full border border-[#4DB6D6]/30 bg-[#1E7EA0]/15 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#A9E4F7]">
            ASAP
          </span>
        )}
        {item.falseAlarm ? (
          <span className="rounded-full border border-[#4DB6D6]/30 bg-[#1E7EA0]/10 px-2 py-0.5 text-[11px] font-semibold text-[#A9E4F7]">
            False alarm — corrected
          </span>
        ) : (
          <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold', label.chip)}>
            <LabelIcon className="h-3 w-3" aria-hidden="true" />
            {label.text}
          </span>
        )}
        <span className="ml-auto text-[11px] text-[var(--theme-text-muted)]">
          {item.sender} · {item.atText}
        </span>
      </div>
      <blockquote
        className={cn(
          'mt-2 border-l-2 border-white/15 pl-3 text-sm leading-relaxed text-white/90',
          item.falseAlarm && 'line-through decoration-[#A9E4F7]/50',
        )}
      >
        “{item.quote}”
      </blockquote>
      {(item.venue || item.dueText || item.amountText) && (
        <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--theme-text-muted)]">
          {item.venue && <span>Venue: <span className="text-white/90">{item.venue}</span></span>}
          {item.dueText && <span>When: <span className="text-white/90">{item.dueText}</span></span>}
          {item.amountText && <span>Amount: <span className="text-white/90">{item.amountText}</span></span>}
        </p>
      )}
      {item.correction && (
        <p className="mt-2 text-xs leading-relaxed text-[#A9E4F7]/90">
          Correction by {item.correction.sender}: “{item.correction.quote}”
        </p>
      )}
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--theme-text-muted)]">{item.reasons.join(' · ')}</p>
    </article>
  );
}

type SavedDigest = {
  id: string;
  group_name: string | null;
  source?: 'export' | 'listener' | 'paste' | null;
  message_count: number;
  urgent_count: number;
  created_at: string;
  digest: WhatsAppDigest;
};

const SOURCE_LABEL: Record<string, string> = {
  export: 'export import',
  listener: 'Android listener',
  paste: 'pasted',
};

export function WhatsAppDigestPanel({historyOnly=false}:{historyOnly?:boolean}={}) {
  const [digest, setDigest] = useState<WhatsAppDigest | null>(null);
  const [saveNote, setSaveNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [trusted, setTrusted] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [saved, setSaved] = useState<SavedDigest[]>([]);
  const [storageReady, setStorageReady] = useState<boolean | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void fetch('/api/whatsapp/digest')
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setSaved(Array.isArray(data.digests) ? data.digests : []);
        setStorageReady(Boolean(data.storageReady));
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  async function submit(build: () => Promise<Response>) {
    setBusy(true);
    setError('');
    setSaveNote('');
    try {
      const res = await build();
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.digest) {
        throw new Error(data?.error || 'That export could not be digested. Try exporting again.');
      }
      setDigest(data.digest as WhatsAppDigest);
      setSaveNote(typeof data.saveNote === 'string' ? data.saveNote : '');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That export could not be digested.');
    } finally {
      setBusy(false);
    }
  }

  const onFile = (file: File | undefined) => {
    if (!file) return;
    void submit(() => {
      const form = new FormData();
      form.set('file', file);
      if (groupName.trim()) form.set('groupName', groupName.trim());
      if (trusted.trim()) form.set('authoritativeSenders', trusted.trim());
      return fetch('/api/whatsapp/digest', { method: 'POST', body: form });
    });
  };

  const onPaste = () => {
    void submit(() =>
      fetch('/api/whatsapp/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: pasteText,
          groupName: groupName.trim() || undefined,
          authoritativeSenders: trusted.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      }),
    );
  };

  const deleteSaved = async (id: string) => {
    setError('');
    try {
      const res = await fetch(`/api/whatsapp/digest?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Could not delete that digest.');
      setSaved((rows) => rows.filter((row) => row.id !== id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete that digest.');
    }
  };

  const inputClass =
    'min-h-11 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-sm text-white placeholder:text-white/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]';

  return (
    <GlassCard padding="md" className="space-y-4">
      {!historyOnly&&<><header>
        <p className="flex items-center gap-2 text-sm font-semibold text-white">
          <MessageCircle className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" />
          WhatsApp digest
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--theme-text-muted)]">
          999+ messages? Export the group chat (group → ⋮ → More → Export chat →{' '}
          <span className="text-white/90">Without media</span>; on iPhone: group name → Export Chat → Without Media →
          Save to Files) and drop the .txt or .zip here. Venue changes come first, false alarms are flagged, materials
          stay as pointers for NotebookLM. The raw export is never stored.
        </p>
      </header>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--theme-text-muted)]">Group name (optional)</span>
          <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="e.g. CPE 100 Level" className={inputClass} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-[var(--theme-text-muted)]">Trusted senders — class rep, admin (comma-separated)</span>
          <input value={trusted} onChange={(e) => setTrusted(e.target.value)} placeholder="e.g. Class Rep, Course Tutor" className={inputClass} />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.zip,text/plain,application/zip"
          className="sr-only"
          aria-label="WhatsApp export file"
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 disabled:cursor-wait disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
          {busy ? 'Digesting…' : 'Import export (.txt / .zip)'}
        </button>
        <button
          type="button"
          aria-expanded={showPaste}
          onClick={() => setShowPaste(!showPaste)}
          className="inline-flex min-h-11 items-center rounded-xl border border-white/10 px-4 text-sm text-[var(--theme-text-muted)] hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
        >
          Or paste messages / export text
        </button>
        {storageReady === false && (
          <span className="text-xs text-[#A9E4F7]/90">Digest works now; saving to History is not set up on the server yet.</span>
        )}
      </div>

      {showPaste && (
        <div className="space-y-2">
          <label className="block">
            <span className="sr-only">Pasted WhatsApp export text</span>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={6}
              placeholder={'Class Rep: Venue changed, now holding at LT2\nOr paste a whole export…'}
              className={cn(inputClass, 'min-h-32')}
            />
          </label>
          <button
            type="button"
            disabled={busy || !pasteText.trim()}
            onClick={onPaste}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--theme-border)] bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Digest pasted messages
          </button>
        </div>
      )}

      </>}
      {historyOnly&&!digest&&saved.length===0&&<p className="sub">Saved class-group digests will appear here. Send your WhatsApp export to your connected Telegram bot.</p>}
      {error && (
        <div role="alert" className="rounded-xl border border-[#4DB6D6]/25 bg-[#1E7EA0]/10 px-4 py-3 text-sm text-[#A9E4F7]">
          {error}
        </div>
      )}

      {saved.length > 0 && !digest && (
        <section aria-label="Saved WhatsApp digests" className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">Saved digests</p>
          {saved.map((row) => (
            <div
              key={row.id}
              className="flex min-h-11 w-full flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-black/15 px-3 py-2 text-sm text-white"
            >
              <button
                type="button"
                onClick={() => {
                  setDigest(row.digest);
                  setSaveNote('');
                }}
                className="flex min-h-10 flex-wrap items-center gap-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
              >
                <span className="font-medium">{row.group_name || 'WhatsApp group'}</span>
                <span className="text-xs text-[var(--theme-text-muted)]">
                  {row.message_count} messages{row.urgent_count ? ` · ${row.urgent_count} urgent` : ''}
                  {row.source ? ` · ${SOURCE_LABEL[row.source] ?? row.source}` : ''} ·{' '}
                  {new Date(row.created_at).toLocaleDateString()}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Delete saved digest for ${row.group_name || 'WhatsApp group'}`}
                onClick={() => void deleteSaved(row.id)}
                className="ml-auto inline-flex min-h-10 items-center rounded-lg border border-white/10 px-3 text-xs text-[var(--theme-text-muted)] hover:bg-white/5 hover:text-[#A9E4F7] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A9E4F7]"
              >
                Delete
              </button>
            </div>
          ))}
        </section>
      )}

      {digest && (
        <section aria-label="WhatsApp digest result" className="space-y-5">
          <div>
            <h2 className="text-base font-semibold text-white">{digest.groupName || 'WhatsApp group'} — digest</h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--theme-text-muted)]">
              {digest.stats.totalMessages} messages · {digest.stats.senderCount} people · {digest.stats.mediaCount}{' '}
              material pointers
              {digest.stats.firstAtText && digest.stats.lastAtText
                ? ` · ${digest.stats.firstAtText} → ${digest.stats.lastAtText}`
                : ''}
            </p>
            {digest.headline && <p className="mt-2 text-sm leading-relaxed text-white/90">{digest.headline}</p>}
            {digest.window && (
              <p className="mt-1 text-xs leading-relaxed text-[var(--theme-text-muted)]">🕒 {digest.window.label}</p>
            )}
            {saveNote && <p className="mt-1 text-xs text-[#A9E4F7]/90">{saveNote}</p>}
            {digest.authoritativeSenders.length > 0 && (
              <p className="mt-1 text-xs text-[var(--theme-text-muted)]">
                Trusted for labels: {digest.authoritativeSenders.map((a) => `${a.sender} (${a.why})`).join('; ')}
              </p>
            )}
          </div>

          {digest.actions && digest.actions.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-white">✅ What you need to do</h3>
              <ul className="space-y-1.5">
                {digest.actions.map((action, i) => (
                  <li key={i} className="rounded-lg border border-[#4DB6D6]/20 bg-[#4DB6D6]/5 px-3 py-2 text-sm text-white/90">
                    {action.text}
                    <span className="block text-xs text-[var(--theme-text-muted)]">
                      {action.sender ? `${action.sender} · ` : ''}{action.atText} — “{action.quote}”
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {digest.urgent.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[#A9E4F7]">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Urgent — venue / cancellation
              </h3>
              {digest.urgent.map((item, i) => (
                <AnnouncementCard key={`urgent-${i}`} item={item} />
              ))}
            </div>
          )}

          <div className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Megaphone className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" /> Announcements,
              deadlines & payments
            </h3>
            {digest.announcements.length === 0 ? (
              <p className="text-sm text-[var(--theme-text-muted)]">
                No announcements spotted in the recent window. Banter only — or phrased in a way the rules missed.
              </p>
            ) : (
              digest.announcements.map((item, i) => <AnnouncementCard key={`ann-${i}`} item={item} />)
            )}
          </div>

          {digest.topics.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Users className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" /> What people discussed
              </h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {digest.topics.map((topic) => (
                  <article key={topic.topic} className="rounded-xl border border-white/[0.08] bg-black/15 p-3">
                    <p className="text-sm font-medium text-white">
                      {topic.topic}{' '}
                      <span className="text-xs font-normal text-[var(--theme-text-muted)]">
                        · {topic.messageCount} messages · {topic.participants.length} people
                      </span>
                    </p>
                    {topic.samples.map((sample, i) => (
                      <p key={i} className="mt-1.5 text-xs leading-relaxed text-[var(--theme-text-muted)]">
                        <span className="text-white/80">{sample.sender}:</span> “{sample.quote}”
                        {sample.atText ? ` · ${sample.atText}` : ''}
                      </p>
                    ))}
                    {topic.latestSample && (
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--theme-text-muted)]">
                        Latest word — <span className="text-white/80">{topic.latestSample.sender}:</span> “
                        {topic.latestSample.quote}” · {topic.latestSample.atText}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </div>
          )}

          {digest.materials.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                <FileText className="h-4 w-4 text-[var(--theme-primary)]" aria-hidden="true" /> Materials shared
                (pointers only)
              </h3>
              <ul className="space-y-1.5">
                {digest.materials.slice(0, 30).map((material, i) => (
                  <li key={i} className="rounded-lg border border-white/[0.08] bg-black/15 px-3 py-2 text-xs leading-relaxed">
                    <span className="font-medium text-white">{material.name ?? `${material.kind} (no file name in export)`}</span>
                    <span className="text-[var(--theme-text-muted)]">
                      {material.sender ? ` · from ${material.sender}` : ''}
                      {material.atText ? ` · ${material.atText}` : ''} · {material.pointerNote}
                    </span>
                  </li>
                ))}
              </ul>
              {digest.materials.length > 30 && (
                <p className="text-xs text-[var(--theme-text-muted)]">…and {digest.materials.length - 30} more pointers.</p>
              )}
            </div>
          )}

          <details className="rounded-xl border border-white/[0.08] bg-black/10 px-3 py-2">
            <summary className="min-h-10 cursor-pointer py-1 text-xs font-semibold text-[var(--theme-text-muted)]">
              Honest limits of this digest
            </summary>
            <ul className="list-disc space-y-1 pb-2 pl-5 text-xs leading-relaxed text-[var(--theme-text-muted)]">
              {digest.limits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          </details>
        </section>
      )}

      {!historyOnly&&<><TelegramConnectPanel/><WhatsAppListenerPanel/></>}
    </GlassCard>
  );
}
