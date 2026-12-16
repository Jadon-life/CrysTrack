'use client';
import { useEffect, useRef } from 'react';

/**
 * Quiet frost over the forest photograph — port of the reference scene
 * (CrysTrack-Arctic-Preview.html, "Quiet frost over the CSS forest
 * photograph"): two InstancedMesh layers of edge-only octahedron needles
 * (32 + 44 desktop, 14 + 20 mobile), opacity .060/.105, fog, 30fps cap,
 * pointer parallax, per-section camera offset. Three.js is lazy-loaded so
 * it never blocks first paint; any failure leaves the CSS scene untouched.
 */
const SECTIONS: Record<string, [number, number]> = {
  '/': [0, 0], '/tasks': [-0.38, 0.1], '/assignments': [0.34, 0.14],
  '/goals': [-0.26, -0.12], '/calendar': [0.26, 0.04], '/finance': [0.45, -0.1],
  '/history': [-0.4, -0.16], '/settings': [0.12, 0.14],
};

export function FrostCanvas({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sectionRef = useRef<[number, number]>(SECTIONS[pathname] ?? [0, 0]);
  useEffect(() => { sectionRef.current = SECTIONS[pathname] ?? [0, 0]; }, [pathname]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let destroyed = false;
    let cleanup = () => {};
    // Perf: never compete with first paint/LCP — start on idle, skip on
    // data-saver. Mobile still gets frost, just after the page settles.
    const conn = (navigator as any).connection;
    if (conn?.saveData) return;
    let idleId = 0; let timerId = 0;
    const start = () => { if (!destroyed) void boot(); };
    const ric = (window as any).requestIdleCallback as undefined | ((cb: () => void, o: object) => number);
    const scheduleStart = () => {
      const compact = window.matchMedia('(max-width: 760px)').matches;
      timerId = window.setTimeout(() => {
        if (ric) idleId = ric(start, { timeout: 1500 });
        else start();
      }, compact ? 2500 : 750);
    };
    if (document.readyState === 'complete') scheduleStart();
    else window.addEventListener('load', scheduleStart, { once: true });
    const boot = async () => {
      try {
        const THREE = await import('three');
        if (destroyed) return;
        const reduced = matchMedia('(prefers-reduced-motion: reduce)');
        const fine = matchMedia('(hover: hover) and (pointer: fine)');
        const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
        if (!context) return;
        const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true, powerPreference: 'low-power' });
        renderer.setClearColor(0x000000, 0);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 0.84;
        const scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x13232e, 0.034);
        const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 80);
        const REST_Z = 10.5;
        camera.position.set(0, 0, REST_Z);
        camera.lookAt(0, 0, -6);
        const ambient = new THREE.AmbientLight(0xdce5e8, 0.78);
        const daylight = new THREE.DirectionalLight(0xe3e8e6, 0.45);
        daylight.position.set(-5, 7, 4);
        scene.add(ambient, daylight);
        const geometry = new THREE.OctahedronGeometry(1, 0);
        let seed = 41973;
        const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
        const layers = [
          { count: 32, mobileCount: 14, depth: -12, spread: 7, opacity: 0.06 },
          { count: 44, mobileCount: 20, depth: -1.5, spread: 6, opacity: 0.105 },
        ].map((option) => {
          const material = new THREE.MeshStandardMaterial({
            color: 0xa8bec7, roughness: 0.94, metalness: 0.025, transparent: true,
            opacity: option.opacity, depthWrite: false, flatShading: true,
          });
          const mesh = new THREE.InstancedMesh(geometry, material, option.count);
          mesh.frustumCulled = false;
          const specimens = Array.from({ length: option.count }, (_, i) => ({
            u: (i % 2 ? 1 : -1) * (0.87 + random() * 0.27),
            v: -1.1 + random() * 2.2,
            z: option.depth - random() * option.spread,
            length: 0.11 + random() * 0.16,
            thickness: 0.0024 + random() * 0.002,
            angle: (random() - 0.5) * 1.1,
            tilt: (random() - 0.5) * 0.75,
          }));
          scene.add(mesh);
          return { mesh, material, specimens, option };
        });
        const dummy = new THREE.Object3D();
        let width = 0, height = 0, mobile = false, pointerX = 0, pointerY = 0;
        let frame = 0, last = 0, phase = 0;
        const canAnimate = () => !destroyed && !document.hidden && !reduced.matches && width > 0;
        const renderOnce = () => { if (!destroyed && width) renderer.render(scene, camera); };
        const resize = () => {
          const rect = canvas.getBoundingClientRect();
          width = Math.round(rect.width); height = Math.round(rect.height);
          if (!width || !height) return;
          mobile = width <= 760 || !fine.matches;
          if (mobile) pointerX = pointerY = 0;
          renderer.setPixelRatio(Math.min(devicePixelRatio || 1, mobile ? 1.25 : 1.5));
          renderer.setSize(width, height, false);
          camera.aspect = width / height;
          camera.updateProjectionMatrix();
          const slope = Math.tan((camera.fov * Math.PI) / 360);
          for (const { mesh, specimens, option, material } of layers) {
            mesh.count = mobile ? option.mobileCount : option.count;
            material.opacity = option.opacity * (mobile ? 0.74 : 1);
            for (let i = 0; i < mesh.count; i++) {
              const n = specimens[i];
              const halfH = (REST_Z - n.z) * slope, halfW = halfH * camera.aspect;
              dummy.position.set(n.u * halfW, n.v * halfH, n.z);
              dummy.rotation.set(n.tilt, n.angle * 0.3, n.angle);
              dummy.scale.set(n.thickness * halfH, n.length * halfH, n.thickness * halfH * 0.72);
              dummy.updateMatrix();
              mesh.setMatrixAt(i, dummy.matrix);
            }
            mesh.instanceMatrix.needsUpdate = true;
          }
          renderOnce();
        };
        const tick = (now: number) => {
          frame = 0;
          if (!canAnimate()) return;
          if (!last || now - last >= 1000 / 30 - 0.001) {
            const dt = last ? Math.min((now - last) / 1000, 0.08) : 1 / 30;
            last = now; phase += dt;
            const [sx, sy] = sectionRef.current;
            const pan = mobile ? 0.35 : 1, ptr = mobile ? 0 : 1;
            const settle = 1 - Math.exp(-dt * 3.4);
            camera.position.x += (sx * pan + pointerX * 0.4 * ptr - camera.position.x) * settle;
            camera.position.y += (sy * pan - pointerY * 0.25 * ptr - camera.position.y) * settle;
            camera.position.z = REST_Z;
            camera.lookAt(0, 0, -6);
            camera.rotation.z = -pointerX * 0.003 * ptr;
            layers[0].mesh.rotation.z = Math.sin(phase * 0.11) * 0.0018;
            layers[1].mesh.rotation.z = Math.sin(phase * 0.14 + 0.7) * 0.0022;
            renderer.render(scene, camera);
          }
          frame = requestAnimationFrame(tick);
        };
        const schedule = () => { if (!frame && canAnimate()) frame = requestAnimationFrame(tick); else renderOnce(); };
        const onPointer = (e: PointerEvent) => {
          if (!canAnimate() || mobile || e.pointerType === 'touch') return;
          pointerX = Math.max(-0.5, Math.min(0.5, e.clientX / width - 0.5));
          pointerY = Math.max(-0.5, Math.min(0.5, e.clientY / height - 0.5));
        };
        const onVis = () => { if (document.hidden) { cancelAnimationFrame(frame); frame = 0; last = 0; } else schedule(); };
        const onLost = (e: Event) => { e.preventDefault(); canvas.style.visibility = 'hidden'; cancelAnimationFrame(frame); frame = 0; };
        window.addEventListener('pointermove', onPointer, { passive: true });
        window.addEventListener('resize', resize, { passive: true });
        document.addEventListener('visibilitychange', onVis);
        canvas.addEventListener('webglcontextlost', onLost);
        reduced.addEventListener?.('change', schedule);
        resize();
        schedule();
        canvas.dataset.scene = 'ready';
        cleanup = () => {
          cancelAnimationFrame(frame);
          window.removeEventListener('pointermove', onPointer);
          window.removeEventListener('resize', resize);
          document.removeEventListener('visibilitychange', onVis);
          canvas.removeEventListener('webglcontextlost', onLost);
          for (const l of layers) { l.mesh.dispose(); l.material.dispose(); }
          geometry.dispose();
          renderer.dispose();
        };
      } catch { /* CSS forest scene remains the fallback */ }
    };
    return () => {
      destroyed = true;
      window.removeEventListener('load', scheduleStart);
      if (idleId) (window as any).cancelIdleCallback?.(idleId);
      clearTimeout(timerId);
      cleanup();
    };
  }, []);

  return <canvas ref={ref} className="frost-canvas" aria-hidden="true" />;
}
