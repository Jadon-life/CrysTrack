'use client';
import React, { useEffect, useRef } from 'react';

/** Opening reveal per prompt v2: 280ms hold, 920ms diagonal move to the
 * measured header mark, circular aperture following, reduced-motion skip. */
export function ArcticIntro() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const overlay = ref.current;
    if (!overlay) return;
    const logo = overlay.querySelector<HTMLImageElement>('#ct-intro-logo');
    const mask = overlay.querySelector<HTMLDivElement>('#ct-intro-mask');
    const target = document.querySelector<HTMLElement>('.brand-mark');
    const finish = () => {
      overlay.hidden = true;
      document.documentElement.classList.remove('ct-intro-active');
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !target || !logo || !mask) {
      finish();
      return;
    }
    document.documentElement.classList.add('ct-intro-active');
    const safety = window.setTimeout(finish, 2500);
    let tween: any;
    let cancelled = false;
    const raf = requestAnimationFrame(() => requestAnimationFrame(async () => {
      const gsap = (await import('gsap')).default;
      if (cancelled) return;
      const r = target.getBoundingClientRect();
      const x0 = window.innerWidth / 2, y0 = window.innerHeight / 2;
      const x1 = r.left + r.width / 2, y1 = r.top + r.height / 2;
      const w0 = logo.getBoundingClientRect().width, w1 = r.width;
      const radius = Math.hypot(Math.max(x1, window.innerWidth - x1), Math.max(y1, window.innerHeight - y1)) + 12;
      const v = { x: x0, y: y0, w: w0, r: 0 };
      const paint = () => {
        // Transform-only: animating left/top/width caused layout shift (CLS).
        const h = v.w * (397 / 460);
        logo.style.transform = `translate(${v.x - v.w / 2}px, ${v.y - h / 2}px) scale(${v.w / 132})`;
        mask.style.setProperty('--rx', `${v.x}px`); mask.style.setProperty('--ry', `${v.y}px`);
        mask.style.setProperty('--rr', `${v.r}px`);
      };
      paint();
      tween = gsap.timeline({ delay: 0.28, onComplete: () => { window.clearTimeout(safety); finish(); } });
      tween.to(v, { x: x1, y: y1, w: w1, duration: 0.92, ease: 'power3.inOut', onUpdate: paint }, 0)
        .to(v, { r: radius, duration: 0.92, ease: 'power2.inOut', onUpdate: paint }, 0.05);
    }));
    const onResize = () => { window.clearTimeout(safety); tween?.kill(); finish(); };
    window.addEventListener('resize', onResize, { once: true });
    return () => { cancelled = true; cancelAnimationFrame(raf); window.clearTimeout(safety); tween?.kill(); window.removeEventListener('resize', onResize); finish(); };
  }, []);
  return (
    <div id="ct-intro" ref={ref} aria-hidden="true">
      <div id="ct-intro-mask" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img id="ct-intro-logo" src="/arctic/ct-emblem.webp" alt="" width={460} height={397} />
    </div>
  );
}
