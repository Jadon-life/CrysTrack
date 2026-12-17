'use client';
import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
import { List, Plus, X } from '@phosphor-icons/react';
import * as Dialog from '@radix-ui/react-dialog';
import { navItems, navItemIsActive, NavIcon } from '@/components/navigation/nav-items';
import { useAuth } from './auth-provider';
import { useTheme } from './theme-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { ArcticIntro } from './arctic-intro';
const FrostCanvas = dynamic(() => import('./frost-canvas').then(m => m.FrostCanvas), { ssr: false });
const DumpBox = dynamic(() => import('@/components/dump/dump-box').then(m => m.DumpBox), {
  ssr: false,
  loading: () => <div className="dump-command-wrap" aria-hidden="true"><div className="dump-command"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg><span className="dump-loading-label">Dump it here.</span><span className="dump-read dump-loading-action"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"><path d="M8 4H6a2 2 0 0 0-2 2v2m12-4h2a2 2 0 0 1 2 2v2M4 16v2a2 2 0 0 0 2 2h2m12-4v2a2 2 0 0 1-2 2h-2M8 10h8m-8 4h5"/></svg><span>Check my reading</span></span></div></div>,
});

export function ArcticShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const { environment, reducedMotion } = useTheme();
  const contentRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLSpanElement>(null);
  // Greeting follows the saved profile timezone (environment.localTime), not device hours.
  const localHour = Number(environment.localTime?.slice(11, 13));
  const greeting = !Number.isFinite(localHour) ? 'Hello' : localHour < 12 ? 'Good morning' : localHour < 17 ? 'Good afternoon' : 'Good evening';
  const [moreOpen, setMoreOpen] = useState(false);
  const [compactDump, setCompactDump] = useState(false);
  const [tourRail, setTourRail] = useState(false);
  useEffect(() => {
    const desktop = matchMedia('(min-width: 761px)');
    const closeCompact = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      setMoreOpen(false);
      setCompactDump(false);
    };
    desktop.addEventListener('change', closeCompact);
    return () => desktop.removeEventListener('change', closeCompact);
  }, []);
  const activeIndex = navItems.findIndex(item => navItemIsActive(pathname, item));
  const dockIndex = activeIndex === 0 ? 0 : activeIndex === 1 ? 1 : activeIndex === 5 ? 3 : 4;
  const moreActive = dockIndex === 4;
  useEffect(() => {
    const highlight = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      setTourRail(event.detail === 'rail');
    };
    window.addEventListener('crystrack-arctic-tour', highlight);
    return () => window.removeEventListener('crystrack-arctic-tour', highlight);
  }, []);
  const name = String(user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'there');
  const first = name.split(' ')[0];
  const [avatar, setAvatar] = useState<{ owner: string; url: string | null } | null>(null);
  useEffect(() => {
    const owner = user?.id;
    if (!owner || isRestrictedPreview()) return;
    let active = true;
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        const response = await fetch('/api/profile', { cache: 'no-store' });
        if (!response.ok) return;
        const profile = await response.json();
        if (active && request === generation && profile.user_id === owner) {
          setAvatar({ owner, url: typeof profile.avatar_signed_url === 'string' ? profile.avatar_signed_url : null });
        }
      } catch { /* keep the initial fallback when offline */ }
    };
    void refresh();
    window.addEventListener('crystrack-profile-updated', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      window.removeEventListener('crystrack-profile-updated', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [user?.id]);
  const avatarUrl = avatar?.owner === user?.id ? avatar?.url : null;
  return (
    <>
    <div ref={contentRef} className="arctic-camera relative min-h-screen">
      <a href="#main-content" className="skip-link">Skip to content</a>
      <div className="arctic-scene" aria-hidden="true">
        {/* The reference photograph and its checked-in mobile derivative are already optimized. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/arctic/forest.webp" srcSet="/arctic/forest-828.webp 828w, /arctic/forest.webp 1672w" sizes="100vw" alt="" width={1672} height={941} fetchPriority="high" />
        <FrostCanvas pathname={pathname} />
      </div>
      <header className="arctic-topbar">
        <Link href="/" className="arctic-brand" aria-label="CrysTrack, Today">
          <span className="brand-mark" ref={markRef}><Image src="/arctic/ct-emblem.webp" alt="" width={460} height={397} unoptimized /></span>
          <span>CrysTrack</span>
        </Link>
        <DumpBox variant="command" compactOpen={compactDump} onCompactOpenChange={setCompactDump} />
        <Link href="/settings" className="arctic-profile" aria-label="Open your settings">
          <span className="arctic-avatar">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setAvatar(current => current && current.owner === user?.id && current.url === avatarUrl ? { ...current, url: null } : current)} />
            ) : first.slice(0, 1).toUpperCase()}
          </span>
          <span className="profile-text"><small>{greeting},</small><strong>{first}</strong></span>
          <span aria-hidden="true" style={{fontSize:12,opacity:.7}}>⌄</span>
        </Link>
      </header>
      <nav className={`arctic-rail${tourRail ? ' is-touring' : ''}`} aria-label="Main navigation">
        {activeIndex >= 0 && <span className="arctic-rail-selection" aria-hidden="true" style={{ transform: `translateY(${activeIndex * 46}px)` }} />}
        {navItems.map(item => {
          const active = navItemIsActive(pathname, item);
          return (
            <Link key={item.href} href={item.href} className={active ? 'is-active' : ''} aria-current={active ? 'page' : undefined} aria-label={item.label}>
              <NavIcon item={item} active={active} size={20} /><span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
      <main id="main-content" tabIndex={-1} className="arctic-main">
        {isRestrictedPreview() && (
          <p role="status" className="arctic-preview-notice">
            Synthetic read-only demo · Changes, sign-in and integrations disabled.
          </p>
        )}
        {children}
        <footer className="arctic-footer"><span>{isRestrictedPreview() ? 'Demo · changes reset on reload' : 'Today, as it is.'}</span><span>Made room for your day.</span></footer>
      </main>
      <nav className="arctic-dock" aria-label="Mobile navigation">
        <span className="arctic-dock-selection" aria-hidden="true" style={{ transform: `translateX(${dockIndex * 100}%)` }} />
        {[navItems[0], navItems[1]].map(item => {
          const active = navItemIsActive(pathname, item);
          return <Link key={item.href} href={item.href} className={active ? 'is-active' : ''} aria-current={active ? 'page' : undefined}><NavIcon item={item} active={active} size={21} /><span>{item.label}</span></Link>;
        })}
        <button id="arctic-dump-trigger" className="arctic-dock-dump" type="button" aria-label="Dump it here" aria-haspopup="dialog" onClick={() => setCompactDump(true)}><Plus size={21} aria-hidden="true" /></button>
        {[navItems[5]].map(item => {
          const active = navItemIsActive(pathname, item);
          return <Link key={item.href} href={item.href} className={active ? 'is-active' : ''} aria-current={active ? 'page' : undefined}><NavIcon item={item} active={active} size={21} /><span>{item.label}</span></Link>;
        })}
        <Dialog.Root open={moreOpen} onOpenChange={setMoreOpen}>
          <Dialog.Trigger className={moreActive ? 'is-active' : undefined} aria-label="Open more navigation">
            <List size={21} aria-hidden="true" /><span>More</span>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[89] bg-black/60" />
            <Dialog.Content className="class-sheet" aria-modal="true" aria-describedby={undefined}>
              <div className="flex items-center justify-between">
                <Dialog.Title className="font-semibold">Your space</Dialog.Title>
                <Dialog.Close className="grid h-11 w-11 place-items-center" aria-label="Close more navigation"><X size={22} /></Dialog.Close>
              </div>
              <nav className="mt-4 grid grid-cols-2 gap-2" aria-label="All sections">
                {navItems.map(item => {
                  const active = navItemIsActive(pathname, item);
                  return (
                    <Dialog.Close asChild key={item.href}>
                      <Link href={item.href} aria-current={active ? 'page' : undefined} className={`flex min-h-14 items-center gap-3 rounded-2xl border border-white/10 px-4 text-sm${active ? ' bg-[var(--selection)] text-[var(--selection-ink)]' : ''}`}>
                        <NavIcon item={item} active={active} size={20} />{item.label}
                      </Link>
                    </Dialog.Close>
                  );
                })}
              </nav>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </nav>
    </div>
    <ArcticIntro contentRef={contentRef} markRef={markRef} reducedMotion={reducedMotion} />
    </>
  );
}
