'use client';

import React from 'react';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';
import { ArcticShell } from './arctic-shell';
import { useTheme } from './theme-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { useAuth } from './auth-provider';
import { SyncIndicator } from '@/components/offline/sync-indicator';
import { ScrollFx } from '@/components/prototype/scroll-fx';

function AuthEnvironment({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth-environment">
      <Image
        src="/arctic/forest.webp"
        alt=""
        fill
        priority
        unoptimized
        sizes="100vw"
        className="auth-environment__image"
      />
      <div className="auth-environment__shade" aria-hidden="true" />
      <div className="auth-environment__content">{children}</div>
    </main>
  );
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAuthPage = pathname === '/auth' || pathname === '/auth/reset-password';
  const { requestLocation } = useTheme();
  const { user, loading } = useAuth();
  const [profileReady, setProfileReady] = React.useState<string | null>(null);

  React.useEffect(() => {
    const viewport=window.visualViewport;
    if (!viewport) return;
    function measure() {
      if (!viewport) return;
      const root=document.documentElement.style;
      root.setProperty('--visible', viewport.height+'px');
      root.setProperty('--keyboard', Math.max(0,innerHeight-viewport.height-viewport.offsetTop)+'px');
    }
    measure();
    viewport.addEventListener('resize',measure);
    viewport.addEventListener('scroll',measure);
    return ()=>{
      viewport.removeEventListener('resize',measure);
      viewport.removeEventListener('scroll',measure);
    };
  },[]);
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
    // Child reads can activate the daily calendar permanently in UTC
    // before the initial profile exists. Finish bootstrap first, but keep
    // the cached shell usable when offline or the connection stalls.
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    void fetch('/api/profile/bootstrap', {
      signal: controller.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timezone }),
    }).catch(() => null).finally(() => {
      clearTimeout(timeout);
      if (active) setProfileReady(user.id);
    });
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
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

  if (loading || (!isAuthPage && user && !isRestrictedPreview() && profileReady !== user.id)) {
    if (isAuthPage) {
      return (
        <AuthEnvironment>
          <div className="auth-loading" role="status" aria-label="Loading account">
            <Loader2 className="h-7 w-7 animate-spin" />
          </div>
        </AuthEnvironment>
      );
    }
    return <div className="min-h-screen flex items-center justify-center bg-[#0b181e] text-[#7895a4]"><Loader2 className="w-8 h-8 animate-spin" /></div>;
  }

  if (isAuthPage) return <AuthEnvironment>{children}</AuthEnvironment>;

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
