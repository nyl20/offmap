'use client';

import { useEffect, useMemo, useState } from 'react';

import { getEventsByIds, getVenuesByIds } from '@offmap/db';
import type { EventRow, VenueRow } from '@offmap/db';

import { useAuth } from '@/lib/auth-context';
import { useBeenIds } from '@/lib/been';
import { useSavedIds } from '@/lib/saved';
import { getBrowserSupabase } from '@/lib/supabase/client';
import type { SavedPinStatus } from './map-view';

type Loaded = { key: string; events: EventRow[]; venuesById: Map<number, VenueRow> };

export type SavedMapItems = {
  /** Saved and/or flagged places, each with its pin status. */
  places: { venue: VenueRow; status: SavedPinStatus }[];
  /** Saved and/or flagged events, each with its pin status. */
  events: { event: EventRow; status: SavedPinStatus }[];
  /** Every venue involved (places + the events' venues), for locations. */
  venuesById: Map<number, VenueRow>;
  signedIn: boolean;
  loading: boolean;
};

function statusFor(saved: boolean, been: boolean): SavedPinStatus | null {
  if (saved && been) return 'both';
  if (been) return 'been';
  if (saved) return 'saved';
  return null;
}

function sortedIds(...sets: Set<number>[]): number[] {
  return [...new Set(sets.flatMap((s) => [...s]))].sort((a, b) => a - b);
}

/** The signed-in user's saved and been-there places and events, for the
 * map's "Saves" mode. Only fetches while `enabled`. Statuses follow the
 * live saved/been caches, so un-hearting elsewhere drops the pin at once;
 * newly added ids trigger a refetch. */
export function useSavedMapItems(enabled: boolean): SavedMapItems {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const saved = useSavedIds(userId);
  const been = useBeenIds(userId);

  const eventIds = useMemo(() => sortedIds(saved.events, been.events), [saved.events, been.events]);
  const venueIds = useMemo(() => sortedIds(saved.venues, been.venues), [saved.venues, been.venues]);
  const key = `${userId}|${eventIds.join(',')}|${venueIds.join(',')}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!enabled || !userId || saved.loading || been.loading) return;
    if (loaded?.key === key) return;
    // Already have every id (something was only removed) — statuses below
    // filter it out, no refetch needed.
    if (loaded && eventIds.every((id) => loaded.events.some((e) => e.id === id)) && venueIds.every((id) => loaded.venuesById.has(id))) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const events = await getEventsByIds(supabase, eventIds);
        const allVenueIds = [...new Set([...venueIds, ...events.map((e) => e.venue_id)])];
        const venues = await getVenuesByIds(supabase, allVenueIds);
        if (cancelled) return;
        setLoaded({ key, events, venuesById: new Map(venues.map((v) => [v.id, v])) });
      } catch (err) {
        console.error('failed to load saves for the map', err);
        if (!cancelled) setLoaded({ key, events: [], venuesById: new Map() });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, userId, key, eventIds, venueIds, saved.loading, been.loading, loaded]);

  return useMemo(() => {
    const venuesById = loaded?.venuesById ?? new Map<number, VenueRow>();
    const places: SavedMapItems['places'] = [];
    for (const id of venueIds) {
      const venue = venuesById.get(id);
      const status = statusFor(saved.venues.has(id), been.venues.has(id));
      if (venue && status) places.push({ venue, status });
    }
    const events: SavedMapItems['events'] = [];
    for (const event of loaded?.events ?? []) {
      const status = statusFor(saved.events.has(event.id), been.events.has(event.id));
      if (status) events.push({ event, status });
    }
    return {
      places,
      events,
      venuesById,
      signedIn: userId != null,
      loading: enabled && userId != null && loaded == null,
    };
  }, [loaded, venueIds, saved, been, userId, enabled]);
}
