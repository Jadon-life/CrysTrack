'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { isRestrictedPreview } from '@/lib/preview/mode';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { GlassCard } from '@/components/shared/glass-card';
import { Button } from '@/components/ui/button';
import { Diamond, Mail, Lock, Eye, EyeOff, Loader2 } from 'lucide-react';

export default function AuthPage() {
  if (isRestrictedPreview()) return (
    <div className="proto-hero p-8 text-center">
      <div className="proto-hero__stream" aria-hidden="true" />
      <div className="relative">
        <span className="proto-pin">UI Prototype copy</span>
        <h1 className="proto-hero-title mt-5" style={{ fontSize: 'clamp(2.4rem,9vw,3.6rem)' }}>Explore <span className="proto-serif">CrysTrack.</span></h1>
        <p className="mx-auto my-4 max-w-sm text-sm leading-relaxed text-[var(--theme-text-muted)]">Synthetic read-only demo. No sign-in, signup or personal data is connected.</p>
        <Link className="glass-button-primary inline-flex min-h-12 items-center px-7" href="/">Enter the demo</Link>
      </div>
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
    <div className="w-full">
      <div className="flex justify-center mb-8">
        <div className="flex h-16 w-16 items-center justify-center rounded-3xl border border-[rgba(169,228,247,.55)] bg-gradient-to-br from-[rgba(169,228,247,.3)] to-[rgba(77,182,214,.15)] shadow-[0_18px_44px_rgba(77,182,214,.35)]">
          <Diamond className="w-8 h-8 text-[var(--arctic-200)]" />
        </div>
      </div>

      <GlassCard padding="lg" className="w-full">
        <div className="text-center mb-6">
          <h1 className="text-3xl font-extrabold tracking-tight text-white">
            {forgotPassword ? 'Reset your password' : isSignUp ? 'Create Account' : 'Welcome Back'}
          </h1>
          <p className="text-sm text-[#4DB6D6] mt-1">
            {forgotPassword ? 'We will email a recovery link if the address is registered.' : isSignUp ? 'Start tracking your progress' : 'Sign in to continue'}
          </p>
        </div>

        {error && (
          <div role="alert" className="mb-4 p-3 rounded-lg bg-[#1E7EA0]/10 border border-[#1E7EA0]/20 text-[#4DB6D6] text-sm">
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="mb-4 p-3 rounded-lg bg-[#1E7EA0]/10 border border-[#1E7EA0]/20 text-[#4DB6D6] text-sm">
            {message}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="crys-auth-email" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Email</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#1E7EA0]" />
              <input
                id="crys-auth-email"
                type="email"
                autoComplete="email"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full bg-white/5 border border-white/10 rounded-lg pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50 transition-colors"
                required
              />
            </div>
          </div>

          {!forgotPassword && <div>
            <label htmlFor="crys-auth-password" className="block text-sm font-medium text-[#A9E4F7] mb-1.5">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#1E7EA0]" />
              <input
                id="crys-auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={isSignUp ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-white/5 border border-white/10 rounded-lg pl-10 pr-10 py-2.5 text-sm text-white placeholder:text-[#104E6F] focus:outline-none focus:border-[#1E7EA0]/50 transition-colors"
                required
                minLength={6}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#1E7EA0] hover:text-[#A9E4F7]"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>}
          {!forgotPassword && !isSignUp && (
            <button type="button" disabled={loading} onClick={() => { setForgotPassword(true); setError(''); setMessage(''); }}
              className="text-sm font-medium text-[var(--theme-primary)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
              Forgot password?
            </button>
          )}
          <Button type="submit" variant="primary" className="w-full" disabled={loading}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
            {loading ? 'Please wait...' : forgotPassword ? 'Send recovery link' : isSignUp ? 'Create Account' : 'Sign In'}
          </Button>
        </form>

        <div className="mt-6 text-center">
          {isSignUp && !forgotPassword && email.trim() && (
            <button type="button" disabled={loading} onClick={() => void resendConfirmation()}
              className="mb-3 block w-full text-sm font-medium text-[var(--theme-primary)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-white">
              Resend confirmation email
            </button>
          )}
          <button type="button"
            onClick={() => { if (forgotPassword) setForgotPassword(false); else setIsSignUp(!isSignUp); setError(''); setMessage(''); }}
            className="text-sm text-[#4DB6D6] hover:text-[#A9E4F7] transition-colors"
          >
            {forgotPassword ? 'Back to sign in' : isSignUp ? 'Already have an account? Sign in' : "Don't have an account? Sign up"}
          </button>
        </div>
      </GlassCard>
    </div>
  );
}
