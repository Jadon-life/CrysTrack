'use client';

import React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { ArcticShell } from './arctic-shell';
import { EnvironmentBackground } from './environment-background';
import { useTheme } from './theme-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { useAuth } from './auth-provider';
import { SyncIndicator } from '@/components/offline/sync-indicator';
import { ScrollFx } from '@/components/prototype/scroll-fx';

export function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAuthPage = pathname === '/auth' || pathname === '/auth/reset-password';
  const { theme, requestLocation } = useTheme();
  const { user, loading } = useAuth();

  React.useEffect(() => {
    if (!loading && !user && !isAuthPage) router.push('/auth');
  }, [user, loading, isAuthPage, router]);

  // The offline shell worker is registered by the sync engine once the
  // signed-in owner is known (lib/offline-first). It is network-first
  // for navigations and never intercepts /api/, so it can only help an
  // offline reload; it can never wall anyone off from the live app.

  React.useEffect(() => {
    if (isRestrictedPreview() || !user || isAuthPage) return;
    // A device's timezone is only a first-account hint. The saved home and
    // scheduling timezones are owner-controlled and must not be overwritten.
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    void fetch('/api/profile/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timezone }),
    }).catch(() => null);
  }, [user, isAuthPage]);

  React.useEffect(() => {
    if (isRestrictedPreview() || !user || isAuthPage) return;
    // Location/weather is decoration for the adaptive theme, never a gate
    // on opening CrysTrack: no permission prompt on load, and the lookup is
    // deferred until well after first paint so it cannot compete with the
    // page's own requests on a slow network. Only an already-granted
    // permission is used; the user can grant it later from Settings.
    const timer = window.setTimeout(() => {
      void requestLocation({ prompt: false });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [user, isAuthPage, requestLocation]);

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center bg-[#0B2A3D]"><Loader2 className="w-8 h-8 text-[#4DB6D6] animate-spin" /></div>;
  }

  if (isAuthPage) {
    return (
      <div className="relative min-h-screen flex items-center justify-center" style={{ background: theme.background }}>
        <EnvironmentBackground />
        <div className="relative z-10 w-full max-w-md px-4">{children}</div>
      </div>
    );
  }

  if (!user) return null;

  return (
    <div onClickCapture={event => {
      if (!isRestrictedPreview() || !(event.target instanceof Element)) return;
      const anchor = event.target.closest('a');
      if (anchor && new URL(anchor.href, window.location.origin).origin !== window.location.origin) event.preventDefault();
    }}>
      <ArcticShell>
        {children}
        <SyncIndicator />
      </ArcticShell>
      <ScrollFx />
    </div>
  );
}
