'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';

interface ArcticIntroProps {
  contentRef: RefObject<HTMLDivElement | null>;
  markRef: RefObject<HTMLSpanElement | null>;
  reducedMotion: boolean;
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
    let timeline: { kill: () => void } | undefined;
    const wasInert = content.inert;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(readinessDeadline);
      timeline?.kill();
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

    void Promise.all([import('gsap'), logo.decode()]).then(([{ gsap }]) => {
      if (finished) return;
      clearTimeout(readinessDeadline);
      const source = logo.getBoundingClientRect();
      const destination = target.getBoundingClientRect();
      if (!source.width || !destination.width) {
        interrupt();
        return;
      }
      played.current = true;
      const x = destination.left + destination.width / 2;
      const y = destination.top + destination.height / 2;
      const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 12;
      const frame = { x: innerWidth / 2, y: innerHeight / 2, scale: 1, radius: 0 };
      const paint = () => {
        logo.style.transform = `translate(-50%, -50%) translate(${frame.x - innerWidth / 2}px, ${frame.y - innerHeight / 2}px) scale(${frame.scale})`;
        mask.style.setProperty('--rx', `${frame.x}px`);
        mask.style.setProperty('--ry', `${frame.y}px`);
        mask.style.setProperty('--rr', `${frame.radius}px`);
      };
      paint();
      logo.style.visibility = 'visible';
      timeline = gsap.timeline({ delay: 0.28, onComplete: finish })
        .to(frame, { x, y, scale: destination.width / source.width, duration: 0.92, ease: 'power3.inOut', onUpdate: paint }, 0)
        .to(frame, { radius, duration: 0.92, ease: 'power2.inOut', onUpdate: paint }, 0.05);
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
