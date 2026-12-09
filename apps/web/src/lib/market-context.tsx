'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { DEFAULT_MARKET_SLUG, MARKETS, type MarketSlug, isMarketSlug } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';

const STORAGE_KEY = 'offmap-market';
// Per-user so a shared browser never opens to another account's city.
const defaultCacheKey = (userId: string) => `offmap-default-market:${userId}`;

type MarketState = {
  /** The city the site is showing right now. */
  market: MarketSlug;
  /** Switch cities for this visit (the header switcher). */
  setMarket: (market: MarketSlug) => void;
  /** The signed-in user's saved default city, or null (signed out, or never set). */
  defaultMarket: MarketSlug | null;
  /** Save the signed-in user's default city (profiles.default_market) and switch to it. */
  saveDefaultMarket: (market: MarketSlug) => Promise<void>;
};

const MarketContext = createContext<MarketState>({
  market: DEFAULT_MARKET_SLUG,
  setMarket: () => {},
  defaultMarket: null,
  saveDefaultMarket: async () => {},
});

function readStorage(key: string): MarketSlug | null {
  try {
    const stored = localStorage.getItem(key);
    return stored && isMarketSlug(stored) ? stored : null;
  } catch {
    // localStorage unavailable (private mode, etc.).
    return null;
  }
}

function writeStorage(key: string, value: MarketSlug | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Best-effort persistence only.
  }
}

// One Context for the whole app (site-header's switcher, map-view's default
// viewport, discover/home's data fetching) rather than each consumer
// re-deriving "which market" independently — mirrors auth-context.tsx's
// shape, the only other global-ish client state on web today.
//
// Which city the site opens to:
//  - signed in with a default city (profiles.default_market, picked at
//    sign-up or in account settings) → that city, on every page load;
//  - otherwise → the city last picked in the header switcher on this
//    browser (localStorage), else DEFAULT_MARKET_SLUG.
// The header switcher still changes the city for the current visit when a
// default is set; a reload (or signing in again) goes back to the default.
export function MarketProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // Fallback for accounts created while the migration that copies sign-up
  // metadata into profiles.default_market was unapplied.
  const signupMarket = user?.user_metadata?.default_market as unknown;

  // Always starts at the default (nyc) so SSR and the first client render
  // match exactly — zero hydration warning. The stored city is applied a
  // moment after mount instead (see the effects below), which can show one
  // brief flash back to the default on load; eliminating that fully would
  // need mirroring layout.tsx's blocking THEME_INIT_SCRIPT pattern.
  const [market, setMarketState] = useState<MarketSlug>(DEFAULT_MARKET_SLUG);
  const [defaultMarket, setDefaultMarket] = useState<MarketSlug | null>(null);
  // Set when the user switches cities by hand, so a profile fetch that
  // resolves afterwards doesn't yank them back to their default mid-visit.
  const switchedRef = useRef(false);

  // Mount-only: the browser's last-picked city. Runs before the per-user
  // effect below (effects run in declaration order), which overrides it
  // when the signed-in user has a default city.
  useEffect(() => {
    const stored = readStorage(STORAGE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot sync from localStorage
    if (stored && stored !== DEFAULT_MARKET_SLUG) setMarketState(stored);
  }, []);

  useEffect(() => {
    switchedRef.current = false;
    /* eslint-disable react-hooks/set-state-in-effect -- syncing from localStorage + the profile row, both external */
    if (!userId) {
      setDefaultMarket(null);
      return;
    }
    // Cached copy first so returning users don't see the wrong city flash
    // while the profile row loads.
    const cached = readStorage(defaultCacheKey(userId));
    setDefaultMarket(cached);
    if (cached) setMarketState(cached);
    /* eslint-enable react-hooks/set-state-in-effect */

    let cancelled = false;
    getBrowserSupabase()
      .from('profiles')
      .select('default_market')
      .eq('id', userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        // An error here most likely means the column isn't migrated yet —
        // fall back to the sign-up metadata, else keep what the cache had.
        const stored = error ? undefined : ((data?.default_market as string | null | undefined) ?? null);
        const fallback = typeof signupMarket === 'string' && isMarketSlug(signupMarket) ? signupMarket : null;
        if (stored === undefined && !fallback) return;
        const next = stored && isMarketSlug(stored) ? stored : fallback;
        setDefaultMarket(next);
        writeStorage(defaultCacheKey(userId), next);
        if (next && !switchedRef.current) setMarketState(next);
      });
    return () => {
      cancelled = true;
    };
    // signupMarket is only read once per user, as a fallback; re-running on
    // every user-object refresh would refetch and could undo a manual switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const setMarket = useCallback((next: MarketSlug) => {
    switchedRef.current = true;
    setMarketState(next);
    writeStorage(STORAGE_KEY, next);
  }, []);

  const saveDefaultMarket = useCallback(
    async (next: MarketSlug) => {
      if (!userId) throw new Error('Sign in to save your city.');
      const { error } = await getBrowserSupabase().from('profiles').update({ default_market: next }).eq('id', userId);
      if (error) throw new Error(error.message);
      setDefaultMarket(next);
      writeStorage(defaultCacheKey(userId), next);
      setMarketState(next);
    },
    [userId]
  );

  const value = useMemo(
    () => ({ market, setMarket, defaultMarket, saveDefaultMarket }),
    [market, setMarket, defaultMarket, saveDefaultMarket]
  );

  return <MarketContext.Provider value={value}>{children}</MarketContext.Provider>;
}

export function useMarket(): MarketState {
  return useContext(MarketContext);
}

export function useMarketConfig() {
  const { market } = useMarket();
  return MARKETS[market];
}
