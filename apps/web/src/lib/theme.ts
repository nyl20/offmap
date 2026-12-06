'use client';

import { useSyncExternalStore } from 'react';

export type Theme = 'dark' | 'light';

// Must match the key read by THEME_INIT_SCRIPT in app/layout.tsx (which
// applies the stored theme before first paint).
export const THEME_KEY = 'offmap-theme';

// The source of truth is the data-theme attribute on <html> — dark is the
// default (no attribute). Every writer (the homepage pull chain, the account
// settings toggle) goes through setTheme so the attribute and localStorage
// never disagree.
export function getTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private browsing / storage disabled — theme just won't persist across reloads.
  }
}

export function toggleTheme(): Theme {
  const next = getTheme() === 'light' ? 'dark' : 'light';
  setTheme(next);
  return next;
}

// Watches the attribute directly, so any writer (including one outside
// React) keeps every subscriber in sync.
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export function useTheme(): Theme {
  // Server snapshot is 'dark' (the default); the real value takes over right
  // after hydration.
  return useSyncExternalStore(subscribe, getTheme, () => 'dark');
}
