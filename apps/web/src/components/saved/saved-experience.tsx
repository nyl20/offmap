'use client';

import { useEffect, useState } from 'react';
import { HeartIcon } from '@phosphor-icons/react/ssr';

import { deleteSavedRoute, getEventsByIds, getSavedEventIds, getSavedRoutes, getSavedVenueIds, getVenuesByIds } from '@offmap/db';
import type { SavedRouteRow, VenueRow } from '@offmap/db';
import { toOffmapEvent, type OffmapEvent } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { CardRail } from '@/components/ui/card-rail';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { EventCard } from '@/components/home/event-card';
import { PlaceCard } from '@/components/home/place-card';
import { RouteCard } from './route-card';
import styles from './saved-experience.module.css';

type KindFilter = 'all' | 'events' | 'places' | 'routes';

const KIND_ITEMS = [
  { key: 'all', label: 'All' },
  { key: 'events', label: 'Events' },
  { key: 'places', label: 'Places' },
  { key: 'routes', label: 'Routes' },
];

function isKindFilter(value: string | null): value is KindFilter {
  return KIND_ITEMS.some((item) => item.key === value);
}

export function SavedExperience() {
  const { user } = useAuth();
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [events, setEvents] = useState<OffmapEvent[]>([]);
  const [places, setPlaces] = useState<VenueRow[]>([]);
  const [routes, setRoutes] = useState<SavedRouteRow[]>([]);
  const [loading, setLoading] = useState(true);

  // /saved?kind=routes (the route planner's "Saved → Routes" link) opens on
  // that tab. Read once from the URL on mount.
  useEffect(() => {
    const kind = new URLSearchParams(window.location.search).get('kind');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot sync from the URL
    if (isKindFilter(kind)) setKindFilter(kind);
  }, []);

  useEffect(() => {
    if (!user) {
      // Resets state when there's no signed-in user (e.g. the brief window
      // before AuthProvider resolves, or a sign-out while this page is
      // open) — a one-shot sync with external auth state, not a cascading
      // render loop.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEvents([]);
      setPlaces([]);
      setRoutes([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function load() {
      const supabase = getBrowserSupabase();
      try {
        const [eventIds, venueIds, routeRows] = await Promise.all([
          getSavedEventIds(supabase, user!.id),
          getSavedVenueIds(supabase, user!.id),
          // Routes failing (e.g. the saved_routes migration not applied
          // yet) shouldn't hide saved events and places.
          getSavedRoutes(supabase).catch((err) => {
            console.error('failed to load saved routes', err);
            return [] as SavedRouteRow[];
          }),
        ]);
        const [eventRows, venueRows] = await Promise.all([
          getEventsByIds(supabase, eventIds),
          getVenuesByIds(supabase, venueIds),
        ]);
        if (cancelled) return;
        setEvents(eventRows.map(toOffmapEvent));
        setPlaces(venueRows);
        setRoutes(routeRows);
      } catch (err) {
        console.error('failed to load saved items', err);
        if (!cancelled) {
          setEvents([]);
          setPlaces([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Un-favoriting from this page should drop the card immediately rather
  // than waiting for a reload — re-reading localStorage on every toggle
  // would work too, but this avoids a redundant round trip through it.
  function handleEventUnsave(id: number, saved: boolean) {
    if (saved) return;
    setEvents((prev) => prev.filter((event) => event.id !== id));
  }

  function handlePlaceUnsave(id: number, saved: boolean) {
    if (saved) return;
    setPlaces((prev) => prev.filter((venue) => venue.id !== id));
  }

  async function handleRouteDelete(id: string) {
    await deleteSavedRoute(getBrowserSupabase(), id);
    setRoutes((prev) => prev.filter((route) => route.id !== id));
  }

  const showEvents = (kindFilter === 'all' || kindFilter === 'events') && events.length > 0;
  const showPlaces = (kindFilter === 'all' || kindFilter === 'places') && places.length > 0;
  const showRoutes = (kindFilter === 'all' || kindFilter === 'routes') && routes.length > 0;
  const isEmpty = !loading && !showEvents && !showPlaces && !showRoutes;

  return (
    <div>
      <div className={styles.filterRow}>
        <SegmentedToggle
          items={KIND_ITEMS}
          activeKey={kindFilter}
          onChange={(key) => setKindFilter(key as KindFilter)}
          size="sm"
          aria-label="Filter by kind"
        />
      </div>

      {loading ? null : isEmpty ? (
        kindFilter === 'routes' ? (
          <EmptyState
            icon={<HeartIcon weight="duotone" size={32} />}
            title="No saved routes yet"
            subtitle="Plan a route on the Map tab and tap Save route to keep it here."
          />
        ) : (
          <EmptyState
            icon={<HeartIcon weight="duotone" size={32} />}
            title="Nothing saved yet"
            subtitle="Tap the heart on an event or place to save it here."
          />
        )
      ) : (
        <>
          {showEvents ? (
            <CardRail title="Saved Events" layout="grid">
              {events.map((event) => (
                <EventCard key={event.id} event={event} onFavoriteChange={(saved) => handleEventUnsave(event.id, saved)} />
              ))}
            </CardRail>
          ) : null}
          {showPlaces ? (
            <CardRail title="Saved Places" layout="grid">
              {places.map((venue) => (
                <PlaceCard key={venue.id} venue={venue} onFavoriteChange={(saved) => handlePlaceUnsave(venue.id, saved)} />
              ))}
            </CardRail>
          ) : null}
          {showRoutes ? (
            <CardRail title="Saved Routes" layout="grid">
              {routes.map((route) => (
                <RouteCard key={route.id} route={route} onDelete={handleRouteDelete} />
              ))}
            </CardRail>
          ) : null}
        </>
      )}
    </div>
  );
}
