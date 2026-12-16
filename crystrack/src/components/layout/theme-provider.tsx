'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  environmentLocalIso,
  fallbackEnvironment,
  loadEnvironment,
  phaseFromSolarTimes,
  type EnvironmentState,
} from '@/lib/environment';
import { isRestrictedPreview } from '@/lib/preview/mode';
import { getThemeForPhase, type ThemeColors, type ThemePalette, type ThemePreference } from '@/lib/theme';

interface ThemeContextType {
  theme: ThemeColors;
  timeOfDay: string;
  reducedMotion: boolean;
  setReducedMotion: (value: boolean) => void;
  preference: ThemePreference;
  setPreference: (value: ThemePreference) => Promise<void>;
  palette: ThemePalette;
  setPalette: (value: ThemePalette) => void;
  environment: EnvironmentState;
  environmentLoading: boolean;
  locationPermission: PermissionState | 'unsupported' | 'unknown';
  requestLocation: (options?: { prompt?: boolean }) => Promise<void>;
  refreshEnvironment: () => Promise<void>;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}

async function savePreference(payload: Record<string, unknown>) {
  try {
    await fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // The interface remains functional if preference persistence is temporarily unavailable.
  }
}

async function saveDetectedLocation(environment: EnvironmentState) {
  try {
    await fetch('/api/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentTimezone: environment.timezone,
        currentCity: environment.city,
        currentCountryCode: environment.countryCode,
      }),
    });
  } catch {
    // Location persistence is best-effort; precise coordinates are intentionally never sent.
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [environment, setEnvironment] = useState<EnvironmentState>(() => fallbackEnvironment());
  const [environmentLoading, setEnvironmentLoading] = useState(false);
  const [preference, setPreferenceState] = useState<ThemePreference>('adaptive');
  const [palette, setPaletteState] = useState<ThemePalette>('arctic');
  const [reducedMotion, setReducedMotionState] = useState(false);
  const [locationPermission, setLocationPermission] = useState<PermissionState | 'unsupported' | 'unknown'>('unknown');

  const theme = useMemo(() => getThemeForPhase('night', 'dark', 'arctic'), []); void preference; void palette;

  const resolvePermission = useCallback(async () => {
    if (isRestrictedPreview() || typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocationPermission('unsupported');
      return 'unsupported' as const;
    }
    if (!navigator.permissions?.query) {
      setLocationPermission('unknown');
      return 'unknown' as const;
    }
    try {
      const result = await navigator.permissions.query({ name: 'geolocation' });
      setLocationPermission(result.state);
      result.onchange = () => setLocationPermission(result.state);
      return result.state;
    } catch {
      setLocationPermission('unknown');
      return 'unknown' as const;
    }
  }, []);

  const loadApproximateEnvironment = useCallback(async () => {
    setEnvironmentLoading(true);
    try { setEnvironment(await loadEnvironment()); }
    finally { setEnvironmentLoading(false); }
  }, []);

  const requestLocation = useCallback(async (options?: { prompt?: boolean }) => {
    if (isRestrictedPreview() || typeof navigator === 'undefined' || !navigator.geolocation) {
      await loadApproximateEnvironment();
      return;
    }

    const permission = await resolvePermission();
    if (permission === 'denied' || (permission === 'prompt' && options?.prompt === false)) {
      await loadApproximateEnvironment();
      return;
    }

    setEnvironmentLoading(true);
    await new Promise<void>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          try {
            const next = await loadEnvironment({
  latitude: position.coords.latitude,
  longitude: position.coords.longitude,
  accuracy: position.coords.accuracy,
});
            setEnvironment(next);
            await saveDetectedLocation(next);
          } finally {
            setEnvironmentLoading(false);
            resolve();
          }
        },
        async () => {
          try { setEnvironment(await loadEnvironment()); }
          finally { setEnvironmentLoading(false); resolve(); }
        },
        {
  // City-level weather needs no GPS fix: low accuracy, cached position
  // and a short timeout keep this off the critical path.
  enableHighAccuracy: false,
  timeout: 8000,
  maximumAge: 10 * 60 * 1000,
},
      );
    });
  }, [loadApproximateEnvironment, resolvePermission]);

  const refreshEnvironment = useCallback(async () => {
    await requestLocation({ prompt: false });
  }, [requestLocation]);

  const setPreference = useCallback(async (value: ThemePreference) => {
    setPreferenceState(value);
    await savePreference({ themePreference: value });
  }, []);

  const setPalette = useCallback((value: ThemePalette) => {
    setPaletteState(value);
    try { localStorage.setItem('crystrack-palette', value); } catch { /* prototype only */ }
  }, []);

  const setReducedMotion = useCallback((value: boolean) => {
    setReducedMotionState(value);
    void savePreference({ reducedMotion: value });
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    queueMicrotask(() => {
      setReducedMotionState(media.matches);
      try { localStorage.setItem('crystrack-palette', 'arctic'); } catch { /* ignore */ } setPaletteState('arctic'); setPreferenceState('dark');
    });
    const onChange = (event: MediaQueryListEvent) => setReducedMotionState(event.matches);
    media.addEventListener('change', onChange);

    queueMicrotask(() => {
      void resolvePermission();
      void loadApproximateEnvironment();
    });

    fetch('/api/preferences')
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (!data) return;
        setPreferenceState('dark'); // Arctic Dark sole theme: saved alternate preference normalized, user data untouched
        if (typeof data.reduced_motion === 'boolean') setReducedMotionState(data.reduced_motion);
      })
      .catch(() => null);

    return () => media.removeEventListener('change', onChange);
  }, [loadApproximateEnvironment, resolvePermission]);

  useEffect(() => {
    const interval = window.setInterval(() => void refreshEnvironment(), 10 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [refreshEnvironment]);

  // Keep local time and phase alive every minute. Ceremonies and adaptive theme
  // no longer wait up to ten minutes for the weather/location refresh.
  useEffect(() => {
    const tick = () => {
      setEnvironment((current) => {
        const localTime = environmentLocalIso(current.timezone);
        const phase = phaseFromSolarTimes(localTime, current.sunrise, current.sunset);
        if (localTime === current.localTime && phase === current.phase) return current;
        return { ...current, localTime, phase };
      });
    };

    tick();
    const interval = window.setInterval(tick, 60_000);
    const onVisibility = () => { if (document.visibilityState === 'visible') tick(); };
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.phase = environment.phase;
    root.dataset.weather = environment.weather;
    root.dataset.themePreference = preference;
    root.dataset.palette = palette;
    root.dataset.crysReducedMotion = reducedMotion ? 'true' : 'false';
    root.style.setProperty('--theme-bg', theme.background);
    root.style.setProperty('--theme-surface', theme.surface);
    root.style.setProperty('--theme-surface-glass', theme.surfaceGlass);
    root.style.setProperty('--theme-surface-strong', theme.surfaceStrong);
    root.style.setProperty('--theme-primary', theme.primary);
    root.style.setProperty('--theme-secondary', theme.secondary);
    root.style.setProperty('--theme-accent', theme.accent);
    root.style.setProperty('--theme-text', theme.text);
    root.style.setProperty('--theme-text-muted', theme.textMuted);
    root.style.setProperty('--theme-border', theme.border);
    root.style.setProperty('--theme-glow', theme.glow);
    root.style.setProperty('--theme-glass-tint', theme.glassTint);
  }, [environment.phase, environment.weather, preference, palette, reducedMotion, theme]);

  return (
    <ThemeContext.Provider value={{
      theme,
      timeOfDay: environment.phase,
      reducedMotion,
      setReducedMotion,
      preference,
      setPreference,
      palette,
      setPalette,
      environment,
      environmentLoading,
      locationPermission,
      requestLocation,
      refreshEnvironment,
    }}>
      {children}
    </ThemeContext.Provider>
  );
}
