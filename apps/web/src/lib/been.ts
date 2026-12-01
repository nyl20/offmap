'use client';

// Mirrors saved.ts exactly, for a separate "been there" marker backed by
// been_venues/been_events instead of saved_venues/saved_events — a distinct
// concept from saving/hearting a place, not a variant of it.

import { useEffect, useSyncExternalStore } from 'react';
import {
  getBeenEventIds,
  getBeenVenueIds,
  markEventBeen,
  markVenueBeen,
  unmarkEventBeen,
  unmarkVenueBeen,
} from '@offmap/db';

import { getBrowserSupabase } from './supabase/client';

export type BeenKind = 'event' | 'venue';

type BeenState = {
  events: Set<number>;
  venues: Set<number>;
  loading: boolean;
};

const EMPTY_STATE: BeenState = { events: new Set(), venues: new Set(), loading: true };

let state: BeenState = EMPTY_STATE;
let loadedForUserId: string | null | undefined; // undefined = never loaded yet
const listeners = new Set<() => void>();

function setState(next: BeenState) {
  state = next;
  listeners.forEach((listener) => listener());
}

async function ensureLoaded(userId: string | null) {
  if (loadedForUserId === userId) return;
  loadedForUserId = userId;

  if (!userId) {
    setState({ events: new Set(), venues: new Set(), loading: false });
    return;
  }

  setState({ ...state, loading: true });
  const supabase = getBrowserSupabase();
  try {
    const [eventIds, venueIds] = await Promise.all([
      getBeenEventIds(supabase, userId),
      getBeenVenueIds(supabase, userId),
    ]);
    setState({ events: new Set(eventIds), venues: new Set(venueIds), loading: false });
  } catch (err) {
    console.error('failed to load been ids', err);
    setState({ events: new Set(), venues: new Set(), loading: false });
  }
}

/** Triggers (re)loading the been-id cache for the given user and subscribes to it. */
export function useBeenIds(userId: string | null): BeenState {
  useEffect(() => {
    ensureLoaded(userId);
  }, [userId]);

  return useSyncExternalStore(
    (onStoreChange) => {
      listeners.add(onStoreChange);
      return () => listeners.delete(onStoreChange);
    },
    () => state,
    () => EMPTY_STATE
  );
}

// Optimistic: flips the local cache immediately, reverts if the write fails.
export async function toggleBeen(kind: BeenKind, id: number, userId: string): Promise<boolean> {
  const set = kind === 'event' ? state.events : state.venues;
  const nowBeen = !set.has(id);

  const nextSet = new Set(set);
  if (nowBeen) nextSet.add(id);
  else nextSet.delete(id);
  setState(kind === 'event' ? { ...state, events: nextSet } : { ...state, venues: nextSet });

  try {
    const supabase = getBrowserSupabase();
    if (kind === 'event') {
      if (nowBeen) await markEventBeen(supabase, userId, id);
      else await unmarkEventBeen(supabase, userId, id);
    } else {
      if (nowBeen) await markVenueBeen(supabase, userId, id);
      else await unmarkVenueBeen(supabase, userId, id);
    }
    return nowBeen;
  } catch (err) {
    // revert on failure
    setState(kind === 'event' ? { ...state, events: set } : { ...state, venues: set });
    throw err;
  }
}
