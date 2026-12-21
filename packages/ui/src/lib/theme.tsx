'use client';

import { createContext, type ReactNode,useCallback, useContext, useMemo, useSyncExternalStore } from 'react';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
/** English theme names (the app shows its own language through UiTextProvider's `theme`). */
export const THEME_LABEL: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' };

import { THEME_KEY } from './boot';

export { THEME_KEY };

export function readTheme(): Theme {
  try {
    const v = JSON.parse(localStorage.getItem(THEME_KEY) || '"auto"');
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function writeTheme(t: Theme) {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify(t === 'system' ? 'auto' : t));
  } catch {
    /* private mode */
  }
}

/** Sets or clears <html data-theme>; no attribute = follow the system (both skins' CSS read prefers-color-scheme). */
export function applyTheme(t: Theme) {
  const el = document.documentElement;
  if (t === 'system') delete el.dataset.theme;
  else el.dataset.theme = t;
}


type ThemeState = { theme: Theme; setTheme: (t: Theme) => void; cycle: () => void };
const ThemeContext = createContext<ThemeState>({ theme: 'system', setTheme: () => {}, cycle: () => {} });

// The saved theme is an external store (localStorage + other tabs' `storage` events).
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY) {
      applyTheme(readTheme());
      fn();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useSyncExternalStore(subscribe, readTheme, () => 'system' as Theme);
  const setTheme = useCallback((t: Theme) => {
    writeTheme(t);
    applyTheme(t);
    listeners.forEach((fn) => fn());
  }, []);
  const cycle = useCallback(() => {
    setTheme(THEMES[(THEMES.indexOf(readTheme()) + 1) % THEMES.length] ?? 'system');
  }, [setTheme]);
  const value = useMemo(() => ({ theme, setTheme, cycle }), [theme, setTheme, cycle]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
