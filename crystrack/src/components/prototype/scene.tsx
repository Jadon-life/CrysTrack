'use client';

/**
 * Prototype scene system (copy only).
 * Relay: one luminous light-stream as the continuous canvas.
 * Pinea: floating solid panels, one ice accent, huge numerals, gauges.
 * Motion explains state, then rests. Reduced motion = still scene.
 */
import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';

export function AuroraScene() {
  return (
    <div className="proto-scene" aria-hidden="true">
      <svg className="proto-scene__svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="proto-stream-a" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#1E7EA0" stopOpacity="0" />
            <stop offset="35%" stopColor="#4DB6D6" stopOpacity="0.95" />
            <stop offset="62%" stopColor="#A9E4F7" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#E6F8FF" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="proto-stream-b" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#104E6F" stopOpacity="0" />
            <stop offset="45%" stopColor="#4DB6D6" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#E6F8FF" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path className="proto-stream proto-stream--halo" fill="none" stroke="url(#proto-stream-a)" strokeWidth="16" strokeLinecap="round"
          d="M-160 820 C 260 760, 420 520, 640 430 C 880 332, 980 180, 1620 -60" />
        <path className="proto-stream proto-stream--core" fill="none" stroke="url(#proto-stream-a)" strokeWidth="9" strokeLinecap="round"
          d="M-160 820 C 260 760, 420 520, 640 430 C 880 332, 980 180, 1620 -60" />
        <path className="proto-stream proto-stream--thread" fill="none" stroke="#E6F8FF" strokeWidth="3" strokeLinecap="round" opacity="0.85"
          d="M-160 806 C 270 742, 430 512, 648 424 C 886 328, 992 176, 1620 -72" />
        <path className="proto-stream proto-stream--second" fill="none" stroke="url(#proto-stream-b)" strokeWidth="12" strokeLinecap="round" opacity="0.8"
          d="M-120 940 C 380 860, 700 700, 980 560 C 1200 450, 1380 300, 1600 160" />
      </svg>
      <div className="proto-scene__mist" />
      <div className="proto-scene__vignette" />
    </div>
  );
}

/** Reveal once on entry (carousel: scroll trigger), never re-hide. */
export function Reveal({ children, delay = 0, className }: { children: React.ReactNode; delay?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y: 22 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-40px' }}
      transition={{ duration: 0.55, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}

/** Exact count-up on change (Pinea numerals), landing on the true value. */
export function CountUp({ value, format }: { value: number; format?: (n: number) => string }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = React.useState(reduce ? value : 0);
  const from = React.useRef(0);
  React.useEffect(() => {
    if (reduce) { from.current = value; return; }
    const start = from.current;
    const t0 = performance.now();
    const dur = 550;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(start + (value - start) * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduce]);
  return <>{format ? format(shown) : Math.round(shown).toLocaleString()}</>;
}

/** Semicircular gauge that sweeps to an exact percent (Pinea Grade A). */
export function Gauge({ percent, label, sub }: { percent: number; label: string; sub?: string }) {
  const reduce = useReducedMotion();
  const clamped = Math.max(0, Math.min(100, percent));
  const [sweep, setSweep] = React.useState(reduce ? clamped : 0);
  React.useEffect(() => {
    const id = requestAnimationFrame(() => setSweep(clamped));
    return () => cancelAnimationFrame(id);
  }, [clamped, reduce]);
  const r = 52;
  const arc = Math.PI * r;
  return (
    <div className="proto-gauge" role="img" aria-label={`${label}: ${Math.round(clamped)} percent`}>
      <svg viewBox="0 0 128 76" className="proto-gauge__svg" aria-hidden="true">
        <path d="M12 68 A52 52 0 0 1 116 68" fill="none" stroke="rgba(169,228,247,.18)" strokeWidth="10" strokeLinecap="round" />
        <path
          d="M12 68 A52 52 0 0 1 116 68" fill="none" stroke="url(#proto-gauge-grad)" strokeWidth="10" strokeLinecap="round"
          strokeDasharray={arc} strokeDashoffset={arc * (1 - sweep / 100)}
          style={{ transition: reduce ? 'none' : 'stroke-dashoffset 1.1s cubic-bezier(.22,1,.36,1)' }}
        />
        <defs>
          <linearGradient id="proto-gauge-grad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#4DB6D6" />
            <stop offset="100%" stopColor="#E6F8FF" />
          </linearGradient>
        </defs>
      </svg>
      <div className="proto-gauge__value"><CountUp value={clamped} format={(n) => `${Math.round(n)}%`} /></div>
      <div className="proto-gauge__label">{label}</div>
      {sub ? <div className="proto-gauge__sub">{sub}</div> : null}
    </div>
  );
}

/** Bars with one highlighted datum, rest muted (Pinea Holiday Orders). */
export function HighlightBars({ values, labels, highlight }: { values: number[]; labels: string[]; highlight: number }) {
  const max = Math.max(1, ...values);
  return (
    <div className="proto-bars" aria-hidden="true">
      {values.map((v, i) => (
        <div key={labels[i] ?? i} className="proto-bars__col">
          <div
            className={`proto-bars__bar${i === highlight ? ' is-hot' : ''}`}
            style={{ height: `${Math.max(10, Math.sqrt(v / max) * 100)}%`, animationDelay: `${i * 60}ms` }}
          />
          <span className={i === highlight ? 'is-hot' : ''}>{labels[i]}</span>
        </div>
      ))}
    </div>
  );
}
