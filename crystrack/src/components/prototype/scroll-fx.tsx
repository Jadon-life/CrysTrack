'use client';

import { useTheme } from '@/components/layout/theme-provider';

// The browser owns scrolling, including touch, keyboard and nested sheets.
// CSS supplies progress where scroll timelines are available.
export function ScrollFx() {
  const { reducedMotion } = useTheme();
  return reducedMotion ? null : <div className="proto-scroll-progress" aria-hidden="true" />;
}
