'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRestrictedPreview } from '@/lib/preview/mode';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { GlassCard } from '@/components/shared/glass-card';
import { Button } from '@/components/ui/button';
import { Mail, Lock, Eye, EyeOff, Loader2 } from 'lucide-react';
import { AuthBrand } from '@/components/auth/auth-brand';

export default function AuthPage() {
  if (isRestrictedPreview()) return (
    <div className="auth-page">
      <AuthBrand />
      <GlassCard padding="lg" className="auth-card auth-card--preview">
        <span className="auth-kicker">PRIVATE PERSONAL WORKSPACE</span>
        <h1 className="auth-title mt-3">Explore <span className="auth-title__serif">CrysTrack.</span></h1>
        <p className="auth-subtitle mt-3">Synthetic read-only demo. No sign-in, signup or personal data is connected.</p>
        <Link className="auth-submit auth-preview-link mt-6" href="/">Enter the demo</Link>
      </GlassCard>
    </div>
  );
  return <LiveAuthPage />;
}

function LiveAuthPage() {
  const router = useRouter();
  const supabase = createClient();
  const [isSignUp, setIsSignUp] = useState(false);
  const [forgotPassword, setForgotPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const resetRedirect = () => {
    const target = new URL('/api/auth/callback', window.location.origin);
    target.searchParams.set('next', '/auth/reset-password');
    return target.toString();
  };

  const resendConfirmation = async () => {
    if (loading || !email.trim()) return;
    setLoading(true);
    setError('');
    setMessage('');
    try {
      await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: { emailRedirectTo: new URL('/api/auth/callback', window.location.origin).toString() },
      });
      setMessage('If a confirmation is pending, check your email for a new link.');
    } catch {
      setError('Could not request another confirmation right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    const withTimeout = async <T,>(p: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 20000);
      });
      try { return await Promise.race([p, timeout]); } finally { clearTimeout(timer); }
    };
    try {
      if (forgotPassword) {
        // A generic response avoids revealing whether this email is registered.
        await withTimeout(supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: resetRedirect(),
        }));
        setMessage('If this address has an account, check your email for recovery steps.');
      } else if (isSignUp) {
        const { data, error } = await withTimeout(supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: `${window.location.origin}/api/auth/callback` },
        }));
        if (error) throw error;
        if (data.session) { router.push('/'); router.refresh(); return; }
        setMessage('Check your email for a confirmation link!');
      } else {
        const { error } = await withTimeout(supabase.auth.signInWithPassword({ email, password }));
        if (error) throw error;
        router.push('/');
        router.refresh();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setError(msg === 'timeout'
        ? 'Connection is slow — the request timed out. Check your network and tap again; your account may already be created, so try Sign In first.'
        : msg && !/fetch/i.test(msg) ? msg : 'Could not complete this request. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <AuthBrand />
      <GlassCard padding="lg" className="auth-card">
        <div className="auth-card-heading">
          <span className="auth-kicker">YOUR PERSONAL SPACE</span>
          <h1 className="auth-title">
            {forgotPassword ? 'Reset your password' : isSignUp ? 'Create your account' : 'Welcome back'}
          </h1>
          <p className="auth-subtitle">
            {forgotPassword ? 'We will email a recovery link if the address is registered.' : isSignUp ? 'Start tracking your progress.' : 'Sign in to continue.'}
          </p>
        </div>

        {error && <div role="alert" className="auth-alert auth-alert--error">{error}</div>}
        {message && <div role="status" className="auth-alert auth-alert--success">{message}</div>}

        <form onSubmit={handleSubmit} className="auth-form">
          <div className="auth-field">
            <label htmlFor="crys-auth-email" className="auth-label">Email address</label>
            <div className="auth-input-wrap">
              <Mail className="auth-input-icon" aria-hidden="true" />
              <input
                id="crys-auth-email"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="auth-input auth-input--with-icon"
                required
              />
            </div>
          </div>

          {!forgotPassword && <div className="auth-field">
            <label htmlFor="crys-auth-password" className="auth-label">Password</label>
            <div className="auth-input-wrap">
              <Lock className="auth-input-icon" aria-hidden="true" />
              <input
                id="crys-auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={isSignUp ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="auth-input auth-input--with-icon auth-input--with-action"
                required
                minLength={6}
                maxLength={128}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="auth-password-toggle"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>}

          {!forgotPassword && !isSignUp && (
            <div className="auth-forgot-row">
              <button type="button" disabled={loading} onClick={() => { setForgotPassword(true); setError(''); setMessage(''); }}
                className="auth-text-link">
                Forgot password?
              </button>
            </div>
          )}

          <Button type="submit" variant="primary" className="auth-submit w-full" disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {loading ? 'Please wait...' : forgotPassword ? 'Send recovery link' : isSignUp ? 'Create account' : 'Sign in'}
          </Button>
        </form>

        <div className="auth-card-footer">
          {isSignUp && !forgotPassword && email.trim() && (
            <button type="button" disabled={loading} onClick={() => void resendConfirmation()}
              className="auth-text-link auth-resend">
              Resend confirmation email
            </button>
          )}
          <button type="button"
            onClick={() => { if (forgotPassword) setForgotPassword(false); else setIsSignUp(!isSignUp); setError(''); setMessage(''); }}
            className="auth-switch">
            {forgotPassword ? 'Back to sign in' : isSignUp ? 'Already have an account? Sign in' : "New to CrysTrack? Create an account"}
          </button>
        </div>
      </GlassCard>
      <p className="auth-footnote">Your space. Your pace. Your data.</p>
    </div>
  );
}
