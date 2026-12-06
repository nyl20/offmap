'use client';

// Same module-cache + useSyncExternalStore shape as saved.ts / going.ts.

import { useEffect, useSyncExternalStore } from 'react';
import { followOrganizer, getFollowedOrganizerIds, unfollowOrganizer } from '@offmap/db';

import { getBrowserSupabase } from './supabase/client';

type FollowState = { ids: Set<string>; delta: Map<string, number>; loading: boolean };
const EMPTY: FollowState = { ids: new Set(), delta: new Map(), loading: true };

let state: FollowState = EMPTY;
let loadedFor: string | null | undefined;
const listeners = new Set<() => void>();

function setState(next: FollowState) {
  state = next;
  listeners.forEach((l) => l());
}

async function ensureLoaded(userId: string | null) {
  if (loadedFor === userId) return;
  loadedFor = userId;
  if (!userId) {
    setState({ ids: new Set(), delta: new Map(), loading: false });
    return;
  }
  try {
    const ids = await getFollowedOrganizerIds(getBrowserSupabase(), userId);
    setState({ ids: new Set(ids), delta: new Map(), loading: false });
  } catch {
    setState({ ids: new Set(), delta: new Map(), loading: false });
  }
}

export function useFollows(userId: string | null): FollowState {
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

export async function toggleFollow(organizerId: string, userId: string): Promise<boolean> {
  const prev = state;
  const now = !prev.ids.has(organizerId);
  const ids = new Set(prev.ids);
  const delta = new Map(prev.delta);
  if (now) ids.add(organizerId);
  else ids.delete(organizerId);
  delta.set(organizerId, (delta.get(organizerId) ?? 0) + (now ? 1 : -1));
  setState({ ...prev, ids, delta });
  try {
    if (now) await followOrganizer(getBrowserSupabase(), userId, organizerId);
    else await unfollowOrganizer(getBrowserSupabase(), userId, organizerId);
    return now;
  } catch (err) {
    setState(prev);
    throw err;
  }
}
