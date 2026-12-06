'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MapPinIcon, MapTrifoldIcon } from '@phosphor-icons/react/ssr';

import type { EventRow, EventWithVenueRow, VenueRow } from '@offmap/db';
import {
  getEventsByVenueIds,
  getNearbyEvents,
  getOrganizerMapPins,
  getUpcomingEvents,
  getVenues,
  getVenuesByIds,
} from '@offmap/db';
import { DEFAULT_MARKET_SLUG, deriveSubcategoriesForCategory, formatEventDateTime, formatVenueHours, getCurrentWeekdayLabel, type OffmapCategory, venuePrimaryCategory } from '@offmap/shared';

import { publicPhotoUrl } from '@/lib/photo-url';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { distanceToRouteMeters, haversineMeters, isPointInPolygon } from '@/lib/geo';
import { CategoryIcon } from '@/lib/icons';
import { usePageTransition } from '@/components/layout/page-transition-provider';
import { useMarket } from '@/lib/market-context';
import { matchesTokens, tokenize } from '@/lib/text-search';

import { MapFiltersOverlay, type DiscoverKindFilter } from './map-filters-overlay';
import { MapView, type EventPin, type EventPinStyle, type SpatialFilter } from './map-view';
import { NearbyPanel, type NearbyPanelItem } from './nearby-panel';
import styles from './discover-experience.module.css';

const ROW_ICON_SIZE = 18;

function rowIcon(categoryId: string | undefined) {
  return categoryId ? (
    <CategoryIcon category={categoryId} size={ROW_ICON_SIZE} weight="regular" />
  ) : (
    <MapPinIcon weight="regular" size={ROW_ICON_SIZE} />
  );
}

function isWithinSpatialFilter(point: { lat: number; lng: number }, filter: SpatialFilter): boolean {
  return filter.kind === 'polygon'
    ? isPointInPolygon(point, filter.ring)
    : distanceToRouteMeters(point, filter.path) <= ROUTE_FILTER_BUFFER_METERS;
}

function buildPlaceItem(venue: VenueRow): NearbyPanelItem {
  const hours = formatVenueHours(venue.venue_opening_hours);
  return {
    id: `venue:${venue.id}`,
    href: `/venue/${venue.id}`,
    icon: rowIcon(venuePrimaryCategory(venue)?.id ?? venue.categories[0]),
    imageUrl: venue.image_url,
    title: venue.name,
    subtitle: `${venue.neighborhood ?? venue.address} · ${getCurrentWeekdayLabel()} · ${hours ?? 'Hours not listed'}`,
  };
}

function buildEventItem(event: EventRow, venuesById: Map<number, VenueRow>): NearbyPanelItem {
  const venue = venuesById.get(event.venue_id);
  return {
    id: `event:${event.id}`,
    href: `/event/${event.id}`,
    icon: rowIcon(event.categories[0]),
    imageUrl: event.image_url,
    title: event.title,
    subtitle: `${venue?.neighborhood ?? venue?.address ?? 'TBA'} · ${formatEventDateTime(event.start_time, event.end_time, event.event_kind)}`,
  };
}

