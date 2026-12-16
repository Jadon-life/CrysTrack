export type TimePhase = 'morning' | 'day' | 'golden' | 'evening' | 'night';
export type ThemePreference = 'adaptive' | 'light' | 'dark';
export type ThemePalette = 'arctic' | 'sunset';

export interface ThemeColors {
  background: string;
  surface: string;
  surfaceGlass: string;
  surfaceStrong: string;
  primary: string;
  secondary: string;
  accent: string;
  text: string;
  textMuted: string;
  border: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  glow: string;
  glassTint: string;
}

export const themes: Record<TimePhase, ThemeColors> = {
  morning: {
    background: '#0B2A3D',
    surface: '#104E6F',
    surfaceGlass: 'rgba(16,78,111,0.94)',
    surfaceStrong: '#0B2A3D',
    primary: '#A9E4F7',
    secondary: '#1E7EA0',
    accent: '#4DB6D6',
    text: '#E6F8FF',
    textMuted: '#A9E4F7',
    border: 'rgba(169,228,247,0.35)',
    success: '#4DB6D6',
    warning: '#A9E4F7',
    danger: '#E6F8FF',
    info: '#1E7EA0',
    glow: 'rgba(77,182,214,0.35)',
    glassTint: 'rgba(11,42,61,0.94)',
  },
  day: {
    background: '#0B2A3D',
    surface: '#104E6F',
    surfaceGlass: 'rgba(16,78,111,0.94)',
    surfaceStrong: '#0B2A3D',
    primary: '#A9E4F7',
    secondary: '#1E7EA0',
    accent: '#4DB6D6',
    text: '#E6F8FF',
    textMuted: '#A9E4F7',
    border: 'rgba(169,228,247,0.35)',
    success: '#4DB6D6',
    warning: '#A9E4F7',
    danger: '#E6F8FF',
    info: '#1E7EA0',
    glow: 'rgba(77,182,214,0.35)',
    glassTint: 'rgba(11,42,61,0.94)',
  },
  golden: {
    background: '#0B2A3D',
    surface: '#104E6F',
    surfaceGlass: 'rgba(16,78,111,0.94)',
    surfaceStrong: '#0B2A3D',
    primary: '#A9E4F7',
    secondary: '#1E7EA0',
    accent: '#4DB6D6',
    text: '#E6F8FF',
    textMuted: '#A9E4F7',
    border: 'rgba(169,228,247,0.35)',
    success: '#4DB6D6',
    warning: '#A9E4F7',
    danger: '#E6F8FF',
    info: '#1E7EA0',
    glow: 'rgba(77,182,214,0.35)',
    glassTint: 'rgba(11,42,61,0.94)',
  },
  evening: {
    background: '#0B2A3D',
    surface: '#104E6F',
    surfaceGlass: 'rgba(16,78,111,0.94)',
    surfaceStrong: '#0B2A3D',
    primary: '#A9E4F7',
    secondary: '#1E7EA0',
    accent: '#4DB6D6',
    text: '#E6F8FF',
    textMuted: '#A9E4F7',
    border: 'rgba(169,228,247,0.35)',
    success: '#4DB6D6',
    warning: '#A9E4F7',
    danger: '#E6F8FF',
    info: '#1E7EA0',
    glow: 'rgba(77,182,214,0.35)',
    glassTint: 'rgba(11,42,61,0.94)',
  },
  night: {
    background: '#0B2A3D',
    surface: '#104E6F',
    surfaceGlass: 'rgba(16,78,111,0.94)',
    surfaceStrong: '#0B2A3D',
    primary: '#A9E4F7',
    secondary: '#1E7EA0',
    accent: '#4DB6D6',
    text: '#E6F8FF',
    textMuted: '#A9E4F7',
    border: 'rgba(169,228,247,0.35)',
    success: '#4DB6D6',
    warning: '#A9E4F7',
    danger: '#E6F8FF',
    info: '#1E7EA0',
    glow: 'rgba(77,182,214,0.35)',
    glassTint: 'rgba(11,42,61,0.94)',
  },
};

// Genuine light Arctic: same six colours, inverted roles. Light surface is
// #E6F8FF, ink is #0B2A3D, muted ink #104E6F (readable on the light field).
export const lightTheme: ThemeColors = {
  background: '#E6F8FF',
  surface: '#A9E4F7',
  surfaceGlass: 'rgba(169,228,247,0.55)',
  surfaceStrong: '#A9E4F7',
  primary: '#104E6F',
  secondary: '#1E7EA0',
  accent: '#1E7EA0',
  text: '#0B2A3D',
  textMuted: '#104E6F',
  border: 'rgba(16,78,111,0.28)',
  success: '#1E7EA0',
  warning: '#104E6F',
  danger: '#0B2A3D',
  info: '#1E7EA0',
  glow: 'rgba(77,182,214,0.35)',
  glassTint: 'rgba(230,248,255,0.92)',
};


// Sunset restored from the owner's HTML: golden-hour field, each mode kept.
// Light = his original sunset; dark = his deeper sunset.
export const sunsetLightTheme: ThemeColors = {
  background: '#2A1850', surface: '#7B2D6E', surfaceGlass: 'rgba(48,18,58,0.5)',
  surfaceStrong: '#3A1840', primary: '#FFD36B', secondary: '#E8573F', accent: '#FFB347',
  text: '#FFF3E3', textMuted: '#F5C7B0', border: 'rgba(255,200,150,0.3)',
  success: '#FFD36B', warning: '#FFB347', danger: '#FFF3E3', info: '#FF7A59',
  glow: 'rgba(255,179,71,0.3)', glassTint: 'rgba(58,24,64,0.92)',
};
export const sunsetDarkTheme: ThemeColors = {
  background: '#0D0620', surface: '#34103F', surfaceGlass: 'rgba(24,8,36,0.58)',
  surfaceStrong: '#2A1030', primary: '#FFD36B', secondary: '#8A2D44', accent: '#FFB347',
  text: '#FFEFE0', textMuted: '#E7B79F', border: 'rgba(255,190,140,0.22)',
  success: '#FFD36B', warning: '#FFB347', danger: '#FFEFE0', info: '#E8683A',
  glow: 'rgba(255,179,71,0.26)', glassTint: 'rgba(42,16,48,0.94)',
};

export function getThemeForPhase(phase: TimePhase, preference: ThemePreference = 'adaptive', palette: ThemePalette = 'arctic'): ThemeColors {
  if (palette === 'sunset') {
    if (preference === 'light') return sunsetLightTheme;
    if (preference === 'dark') return sunsetDarkTheme;
    return phase === 'morning' || phase === 'day' ? sunsetLightTheme : sunsetDarkTheme;
  }
  if (preference === 'light') return lightTheme;
  if (preference === 'dark') return phase === 'golden' || phase === 'evening' ? themes.evening : themes.night;
  if (phase === 'morning' || phase === 'day') return lightTheme;
  return themes[phase];
}

export function getFallbackPhase(date = new Date()): TimePhase {
  const hour = date.getHours();
  if (hour >= 5 && hour < 10) return 'morning';
  if (hour >= 10 && hour < 16) return 'day';
  if (hour >= 16 && hour < 18) return 'golden';
  if (hour >= 18 && hour < 21) return 'evening';
  return 'night';
}

// Backwards-compatible helper for components that existed before the adaptive engine.
export function getCurrentTheme(): ThemeColors {
  return getThemeForPhase(getFallbackPhase());
}
