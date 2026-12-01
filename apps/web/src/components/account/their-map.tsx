'use client';

import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';

import {
  getBeenEventIds,
  getBeenVenueIds,
  getEventsByIds,
  getPhotosByUploader,
  getSavedEventIds,
  getSavedVenueIds,
  getVenuesByIds,
} from '@offmap/db';

import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useAuth } from '@/lib/auth-context';
import { useMarketConfig } from '@/lib/market-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { AstronautFlagIcon } from '@/components/ui/icons/astronaut-flag-icon';
import styles from './their-map.module.css';

type MapMode = 'been' | 'hearted' | 'shared';

type MapPlace = {
  key: string;
  lat: number;
  lng: number;
  name: string;
  thumbnailPath?: string;
};

const MODE_ITEMS = [
  { key: 'been', label: 'Been' },
  { key: 'hearted', label: 'Hearted' },
  { key: 'shared', label: 'Shared Photos' },
];

// Astronaut path data duplicated from astronaut-flag-icon.tsx — can't reuse
// that React component here since mapboxgl.Marker's element is a plain DOM
// node built outside React's render tree, not JSX.
const BEEN_MARKER_SVG = `
  <svg viewBox="0 0 256 256" width="18" height="18" fill="none" stroke="white" stroke-width="20" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="92" cy="80" r="42" />
    <rect x="56" y="126" width="72" height="78" rx="32" />
    <line x1="150" y1="134" x2="188" y2="78" />
    <line x1="188" y1="78" x2="188" y2="32" />
    <polygon points="188,30 232,46 188,62" fill="white" stroke="none" />
  </svg>
`;

