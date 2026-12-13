import React from 'react';
import { CalendarDays, CheckSquare, ClipboardList, History, Settings, Sparkles, Target, WalletCards } from 'lucide-react';

export interface NavItemData {
  label: string;
  href: string;
  icon: React.ReactNode;
  match?: string[];
}

// Eight doors (2026-12-13 feature cut): Plan/Insights/AI pages removed;
// /plan -> /tasks, /insights -> /history, /ai -> / (insights card on Today).
export const navItems: NavItemData[] = [
  { label: 'Today', href: '/', icon: <Sparkles className="w-4 h-4" />, match: ['/'] },
  { label: 'Tasks', href: '/tasks', icon: <CheckSquare className="w-4 h-4" />, match: ['/tasks'] },
  { label: 'Assignments', href: '/assignments', icon: <ClipboardList className="w-4 h-4" />, match: ['/assignments'] },
  { label: 'Goals', href: '/goals', icon: <Target className="w-4 h-4" />, match: ['/goals'] },
  { label: 'Calendar', href: '/calendar', icon: <CalendarDays className="w-4 h-4" />, match: ['/calendar'] },
  { label: 'Wealth', href: '/finance', icon: <WalletCards className="w-4 h-4" />, match: ['/finance'] },
  { label: 'History', href: '/history', icon: <History className="w-4 h-4" />, match: ['/history', '/insights'] },
  { label: 'Settings', href: '/settings', icon: <Settings className="w-4 h-4" />, match: ['/settings'] },
];

export function navItemIsActive(pathname: string, item: NavItemData) {
  if (item.href === '/') return pathname === '/';
  return (item.match || [item.href]).some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export const mobileNavItems = navItems;
