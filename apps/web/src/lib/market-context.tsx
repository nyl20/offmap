'use client';

import { createContext, useContext, useEffect, useState } from 'react';

import { DEFAULT_MARKET_SLUG, MARKETS, type MarketSlug, isMarketSlug } from '@offmap/shared';

const STORAGE_KEY = 'offmap-market';

type MarketState = {
  market: MarketSlug;
  setMarket: (market: MarketSlug) => void;
};

const MarketContext = createContext<MarketState>({
  market: DEFAULT_MARKET_SLUG,
  setMarket: () => {},
});

// One Context for the whole app (site-header's switcher, map-view's default
// viewport, discover/home's data fetching) rather than each consumer
// re-deriving "which market" independently — mirrors auth-context.tsx's
// shape, the only other global-ish client state on web today.
export function MarketProvider({ children }: { children: React.ReactNode }) {
  // Always starts at the default (nyc) so SSR and the first client render
  // match exactly — zero hydration warning. A returning visitor's stored
  // market is applied a moment after mount instead (see the effect below),
  // which can show one brief flash back to the default on load; eliminating
  // that fully would need mirroring layout.tsx's blocking THEME_INIT_SCRIPT
  // pattern, not worth the complexity for a manual (non-geolocated) switch.
  const [market, setMarketState] = useState<MarketSlug>(DEFAULT_MARKET_SLUG);

  // Mount-only: `market` is always DEFAULT_MARKET_SLUG on first render (see
  // above), so there's nothing to re-check on later market changes. Reading
  // an external system (localStorage) once on mount and syncing it into
  // state has no non-effect place to live, same exception map-view.tsx
  // already documents for its own one-shot mount logic.
  useEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && isMarketSlug(stored) && stored !== DEFAULT_MARKET_SLUG) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setMarketState(stored);
      }
    } catch {
      // localStorage unavailable (private mode, etc.) — stay on the default.
    }
  }, []);

  function setMarket(next: MarketSlug) {
    setMarketState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Best-effort persistence only — switching still works this session.
    }
  }

  return <MarketContext.Provider value={{ market, setMarket }}>{children}</MarketContext.Provider>;
}

export function useMarket(): MarketState {
  return useContext(MarketContext);
}

export function useMarketConfig() {
  const { market } = useMarket();
  return MARKETS[market];
}
