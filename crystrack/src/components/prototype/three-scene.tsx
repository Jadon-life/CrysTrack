'use client';

/**
 * Three.js immersive scene for the UI prototype copy.
 * Job: the living background — a #4DB6D6 C-track ring with a gold node,
 * aurora light-stream ribbons and depth particles. Pointer parallax,
 * gold node position reacts to day progress (crys:day-progress event).
 * Fallbacks: reduced motion, data saver, low-power devices, WebGL
 * failure -> renders nothing and the CSS aurora scene stays.
 * DPR capped, pauses when tab hidden.
 */
import { useEffect, useRef } from 'react';

export function ThreeScene() {
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const saveData = Boolean((navigator as any).connection?.saveData);
    const lowPower = (navigator.hardwareConcurrency || 8) <= 2;
    if (reduced || saveData || lowPower) return;

    let disposed = false;
    let cleanup = () => {};

    (async () => {
      try {
        const THREE = await import('three');
        if (disposed || !mount.isConnected) return;

        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
        renderer.setSize(window.innerWidth, window.innerHeight);
        renderer.domElement.className = 'proto-three-canvas';
        renderer.domElement.setAttribute('aria-hidden', 'true');
        mount.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x0B2A3D, 0.055);
        const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 60);
        camera.position.set(0, 0.4, 11);

        const group = new THREE.Group();
        group.position.set(4.1, 1.1, -2); group.scale.setScalar(0.85);
        scene.add(group);

        // C-track ring (brand mark in 3D): #4DB6D6 torus arc + gold ticks + gold node.
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(2.6, 0.055, 16, 110, Math.PI * 1.62),
          new THREE.MeshBasicMaterial({ color: 0x4DB6D6, transparent: true, opacity: 0.9 }),
        );
        ring.rotation.z = Math.PI * 0.72;
        group.add(ring);
        const ringGlow = new THREE.Mesh(
          new THREE.TorusGeometry(2.6, 0.16, 16, 110, Math.PI * 1.62),
          new THREE.MeshBasicMaterial({ color: 0x1E7EA0, transparent: true, opacity: 0.10, depthWrite: false }),
        );
        ringGlow.rotation.z = ring.rotation.z;
        group.add(ringGlow);

        const gold = new THREE.MeshBasicMaterial({ color: 0xd4af37 });
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 1.62 + Math.PI * 0.72;
          const tick = new THREE.Mesh(new THREE.BoxGeometry(0.035, i % 3 === 0 ? 0.34 : 0.2, 0.035), gold);
          tick.position.set(Math.cos(a) * 2.6, Math.sin(a) * 2.6, 0);
          tick.rotation.z = a + Math.PI / 2;
          group.add(tick);
        }
        const node = new THREE.Mesh(new THREE.SphereGeometry(0.17, 32, 32), gold);
        const nodeGlow = new THREE.Mesh(
          new THREE.SphereGeometry(0.34, 32, 32),
          new THREE.MeshBasicMaterial({ color: 0xd4af37, transparent: true, opacity: 0.16, depthWrite: false }),
        );
        group.add(node, nodeGlow);

        // Aurora light-stream ribbons (Relay stream, in 3D).
        const ribbonColors = [0x4DB6D6, 0x4DB6D6, 0xA9E4F7];
        const ribbons: InstanceType<typeof THREE.Mesh>[] = [];
        ribbonColors.forEach((color, i) => {
          const points: InstanceType<typeof THREE.Vector3>[] = [];
          for (let j = 0; j <= 40; j++) {
            const t = j / 40;
            points.push(new THREE.Vector3(-9 + t * 18, Math.sin(t * Math.PI * 1.4 + i) * 1.6 + 1.8 - i * 0.9, -4 - i * 1.4));
          }
          const curve = new THREE.CatmullRomCurve3(points);
          const tube = new THREE.Mesh(
            new THREE.TubeGeometry(curve, 48, 0.018 + i * 0.01, 8, false),
            new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75 - i * 0.15, depthWrite: false }),
          );
          scene.add(tube);
          ribbons.push(tube);
        });

        // Depth particles.
        const count = 260;
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          positions[i * 3] = (Math.random() - 0.5) * 22;
          positions[i * 3 + 1] = (Math.random() - 0.5) * 12;
          positions[i * 3 + 2] = -Math.random() * 10;
        }
        const particleGeo = new THREE.BufferGeometry();
        particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const particles = new THREE.Points(
          particleGeo,
          new THREE.PointsMaterial({ color: 0xA9E4F7, size: 0.045, transparent: true, opacity: 0.85, depthWrite: false }),
        );
        scene.add(particles);

        let progress = 0.25; // day progress 0..1, updated by Today classes
        let liveBoost = 0;
        const onProgress = (event: Event) => {
          const detail = (event as CustomEvent).detail || {};
          if (typeof detail.percent === 'number') progress = Math.min(1, Math.max(0, detail.percent / 100));
          liveBoost = detail.live ? 1 : 0;
        };
        window.addEventListener('crys:day-progress', onProgress);

        let pointerX = 0;
        let pointerY = 0;
        const onPointer = (event: PointerEvent) => {
          pointerX = (event.clientX / window.innerWidth - 0.5) * 2;
          pointerY = (event.clientY / window.innerHeight - 0.5) * 2;
        };
        window.addEventListener('pointermove', onPointer, { passive: true });

        const onResize = () => {
          camera.aspect = window.innerWidth / window.innerHeight;
          camera.updateProjectionMatrix();
          renderer.setSize(window.innerWidth, window.innerHeight);
          group.position.x = window.innerWidth < 768 ? 1.9 : 4.1;
        };
        onResize();
        window.addEventListener('resize', onResize);

        let raf = 0;
        let running = true;
        let frames = 0;
        const startedAt = performance.now();
        const clock = new THREE.Clock();
        const tick = () => {
          if (!running) return;
          raf = requestAnimationFrame(tick);
          const t = clock.getElapsedTime();
          // Gold node travels the C-track with day progress.
          const angle = Math.PI * 0.72 + progress * Math.PI * 1.62;
          node.position.set(Math.cos(angle) * 2.6, Math.sin(angle) * 2.6, 0.1);
          nodeGlow.position.copy(node.position);
          const pulse = 1 + Math.sin(t * (liveBoost ? 4 : 1.6)) * (liveBoost ? 0.22 : 0.1);
          node.scale.setScalar(pulse);
          group.rotation.y += ((pointerX * 0.35) - group.rotation.y) * 0.04;
          group.rotation.x += ((-pointerY * 0.22) - group.rotation.x) * 0.04;
          group.position.y = 1.1 + Math.sin(t * 0.5) * 0.16;
          ribbons.forEach((ribbon, i) => {
            ribbon.position.y = Math.sin(t * 0.35 + i * 1.4) * 0.28;
            ribbon.position.x = Math.cos(t * 0.22 + i) * 0.35;
          });
          particles.rotation.y = t * 0.016;
          camera.position.x += ((pointerX * 0.7) - camera.position.x) * 0.03;
          camera.position.y += ((0.4 - pointerY * 0.45) - camera.position.y) * 0.03;
          camera.lookAt(0.6, 0.3, -2);
          renderer.render(scene, camera);
          frames += 1;
          // Adaptive guard: weak GPUs fall back to the CSS scene
          // instead of dragging the whole app down.
          if (frames === 90) {
            const fps = frames / ((performance.now() - startedAt) / 1000);
            if (fps < 12) {
              running = false;
              cancelAnimationFrame(raf);
              renderer.domElement.remove();
              return;
            }
          }
        };
        tick();

        const onVisibility = () => {
          if (document.hidden) {
            running = false;
            cancelAnimationFrame(raf);
          } else if (!running) {
            running = true;
            clock.getDelta();
            tick();
          }
        };
        document.addEventListener('visibilitychange', onVisibility);

        cleanup = () => {
          running = false;
          cancelAnimationFrame(raf);
          window.removeEventListener('crys:day-progress', onProgress);
          window.removeEventListener('pointermove', onPointer);
          window.removeEventListener('resize', onResize);
          document.removeEventListener('visibilitychange', onVisibility);
          scene.traverse((object: any) => {
            object.geometry?.dispose?.();
            const material = object.material;
            if (Array.isArray(material)) material.forEach((m) => m.dispose());
            else material?.dispose?.();
          });
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch {
        // WebGL unavailable: CSS aurora scene remains the fallback.
      }
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  return <div ref={mountRef} className="proto-three-mount" aria-hidden="true" />;
}