// A new, smaller, purpose-built map — not a modification of
// discover/map-view.tsx, which is tightly coupled to clustering/filters/
// route-planning and sized for every venue on the map, not one user's
// personal (much smaller) activity.
export function TheirMap() {
  const { user } = useAuth();
  const marketConfig = useMarketConfig();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markersRef = useRef<mapboxgl.Marker[]>([]);
  const [mode, setMode] = useState<MapMode>('been');
  const [places, setPlaces] = useState<Record<MapMode, MapPlace[]>>({ been: [], hearted: [], shared: [] });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function load() {
      const supabase = getBrowserSupabase();
      try {
        const [beenVenueIds, beenEventIds, savedVenueIds, savedEventIds, uploadedPhotos] = await Promise.all([
          getBeenVenueIds(supabase, user!.id),
          getBeenEventIds(supabase, user!.id),
          getSavedVenueIds(supabase, user!.id),
          getSavedEventIds(supabase, user!.id),
          getPhotosByUploader(supabase, user!.id),
        ]);

        const photoVenueIds = uploadedPhotos.filter((p) => p.venue_id != null).map((p) => p.venue_id!);
        const photoEventIds = uploadedPhotos.filter((p) => p.event_id != null).map((p) => p.event_id!);
        const allVenueIds = Array.from(new Set([...beenVenueIds, ...savedVenueIds, ...photoVenueIds]));
        const allEventIds = Array.from(new Set([...beenEventIds, ...savedEventIds, ...photoEventIds]));

        const [venues, events] = await Promise.all([
          getVenuesByIds(supabase, allVenueIds),
          getEventsByIds(supabase, allEventIds),
        ]);
        const venueById = new Map(venues.map((v) => [v.id, v]));
        const eventById = new Map(events.map((e) => [e.id, e]));

        function placeFromVenueId(id: number): MapPlace | null {
          const v = venueById.get(id);
          if (!v || v.latitude == null || v.longitude == null) return null;
          return { key: `venue-${id}`, lat: v.latitude, lng: v.longitude, name: v.name };
        }
        function placeFromEventId(id: number): MapPlace | null {
          const e = eventById.get(id);
          if (!e?.venues || e.venues.latitude == null || e.venues.longitude == null) return null;
          return { key: `event-${id}`, lat: e.venues.latitude, lng: e.venues.longitude, name: e.title };
        }

        const been = [...beenVenueIds.map(placeFromVenueId), ...beenEventIds.map(placeFromEventId)].filter(
          (p): p is MapPlace => p != null
        );
        const hearted = [...savedVenueIds.map(placeFromVenueId), ...savedEventIds.map(placeFromEventId)].filter(
          (p): p is MapPlace => p != null
        );

        // One pin per place, thumbnailed with the most-recently-uploaded
        // photo there (uploadedPhotos is already ordered newest-first).
        const sharedByKey = new Map<string, MapPlace>();
        for (const photo of uploadedPhotos) {
          const base = photo.venue_id != null ? placeFromVenueId(photo.venue_id) : placeFromEventId(photo.event_id!);
          if (base && !sharedByKey.has(base.key)) {
            sharedByKey.set(base.key, { ...base, thumbnailPath: photo.storage_path });
          }
        }

        if (cancelled) return;
        setPlaces({ been, hearted, shared: Array.from(sharedByKey.values()) });
      } catch (err) {
        console.error('failed to load Their Map data', err);
        if (!cancelled) setPlaces({ been: [], hearted: [], shared: [] });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Keyed on `user`, not mount-once ([]) — this component returns null
  // entirely while useAuth() is still resolving (see the `if (!user) return
  // null` below), which is true for a moment even for a legitimately
  // signed-in user since that's a separate async client-side check from the
  // server-side redirect gating this whole page. A mount-once effect's one
  // chance to run would land before the container <div> exists at all (the
  // null-return skips rendering it) and never get another chance — found by
  // testing this against a real signed-in session, where the map never
  // appeared. The mapRef.current guard below still prevents re-init on
  // later `user` reference changes once the map exists.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
    mapboxgl.accessToken = token ?? '';

    let map: mapboxgl.Map;
    try {
      map = new mapboxgl.Map({
        container: containerRef.current,
        style: 'mapbox://styles/mapbox/streets-v12',
        center: marketConfig.mapCenter,
        zoom: marketConfig.mapZoom - 2,
      });
    } catch (err) {
      console.error('Mapbox failed to initialize', err);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
      return;
    }
    map.on('error', (e) => {
      console.error('Mapbox error', e.error);
      setFailed(true);
    });
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'bottom-left');
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
    // marketConfig is intentionally not a dep — it's read only for the
    // initial viewport, re-running this on a later market switch would tear
    // down and recreate the whole map for no benefit once markers have fit
    // bounds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  function publicUrlFor(path: string): string {
    return getBrowserSupabase().storage.from('user-photos').getPublicUrl(path).data.publicUrl;
  }

  // Re-renders markers whenever the active mode or loaded data changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];

    const activePlaces = places[mode];
    if (activePlaces.length === 0) return;

    const bounds = new mapboxgl.LngLatBounds();
    for (const place of activePlaces) {
      const el = document.createElement('div');
      el.className = `${styles.marker} ${mode === 'hearted' ? styles.markerHearted : ''}`;
      el.title = place.name;
      if (mode === 'shared' && place.thumbnailPath) {
        el.style.backgroundImage = `url(${publicUrlFor(place.thumbnailPath)})`;
      } else if (mode === 'been') {
        el.innerHTML = BEEN_MARKER_SVG;
      }
      const marker = new mapboxgl.Marker({ element: el }).setLngLat([place.lng, place.lat]).addTo(map);
      markersRef.current.push(marker);
      bounds.extend([place.lng, place.lat]);
    }

    if (activePlaces.length === 1) {
      map.flyTo({ center: [activePlaces[0].lng, activePlaces[0].lat], zoom: 13, duration: 0 });
    } else {
      map.fitBounds(bounds, { padding: 48, maxZoom: 14, duration: 0 });
    }
  }, [places, mode]);

  if (!user) return null;

  const activeCount = places[mode].length;
  const emptyCopy =
    mode === 'been'
      ? { title: 'Nowhere marked yet', subtitle: 'Mark a venue or event as been there to see it here.' }
      : mode === 'hearted'
        ? { title: 'Nothing hearted yet', subtitle: 'Tap the heart on an event or place to see it here.' }
        : { title: 'No shared photos yet', subtitle: 'Upload a photo to a venue or event to see it here.' };

  return (
    <section className={styles.section}>
      <div className={styles.head}>
        <h2 className={styles.title}>Their Map</h2>
        <SegmentedToggle
          items={MODE_ITEMS}
          activeKey={mode}
          onChange={(key) => setMode(key as MapMode)}
          size="sm"
          aria-label="Map mode"
        />
      </div>

      {failed ? (
        <EmptyState
          title="Map couldn't load"
          subtitle="Your browser may not support WebGL, or the map failed to load."
        />
      ) : (
        <>
          {!loading && activeCount === 0 ? (
            <EmptyState icon={<AstronautFlagIcon size={32} />} title={emptyCopy.title} subtitle={emptyCopy.subtitle} />
          ) : null}
          <div className={styles.mapWrap} ref={containerRef} />
        </>
      )}
    </section>
  );
}
