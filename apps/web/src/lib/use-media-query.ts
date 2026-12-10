'use client';

import { useSyncExternalStore } from 'react';

// Whether a CSS media query currently matches. False during server render
// and hydration (no window), then the real value — so only use it for
// cosmetic differences (copy, sizing), never for markup the server must
// agree on.
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
