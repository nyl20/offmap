'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { resolveCategoryOrder, sortByCategoryOrder, type OffmapCategory } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';

// Per-user so a shared browser never shows one account's ranking to another.
const cacheKey = (userId: string) => `offmap-category-order:${userId}`;

type CategoryOrderState = {
  /** The signed-in user's saved ranking, or null for none (signed out, or never ranked). */
  ranked: string[] | null;
  /** Every category, user's ranking first — what pickers and editors should list. */
  order: OffmapCategory[];
  save: (order: OffmapCategory[]) => Promise<void>;
};

const CategoryOrderContext = createContext<CategoryOrderState>({
  ranked: null,
  order: resolveCategoryOrder(null),
  save: async () => {},
});

function readCache(userId: string): string[] | null {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

function writeCache(userId: string, order: string[]) {
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(order));
  } catch {
    // Best-effort — the profile row is the source of truth.
  }
}

// Holds the ranking chosen at sign-up / in account settings
// (profiles.category_order) for the whole app, so Home and Discover sort
// their category chips and rails the same way and a settings save shows up
// everywhere without a refetch. Mirrors market-context.tsx: the first render
// is always the canonical order (matches SSR), and the stored ranking is
// applied right after mount — from a localStorage cache first so returning
// users don't see the canonical order flash, then from the profile row.
export function CategoryOrderProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // Fallback for accounts created before the migration that copies sign-up
  // metadata into profiles.category_order (or while it's unapplied).
  const signupRanking = user?.user_metadata?.category_order as unknown;
  const [ranked, setRanked] = useState<string[] | null>(null);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- syncing from localStorage + the profile row, both external */
    if (!userId) {
      setRanked(null);
      return;
    }
    setRanked(readCache(userId));
    /* eslint-enable react-hooks/set-state-in-effect */

    let cancelled = false;
    getBrowserSupabase()
      .from('profiles')
      .select('category_order')
      .eq('id', userId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        // An error here most likely means the column isn't migrated yet —
        // keep whatever the cache had rather than blanking the order.
        if (error) return;
        const stored = (data?.category_order as string[] | null | undefined) ?? null;
        const fallback = Array.isArray(signupRanking) ? (signupRanking as string[]) : null;
        const next = stored ?? fallback;
        setRanked(next);
        if (next) writeCache(userId, next);
        else {
          try {
            localStorage.removeItem(cacheKey(userId));
          } catch {
            // ignore
          }
        }
      });
    return () => {
      cancelled = true;
    };
    // signupRanking is only read once per user, as a fallback; re-running
    // on every user-object refresh would refetch for nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const save = useCallback(
    async (next: OffmapCategory[]) => {
      if (!userId) throw new Error('Sign in to save your categories.');
      const { error } = await getBrowserSupabase().from('profiles').update({ category_order: next }).eq('id', userId);
      if (error) throw new Error(error.message);
      setRanked(next);
      writeCache(userId, next);
    },
    [userId]
  );

  const value = useMemo(() => ({ ranked, order: resolveCategoryOrder(ranked), save }), [ranked, save]);

  return <CategoryOrderContext.Provider value={value}>{children}</CategoryOrderContext.Provider>;
}

export function useCategoryOrder(): CategoryOrderState {
  return useContext(CategoryOrderContext);
}

/** Sorts a category-keyed list by the signed-in user's ranking (canonical order when there's none). */
export function useSortedByCategoryOrder<T>(items: readonly T[], getId: (item: T) => string): T[] {
  const { ranked } = useCategoryOrder();
  // getId is expected to be a stable accessor, so it's left out of the deps.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => sortByCategoryOrder(items, ranked, getId), [items, ranked]);
}
