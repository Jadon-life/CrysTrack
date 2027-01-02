'use client';

import { MomentField } from '@/components/shared/moment-field';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, Camera, CaretRight as ChevronRight, ArrowSquareOut as ExternalLink, CircleNotch as Loader2, MapPin, Monitor, Moon, Palette, PaperPlaneTilt as Send, Shield, Sun, Trash as Trash2, User, Lightning as Zap } from '@phosphor-icons/react';
import Link from 'next/link';
import { ArcticDialog } from '@/components/shared/arctic-dialog';
import { AiPrivacyControls } from '@/components/ai/ai-privacy';
import {AccountExport} from '@/components/settings/account-export';
import { TelegramConnectPanel } from '@/components/settings/telegram-connect';
import {OfflineWorkspaceControls} from '@/components/settings/offline-workspace';
import { GlassCard } from '@/components/shared/glass-card';
import { ImmersiveIntroToggle } from '@/components/settings/immersive-intro-toggle';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/layout/auth-provider';
import { useTheme } from '@/components/layout/theme-provider';
import { disablePushNotifications, enablePushNotifications, getPushSetupStatus, type PushSetupStatus } from '@/lib/push';
import { DEFAULT_NOTIFICATION_POLICY } from '@/lib/notification-policy';
import { cn } from '@/lib/utils';
import { useWealthCurrency } from '@/lib/wealth-currency';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { createClient as createSupabaseClient } from '@/lib/supabase/client';
import {
  AVATAR_BUCKET,
  MAX_AVATAR_BYTES,
  avatarExtensionForMime,
  detectAvatarMime,
} from '@/lib/profile-avatar';

const initialPrefs = {
  dnd_enabled: true,
  dnd_start_time: '22:00',
  dnd_end_time: '07:00',
  default_reminder_channels: [] as string[],
  notification_policy: { ...DEFAULT_NOTIFICATION_POLICY },
  untimed_task_reminder_time: '10:00',
  incomplete_task_reminder_time: '19:00',
};

