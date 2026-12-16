'use client';

/**
 * Prototype copy scene stack:
 * - CSS/SVG aurora (always, zero download) = fallback layer.
 * - Three.js immersive scene lazy-loaded on capable devices only
 *   (reduced-motion / data-saver / low-power keep the CSS scene).
 */
import dynamic from 'next/dynamic';
import { AuroraScene } from '@/components/prototype/scene';

const ThreeScene = dynamic(
  () => import('@/components/prototype/three-scene').then((m) => m.ThreeScene),
  { ssr: false },
);

export function EnvironmentBackground() {
  return (
    <>
      <AuroraScene />
      <ThreeScene />
    </>
  );
}
