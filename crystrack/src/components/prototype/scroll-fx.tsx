'use client';

/**
 * GSAP + ScrollTrigger + Lenis for the UI prototype copy.
 * Purpose mapping (screenshot cheat sheet):
 * - Scroll progress: fixed gold/#4DB6D6 rail, scaleX scrubbed by page scroll.
 * - Pin + scrub: Today hero pins briefly while its title scales/fades
 *   and the ghost word parallaxes (Relay scroll scene).
 * - Parallax: every .proto-hero-ghost drifts at a different rate.
 * - Trigger reveals: panels/cards rise once when they enter (stagger).
 * - Lenis smooth scroll: desktop fine-pointer only, synced to
 *   ScrollTrigger via GSAP ticker. Disabled for reduced motion,
 *   touch-first devices and data saver (native scroll stays).
 */
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

export function ScrollFx() {
  const pathname = usePathname();

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const saveData = Boolean((navigator as any).connection?.saveData);
    if (reduced || saveData) return;

    let disposed = false;
    let cleanup = () => {};

    const run = async () => {
      try {
        const eligible = 'main .proto-pin-hero, main .proto-hero-ghost, main .pinea-ghost, main .proto-panel, main .proto-class-row, main .glass-card, main .pinea-card, main .pinea-kpi-tile';
        if (!document.querySelector(eligible)) return;
        const [{ gsap }, { ScrollTrigger }] = await Promise.all([
          import('gsap'),
          import('gsap/ScrollTrigger'),
        ]);
        if (disposed) return;
        gsap.registerPlugin(ScrollTrigger);
        const finePointer = window.matchMedia('(pointer: fine)').matches;
        let lenis: any = null;
        let rafTick: ((time: number) => void) | null = null;
        if (finePointer) {
          const { default: Lenis } = await import('lenis');
          if (disposed) return;
          lenis = new Lenis({ duration: 1.05, smoothWheel: true });
          lenis.on('scroll', ScrollTrigger.update);
          rafTick = (time: number) => lenis.raf(time * 1000);
          gsap.ticker.add(rafTick);
          gsap.ticker.lagSmoothing(0);
        }

        const ctx = gsap.context(() => {
          // Scroll-linked progress rail.
          gsap.to('.proto-scroll-progress', {
            scaleX: 1,
            ease: 'none',
            scrollTrigger: { start: 0, end: 'max', scrub: 0.3 },
          });

          // Parallax ghost words inside heroes.
          gsap.utils.toArray<HTMLElement>('.proto-hero-ghost, .pinea-ghost').forEach((ghost) => {
            gsap.to(ghost, {
              yPercent: 46,
              xPercent: -6,
              ease: 'none',
              scrollTrigger: {
                trigger: ghost.closest('.proto-hero, .pinea-canvas') || ghost,
                start: 'top top',
                end: 'bottom top',
                scrub: true,
              },
            });
          });

          // Pin the Today hero briefly; title settles as classes arrive.
          const pinHero = document.querySelector('.proto-pin-hero');
          if (pinHero && window.innerWidth >= 768) {
            const timeline = gsap.timeline({
              scrollTrigger: {
                trigger: pinHero,
                start: 'top 92px',
                end: '+=42%',
                pin: true,
                pinSpacing: true,
                scrub: 0.6,
              },
            });
            timeline
              .to('.proto-pin-hero .pinea-title', { scale: 0.94, opacity: 0.6, transformOrigin: 'left top', ease: 'none' }, 0)
              .to('.proto-pin-hero .pinea-scene-inner', { scale: 1.12, yPercent: 6, ease: 'none' }, 0)
              .to('.proto-pin-hero .pinea-pin', { y: -34, ease: 'none', stagger: 0.04 }, 0)
              .to('.proto-pin-hero .pinea-detail', { y: -18, ease: 'none' }, 0);
          }

          // Trigger reveals: panels rise once, staggered by batch.
          const revealTargets = gsap.utils.toArray<HTMLElement>(
            'main .proto-panel, main .proto-class-row, main .glass-card, main .pinea-card, main .pinea-kpi-tile',
          );
          const belowFold = revealTargets.filter(panel => panel.getBoundingClientRect().top > innerHeight);
          gsap.set(belowFold, { y: 26, opacity: 0 });
          ScrollTrigger.batch(belowFold, {
            start: 'top 92%',
            once: true,
            onEnter: (batch) =>
              gsap.to(batch, { y: 0, opacity: 1, duration: 0.7, stagger: 0.07, ease: 'power3.out', overwrite: true }),
          });
          // Anything already in view on load reveals immediately.
          ScrollTrigger.refresh();
        });

        cleanup = () => {
          ctx.revert();
          if (rafTick) gsap.ticker.remove(rafTick);
          lenis?.destroy();
        };
      } catch {
        // GSAP/Lenis unavailable: native scroll + CSS scene remain.
      }
    };
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      void run();
    };
    window.addEventListener('scroll', start, { passive: true, once: true });
    window.addEventListener('pointerdown', start, { passive: true, once: true });
    window.addEventListener('keydown', start, { once: true });

    return () => {
      disposed = true;
      window.removeEventListener('scroll', start);
      window.removeEventListener('pointerdown', start);
      window.removeEventListener('keydown', start);
      cleanup();
    };
  }, [pathname]);

  return <div className="proto-scroll-progress" aria-hidden="true" />;
}
