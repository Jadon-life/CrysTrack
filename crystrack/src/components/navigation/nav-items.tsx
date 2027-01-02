import React from 'react';
import {
  CalendarDots,
  CheckSquare,
  ClipboardText,
  ClockCounterClockwise,
  GearSix,
  House,
  Target,
  Wallet,
  type Icon,
} from '@phosphor-icons/react';

export interface NavItemData {
  label: string;
  href: string;
  Icon: Icon;
  match?: string[];
}

export function NavIcon({ item, active, size = 24 }: { item: NavItemData; active: boolean; size?: number }) {
  const Glyph = item.Icon;
  return <Glyph size={size} weight={active ? 'fill' : 'regular'} aria-hidden="true" />;
}

// Eight doors (2026-12-13 feature cut): Plan/Insights/AI pages removed;
// /plan -> /tasks, /insights -> /history, /ai -> / (insights card on Today).
export const navItems: NavItemData[] = [
  { label: 'Today', href: '/', Icon: House, match: ['/'] },
  { label: 'Tasks', href: '/tasks', Icon: CheckSquare, match: ['/tasks'] },
  { label: 'Assignments', href: '/assignments', Icon: ClipboardText, match: ['/assignments'] },
  { label: 'Goals', href: '/goals', Icon: Target, match: ['/goals'] },
  { label: 'Calendar', href: '/calendar', Icon: CalendarDots, match: ['/calendar'] },
  { label: 'Wealth', href: '/finance', Icon: Wallet, match: ['/finance'] },
  { label: 'History', href: '/history', Icon: ClockCounterClockwise, match: ['/history', '/insights'] },
  { label: 'Settings', href: '/settings', Icon: GearSix, match: ['/settings'] },
];

export function navItemIsActive(pathname: string, item: NavItemData) {
  if (item.href === '/') return pathname === '/';
  return (item.match || [item.href]).some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export const mobileNavItems = navItems;
