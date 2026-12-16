'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { GlassCard } from '@/components/shared/glass-card';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { AuthBrand } from '@/components/auth/auth-brand';
import { Loader2 } from 'lucide-react';

export default function ResetPasswordPage() {
  // Preview is synthetic and read-only; never create a real Auth client here.
  if (isRestrictedPreview()) {
    return <div className="auth-page">
      <AuthBrand />
      <GlassCard padding="lg" className="auth-card auth-card--preview">
        <span className="auth-kicker">ACCOUNT SECURITY</span>
        <h1 className="auth-title mt-3">Password recovery</h1>
        <p className="auth-subtitle mt-3">Synthetic read-only demo. Account recovery is unavailable in this environment.</p>
        <Link className="auth-text-link mt-5 inline-flex min-h-11 items-center" href="/">Back to the demo</Link>
      </GlassCard>
    </div>;
  }
  return <LiveResetPasswordPage />;
}

function LiveResetPasswordPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [status, setStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data: { user }, error: authError }) => {
      if (active) setStatus(!authError && user ? 'ready' : 'unavailable');
    }).catch(() => { if (active) setStatus('unavailable'); });
    return () => { active = false; };
  }, [supabase]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (working || status !== 'ready') return;
    setError('');
    setMessage('');
    if (password.length < 8 || password.length > 128 || password !== confirm) {
      setError('Use a password of 8–128 characters and confirm it exactly.');
      return;
    }
    setWorking(true);
    try {
      // Never trust the route parameter alone. Supabase verifies the recovered
      // cookie-backed owner session before allowing a password change.
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) {
        setStatus('unavailable');
        setError('This recovery session is no longer available. Request a new link.');
        return;
      }
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError('Could not update your password. Please try again or request a new link.');
        return;
      }
      setPassword('');
      setConfirm('');
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) {
        setMessage('Password changed. Please sign out of this session before signing in again.');
        return;
      }
      router.replace('/auth');
      router.refresh();
    } catch {
      setError('Could not update your password. Check your connection and try again.');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="auth-page">
      <AuthBrand />
      <GlassCard padding="lg" className="auth-card auth-card--recovery">
        <div className="auth-card-heading">
          <span className="auth-kicker">ACCOUNT SECURITY</span>
          <h1 className="auth-title">Choose a new password</h1>
          <p className="auth-subtitle">Set a new password for your CrysTrack account.</p>
        </div>
        {status === 'checking' ? (
          <p className="auth-alert auth-alert--info" role="status"><Loader2 className="h-4 w-4 animate-spin" /> Checking your recovery link…</p>
        ) : status === 'unavailable' ? (
          <div className="mt-5 space-y-4">
            <p className="auth-alert auth-alert--error" role="alert">This recovery link is invalid, expired, or the session is unavailable.</p>
            <Link href="/auth" className="auth-text-link inline-flex min-h-11 items-center">Request another recovery link</Link>
          </div>
        ) : (
          <>
            {error && <p role="alert" className="auth-alert auth-alert--error">{error}</p>}
            {message && <p role="status" className="auth-alert auth-alert--success">{message}</p>}
            <form onSubmit={save} className="auth-form mt-5">
              <div className="auth-field">
                <label htmlFor="crys-new-password" className="auth-label">New password</label>
                <input id="crys-new-password" type="password" autoComplete="new-password"
                  value={password} onChange={event => setPassword(event.target.value)}
                  minLength={8} maxLength={128} required
                  className="auth-input" />
              </div>
              <div className="auth-field">
                <label htmlFor="crys-confirm-password" className="auth-label">Confirm new password</label>
                <input id="crys-confirm-password" type="password" autoComplete="new-password"
                  value={confirm} onChange={event => setConfirm(event.target.value)}
                  minLength={8} maxLength={128} required
                  className="auth-input" />
              </div>
              <Button type="submit" disabled={working} variant="primary" className="auth-submit w-full">
                {working ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {working ? 'Updating password…' : 'Change password'}
              </Button>
            </form>
            <Link href="/auth" className="auth-text-link mt-5 inline-flex min-h-11 items-center">Back to sign in</Link>
          </>
        )}
      </GlassCard>
      <p className="auth-footnote">Your space. Your pace. Your data.</p>
    </div>
  );
}
