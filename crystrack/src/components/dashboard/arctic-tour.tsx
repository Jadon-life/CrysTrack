'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from '@/components/layout/theme-provider';

const stops = [
  { at: 0, stillAt: 0, target: '.arctic-topbar', zoom: 1.12, duration: 1.6, caption: 'Your day, in focus.' },
  { at: 2, stillAt: 1, target: '.arctic-rail', zoom: 1.65, duration: 1.1, caption: 'A short rail. Opens to the right.' },
  { at: 5.2, stillAt: 3, target: '.panorama', zoom: 1.35, duration: 0.9, caption: 'A class pin opens into its details.' },
  { at: 9, stillAt: 5.3, target: '.panorama', zoom: 1.35, duration: 0, caption: 'One tap. The button and pin confirm together.' },
  { at: 12, stillAt: 7, target: '.overview-panel', zoom: 1.6, duration: 1.2, caption: 'Numbers, lines and progress come into focus.' },
  { at: 15.2, stillAt: 9, target: '[aria-label="Your next move"]', zoom: 1.45, duration: 1.2, caption: 'Your next move. Small things, a little lighter.' },
  { at: 18.2, stillAt: 11, target: '[aria-label="This week"]', zoom: 1.5, duration: 1.15, caption: 'Tap a bar to read the day.' },
  { at: 21, stillAt: 13, target: null, zoom: 1, duration: 1.8, caption: 'One quiet place for your day.' },
];

export function ArcticTour({ onStop }: { onStop: () => void }) {
  const { reducedMotion } = useTheme();
  const stopButton = useRef<HTMLButtonElement>(null);
  const stop = useEffectEvent(onStop);
  const [step, setStep] = useState(0);
  const [still, setStill] = useState(() => reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches);

  useEffect(() => {
    const camera = document.querySelector<HTMLElement>('.arctic-camera');
    if (!camera) return;
    const focus = document.activeElement;
    const scroll = window.scrollY;
    const wasInert = camera.inert;
    const positionBefore = camera.style.cssText;
    const compact = matchMedia('(max-width: 760px)').matches;
    const prefersStill = matchMedia('(prefers-reduced-motion: reduce)');
    const captionOnly = reducedMotion || prefersStill.matches;
    const timers: number[] = [];
    let disposed = false;
    let motion: typeof import('gsap').gsap | undefined;
    const show = (action: string) => window.dispatchEvent(new CustomEvent('crystrack-arctic-tour', { detail: action }));

    camera.inert = true;
    stopButton.current?.focus({ preventScroll: true });
    const cancel = () => stop();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stop();
      if (event.key === 'Tab') { event.preventDefault(); stopButton.current?.focus(); }
    };
    window.addEventListener('resize', cancel);
    prefersStill.addEventListener('change', cancel);
    document.addEventListener('keydown', onKey);

    const play = async () => {
      let captionsOnly = captionOnly;
      if (!captionsOnly) {
        try { motion = (await import('gsap')).gsap; }
        catch { captionsOnly = true; }
      }
      if (disposed) return;
      setStill(captionsOnly);
      if (!captionsOnly) window.scrollTo({ top: 0, behavior: 'instant' });
      const move = (frame: typeof stops[number]) => {
        const selector = compact && frame.target === '.arctic-rail' ? '.arctic-dock' : frame.target;
        const target = selector ? camera.querySelector<HTMLElement>(selector) : null;
        if (compact) {
          if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
          else window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        if (!target) {
          motion?.to(camera, { x: 0, y: 0, scale: 1, duration: frame.duration, ease: 'power3.inOut', overwrite: true });
          return;
        }
        const bounds = target.getBoundingClientRect();
        const origin = camera.getBoundingClientRect();
        const scale = Number(motion?.getProperty(camera, 'scaleX')) || 1;
        const x = (bounds.left + bounds.width / 2 - origin.left) / scale;
        const y = (bounds.top + bounds.height / 2 - origin.top) / scale;
        motion?.to(camera, {
          x: Math.min(0, innerWidth / 2 - x * frame.zoom),
          y: Math.min(0, innerHeight / 2 - y * frame.zoom),
          scale: frame.zoom, transformOrigin: '0 0', duration: frame.duration,
          ease: 'power3.inOut', overwrite: true,
        });
      };
      stops.forEach((frame, index) => timers.push(window.setTimeout(() => {
        setStep(index);
        if (!captionsOnly && frame.duration) move(frame);
        if (captionsOnly) return;
        if (index === 1) show('rail');
        if (index === 2) {
          show('classes');
          timers.push(window.setTimeout(() => show('open-class'), 1100));
        }
        if (index === 3) show('mark-class');
        if (index === 4) show('overview');
        if (index === 6) show('week');
        if (index === 7) show('end');
      }, 1000 * (captionsOnly ? frame.stillAt : frame.at))));
      timers.push(window.setTimeout(() => stop(), captionsOnly ? 15000 : 24000));
    };
    void play();
    return () => {
      disposed = true;
      timers.forEach(clearTimeout);
      motion?.killTweensOf(camera);
      camera.style.cssText = positionBefore;
      camera.inert = wasInert;
      show('end');
      window.removeEventListener('resize', cancel);
      prefersStill.removeEventListener('change', cancel);
      document.removeEventListener('keydown', onKey);
      window.scrollTo({ top: scroll, behavior: 'instant' });
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
    };
  }, [reducedMotion]);

  const caption = step === 1 && typeof window !== 'undefined' && innerWidth <= 760
    ? 'All eight screens, one compact menu.' : stops[step].caption;
  return createPortal(
    <div className="arctic-tour" role="dialog" aria-modal="true" aria-label="CrysTrack tour">
      <p role="status">{caption}</p>
      <button ref={stopButton} type="button" className="arctic-btn" onClick={onStop}>Stop tour</button>
      {!still && <span className="arctic-tour-progress" aria-hidden="true" />}
    </div>,
    document.body,
  );
}
