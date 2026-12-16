'use client';
import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
import { DotsThree, X } from '@phosphor-icons/react';
import { navItems, navItemIsActive, NavIcon } from '@/components/navigation/nav-items';
import { useAuth } from './auth-provider';
import { useTheme } from './theme-provider';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { ArcticIntro } from './arctic-intro';
const FrostCanvas = dynamic(() => import('./frost-canvas').then(m => m.FrostCanvas), { ssr: false });
const DumpBox = dynamic(() => import('@/components/dump/dump-box').then(m => m.DumpBox), { ssr: false });

export function ArcticShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user } = useAuth();
  const { environment } = useTheme();
  // Greeting follows the saved profile timezone (environment.localTime), not device hours.
  const localHour = Number(environment.localTime?.slice(11, 13));
  const greeting = !Number.isFinite(localHour) ? 'Hello' : localHour < 12 ? 'Good morning' : localHour < 17 ? 'Good afternoon' : 'Good evening';
  const [moreOpen, setMoreOpen] = useState(false);
  const name = String(user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'there');
  const first = name.split(' ')[0];
  return (
    <div className="relative min-h-screen">
      <a href="#main-content" className="skip-link">Skip to content</a>
      <div className="arctic-scene" aria-hidden="true">
        
        <img src="/arctic/forest.webp" srcSet="/arctic/forest-828.webp 828w, /arctic/forest.webp 1672w" sizes="100vw" alt="" width={1672} height={941} fetchPriority="high" />
        <FrostCanvas pathname={pathname} />
      </div>
      <ArcticIntro />
      <header className="arctic-topbar">
        <Link href="/" className="arctic-brand" aria-label="CrysTrack, Today">
          <span className="brand-mark"><img src="/arctic/ct-emblem.webp" alt="" width={460} height={397} /></span>
          <span>CrysTrack</span>
        </Link>
        <DumpBox variant="command" />
        <Link href="/settings" className="arctic-profile" aria-label="Open your settings">
          <span className="arctic-avatar">{first.slice(0, 1).toUpperCase()}</span>
          <span className="profile-text"><small>{greeting},</small><strong>{first}</strong></span>
          <span aria-hidden="true" style={{fontSize:12,opacity:.7}}>⌄</span>
        </Link>
      </header>
      <nav className="arctic-rail" aria-label="Main navigation">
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
        {children}
        <footer className="arctic-footer"><span>{isRestrictedPreview() ? 'Demo · changes reset on reload' : 'Today, as it is.'}</span><span>Made room for your day.</span></footer>
      </main>
      <nav className="arctic-dock" aria-label="Mobile navigation">
        {[navItems[0], navItems[1]].map(item => {
          const active = navItemIsActive(pathname, item);
          return <Link key={item.href} href={item.href} className={active ? 'is-active' : ''} aria-current={active ? 'page' : undefined}><NavIcon item={item} active={active} size={21} /><span>{item.label}</span></Link>;
        })}
        <button type="button" aria-label="Dump it here" onClick={() => document.getElementById('dump-box-input')?.focus()}><span aria-hidden="true" style={{display:'grid',placeItems:'center',width:45,height:45,borderRadius:'50%',background:'var(--accent)',color:'var(--accent-ink)',fontSize:20}}>+</span><span>Dump</span></button>
        {[navItems[5]].map(item => {
          const active = navItemIsActive(pathname, item);
          return <Link key={item.href} href={item.href} className={active ? 'is-active' : ''} aria-current={active ? 'page' : undefined}><NavIcon item={item} active={active} size={21} /><span>{item.label}</span></Link>;
        })}
        <button type="button" aria-label="Open more navigation" onClick={() => setMoreOpen(true)}><DotsThree size={21} weight="bold" /><span>More</span></button>
      </nav>
      {moreOpen && (
        <div className="fixed inset-0 z-[90] flex items-end bg-black/60" onClick={() => setMoreOpen(false)}>
          <div className="class-sheet" role="dialog" aria-modal="true" aria-label="All sections" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between"><strong>CrysTrack</strong>
              <button type="button" aria-label="Close more navigation" onClick={() => setMoreOpen(false)}><X size={22} /></button></div>
            <nav className="mt-4 grid grid-cols-2 gap-2" aria-label="All sections">
              {navItems.map(item => {
                const active = navItemIsActive(pathname, item);
                return <Link key={item.href} href={item.href} onClick={() => setMoreOpen(false)} className="flex min-h-14 items-center gap-3 rounded-2xl border border-white/10 px-4 text-sm"><NavIcon item={item} active={active} size={20} />{item.label}</Link>;
              })}
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}