// getVenues() only returns permanent, standing places now (see
// packages/db/src/queries.ts) — an event at a one-off venue (a pop-up on a
// random block, a bar's single show) needs that venue's location fetched
// separately, since it won't be in the `venues` prop. Builds a lookup of
// just those "extra" venues, keyed by id, to merge alongside the permanent
// `venuesById` wherever an event's location is needed (list subtitle text,
// or its own map pin).
function useEventOnlyVenues(events: EventRow[]): Map<number, VenueRow> {
  const [extraById, setExtraById] = useState<Map<number, VenueRow>>(new Map());
  const knownIdsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const missing = [...new Set(events.map((e) => e.venue_id))].filter((id) => !knownIdsRef.current.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const fetched = await getVenuesByIds(supabase, missing);
        if (cancelled) return;
        for (const id of missing) knownIdsRef.current.add(id);
        setExtraById((prev) => {
          const next = new Map(prev);
          for (const v of fetched) next.set(v.id, v);
          return next;
        });
      } catch (err) {
        console.error('getVenuesByIds (event-only venues) failed', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [events]);

  return extraById;
}

const RADIUS_METERS = 1500;
const MOVE_DEBOUNCE_MS = 400;
const NEARBY_PLACES_LIMIT = 30;
// Distance from a point to the selected route within which it still counts
// as "along the route" — tunable; wide enough to catch places a short walk
// from the route without pulling in an entire neighborhood.
const ROUTE_FILTER_BUFFER_METERS = 750;
// Generous rather than tight — big enough that a specific, actively-searched
// event essentially never gets left out, while still bounding query cost
// (unlike venues, events aren't fetched fully unbounded up front).
const SEARCH_EVENTS_FETCH_LIMIT = 500;

type PanelMode = 'nearby' | 'cluster' | 'viewport';

export function DiscoverExperience({ venues: initialVenues }: { venues: VenueRow[] }) {
  const router = useRouter();
  const { startExpand } = usePageTransition();
  const { market } = useMarket();
  // Seeded from the SSR'd default-market venues (discover/page.tsx), then
  // re-fetched client-side whenever the switcher picks a different market —
  // see the effect below. Pins only ever reflect the explicitly selected
  // market, never the map's current pan position (panning away from the
  // selected market shows an empty map there until the user switches).
  const [venues, setVenues] = useState(initialVenues);
  const [searchTerm, setSearchTerm] = useState('');
  const [kindFilter, setKindFilter] = useState<DiscoverKindFilter>('all');
  const [activeCategory, setActiveCategory] = useState<OffmapCategory | null>(null);
  const [activeSubcategory, setActiveSubcategory] = useState<string | null>(null);
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number } | null>(null);
  // Which spatial tool (draw or route) is narrowing the map's pins, if
  // either — see map-view.tsx's SpatialFilter for why these are mutually
  // exclusive by construction rather than two separate nullable fields.
  const [spatialFilter, setSpatialFilter] = useState<SpatialFilter | null>(null);
  const [nearbyEvents, setNearbyEvents] = useState<EventRow[]>([]);
  const [loadingNearby, setLoadingNearby] = useState(true);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cluster-click / zoomed-in-viewport panel state — see map-view.tsx's
  // onClusterClick/onViewportVenuesChange for how these get populated.
  const [panelMode, setPanelMode] = useState<PanelMode>('nearby');
  const [focusVenueIds, setFocusVenueIds] = useState<number[] | null>(null);
  const [focusEvents, setFocusEvents] = useState<EventWithVenueRow[]>([]);
  const [loadingFocusEvents, setLoadingFocusEvents] = useState(false);
  const viewportDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-fetches venues for the newly selected market. Skips the very first
  // render (market === DEFAULT_MARKET_SLUG, matching the SSR'd initialVenues
  // exactly) so a visitor who never switches markets never pays for a
  // redundant client-side re-fetch of what the server already sent.
  const isFirstMarketRenderRef = useRef(true);
  useEffect(() => {
    if (isFirstMarketRenderRef.current) {
      isFirstMarketRenderRef.current = false;
      if (market === DEFAULT_MARKET_SLUG) return;
    }
    let cancelled = false;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const nextVenues = await getVenues(supabase, { market, onlyGeocoded: true });
        if (!cancelled) setVenues(nextVenues);
      } catch (err) {
        console.error('getVenues (market switch) failed', err);
        if (!cancelled) setVenues([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [market]);

  const organizerPinStyles = useOrganizerPinStyles();
  const venuesById = useMemo(() => new Map(venues.map((v) => [v.id, v])), [venues]);
  const venueIds = useMemo(() => new Set(venues.map((v) => v.id)), [venues]);
  // nearbyEvents carries no venue data of its own (bare `setof events` RPC
  // result) — fetched separately since its venue may be a one-off event
  // location, absent from the now permanent-only `venues` prop.
  const eventOnlyVenuesById = useEventOnlyVenues(nearbyEvents);
  const allVenuesById = useMemo(() => {
    const merged = new Map(venuesById);
    for (const [id, v] of eventOnlyVenuesById) if (!merged.has(id)) merged.set(id, v);
    return merged;
  }, [venuesById, eventOnlyVenuesById]);

  function handleCategoryChange(category: OffmapCategory | null) {
    setActiveCategory(category);
    setActiveSubcategory(null);
  }

  function handleSearchChange(term: string) {
    setSearchTerm(term);
    // Typing a search while a category is selected would otherwise scope
    // results to that category, silently hiding matches outside it — search
    // should look everywhere, so starting one drops the category filter.
    if (term.trim() && (activeCategory || activeSubcategory)) {
      setActiveCategory(null);
      setActiveSubcategory(null);
    }
  }

  // Subcategories are derived from venues only (not nearbyEvents, which is
  // just a viewport-scoped slice) — good enough for a pill row, and avoids
  // an extra full-events fetch just to populate it.
  const subcategoriesForCategory = useMemo(() => {
    if (!activeCategory) return [];
    return deriveSubcategoriesForCategory(
      activeCategory,
      venues.filter((v) => v.categories.includes(activeCategory)).map((v) => v.sub_categories)
    );
  }, [venues, activeCategory]);

  const baseFilteredVenues = useMemo(() => {
    const tokens = tokenize(searchTerm);
    return venues.filter((venue) => {
      if (activeCategory && !venue.categories.includes(activeCategory)) return false;
      if (activeSubcategory && !venue.sub_categories.includes(activeSubcategory)) return false;
      if (!matchesTokens(`${venue.name} ${venue.neighborhood ?? ''}`, tokens)) return false;
      if (spatialFilter) {
        // Null-coordinate venues never plot on the map either (see
        // map-view.tsx's toFeatureCollection) — treating them as "not in
        // area" keeps what's filterable consistent with what's plottable.
        if (venue.latitude == null || venue.longitude == null) return false;
        if (!isWithinSpatialFilter({ lat: venue.latitude, lng: venue.longitude }, spatialFilter)) return false;
      }
      return true;
    });
  }, [venues, activeCategory, activeSubcategory, searchTerm, spatialFilter]);

  // "Events" mode narrows pins to venues currently hosting something nearby
  // — events don't have their own coordinates, a venue's location stands in
  // for its events, so this is the map-native reading of "just events".
  const eventVenueIds = useMemo(() => new Set(nearbyEvents.map((e) => e.venue_id)), [nearbyEvents]);
  const visibleVenues = useMemo(
    () => (kindFilter === 'events' ? baseFilteredVenues.filter((v) => eventVenueIds.has(v.id)) : baseFilteredVenues),
    [kindFilter, baseFilteredVenues, eventVenueIds]
  );

  function handleMoveEnd(center: { lat: number; lng: number }) {
    setMapCenter(center);
  }

  // Drives the default "nearby" panel's event pool. Browsing (no search
  // term) stays radius-bound around the map center, same as before — but an
  // active search bypasses the radius entirely (same reasoning as
  // nearbyPlaces() below: distance-from-center isn't a relevant ranking
  // signal once the user is looking for something specific by name, so
  // capping to "nearest N" could silently exclude the very event being
  // searched for). Matching still happens client-side via matchesEvent
  // further down, not Postgres full-text search, so places and events use
  // identical "does this text contain these words" semantics.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setLoadingNearby(true);
      try {
        const supabase = getBrowserSupabase();
        const term = searchTerm.trim();
        let events: EventRow[];
        if (term) {
          events = await getUpcomingEvents(supabase, {
            category: activeCategory ?? undefined,
            limit: SEARCH_EVENTS_FETCH_LIMIT,
            market,
          });
        } else if (mapCenter) {
          events = await getNearbyEvents(supabase, {
            lat: mapCenter.lat,
            lng: mapCenter.lng,
            radiusMeters: RADIUS_METERS,
          });
        } else {
          events = [];
        }
        setNearbyEvents(events);
      } catch (err) {
        console.error('events fetch failed', err);
        setNearbyEvents([]);
      } finally {
        setLoadingNearby(false);
      }
    }, MOVE_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchTerm, mapCenter, activeCategory, market]);

  async function fetchFocusEvents(ids: number[]) {
    setLoadingFocusEvents(true);
    try {
      const supabase = getBrowserSupabase();
      const events = await getEventsByVenueIds(supabase, ids);
      setFocusEvents(events);
    } catch (err) {
      console.error('getEventsByVenueIds failed', err);
      setFocusEvents([]);
    } finally {
      setLoadingFocusEvents(false);
    }
  }

  function handleClusterClick(ids: number[]) {
    setPanelMode('cluster');
    setFocusVenueIds(ids);
    if (viewportDebounceRef.current) clearTimeout(viewportDebounceRef.current);
    fetchFocusEvents(ids);
  }

  function handleViewportVenuesChange(ids: number[] | null) {
    if (ids === null) {
      // Clusters are back on screen — the auto viewport-listing no longer
      // applies. A deliberate 'cluster' selection stays sticky until
      // replaced or manually cleared, so only 'viewport' reverts here.
      // Functional form is required, not `if (panelMode === 'viewport')`:
      // this callback is captured once by map-view.tsx's mount effect
      // (empty dep array, so the map isn't torn down on every parent
      // re-render), so a closure over `panelMode` would always see its
      // value from that first render rather than the current one.
      setPanelMode((prev) => (prev === 'viewport' ? 'nearby' : prev));
      return;
    }
    setPanelMode('viewport');
    setFocusVenueIds(ids);
    if (viewportDebounceRef.current) clearTimeout(viewportDebounceRef.current);
    viewportDebounceRef.current = setTimeout(() => fetchFocusEvents(ids), MOVE_DEBOUNCE_MS);
  }

  function handleClearFocus() {
    setPanelMode('nearby');
    setFocusVenueIds(null);
    setFocusEvents([]);
  }

  function handlePointClick(venue: VenueRow, originRect: DOMRect) {
    router.prefetch(`/venue/${venue.id}`);
    // startExpand lives in PageTransitionProvider (mounted in the root
    // layout, above this page) rather than local state here — this
    // component and everything in it gets unmounted the instant router.push
    // below actually swaps the route, which would otherwise kill the
    // overlay's animation mid-flight regardless of its own timers.
    startExpand(venue, originRect);
    router.push(`/venue/${venue.id}`);
  }

  const panelItems: NearbyPanelItem[] = useMemo(() => {
    const tokens = tokenize(searchTerm);

    function matchesEvent(event: EventRow) {
      if (activeCategory && !event.categories.includes(activeCategory)) return false;
      if (activeSubcategory && !event.sub_categories.includes(activeSubcategory)) return false;
      const venue = allVenuesById.get(event.venue_id);
      // Events don't have their own coordinates — they inherit their
      // venue's location, same reasoning as baseFilteredVenues above. This
      // check is essential for nearbyEvents (fetched independently by
      // radius/query, so it doesn't inherit the spatial-filter restriction
      // the places lists get for free from baseFilteredVenues) and
      // harmlessly redundant for focusEvents (already filter-consistent via
      // focusVenueIds, which is itself derived from already-filtered pins).
      if (spatialFilter) {
        if (!venue || venue.latitude == null || venue.longitude == null) return false;
        if (!isWithinSpatialFilter({ lat: venue.latitude, lng: venue.longitude }, spatialFilter)) return false;
      }
      const venueName = venue?.name ?? '';
      return matchesTokens(`${event.title} ${venueName}`, tokens);
    }

    // "All" mixes both places and events together — used to only fall
    // through to events-only here (places never showed at all outside the
    // dedicated "Places" filter, which is why searching for a place like a
    // museum while on "All" came up empty). Kept consistent with the
    // cluster/viewport branch below, which already mixes both.
    function nearbyPlaces(): NearbyPanelItem[] {
      if (tokens.length > 0) {
        // Actively searching for something specific — nearest-to-map-center
        // ranking doesn't apply here (that's for passive "what's around me"
        // browsing). Capping to the 30 closest matches could silently drop
        // the very place being searched for if the map is centered
        // somewhere else and 30+ *other* matches happen to be closer.
        return baseFilteredVenues.map(buildPlaceItem);
      }
      const withDistance = baseFilteredVenues.map((v) => ({
        venue: v,
        distance:
          mapCenter && v.latitude != null && v.longitude != null
            ? haversineMeters(mapCenter, { lat: v.latitude, lng: v.longitude })
            : Infinity,
      }));
      withDistance.sort((a, b) => a.distance - b.distance);
      return withDistance.slice(0, NEARBY_PLACES_LIMIT).map(({ venue }) => buildPlaceItem(venue));
    }

    if (panelMode === 'cluster' || panelMode === 'viewport') {
      const focusIdSet = new Set(focusVenueIds ?? []);
      const places =
        kindFilter !== 'events'
          ? baseFilteredVenues.filter((v) => focusIdSet.has(v.id)).map(buildPlaceItem)
          : [];
      const events =
        kindFilter !== 'places' ? focusEvents.filter(matchesEvent).map((e) => buildEventItem(e, allVenuesById)) : [];
      return [...places, ...events];
    }

    const places = kindFilter !== 'events' ? nearbyPlaces() : [];
    const events = kindFilter !== 'places' ? nearbyEvents.filter(matchesEvent).map((e) => buildEventItem(e, allVenuesById)) : [];
    return [...places, ...events];
  }, [
    panelMode,
    focusVenueIds,
    focusEvents,
    baseFilteredVenues,
    mapCenter,
    nearbyEvents,
    activeCategory,
    activeSubcategory,
    searchTerm,
    allVenuesById,
    kindFilter,
    spatialFilter,
  ]);

  const panelLabel =
    panelMode === 'cluster'
      ? 'In this cluster'
      : panelMode === 'viewport'
        ? 'Visible on map'
        : kindFilter === 'places'
          ? 'Nearby places'
          : kindFilter === 'events'
            ? 'Nearby events'
            : 'Nearby';
  // Places resolve synchronously (client-side filter over the already-loaded
  // venues array) while events are fetched async — gated only on the async
  // flag, "Loading…" would keep hiding perfectly-ready place results for as
  // long as the events fetch takes. Only show it when there's genuinely
  // nothing to show yet; once anything is visible, new results (events
  // included) just appear in place rather than flashing a loading state.
  const panelLoading =
    panelItems.length === 0 && (panelMode === 'nearby' ? kindFilter !== 'places' && loadingNearby : loadingFocusEvents);

  // One-off event locations never appear in `venues` (permanent-only, see
  // packages/db/src/queries.ts) — they still need a pin on the map while
  // their event is upcoming, just not a standalone "place" pin. Sourced only
  // from nearbyEvents, not focusEvents/cluster-viewport mode: focusEvents
  // always comes from clicking a cluster or scanning the viewport on the
  // venues map layer (SOURCE_ID), which is permanent-venues-only by
  // construction, so every focusEvents row's venue_id is already in
  // venueIds — it would always show as a place pin already, never here.
  //
  // Organizer events with a custom pin (emoji / logo) are the exception:
  // they always get their own branded pin, even at a permanent venue.
  const eventPins: EventPin[] = useMemo(() => {
    if (kindFilter === 'places') return [];
    const pins: EventPin[] = [];
    const seen = new Set<number>();
    for (const event of nearbyEvents) {
      if (seen.has(event.id)) continue;
      const pin = event.organizer_id ? organizerPinStyles.get(event.organizer_id) : undefined;
      if (!pin && venueIds.has(event.venue_id)) continue; // already shown as a permanent place pin
      const venue = allVenuesById.get(event.venue_id);
      if (!venue || venue.latitude == null || venue.longitude == null) continue;
      seen.add(event.id);
      pins.push({ eventId: event.id, venueId: event.venue_id, lat: venue.latitude, lng: venue.longitude, title: event.title, pin });
    }
    return pins;
  }, [kindFilter, nearbyEvents, venueIds, allVenuesById, organizerPinStyles]);

  function handleEventPinClick(eventId: number) {
    router.push(`/event/${eventId}`);
  }

  return (
    <div className={styles.wrap}>
      <MapView
        venues={visibleVenues}
        allVenues={venues}
        eventPins={eventPins}
        onMoveEnd={handleMoveEnd}
        onClusterClick={handleClusterClick}
        onViewportVenuesChange={handleViewportVenuesChange}
        onPointClick={handlePointClick}
        onEventPinClick={handleEventPinClick}
        onSpatialFilterChange={setSpatialFilter}
      />
      <MapFiltersOverlay
        searchTerm={searchTerm}
        onSearchChange={handleSearchChange}
        kindFilter={kindFilter}
        onKindChange={setKindFilter}
        activeCategory={activeCategory}
        onCategoryChange={handleCategoryChange}
        subcategories={subcategoriesForCategory}
        activeSubcategory={activeSubcategory}
        onSubcategoryChange={setActiveSubcategory}
      />
      <NearbyPanel
        icon={kindFilter === 'places' ? <MapPinIcon weight="regular" size={16} /> : <MapTrifoldIcon weight="regular" size={16} />}
        label={panelLabel}
        items={panelItems}
        loading={panelLoading}
        emptyTitle={kindFilter === 'places' ? 'No places match here' : kindFilter === 'events' ? 'No upcoming events here' : 'Nothing matches here'}
        emptySubtitle={kindFilter === 'places' ? 'Try a different filter or search.' : 'Pan or zoom the map to look somewhere else.'}
        onClear={panelMode !== 'nearby' ? handleClearFocus : undefined}
      />
    </div>
  );
}

/** Organizers' custom map pins, keyed by organizer id (loaded once). */
function useOrganizerPinStyles(): Map<string, EventPinStyle> {
  const [styles, setStyles] = useState<Map<string, EventPinStyle>>(() => new Map());
  useEffect(() => {
    let cancelled = false;
    getOrganizerMapPins(getBrowserSupabase()).then((rows) => {
      if (cancelled) return;
      const map = new Map<string, EventPinStyle>();
      for (const r of rows) {
        const logoUrl = publicPhotoUrl(r.avatar_path);
        if (r.map_pin_style === 'emoji' && !r.map_pin_emoji) continue;
        if (r.map_pin_style === 'logo' && !logoUrl) continue;
        map.set(r.id, {
          key: `org-pin-${r.id}`,
          kind: r.map_pin_style === 'logo' ? 'logo' : 'emoji',
          emoji: r.map_pin_emoji,
          logoUrl,
          color: r.accent_color ?? '#a874d8',
        });
      }
      setStyles(map);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return styles;
}
