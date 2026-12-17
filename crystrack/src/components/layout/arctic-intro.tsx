'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';

interface ArcticIntroProps {
  contentRef: RefObject<HTMLDivElement | null>;
  markRef: RefObject<HTMLSpanElement | null>;
  reducedMotion: boolean;
}

const HOLD_MS = 420;
const TRAVEL_MS = 1880;
const APERTURE_OFFSET_MS = 100;

function easeInOut(progress: number, power: number) {
  const time = Math.max(0, Math.min(1, progress));
  return time < 0.5 ? (2 * time) ** power / 2 : 1 - (2 - 2 * time) ** power / 2;
}

export function ArcticIntro({ contentRef, markRef, reducedMotion }: ArcticIntroProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLImageElement>(null);
  const maskRef = useRef<HTMLDivElement>(null);
  const played = useRef(false);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const logo = logoRef.current;
    const mask = maskRef.current;
    const target = markRef.current;
    const content = contentRef.current;
    if (!overlay || !logo || !mask || !target || !content || played.current) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (media.matches || reducedMotion) {
      played.current = true;
      return;
    }

    let finished = false;
    let animationFrame = 0;
    const wasInert = content.inert;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(readinessDeadline);
      cancelAnimationFrame(animationFrame);
      overlay.hidden = true;
      logo.style.visibility = 'hidden';
      content.inert = wasInert;
      document.documentElement.classList.remove('ct-intro-active');
      window.removeEventListener('resize', interrupt);
      media.removeEventListener('change', interrupt);
    };
    const interrupt = () => {
      played.current = true;
      finish();
    };
    const readinessDeadline = window.setTimeout(interrupt, 550);
    content.inert = true;
    overlay.hidden = false;
    document.documentElement.classList.add('ct-intro-active');
    window.addEventListener('resize', interrupt);
    media.addEventListener('change', interrupt);

    void logo.decode().then(() => {
      if (finished) return;
      clearTimeout(readinessDeadline);
      const source = logo.getBoundingClientRect();
      const destination = target.getBoundingClientRect();
      if (!source.width || !destination.width) {
        interrupt();
        return;
      }
      played.current = true;
      const centerX = innerWidth / 2;
      const centerY = innerHeight / 2;
      const x = destination.left + destination.width / 2;
      const y = destination.top + destination.height / 2;
      const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 12;
      const scale = destination.width / source.width;
      const start = performance.now();
      const paint = (now: number) => {
        const elapsed = now - start - HOLD_MS;
        const travel = easeInOut(elapsed / TRAVEL_MS, 4);
        const aperture = easeInOut((elapsed - APERTURE_OFFSET_MS) / TRAVEL_MS, 3);
        const dx = (x - centerX) * travel;
        const dy = (y - centerY) * travel;
        logo.style.transform = `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(${1 + (scale - 1) * travel})`;
        mask.style.setProperty('--rx', `${centerX + dx}px`);
        mask.style.setProperty('--ry', `${centerY + dy}px`);
        mask.style.setProperty('--rr', `${radius * aperture}px`);
        if (elapsed >= TRAVEL_MS + APERTURE_OFFSET_MS) finish();
        else animationFrame = requestAnimationFrame(paint);
      };
      logo.style.visibility = 'visible';
      animationFrame = requestAnimationFrame(paint);
    }).catch(interrupt);
    return finish;
  }, [contentRef, markRef, reducedMotion]);

  return (
    <div id="ct-intro" ref={overlayRef} aria-hidden="true" hidden>
      <div id="ct-intro-mask" ref={maskRef} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img id="ct-intro-logo" ref={logoRef} src="/arctic/ct-emblem.webp" alt="" width={460} height={397} />
    </div>
  );
}
