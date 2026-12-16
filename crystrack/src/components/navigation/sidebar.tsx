'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { navItems, navItemIsActive, NavIcon } from './nav-items';
import { useAuth } from '@/components/layout/auth-provider';
import { Diamond, SignOut, User } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';

export function Sidebar() {
  const pathname = usePathname();
  const { user, signOut } = useAuth();

  return (
    <aside className="fixed left-0 top-0 h-screen w-64 z-50 flex flex-col border-r border-white/10 bg-[#0B2A3D]/95">
      <div className="p-6 flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-[#1E7EA0]/15 border border-[#4DB6D6]/20 flex items-center justify-center">
          <Diamond size={24} weight="duotone" className="text-[#A9E4F7]" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-white tracking-tight">CrysTrack</h1>
          <p className="text-xs text-[#1E7EA0]">Personal command centre</p>
        </div>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto scrollbar-hide">
        {navItems.map((item) => {
          const isActive = navItemIsActive(pathname, item);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors',
                isActive ? 'bg-[#1E7EA0]/10 text-white border border-[#1E7EA0]/15' : 'text-[#4DB6D6] border border-transparent hover:text-white hover:bg-white/[0.035]',
              )}
            >
              <span className={isActive ? 'text-[#4DB6D6]' : 'text-[#1E7EA0]'}><NavIcon item={item} active={isActive} /></span>
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="p-4 border-t border-white/10 space-y-3">
        {user && (
          <div className="flex items-center gap-3 px-3 py-2">
            <div className="w-8 h-8 rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center"><User size={20} weight="bold" className="text-[#A9E4F7]" aria-hidden="true" /></div>
            <p className="text-xs text-[#A9E4F7] truncate min-w-0">{user.email}</p>
          </div>
        )}
        <button className="flex items-center gap-3 px-3 py-2.5 w-full rounded-lg text-sm text-[#1E7EA0] hover:text-white hover:bg-white/[0.035] transition-colors" onClick={signOut}>
          <SignOut size={24} weight="bold" aria-hidden="true" /><span>Sign out</span>
        </button>
      </div>
    </aside>
  );
}
