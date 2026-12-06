'use client';

// Same module-cache + useSyncExternalStore shape as saved.ts / been.ts, plus
// a per-event count overlay so a toggle updates the visible "N going"
// immediately instead of waiting for the page's revalidation window.

import { useEffect, useSyncExternalStore } from 'react';
import { getGoingEventIds, markGoing, unmarkGoing } from '@offmap/db';

import { getBrowserSupabase } from './supabase/client';

type GoingState = { ids: Set<number>; countDelta: Map<number, number>; loading: boolean };

const EMPTY: GoingState = { ids: new Set(), countDelta: new Map(), loading: true };

let state: GoingState = EMPTY;
let loadedFor: string | null | undefined;
const listeners = new Set<() => void>();

function setState(next: GoingState) {
  state = next;
  listeners.forEach((l) => l());
}

async function ensureLoaded(userId: string | null) {
  if (loadedFor === userId) return;
  loadedFor = userId;
  if (!userId) {
    setState({ ids: new Set(), countDelta: new Map(), loading: false });
    return;
  }
  setState({ ...state, loading: true });
  try {
    const ids = await getGoingEventIds(getBrowserSupabase(), userId);
    setState({ ids: new Set(ids), countDelta: new Map(), loading: false });
  } catch (err) {
    console.error('failed to load going ids', err);
    setState({ ids: new Set(), countDelta: new Map(), loading: false });
  }
}

export function useGoing(userId: string | null): GoingState {
  useEffect(() => {
    ensureLoaded(userId);
  }, [userId]);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => EMPTY
  );
}

export async function toggleGoing(eventId: number, userId: string): Promise<boolean> {
  const prev = state;
  const nowGoing = !prev.ids.has(eventId);
  const ids = new Set(prev.ids);
  const countDelta = new Map(prev.countDelta);
  if (nowGoing) ids.add(eventId);
  else ids.delete(eventId);
  countDelta.set(eventId, (countDelta.get(eventId) ?? 0) + (nowGoing ? 1 : -1));
  setState({ ...prev, ids, countDelta });

  try {
    const supabase = getBrowserSupabase();
    if (nowGoing) await markGoing(supabase, userId, eventId);
    else await unmarkGoing(supabase, userId, eventId);
    return nowGoing;
  } catch (err) {
    setState(prev);
    throw err;
  }
}
