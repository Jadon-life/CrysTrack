'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell, Camera, ChevronRight, ExternalLink, Loader2, MapPin, Monitor, Moon, Palette, Send, Shield, Sun, Trash2, User, Zap,
} from 'lucide-react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { AiPrivacyControls } from '@/components/ai/ai-privacy';
import {AccountExport} from '@/components/settings/account-export';
import { TelegramConnectPanel } from '@/components/settings/telegram-connect';
import {OfflineWorkspaceControls} from '@/components/settings/offline-workspace';
import { GlassCard } from '@/components/shared/glass-card';
import { ImmersiveIntroToggle } from '@/components/settings/immersive-intro-toggle';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/layout/auth-provider';
import { useTheme } from '@/components/layout/theme-provider';
import { enablePushNotifications, getPushSetupStatus, type PushSetupStatus } from '@/lib/push';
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
  dnd_enabled: false,
  dnd_start_time: '22:00',
  dnd_end_time: '07:00',
  default_reminder_channels: ['push'] as string[],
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
  const [avatarUploading, setAvatarUploading] = useState(false);
  const { currency: displayCurrency, setCurrency: setDisplayCurrency } = useWealthCurrency();

  const load = useCallback(async () => {
    const [prefsResponse, profileResponse] = await Promise.all([
      fetch('/api/preferences', { cache: 'no-store' }),
      fetch('/api/profile', { cache: 'no-store' }),
    ]);
    if (prefsResponse.ok) setPrefs({ ...initialPrefs, ...(await prefsResponse.json()) });
    if (profileResponse.ok) setProfile(await profileResponse.json());
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });

    void getPushSetupStatus().then(
      (result) => setPushSetup(result.status),
    );
  }, [load]);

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
        untimedTaskReminderTime: prefs.untimed_task_reminder_time,
        incompleteTaskReminderTime: prefs.incomplete_task_reminder_time,
      }),
    });
    setStatus(response.ok ? 'Saved' : 'Could not save settings');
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

    setStatus('Savingâ€¦');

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
    setStatus('Uploading profile pictureâ€¦');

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
    setStatus('Removing profile pictureâ€¦');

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
    const result = await enablePushNotifications();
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

  const defaultChannel = 'push';
  const setDefaultChannel = (_value: string) => setPrefs((current: any) => ({ ...current, default_reminder_channels: ['push'] }));

  return (
    <div className="arctic-secondary arctic-settings space-y-6">
      <div className="page-head">
        <span className="proto-eyebrow">Make room for your way</span>
        <h1>Settings.</h1>
        <p>A little space for your own rhythm.</p>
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
          <button type="button" onClick={() => void saveProfile()} className="profile-save min-h-11 shrink-0 px-4 text-sm font-medium" style={{background:'var(--accent)',color:'var(--accent-ink)'}}>Save</button>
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
          <button type="button" role="switch" aria-checked={!prefs.dnd_enabled} aria-label="Class reminders"
            onClick={() => setPrefs((c: any) => ({ ...c, dnd_enabled: !c.dnd_enabled }))}
            className={'settings-switch'+(!prefs.dnd_enabled?' is-on':'')}>
            <span/>
          </button>
        </div>
        )}
        {!isRestrictedPreview()&&<div className="setting-line"><div><h3>Class reminders</h3><p className="sub">A quiet nudge before class.</p></div><button type="button" className="arctic-quiet-button" onClick={()=>setActive('reminders')}>Manage</button></div>}
        <div className="flex items-center justify-between gap-3 border-t py-3" style={{borderColor:'var(--line)'}}>
          <div><p className="text-[15px] font-medium">Deadline alerts</p><p className="sub">Before an assignment is due.</p></div>
          <button type="button" className="arctic-btn" onClick={() => setActive('reminders')}>Manage</button>
        </div>
        <div className="setting-line"><div><h3>WhatsApp digest</h3><p className="sub">Your class-group summaries in History.</p></div><Link href="/history" className="arctic-btn">Open</Link></div>
        <div className="setting-line"><div><h3>Telegram bot</h3><p className="sub">Connect your class updates.</p></div><button type="button" className="arctic-btn" onClick={()=>setActive('reminders')}>Manage</button></div>
        {isRestrictedPreview()&&<p className="sub rhythm-note">These are demo preferences. This view does not send notifications or connect to messaging accounts.</p>}
      </section>

      </div>
      <div className="flex flex-wrap gap-3"><button type="button" className="arctic-btn" onClick={()=>setActive('profile')}>Account</button><button type="button" className="arctic-btn" onClick={()=>setActive('privacy')}>Privacy &amp; Data</button>{!isRestrictedPreview()&&<button type="button" className="arctic-btn" onClick={()=>void signOut()}>Sign out</button>}</div>
      <Dialog.Root open={Boolean(active)} onOpenChange={open=>{if(!open)setActive('');}}><Dialog.Portal><Dialog.Overlay className="arctic-utility-overlay"/><Dialog.Content className="arctic-utility-dialog" aria-describedby={undefined}><div className="flex items-center justify-between gap-3 mb-4"><Dialog.Title className="text-lg">{active==='profile'?'Account':active==='privacy'?'Privacy & Data':'Reminders'}</Dialog.Title><Dialog.Close className="arctic-btn" aria-label="Close settings">×</Dialog.Close></div>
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

                <Button variant="primary" onClick={() => void saveProfile()}>
                  Save profile
                </Button>
              </div>
            </GlassCard>
          )}

          {active === 'reminders' && <div className="space-y-4">
            <GlassCard padding="lg"><h2 className="text-lg font-semibold text-white">Notification channels</h2><p className="text-xs text-[var(--theme-text-muted)] mt-1 mb-5">Reminders use Web Push and Telegram.</p><div className="grid sm:grid-cols-2 gap-3"><div className="rounded-xl border border-white/10 bg-black/10 p-4"><div className="flex items-center gap-2"><Zap className="w-4 h-4 text-[var(--theme-primary)]" /><p className="text-sm font-semibold text-white">Web Push</p></div><p className="text-xs text-[var(--theme-text-muted)] mt-2">{pushCopy[pushSetup]}</p>{pushSetup !== 'subscribed' && <button onClick={() => void enablePush()} className="text-xs font-semibold text-[var(--theme-primary)] mt-3">{pushSetup === 'permission-required' ? 'Enable reminders' : 'Retry setup'}</button>}</div><TelegramConnectPanel /></div></GlassCard>
            <GlassCard padding="lg"><h2 className="text-lg font-semibold text-white mb-5">Reminder defaults</h2><div className="space-y-5"><div><label className="block text-xs text-[var(--theme-text-muted)] mb-1.5">Default channel</label><select aria-label="Default reminder channel" value={defaultChannel} onChange={(e) => setDefaultChannel(e.target.value)} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white"><option value="push" className="bg-[#0B2A3D]">Web Push</option></select></div><div className="grid sm:grid-cols-2 gap-4"><div><label className="block text-xs text-[var(--theme-text-muted)] mb-1.5">Untimed task reminder</label><input aria-label="Untimed task reminder time" type="time" value={prefs.untimed_task_reminder_time} onChange={(e) => setPrefs((current: any) => ({ ...current, untimed_task_reminder_time: e.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white" /></div><div><label className="block text-xs text-[var(--theme-text-muted)] mb-1.5">Incomplete task reminder</label><input aria-label="Incomplete task reminder time" type="time" value={prefs.incomplete_task_reminder_time} onChange={(e) => setPrefs((current: any) => ({ ...current, incomplete_task_reminder_time: e.target.value }))} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-sm text-white" /></div></div><div className="border-t border-white/10 pt-4"><div className="flex items-center justify-between"><div><p className="text-sm font-medium text-white">Do Not Disturb</p><p className="text-xs text-[var(--theme-text-muted)]">Urgent assignments may bypass DND; ordinary alerts wait.</p></div><button type="button" onClick={() => setPrefs((current: any) => ({ ...current, dnd_enabled: !current.dnd_enabled }))} className={cn('w-11 h-6 rounded-full relative transition-colors', prefs.dnd_enabled ? 'bg-[var(--theme-primary)]' : 'bg-white/10')}><span className={cn('absolute top-1 w-4 h-4 rounded-full bg-white transition-all', prefs.dnd_enabled ? 'left-6' : 'left-1')} /></button></div>{prefs.dnd_enabled && <div className="grid grid-cols-2 gap-3 mt-3"><input aria-label="Do not disturb start" type="time" value={prefs.dnd_start_time} onChange={(e) => setPrefs((current: any) => ({ ...current, dnd_start_time: e.target.value }))} className="bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white" /><input aria-label="Do not disturb end" type="time" value={prefs.dnd_end_time} onChange={(e) => setPrefs((current: any) => ({ ...current, dnd_end_time: e.target.value }))} className="bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white" /></div>}</div><Button variant="primary" onClick={() => void savePrefs()}>Save reminder settings</Button></div></GlassCard>
          </div>}

          {active === 'privacy' && <GlassCard padding="lg"><h2 className="text-lg font-semibold text-white mb-4">Privacy & data</h2><div className="space-y-3"><AiPrivacyControls/><OfflineWorkspaceControls/><AccountExport/></div></GlassCard>}
      </Dialog.Content></Dialog.Portal></Dialog.Root>
    </div>
  );
}
