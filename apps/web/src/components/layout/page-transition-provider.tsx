'use client';

import { createContext, useCallback, useContext, useState } from 'react';
import { usePathname } from 'next/navigation';

import type { VenueRow } from '@offmap/db';

import { CardExpandOverlay, type CardExpandTarget } from '@/components/discover/card-expand-overlay';

type PageTransitionContextValue = {
  startExpand: (venue: VenueRow, originRect: DOMRect) => void;
};

const PageTransitionContext = createContext<PageTransitionContextValue | null>(null);

// Mounted once in the root layout, above `{children}` — the part of the tree
// Next.js actually swaps on navigation. The overlay this renders needs to
// survive that swap to finish its own exit animation on its own timeline;
// rendering it from inside the page being navigated away from (as originally
// built) meant it got unmounted the instant the new route took over,
// cutting the animation short well before it was meant to finish — the
// actual source of the transition feeling jarring, not just an insufficient
// backdrop.
export function PageTransitionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [target, setTarget] = useState<(CardExpandTarget & { fromPath: string }) | null>(null);

  // `fromPath` is the page the tap happened on. The overlay must not fade
  // until the route has actually changed: the venue page is server-rendered
  // (several Supabase queries), and when it took longer than the expand
  // animation the overlay used to fade on a fixed timer and reveal the
  // still-mounted map underneath, then the detail page popped in on top —
  // the "details → map flash → details" glitch. There's no loading.tsx on
  // these routes, so usePathname only changes in the same commit that swaps
  // in the new page.
  const startExpand = useCallback(
    (venue: VenueRow, originRect: DOMRect) => {
      setTarget({ venue, originRect, fromPath: pathname });
    },
    [pathname]
  );
  const handleFinished = useCallback(() => setTarget(null), []);

  return (
    <PageTransitionContext.Provider value={{ startExpand }}>
      {children}
      {target ? <CardExpandOverlay
          target={target}
          arrived={pathname !== target.fromPath}
          onFinished={handleFinished}
        /> : null}
    </PageTransitionContext.Provider>
  );
}

export function usePageTransition() {
  const ctx = useContext(PageTransitionContext);
  if (!ctx) throw new Error('usePageTransition must be used within PageTransitionProvider');
  return ctx;
}