export default function SettingsPage() {
  const { user, refreshUser, signOut } = useAuth();
  const supabase = useMemo(() => isRestrictedPreview() ? null : createSupabaseClient(), []);
  const { reducedMotion, setReducedMotion } = useTheme();
  const [active, setActive] = useState('');
  useEffect(()=>{const privacy=()=>{if(window.location.hash==='#ai-privacy')setActive('privacy')};privacy();window.addEventListener('hashchange',privacy);return()=>window.removeEventListener('hashchange',privacy)},[]);
  const [prefs, setPrefs] = useState(initialPrefs);
  const [profile, setProfile] = useState<any>(null);
  const [status, setStatus] = useState('');
  const [pushSetup, setPushSetup] = useState<PushSetupStatus>('permission-required');
  const [saving, setSaving] = useState(false);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [savedPrefs, setSavedPrefs] = useState(initialPrefs);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');
  const [avatarUploading, setAvatarUploading] = useState(false);
  const { currency: displayCurrency, setCurrency: setDisplayCurrency } = useWealthCurrency();

  const load = useCallback(async () => {
    const [prefsResponse, profileResponse] = await Promise.all([
      fetch('/api/preferences', { cache: 'no-store' }),
      fetch('/api/profile', { cache: 'no-store' }),
    ]);
    if (prefsResponse.ok) {
      const loaded = { ...initialPrefs, ...(await prefsResponse.json()) };
      setPrefs(loaded);
      setSavedPrefs(loaded);
    }
    if (profileResponse.ok) setProfile(await profileResponse.json());
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load().catch(() => setStatus('Settings could not be loaded. Refresh to try again.'));
    });

    void getPushSetupStatus().then(
      (result) => setPushSetup(result.status),
    );
  }, [load]);

  const save = async (operation: () => Promise<void>) => {
    if (saving) return;
    setSaving(true);
    try { await operation(); }
    catch { setStatus('Save could not be confirmed. Check your connection and refresh.'); }
    finally { setSaving(false); }
  };

  const savePrefs = async () => {
    setStatus('Saving…');
    const response = await fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dndEnabled: prefs.dnd_enabled,
        dndStart: prefs.dnd_start_time,
        dndEnd: prefs.dnd_end_time,
        defaultReminderChannels: prefs.default_reminder_channels,
        notificationPolicy: prefs.notification_policy,
        untimedTaskReminderTime: prefs.untimed_task_reminder_time,
        incompleteTaskReminderTime: prefs.incomplete_task_reminder_time,
      }),
    });
    const data = await response.json().catch(() => null);
    if (response.ok) {
      setPrefs({ ...initialPrefs, ...data });
      setSavedPrefs({ ...initialPrefs, ...data });
      if (!prefs.default_reminder_channels.includes('push') || !prefs.notification_policy.enabled) {
        await disablePushNotifications();
        setPushSetup('subscription-missing');
      }
    }
    setStatus(response.ok ? 'Reminder settings saved' : data?.error || 'Could not save settings');
    window.setTimeout(() => setStatus(''), 2200);
  };

  const saveProfile = async () => {
    if (!profile) return;

    const displayName = String(profile.display_name || '').trim();

    if (!displayName) {
      setStatus('Display name cannot be empty');
      window.setTimeout(() => setStatus(''), 2600);
      return;
    }

    setStatus('Saving…');

    const response = await fetch('/api/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName,
        timezone: profile.timezone,
      }),
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      setStatus(data?.error || 'Could not save profile');
      window.setTimeout(() => setStatus(''), 3200);
      return;
    }

    setProfile(data);
    await refreshUser();
    setStatus('Profile saved');
    window.setTimeout(() => setStatus(''), 2200);
  };

  const uploadAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!supabase) { event.target.value = ''; setStatus('Uploads are disabled in the synthetic demo.'); return; }
    const file = event.target.files?.[0] || null;
    event.target.value = '';
    if (!file) return;

    if (!user) {
      setStatus('Your session is not ready. Refresh the page and try again.');
      return;
    }

    if (file.size <= 0) {
      setStatus('The selected image is empty.');
      return;
    }

    if (file.size > MAX_AVATAR_BYTES) {
      setStatus('Profile pictures must be 5 MB or smaller.');
      return;
    }

    setAvatarUploading(true);
    setStatus('Uploading profile picture…');

    let newPath: string | null = null;

    try {
      const detectedMime = await detectAvatarMime(file);

      if (!detectedMime) {
        setStatus('Use a genuine JPG, PNG or WebP image.');
        return;
      }

      if (file.type && file.type !== detectedMime) {
        setStatus('The selected file does not match its reported image type.');
        return;
      }

      const extension = avatarExtensionForMime(detectedMime);
      const oldPath = profile?.avatar_url || null;
      newPath = `${user.id}/avatar-${Date.now()}.${extension}`;

      // Upload straight from the browser to Supabase Storage.
      // The image never passes through a Vercel Function, avoiding Vercel's
      // 4.5 MB request-body ceiling. Existing Storage RLS restricts this path
      // to the authenticated user's own folder.
      const { error: uploadError } = await supabase.storage
        .from(AVATAR_BUCKET)
        .upload(newPath, file, {
          contentType: detectedMime,
          cacheControl: '3600',
          upsert: false,
        });

      if (uploadError) {
        console.error('Profile avatar upload failed:', uploadError);
        setStatus(uploadError.message || 'Could not upload profile picture');
        return;
      }

      // Only small metadata crosses Vercel after the Storage upload succeeds.
      const response = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatarPath: newPath }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        await supabase.storage.from(AVATAR_BUCKET).remove([newPath]);
        setStatus(data?.error || 'The picture uploaded, but the profile could not be updated.');
        return;
      }

      setProfile((current: any) => ({ ...(current || {}), ...data }));
      window.dispatchEvent(new Event('crystrack-profile-updated'));
      setStatus('Profile picture updated');

      // The database already points to the new object. Old-object cleanup is
      // intentionally best-effort so a cleanup failure cannot break the photo.
      if (oldPath && oldPath !== newPath) {
        const { error: cleanupError } = await supabase.storage
          .from(AVATAR_BUCKET)
          .remove([oldPath]);

        if (cleanupError) {
          console.error('Could not remove previous profile picture:', cleanupError);
        }
      }
    } catch (error) {
      console.error('Profile picture upload failed:', error);

      if (newPath) {
        await supabase.storage.from(AVATAR_BUCKET).remove([newPath]).catch(() => undefined);
      }

      setStatus('Could not upload profile picture. Please try again.');
    } finally {
      setAvatarUploading(false);
      window.setTimeout(() => setStatus(''), 3500);
    }
  };

  const removeAvatar = async () => {
    if (!supabase) { setStatus('Storage changes are disabled in the synthetic demo.'); return; }
    if (avatarUploading || !user) return;

    const oldPath = profile?.avatar_url || null;
    if (!oldPath) return;

    setAvatarUploading(true);
    setStatus('Removing profile picture…');

    try {
      // Clear the profile reference first. This request contains only JSON
      // metadata and is tiny.
      const response = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatarPath: null }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        setStatus(data?.error || 'Could not remove profile picture');
        return;
      }

      setProfile((current: any) => ({ ...(current || {}), ...data }));
      window.dispatchEvent(new Event('crystrack-profile-updated'));
      setStatus('Profile picture removed');

      // Best-effort cleanup after the visible profile has already been cleared.
      const { error: removeError } = await supabase.storage
        .from(AVATAR_BUCKET)
        .remove([oldPath]);

      if (removeError) {
        console.error('Could not delete old profile picture object:', removeError);
      }
    } catch (error) {
      console.error('Profile picture removal failed:', error);
      setStatus('Could not remove profile picture. Please try again.');
    } finally {
      setAvatarUploading(false);
      window.setTimeout(() => setStatus(''), 3500);
    }
  };

  const enablePush = async () => {
    setPushBusy(true);
    const result = await enablePushNotifications();
    setPushBusy(false);
    setPushError(result.error || '');
    setPushSetup(result.status);
    setStatus(result.ok ? 'Web Push enabled' : result.error || 'Unable to enable Web Push');
    window.setTimeout(() => setStatus(''), 3000);
  };

  const pushCopy: Record<PushSetupStatus, string> = {
    unsupported: 'Push notifications are not supported on this browser.',
    'permission-required': 'Not enabled on this browser yet.',
    'permission-denied': 'Notifications are blocked in your browser settings.',
    'subscription-missing': 'Permission granted — finish push setup.',
    'subscription-unsynced': 'Browser subscription exists — CrysTrack needs to resync it.',
    subscribed: 'Active on this browser.',
  };

  const defaultChannel = !prefs.notification_policy.enabled || !prefs.default_reminder_channels.length ? 'off' : prefs.default_reminder_channels.length === 2 ? 'both' : prefs.default_reminder_channels[0];
  const setDefaultChannel = (value: string) => setPrefs(current => ({ ...current, default_reminder_channels: value === 'off' ? [] : value === 'both' ? ['push', 'telegram'] : [value], notification_policy: { ...current.notification_policy, enabled: value !== 'off' } }));

  return (
    <div className="arctic-secondary arctic-settings space-y-6">
      <div className="page-head">
        <h1>Settings.</h1>
      </div>
      {status && <div className="rounded-xl border border-[var(--theme-border)] bg-black/20 px-4 py-3 text-sm text-white">{status}</div>}

      <div className="arctic-settings-grid">
        <div className="arctic-settings-stack">
      <section className="panel arctic-profile-settings" aria-label="A familiar face">
        <h2>A familiar face</h2>
        <p className="sub">What should CrysTrack call you?</p>
        <div className="profile-line mt-5 flex items-end gap-3">
          <span aria-hidden="true" className="profile-initial grid shrink-0 place-items-center border" style={{borderColor:'var(--line)',fontFamily:'var(--font-instrument-serif),Georgia,serif'}}>{String(profile?.display_name || 'there').slice(0,1).toUpperCase()}</span>
          <label className="min-w-0 flex-1">
            <span className="sub block">Your name</span>
            <input value={profile?.display_name || ''} onChange={(e) => setProfile((c: any) => ({ ...(c || {}), display_name: e.target.value }))}
              className="profile-name-input mt-1 w-full border bg-transparent px-3 text-[15px]" style={{borderColor:'var(--line)'}} aria-label="Your name" />
          </label>
          <button type="button" disabled={saving} onClick={() => void save(saveProfile)} className="profile-save min-h-11 shrink-0 px-4 text-sm font-medium" style={{background:'var(--accent)',color:'var(--accent-ink)'}}>Save</button>
        </div>
        <div className="arctic-settings-currency mt-6 flex items-center justify-between gap-3 border-t pt-6" style={{borderColor:'var(--line)'}}>
          <div><h3 className="text-[15px] font-semibold">Currency</h3><p className="sub">Choose how amounts are displayed.</p></div>
          <div className="proto-segmented" role="group" aria-label="Display currency">
            <button type="button" aria-pressed={displayCurrency==='NGN'} className={displayCurrency==='NGN'?'is-active':''} onClick={() => setDisplayCurrency('NGN')}>₦ NGN</button>
            <button type="button" aria-pressed={displayCurrency==='USD'} className={displayCurrency==='USD'?'is-active':''} onClick={() => setDisplayCurrency('USD')}>$ USD</button>
          </div>
        </div>
        <p className="sub mt-4">{isRestrictedPreview() ? 'The dollar preview uses a fixed demo rate of ₦1,550 per $1.' : 'The dollar view uses a reference exchange rate when available.'} Amounts are entered in naira.</p>
      </section>

      <section className="panel arctic-motion-settings" aria-label="Movement & space">
        <h2>Movement &amp; space</h2><p className="sub">Settle into a view that suits you.</p>
        <div className="setting-line"><div><h3>Cinematic motion</h3><p className="sub">Gentle motion and flowing transitions.</p></div><button type="button" role="switch" aria-label="Cinematic motion" aria-checked={!reducedMotion} onClick={()=>setReducedMotion(!reducedMotion)} className={'settings-switch'+(!reducedMotion?' is-on':'')}><span/></button></div>
        <p className="sub mt-4">Arctic Dark is the CrysTrack theme.</p>
        <Link href="/?tour=1" className="arctic-btn mt-4">▷ Play the guided tour</Link>
      </section>
        </div>
      <section className="panel" aria-label="In your own rhythm">
        <h2>In your own rhythm</h2>
        <p className="sub">{isRestrictedPreview() ? 'Preferences for this demo.' : 'Manage when and how reminders reach you.'}</p>
        {isRestrictedPreview() && (
        <div className="mt-4 flex items-center justify-between gap-3 py-3">
          <div><p className="text-[15px] font-medium">Class reminders</p><p className="sub">A quiet nudge before class.</p></div>
          <button type="button" role="switch" aria-checked={prefs.notification_policy.classes} aria-label="Class reminders"
            onClick={() => setPrefs((c: any) => ({ ...c, notification_policy: { ...c.notification_policy, classes: !c.notification_policy.classes } }))}
            className={'settings-switch'+(prefs.notification_policy.classes?' is-on':'')}>
            <span/>
          </button>
        </div>
        )}
        <div className="setting-line"><div><h3>Quiet reminders</h3><p className="sub">{defaultChannel === 'off' ? 'Off until you choose a channel.' : `Selected ${defaultChannel === 'both' ? 'Push and Telegram' : defaultChannel === 'push' ? 'Push' : 'Telegram'}.`}</p></div><button type="button" className="arctic-btn" onClick={() => setActive('reminders')}>Manage</button></div>
        <div className="setting-line"><div><h3>WhatsApp digest</h3><p className="sub">Your class-group summaries in History.</p></div><Link href="/history" className="arctic-btn">Open</Link></div>
        {isRestrictedPreview()&&<p className="sub rhythm-note">These are demo preferences. This view does not send notifications or connect to messaging accounts.</p>}
      </section>

      </div>
      <div className="flex flex-wrap gap-3"><button type="button" className="arctic-btn" onClick={()=>setActive('profile')}>Account</button><button type="button" className="arctic-btn" onClick={()=>setActive('privacy')}>Privacy &amp; Data</button>{!isRestrictedPreview()&&<button type="button" className="arctic-btn" onClick={()=>void signOut()}>Sign out</button>}</div>
      {active && <ArcticDialog title={active==='profile'?'Account':active==='privacy'?'Privacy & Data':'Reminders'}
        closeLabel="Close settings" busy={saving || pushBusy || avatarUploading || telegramBusy}
        description={active==='reminders' ? 'Choose delivery channels, deadlines and quiet hours.' : active==='profile' ? 'Manage your personal details.' : 'Manage what you share and store.'}
        onClose={() => { if (active === 'reminders') setPrefs(savedPrefs); setActive(''); }}>
          {active === 'profile' && (
            <GlassCard padding="lg">
              <h2 className="text-lg font-semibold text-white mb-5">Profile</h2>

              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 rounded-xl border border-white/10 bg-black/10 p-4">
                  <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full border border-white/15 bg-white/10 flex items-center justify-center text-xl font-semibold text-white">
                    {profile?.avatar_signed_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={profile.avatar_signed_url}
                        alt="Profile"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      String(profile?.display_name || user?.email || 'C')
                        .slice(0, 1)
                        .toUpperCase()
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-white">Profile picture</p>
                    <p className="text-xs text-[var(--theme-text-muted)] mt-1">
                      JPG, PNG or WebP Â· maximum 5 MB. Your photo is stored privately.
                    </p>

                    <div className="flex flex-wrap items-center gap-2 mt-3">
                      <label
                        className={cn(
                          'inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-white transition-colors',
                          avatarUploading
                            ? 'cursor-wait opacity-60'
                            : 'cursor-pointer hover:bg-white/10',
                        )}
                      >
                        {avatarUploading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Camera className="w-3.5 h-3.5" />
                        )}
                        {profile?.avatar_url ? 'Change photo' : 'Upload photo'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="sr-only"
                          disabled={avatarUploading}
                          onChange={(event) => void uploadAvatar(event)}
                        />
                      </label>

                      {profile?.avatar_url && (
                        <button
                          type="button"
                          disabled={avatarUploading}
                          onClick={() => void removeAvatar()}
                          className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-[#A9E4F7] hover:bg-[#1E7EA0]/10 disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="settings-display-name" className="block text-xs text-[var(--theme-text-muted)] mb-1.5">
                    Display name
                  </label>
                  <input
                    id="settings-display-name"
                    value={profile?.display_name || ''}
                    onChange={(e) =>
                      setProfile((current: any) => ({
                        ...(current || {}),
                        display_name: e.target.value,
                      }))
                    }
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white"
                  />
                </div>

                <div>
                  <label htmlFor="settings-email" className="block text-xs text-[var(--theme-text-muted)] mb-1.5">
                    Email
                  </label>
                  <input
                    id="settings-email"
                    value={user?.email || ''}
                    disabled
                    className="w-full bg-white/[0.025] border border-white/10 rounded-lg px-4 py-2.5 text-sm text-[#1E7EA0]"
                  />
                </div>

                <div>
                  <label htmlFor="settings-timezone" className="block text-xs text-[var(--theme-text-muted)] mb-1.5">
                    Home timezone
                  </label>
                  <input
                    id="settings-timezone"
                    value={profile?.timezone || ''}
                    onChange={(e) =>
                      setProfile((current: any) => ({
                        ...(current || {}),
                        timezone: e.target.value,
                      }))
                    }
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white"
                  />
                </div>

                <Button variant="primary" disabled={saving} onClick={() => void save(saveProfile)}>
                  Save profile
                </Button>
              </div>
            </GlassCard>
          )}

          {active === 'reminders' && <div className="space-y-4">
            <GlassCard padding="lg">
              <h3 className="font-medium">Delivery</h3>
              <p className="sub mt-2">Reminders due together arrive together. Set up every selected channel before delivery starts.</p>
              <label className="block mt-5 text-sm">Send reminders through
                <select aria-label="Reminder channel" value={defaultChannel} onChange={event => setDefaultChannel(event.target.value)} className="mt-2 w-full rounded-lg border border-white/15 bg-[#0B2A3D] px-3 py-2.5 text-sm">
                  <option value="off">Off</option><option value="push">Push</option><option value="telegram">Telegram</option><option value="both">Push and Telegram</option>
                </select>
              </label>
              {defaultChannel !== 'off' && <>
                <fieldset className="mt-4 grid grid-cols-2 gap-3 text-sm"><legend className="mb-2 text-xs text-[var(--theme-text-muted)]">Remind me about</legend>
                  {([['classes', 'Classes'], ['assignments', 'Assignments'], ['tasks', 'Timed tasks'], ['bills', 'Opted-in bills'], ['goals', 'Goal deadlines']] as const).map(([key, label]) => <label key={key} className="flex min-h-10 items-center gap-2"><input type="checkbox" checked={prefs.notification_policy[key]} onChange={event => setPrefs(current => ({ ...current, notification_policy: { ...current.notification_policy, [key]: event.target.checked } }))} />{label}</label>)}
                </fieldset>
                <p className="sub mt-2">Classes: up to 30 minutes before. Assignments: one advance reminder. Tasks need a time and “Remind me”. Bills need their own reminder switched on. If completion status cannot be checked safely, the reminder is skipped.</p>
              </>}
              <div className="mt-4 border-t border-white/10 pt-4">
                <label className="flex min-h-11 items-center justify-between gap-3 text-sm"><span>Quiet hours</span><input type="checkbox" aria-label="Quiet hours" checked={prefs.dnd_enabled} onChange={event => setPrefs(current => ({ ...current, dnd_enabled: event.target.checked }))} /></label>
                {prefs.dnd_enabled && <div className="grid grid-cols-2 gap-3"><label className="text-xs">From<MomentField aria-label="Quiet hours start" type="time" value={prefs.dnd_start_time} onChange={event => setPrefs(current => ({ ...current, dnd_start_time: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" /></label><label className="text-xs">Until<MomentField aria-label="Quiet hours end" type="time" value={prefs.dnd_end_time} onChange={event => setPrefs(current => ({ ...current, dnd_end_time: event.target.value }))} className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm" /></label></div>}
                <p className="sub mt-2">Uses {profile?.scheduling_timezone || profile?.timezone || 'your saved timezone'}. Urgent items stay quiet too. A reminder whose delivery window passes during quiet hours is skipped.</p>
              </div>
              <Button variant="primary" className="mt-4" disabled={saving} onClick={() => void save(savePrefs)}>Save reminder settings</Button>
              {status && <p role="status" className="sub mt-2">{status}</p>}
            </GlassCard>
            {(defaultChannel === 'push' || defaultChannel === 'both') && <GlassCard padding="lg"><h3 className="text-sm font-semibold">Push on this browser</h3><p className="sub mt-2">{pushCopy[pushSetup]}</p>{pushSetup !== 'subscribed' && <button type="button" disabled={pushBusy} onClick={() => void enablePush()} className="arctic-btn mt-3">{pushBusy ? 'Setting up…' : 'Enable Push'}</button>}{pushError && <p role="status" className="sub mt-2">{pushError}</p>}<p className="sub mt-2">Browser permission is requested only when you tap Enable Push.</p></GlassCard>}
            <TelegramConnectPanel compact onBusy={setTelegramBusy}
              selected={savedPrefs.notification_policy.enabled && savedPrefs.default_reminder_channels.includes('telegram')} />
          </div>}
          {active === 'privacy' && <GlassCard padding="lg"><h2 className="text-lg font-semibold text-white mb-4">Privacy & data</h2><div className="space-y-3"><AiPrivacyControls/><OfflineWorkspaceControls/><AccountExport/></div></GlassCard>}
      </ArcticDialog>}
    </div>
  );
}
