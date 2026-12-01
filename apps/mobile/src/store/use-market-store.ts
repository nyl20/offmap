import { create } from 'zustand';

import { DEFAULT_MARKET_SLUG, type MarketSlug } from '@offmap/shared';

type MarketState = {
  market: MarketSlug;
  setMarket: (market: MarketSlug) => void;
};

// Parallels use-event-filter-store.ts's shape, including the lack of
// persistence — no @react-native-async-storage/async-storage dependency
// exists in this app yet, and adding one (a native module needing a rebuild)
// is more than this best-effort mobile piece warrants; web's switcher
// (market-context.tsx) is the primary, localStorage-persisted experience.
export const useMarketStore = create<MarketState>((set) => ({
  market: DEFAULT_MARKET_SLUG,
  setMarket: (market) => set({ market }),
}));
