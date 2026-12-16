'use client';

/** Prototype copy: Pinea-style floating pill rail on mobile.
 *  Same eight doors and routes; More opens the full door sheet. */
import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { mobileNavItems, navItemIsActive, NavIcon } from './nav-items';
import { cn } from '@/lib/utils';
import { Diamond, DotsThree, X } from '@phosphor-icons/react';

export function MobileNav() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const tabs = mobileNavItems.slice(0, 4);

  return (
    <>
      <nav className="proto-mobile-nav" aria-label="Primary">
        {tabs.map((item) => {
          const isActive = navItemIsActive(pathname, item);
          return (
            <Link key={item.href} href={item.href} className={cn(isActive && 'is-active')} aria-current={isActive ? 'page' : undefined}>
              <NavIcon item={item} active={isActive} /><span>{item.label}</span>
            </Link>
          );
        })}
        <button type="button" aria-label="Open more navigation" onClick={() => setMenuOpen(true)}>
          <DotsThree size={24} weight="bold" aria-hidden="true" /><span>More</span>
        </button>
      </nav>

      <AnimatePresence>
        {menuOpen && (
          <motion.div
            className="fixed inset-0 z-[90] flex items-end justify-center bg-black/60 lg:hidden"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={() => setMenuOpen(false)}
          >
            <motion.div
              className="proto-sheet"
              initial={{ y: 60, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 60, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 32 }}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-white font-bold"><Diamond size={24} weight="duotone" className="text-[var(--arctic-200)]" aria-hidden="true" /> CrysTrack</div>
                <button type="button" aria-label="Close more navigation" onClick={() => setMenuOpen(false)} className="p-2 text-[#A9E4F7] hover:text-white"><X size={24} weight="bold" aria-hidden="true" /></button>
              </div>
              <nav className="mt-4 grid grid-cols-2 gap-2" aria-label="All sections">
                {mobileNavItems.map((item) => {
                  const isActive = navItemIsActive(pathname, item);
                  return (
                    <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)}
                      className={cn('flex min-h-14 items-center gap-3 rounded-2xl border px-4 text-sm font-bold transition-colors',
                        isActive ? 'border-[rgba(77,182,214,.55)] bg-[rgba(77,182,214,.14)] text-white' : 'border-white/10 bg-white/[0.04] text-[#A9E4F7]')}>
                      <NavIcon item={item} active={isActive} /><span>{item.label}</span>
                    </Link>
                  );
                })}
              </nav>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
