'use client';

import React from 'react';
import { millisecondsUntilNextBackgroundSlot, selectEnvironmentBackground } from '@/lib/environment';
import { useTheme } from './theme-provider';

export function EnvironmentBackground() {
  const { environment } = useTheme();
  const [clock, setClock] = React.useState(() => Date.now());
  // Decorative ~450KB photo: never compete with the app bundle on a slow
  // connection. The gradient shell paints first; the photo fades in only
  // once the browser is idle (or shortly after load), then caches hard.
  const [showPhoto, setShowPhoto] = React.useState(false);
  React.useEffect(() => {
    let idle = 0;
    const timer = window.setTimeout(() => setShowPhoto(true), 2500);
    if ('requestIdleCallback' in window) {
      idle = window.requestIdleCallback(() => setShowPhoto(true), { timeout: 2500 });
    }
    return () => {
      window.clearTimeout(timer);
      if (idle && 'cancelIdleCallback' in window) window.cancelIdleCallback(idle);
    };
  }, []);

  React.useEffect(() => {
    let timer = 0;
    const resync = () => setClock(Date.now());
    const scheduleBoundary = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        resync();
        scheduleBoundary();
      }, millisecondsUntilNextBackgroundSlot(environment, new Date()));
    };

    scheduleBoundary();
    const onFocus = () => { resync(); scheduleBoundary(); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { resync(); scheduleBoundary(); }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [environment.timezone, environment.localTime]);

  const asset = React.useMemo(
    () => selectEnvironmentBackground(environment, new Date(clock)),
    [environment.phase, environment.weather, environment.city, environment.countryCode, environment.localTime, environment.timezone, clock],
  );

  return (
    <div
      className={`environment-background environment-background--${environment.phase} environment-background--static-safe`}
      data-background-kind="still"
      data-background-id={asset.id}
      data-background-rotation="8-photo-static-v10"
      aria-hidden="true"
      style={{ animation: 'none', transition: 'none', transform: 'none', filter: 'none' }}
    >
      {showPhoto && <img
        key={asset.id}
        className="environment-stability-image"
        src={asset.src}
        alt=""
        draggable={false}
        decoding="async"
        fetchPriority="low"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          display: 'block',
          objectFit: 'cover',
          objectPosition: asset.objectPosition,
          userSelect: 'none',
          pointerEvents: 'none',
          animation: 'none',
          transition: 'none',
          transform: 'none',
          filter: 'none',
        }}
      />}
      <div
        className="environment-background__readability"
        style={{ animation: 'none', transition: 'none', pointerEvents: 'none' }}
      />
    </div>
  );
}
