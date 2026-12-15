'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { HeartIcon, MapPinIcon, MapTrifoldIcon, StarIcon } from '@phosphor-icons/react/ssr';

import type { EventRow, EventWithVenueRow, VenueRow } from '@offmap/db';
import {
  getEventsByVenueIds,
  getNearbyEvents,
  getOrganizerMapPins,
  getSavedRoute,
  getVenues,
  getVenuesByIds,
  searchEvents,
  searchVenueIds,
} from '@offmap/db';
import { DEFAULT_MARKET_SLUG, type MarketSlug, collapseSeries, deriveSubcategoriesForCategory, expandQuery, matchesExpansion, eventCardLinksVenue, formatEventDateTime, formatSeriesSummary, otherEventsAtVenue, rowSeriesKey, seriesFromRow, toOffmapVenue, formatVenueHours, getCurrentWeekdayLabel, type OffmapCategory, venuePrimaryCategory } from '@offmap/shared';
import {
  WEEKDAY_SHORT,
  agendaDayKey,
  formatDayHeading,
  isExhibitionEvent,
  keyParts,
  weekdayOf,
  whenFromParams,
  whenToParams,
  windowDays,
} from '@offmap/shared';

import { publicPhotoUrl } from '@/lib/photo-url';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { marketForPoint } from '@/lib/market-for-point';
import { distanceToRouteMeters, haversineMeters, isPointInPolygon } from '@/lib/geo';
import { CategoryIcon } from '@/lib/icons';
import { usePageTransition } from '@/components/layout/page-transition-provider';
import { useAutoTour } from '@/components/tour/tour-provider';
import { useMarket } from '@/lib/market-context';
import { useWhen } from '@/lib/use-when';
import {
  addRouteStop,
  getDiscoverSession,
  loadRoutePlan,
  noteMapExit,
  selectedRoute,
  setFilters,
  stopKeyForEvent,
  stopKeyForVenue,
  useDiscoverSession,
  type RouteStop,
} from '@/lib/discover-session';

import { MapFiltersOverlay, type DiscoverKindFilter } from './map-filters-overlay';
import { MapView, type EventPin, type EventPinStyle, type SavedMapPin, type SpatialFilter } from './map-view';
import { NearbyPanel, type DayStripDay, type NearbyPanelItem } from './nearby-panel';
import { RouteStopCard, type RouteCandidate } from './route-stop-card';
import { useSavedMapItems } from './use-saved-map-items';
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

function venueRouteStop(venue: VenueRow): RouteStop | undefined {
  if (venue.latitude == null || venue.longitude == null) return undefined;
  return {
    key: stopKeyForVenue(venue.id),
    label: venue.name,
    sublabel: venue.neighborhood ?? venue.address ?? undefined,
    lat: venue.latitude,
    lng: venue.longitude,
    venueId: venue.id,
  };
}

function buildPlaceItem(venue: VenueRow): NearbyPanelItem {
  const hours = formatVenueHours(venue.venue_opening_hours);
  return {
    routeStop: venueRouteStop(venue),
    id: `venue:${venue.id}`,
    href: `/venue/${venue.id}`,
    icon: rowIcon(venuePrimaryCategory(venue)?.id ?? venue.categories[0]),
    imageUrl: venue.image_url,
    title: venue.name,
    subtitle: `${venue.neighborhood ?? venue.address} · ${getCurrentWeekdayLabel()} · ${hours ?? 'Hours not listed'}`,
  };
}

/** An event's map pin at its venue (no pin if the venue has no location). */
function buildEventPin(event: EventRow, venue: VenueRow | undefined, extra: Pick<EventPin, 'featured' | 'pin'>): EventPin | null {
  if (!venue || venue.latitude == null || venue.longitude == null) return null;
  return {
    eventId: event.id,
    venueId: event.venue_id,
    lat: venue.latitude,
    lng: venue.longitude,
    title: event.title,
    ...extra,
    preview: {
      title: event.title,
      startTime: event.start_time,
      endTime: event.end_time,
      kind: event.event_kind,
      imageUrl: event.image_url,
      categories: event.categories,
      isFree: event.is_free,
      venueName: venue.name,
      area: venue.neighborhood ?? venue.address,
      repeats: formatSeriesSummary(seriesFromRow(event)),
    },
  };
}

function buildEventItem(event: EventRow, venuesById: Map<number, VenueRow>): NearbyPanelItem {
  const venue = venuesById.get(event.venue_id);
  return {
    routeStop:
      venue && venue.latitude != null && venue.longitude != null
        ? {
            key: stopKeyForEvent(event.id),
            label: event.title,
            sublabel: venue.name,
            lat: venue.latitude,
            lng: venue.longitude,
            eventId: event.id,
          }
        : undefined,
    id: `event:${event.id}`,
    href: `/event/${event.id}`,
    icon: rowIcon(event.categories[0]),
    imageUrl: event.image_url,
    title: event.title,
    subtitle: `${venue?.neighborhood ?? venue?.address ?? 'TBA'} · ${formatEventDateTime(event.start_time, event.end_time, event.event_kind)}`,
    repeats: formatSeriesSummary(seriesFromRow(event)) ?? undefined,
    venue: buildEventVenueLink(venue),
  };
}

// Same rule as EventCard's venue line: link a Place always, any other venue
// only when something else is on there.
function buildEventVenueLink(venue: VenueRow | undefined): NearbyPanelItem['venue'] {
  if (!venue) return undefined;
  const v = toOffmapVenue(venue);
  if (!eventCardLinksVenue(v)) return undefined;
  return { href: `/venue/${v.id}`, name: v.name, more: otherEventsAtVenue(v) };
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
// (unlike venues, events aren't fetched fully unbounded up front). Matching
// happens in the search_events RPC, so this caps matches, not candidates.
const SEARCH_EVENTS_FETCH_LIMIT = 500;
// Venue ids the search_venues RPC matched — merged into the client-side pin
// filter so description words and typos ("musuem") count too.
const SEARCH_VENUES_FETCH_LIMIT = 500;

type PanelMode = 'nearby' | 'cluster' | 'viewport';

// The last city's venue list fetched on the client, kept across this page
// unmounting (a pin tap opens its detail page) so coming back to a
// non-default city shows its pins immediately instead of after a refetch.
let clientVenuesCache: { market: MarketSlug; venues: VenueRow[] } | null = null;

export function DiscoverExperience({ venues: initialVenues }: { venues: VenueRow[] }) {
  const router = useRouter();
  const { startExpand } = usePageTransition();
  const { market, setMarket } = useMarket();
  // Seeded from the SSR'd default-market venues (discover/page.tsx), then
  // re-fetched client-side whenever the switcher picks a different market —
  // see the effect below. Pins only ever reflect the explicitly selected
  // market, never the map's current pan position (panning away from the
  // selected market shows an empty map there until the user switches).
  const [venues, setVenues] = useState(() =>
    clientVenuesCache && clientVenuesCache.market === market ? clientVenuesCache.venues : initialVenues
  );
  // Filters, the drawn area and the route live in the discover session
  // store, not local state, so they're all still there after a pin's page
  // and a swipe back (lib/discover-session.ts).
  const session = useDiscoverSession();
  const { searchTerm, kindFilter, activeCategory, activeSubcategory } = session.filters;
  const routePlan = session.route;
  // The "When" filter (shared with Home). Its window narrows every event
  // fetch, pin and row; with one set, the list becomes an agenda by day.
  const when = useWhen();
  const whenParams = whenToParams(when.when);
  const whenKey = `${whenParams.when ?? ''}|${whenParams.tod ?? ''}`;
  // Map callbacks are captured once (see handleViewportVenuesChange), so
  // the cluster / viewport fetch reads the current window from here.
  const serverWindowRef = useRef(when.server);
  useEffect(() => {
    serverWindowRef.current = when.server;
  }, [when.server]);
  // Tapped day in the agenda's day strip (only for the When pick it was
  // tapped under).
  const [focusDay, setFocusDay] = useState<{ key: string; whenKey: string } | null>(null);
  const activeFocusDay = focusDay && focusDay.whenKey === whenKey ? focusDay.key : null;
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number } | null>(null);
  // Which spatial tool (draw or route) is narrowing the map's pins, if
  // either — see map-view.tsx's SpatialFilter for why these are mutually
  // exclusive by construction rather than two separate nullable fields.
  const routePath = selectedRoute(routePlan)?.coordinates ?? null;
  const drawnRing = routePlan ? null : (session.drawn?.ring ?? null);
  const spatialFilter: SpatialFilter | null = useMemo(
    () =>
      routePath ? { kind: 'route', path: routePath } : drawnRing ? { kind: 'polygon', ring: drawnRing } : null,
    [routePath, drawnRing]
  );
  // A pin tapped while planning a route: "Add to route" / "View details".
  const [routeCandidate, setRouteCandidate] = useState<RouteCandidate | null>(null);
  const routeStopKeys = useMemo(() => new Set(routePlan?.stops.map((s) => s.key) ?? []), [routePlan?.stops]);
  const [nearbyEvents, setNearbyEvents] = useState<EventRow[]>([]);
  const [loadingNearby, setLoadingNearby] = useState(true);
  // Server-side search hits, tagged with the term + market they were fetched
  // for. While searching, nearbyEvents holds exactly the matched events; the
  // id sets let the filters trust those matches (description words, typos)
  // instead of re-checking them against title / name only. Hits for an older
  // term are ignored, so typing "jazz" → "jazz brooklyn" never briefly shows
  // all-of-jazz pins.
  const [searchHits, setSearchHits] = useState<{ key: string; eventIds: Set<number>; venueIds: Set<number> } | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guards against out-of-order responses: only the latest fetch may write.
  const fetchSeqRef = useRef(0);

  // Cluster-click / zoomed-in-viewport panel state — see map-view.tsx's
  // onClusterClick/onViewportVenuesChange for how these get populated.
  const [panelMode, setPanelMode] = useState<PanelMode>('nearby');
  // Bumped on a cluster tap so a hidden mobile Nearby sheet pops back open
  // to show that cluster's list (see NearbyPanel's revealSignal).
  const [panelRevealSignal, setPanelRevealSignal] = useState(0);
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
        if (cancelled) return;
        clientVenuesCache = { market, venues: nextVenues };
        setVenues(nextVenues);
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
    setFilters({ activeCategory: category, activeSubcategory: null });
  }

  function handleSearchChange(term: string) {
    // Typing a search while a category is selected would otherwise scope
    // results to that category, silently hiding matches outside it — search
    // should look everywhere, so starting one drops the category filter.
    if (term.trim() && (activeCategory || activeSubcategory)) {
      setFilters({ searchTerm: term, activeCategory: null, activeSubcategory: null });
    } else {
      setFilters({ searchTerm: term });
    }
  }

  // ?when=…&tod=… (e.g. Saved's calendar "Find things to do" link) sets the
  // filter on arrival; after that the URL follows the filter, so the map's
  // address is shareable.
  const whenUrlReadyRef = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = whenFromParams(params.get('when'), params.get('tod'));
    if (fromUrl) when.setWhen(fromUrl);
    whenUrlReadyRef.current = true;
    // Mount-only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!whenUrlReadyRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const { when: w, tod } = whenParams;
    if (w) params.set('when', w);
    else params.delete('when');
    if (tod) params.set('tod', tod);
    else params.delete('tod');
    const query = params.toString();
    const next = `${window.location.pathname}${query ? `?${query}` : ''}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(window.history.state, '', next);
    }
    // whenKey captures whenParams.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whenKey]);

  // Opening a saved route: Saved → Routes links to /discover?route=<id>.
  // Read straight from the URL once on mount (useSearchParams would opt the
  // whole statically rendered page into client rendering), then the param
  // is dropped so a later reload doesn't re-open it over newer edits.
  const [routeLoadError, setRouteLoadError] = useState<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('route');
    if (!id) return;
    params.delete('route');
    const query = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    let cancelled = false;
    (async () => {
      try {
        const row = await getSavedRoute(getBrowserSupabase(), id);
        if (cancelled) return;
        if (!row || row.stops.length === 0) {
          setRouteLoadError('That saved route couldn’t be found.');
          return;
        }
        const routeMarket = marketForPoint(row.stops[0]) ?? market;
        loadRoutePlan({
          market: routeMarket,
          stops: row.stops,
          mode: row.mode,
          collapsed: true,
          savedRouteId: row.id,
          name: row.name,
        });
        if (routeMarket !== market) setMarket(routeMarket);
      } catch (err) {
        console.error('getSavedRoute failed', err);
        if (!cancelled) setRouteLoadError('Couldn’t open that saved route — try again.');
      }
    })();
    return () => {
      cancelled = true;
    };
    // Mount-only: the param is consumed on first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!routeLoadError) return;
    const timer = setTimeout(() => setRouteLoadError(null), 4000);
    return () => clearTimeout(timer);
  }, [routeLoadError]);

  // The planner closed (or switched cities) — drop a pending pin card.
  const planning = routePlan != null;
  if (!planning && routeCandidate) setRouteCandidate(null);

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

  // Plurals, synonyms and descriptions ("old clothes" → thrift shops) — see
  // packages/shared/src/search.ts.
  const searchExpansion = useMemo(() => expandQuery(searchTerm), [searchTerm]);
  const searchKey = `${searchTerm.trim()}|${market}|${when.serverKey}`;
  const currentHits = searchTerm.trim() && searchHits?.key === searchKey ? searchHits : null;

  const baseFilteredVenues = useMemo(() => {
    const searching = searchTerm.trim().length > 0;
    return venues.filter((venue) => {
      if (activeCategory && !venue.categories.includes(activeCategory)) return false;
      if (activeSubcategory && !venue.sub_categories.includes(activeSubcategory)) return false;
      if (
        searching &&
        !currentHits?.venueIds.has(venue.id) &&
        !matchesExpansion(
          `${venue.name} ${venue.neighborhood ?? ''} ${venue.city ?? ''}`,
          { categories: venue.categories, subCategories: venue.sub_categories },
          searchExpansion
        )
      ) {
        return false;
      }
      if (spatialFilter) {
        // Null-coordinate venues never plot on the map either (see
        // map-view.tsx's toFeatureCollection) — treating them as "not in
        // area" keeps what's filterable consistent with what's plottable.
        if (venue.latitude == null || venue.longitude == null) return false;
        if (!isWithinSpatialFilter({ lat: venue.latitude, lng: venue.longitude }, spatialFilter)) return false;
      }
      return true;
    });
  }, [venues, activeCategory, activeSubcategory, searchTerm, searchExpansion, currentHits, spatialFilter]);

  // "Events" mode narrows pins to venues currently hosting something nearby
  // — events don't have their own coordinates, a venue's location stands in
  // for its events, so this is the map-native reading of "just events".
  // "Featured" narrows pins to is_featured venues, the stars (featured
  // events are handled in eventPins below).
  // nearbyEvents comes back roughly windowed from the DB; this applies the
  // exact rule (all-day rows, time of day) — see @offmap/shared's when.ts.
  const timedNearbyEvents = useMemo(
    () => (when.active ? nearbyEvents.filter(when.matches) : nearbyEvents),
    [nearbyEvents, when.active, when.matches]
  );
  const eventVenueIds = useMemo(() => new Set(timedNearbyEvents.map((e) => e.venue_id)), [timedNearbyEvents]);
  // With a time picked, "All" narrows to what's on then, like "Events" —
  // a map of every place would bury the answer. "Places" still shows all.
  const venueKind = when.active && kindFilter === 'all' ? 'events' : kindFilter;
  const visibleVenues = useMemo(
    () =>
      venueKind === 'saves'
        ? [] // your saves draw as their own heart / flag pins (savedPins)
        : venueKind === 'events'
        ? baseFilteredVenues.filter((v) => eventVenueIds.has(v.id))
        : venueKind === 'featured'
          ? baseFilteredVenues.filter((v) => v.is_featured)
          : baseFilteredVenues,
    [venueKind, baseFilteredVenues, eventVenueIds]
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
  // searched for). While searching, both events and venue ids come from the
  // search_events / search_venues RPCs (stemming, synonyms, categories,
  // typos); pins also match client-side via matchesExpansion, which applies
  // the same unit rules instantly while the RPCs are in flight.
  // Search results don't depend on the map position, so panning while a
  // search is active reuses them instead of re-running both RPCs.
  const lastSearchKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const term = searchTerm.trim();
    if (term && lastSearchKeyRef.current === searchKey) {
      // Same results already loaded (e.g. the map just panned). Invalidate
      // any in-flight browse fetch so it can't overwrite them.
      fetchSeqRef.current++;
      setLoadingNearby(false);
      return;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      const seq = ++fetchSeqRef.current;
      setLoadingNearby(true);
      try {
        const supabase = getBrowserSupabase();
        let events: EventRow[];
        if (term) {
          const [matchedEvents, matchedVenueIds] = await Promise.all([
            searchEvents(supabase, searchExpansion, {
              limit: SEARCH_EVENTS_FETCH_LIMIT,
              market,
              window: when.server ?? undefined,
            }),
            searchVenueIds(supabase, searchExpansion, { limit: SEARCH_VENUES_FETCH_LIMIT, market }),
          ]);
          if (seq !== fetchSeqRef.current) return;
          events = matchedEvents;
          lastSearchKeyRef.current = searchKey;
          setSearchHits({
            key: searchKey,
            eventIds: new Set(matchedEvents.map((e) => e.id)),
            venueIds: new Set(matchedVenueIds),
          });
        } else if (mapCenter) {
          events = await getNearbyEvents(supabase, {
            lat: mapCenter.lat,
            lng: mapCenter.lng,
            radiusMeters: RADIUS_METERS,
            ...(when.server ? { startsAfter: when.server.startsAfter, endsBefore: when.server.endsBefore } : {}),
          });
        } else {
          events = [];
        }
        if (seq !== fetchSeqRef.current) return;
        if (!term) lastSearchKeyRef.current = null;
        setNearbyEvents(events);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        console.error('events fetch failed', err);
        lastSearchKeyRef.current = null;
        setNearbyEvents([]);
      } finally {
        if (seq === fetchSeqRef.current) setLoadingNearby(false);
      }
    }, MOVE_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchTerm, searchKey, searchExpansion, mapCenter, market, when.server]);

  async function fetchFocusEvents(ids: number[]) {
    setLoadingFocusEvents(true);
    try {
      const supabase = getBrowserSupabase();
      const events = await getEventsByVenueIds(supabase, ids, serverWindowRef.current ?? undefined);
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
    setPanelRevealSignal((n) => n + 1);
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

  // A new time pick re-lists the cluster / viewport being looked at.
  const focusVenueIdsRef = useRef(focusVenueIds);
  useEffect(() => {
    focusVenueIdsRef.current = focusVenueIds;
  }, [focusVenueIds]);
  const lastFocusWindowKeyRef = useRef(when.serverKey);
  useEffect(() => {
    if (lastFocusWindowKeyRef.current === when.serverKey) return;
    lastFocusWindowKeyRef.current = when.serverKey;
    if (focusVenueIdsRef.current) void fetchFocusEvents(focusVenueIdsRef.current);
  }, [when.serverKey]);

  function handleClearFocus() {
    setPanelMode('nearby');
    setFocusVenueIds(null);
    setFocusEvents([]);
  }

  // Pin clicks reach here through map-view's mount-once effect, which
  // captured this function on the first render — so it reads the route from
  // the store (and event pins from a ref), never from this render's closure.
  function handlePointClick(venue: VenueRow, originRect: DOMRect) {
    if (getDiscoverSession().route) {
      const stop = venueRouteStop(venue);
      if (stop) {
        router.prefetch(`/venue/${venue.id}`);
        setRouteCandidate({
          stop,
          title: venue.name,
          subtitle: venue.neighborhood ?? venue.address ?? null,
          href: `/venue/${venue.id}`,
        });
        return;
      }
    }
    router.prefetch(`/venue/${venue.id}`);
    // startExpand lives in PageTransitionProvider (mounted in the root
    // layout, above this page) rather than local state here — this
    // component and everything in it gets unmounted the instant router.push
    // below actually swaps the route, which would otherwise kill the
    // overlay's animation mid-flight regardless of its own timers.
    startExpand(venue, originRect);
    noteMapExit(`/venue/${venue.id}`);
    router.push(`/venue/${venue.id}`);
  }

  // "Saves" mode: your hearted and flagged places/events, under the same
  // search / category / drawn-area / route filters as everything else, in
  // the selected city only.
  const savesMode = kindFilter === 'saves';
  const savedItems = useSavedMapItems(savesMode);
  const visibleSaves = useMemo(() => {
    if (!savesMode) return { places: [], events: [] };
    const searching = searchTerm.trim().length > 0;
    function passes(
      point: { lat: number | null; lng: number | null },
      categories: string[],
      subCategories: string[],
      text: string
    ) {
      if (point.lat == null || point.lng == null) return false;
      if (marketForPoint({ lat: point.lat, lng: point.lng }) !== market) return false;
      if (activeCategory && !categories.includes(activeCategory)) return false;
      if (activeSubcategory && !subCategories.includes(activeSubcategory)) return false;
      if (spatialFilter && !isWithinSpatialFilter({ lat: point.lat, lng: point.lng }, spatialFilter)) return false;
      if (searching && !matchesExpansion(text, { categories, subCategories }, searchExpansion)) return false;
      return true;
    }
    return {
      places: savedItems.places.filter(({ venue }) =>
        passes(
          { lat: venue.latitude, lng: venue.longitude },
          venue.categories,
          venue.sub_categories,
          `${venue.name} ${venue.neighborhood ?? ''} ${venue.city ?? ''}`
        )
      ),
      events: savedItems.events.filter(({ event }) => {
        if (when.active && !when.matches(event)) return false;
        const venue = savedItems.venuesById.get(event.venue_id);
        return passes(
          { lat: venue?.latitude ?? null, lng: venue?.longitude ?? null },
          event.categories,
          event.sub_categories,
          `${event.title} ${venue?.name ?? ''} ${venue?.neighborhood ?? ''}`
        );
      }),
    };
  }, [savesMode, savedItems, searchTerm, searchExpansion, market, activeCategory, activeSubcategory, spatialFilter, when]);

  const savedPins: SavedMapPin[] = useMemo(() => {
    const pins: SavedMapPin[] = [];
    for (const { venue, status } of visibleSaves.places) {
      pins.push({ key: `venue:${venue.id}`, kind: 'venue', venue, status, lat: venue.latitude!, lng: venue.longitude! });
    }
    for (const { event, status } of visibleSaves.events) {
      const pin = buildEventPin(event, savedItems.venuesById.get(event.venue_id), { featured: false });
      if (pin) pins.push({ key: `event:${event.id}`, kind: 'event', pin, status, lat: pin.lat, lng: pin.lng });
    }
    return pins;
  }, [visibleSaves, savedItems.venuesById]);

  const { items: panelItems, dayCounts } = useMemo((): { items: NearbyPanelItem[]; dayCounts: Map<string, number> | null } => {
    const searching = searchTerm.trim().length > 0;
    const dayOf = (event: EventRow) => agendaDayKey(event, when.window, when.timeZone, when.now);

    // With a time picked (and events in the list), rows become an agenda:
    // events by day in start order, then shows on view, then places.
    // Without one, the list is as it always was.
    function assemble(
      places: NearbyPanelItem[],
      events: EventRow[],
      venuesLookup: Map<number, VenueRow>
    ): { items: NearbyPanelItem[]; dayCounts: Map<string, number> | null } {
      // A repeating listing is one row (its first date in view, with a
      // "Daily · through …" line). Saves aren't collapsed: each saved date
      // is its own pick.
      const collapse = (rows: EventRow[]) => (savesMode ? rows : collapseSeries(rows, rowSeriesKey));
      if (!when.active || kindFilter === 'places') {
        return { items: [...places, ...collapse(events).map((e) => buildEventItem(e, venuesLookup))], dayCounts: null };
      }
      const regular = events
        .filter((e) => !isExhibitionEvent(e))
        .sort((a, b) => a.start_time.localeCompare(b.start_time));
      // Day-strip counts keep every date: a daily series is on each day.
      const counts = new Map<string, number>();
      for (const e of regular) counts.set(dayOf(e), (counts.get(dayOf(e)) ?? 0) + 1);
      const shown = collapse(activeFocusDay ? regular.filter((e) => dayOf(e) === activeFocusDay) : regular);
      return {
        items: [
          ...shown.map((e) => ({
            ...buildEventItem(e, venuesLookup),
            group: formatDayHeading(dayOf(e), when.now, when.timeZone),
          })),
          ...collapse(events.filter(isExhibitionEvent)).map((e) => ({ ...buildEventItem(e, venuesLookup), group: 'On view' })),
          ...places.map((item) => ({ ...item, group: 'Places' })),
        ],
        dayCounts: counts,
      };
    }

    // Saves mode lists every visible save, nearest to the map center first
    // — regardless of cluster/viewport focus, since your saves aren't
    // clustered.
    if (savesMode) {
      const distance = (lat: number | null, lng: number | null) =>
        mapCenter && lat != null && lng != null ? haversineMeters(mapCenter, { lat, lng }) : Infinity;
      if (when.active) {
        const places = [...visibleSaves.places]
          .sort((a, b) => distance(a.venue.latitude, a.venue.longitude) - distance(b.venue.latitude, b.venue.longitude))
          .map(({ venue }) => buildPlaceItem(venue));
        return assemble(places, visibleSaves.events.map(({ event }) => event), savedItems.venuesById);
      }
      const rows = [
        ...visibleSaves.places.map(({ venue }) => ({ d: distance(venue.latitude, venue.longitude), item: buildPlaceItem(venue) })),
        ...visibleSaves.events.map(({ event }) => {
          const venue = savedItems.venuesById.get(event.venue_id);
          return { d: distance(venue?.latitude ?? null, venue?.longitude ?? null), item: buildEventItem(event, savedItems.venuesById) };
        }),
      ];
      return { items: rows.sort((a, b) => a.d - b.d).map((r) => r.item), dayCounts: null };
    }

    function matchesEvent(event: EventRow) {
      if (kindFilter === 'featured' && !event.is_featured) return false;
      if (activeCategory && !event.categories.includes(activeCategory)) return false;
      if (activeSubcategory && !event.sub_categories.includes(activeSubcategory)) return false;
      if (when.active && !when.matches(event)) return false;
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
      if (!searching) return true;
      if (currentHits?.eventIds.has(event.id)) return true;
      const venueName = venue?.name ?? '';
      return matchesExpansion(
        `${event.title} ${venueName}`,
        { categories: event.categories, subCategories: event.sub_categories },
        searchExpansion
      );
    }

    // "All" mixes both places and events together — used to only fall
    // through to events-only here (places never showed at all outside the
    // dedicated "Places" filter, which is why searching for a place like a
    // museum while on "All" came up empty). Kept consistent with the
    // cluster/viewport branch below, which already mixes both. With a time
    // picked, "All" lists what's on (its pins are narrowed the same way).
    function nearbyPlaces(): NearbyPanelItem[] {
      if (searching) {
        // Actively searching for something specific — nearest-to-map-center
        // ranking doesn't apply here (that's for passive "what's around me"
        // browsing). Capping to the 30 closest matches could silently drop
        // the very place being searched for if the map is centered
        // somewhere else and 30+ *other* matches happen to be closer.
        return visibleVenues.map(buildPlaceItem);
      }
      const withDistance = visibleVenues.map((v) => ({
        venue: v,
        distance:
          mapCenter && v.latitude != null && v.longitude != null
            ? haversineMeters(mapCenter, { lat: v.latitude, lng: v.longitude })
            : Infinity,
      }));
      withDistance.sort((a, b) => a.distance - b.distance);
      return withDistance.slice(0, NEARBY_PLACES_LIMIT).map(({ venue }) => buildPlaceItem(venue));
    }

    const listPlaces = kindFilter === 'places' || kindFilter === 'featured' || (kindFilter === 'all' && !when.active);

    if (panelMode === 'cluster' || panelMode === 'viewport') {
      const focusIdSet = new Set(focusVenueIds ?? []);
      const places = listPlaces ? visibleVenues.filter((v) => focusIdSet.has(v.id)).map(buildPlaceItem) : [];
      // focusEvents only covers events at the focused (pinned) venues. In
      // Featured mode those are featured venues, but a featured event can be
      // at any venue, so also pull in the featured events around the map
      // center (nearbyEvents), the same pool its star pin comes from.
      const eventPool =
        kindFilter === 'featured'
          ? [...focusEvents, ...timedNearbyEvents.filter((e) => !focusEvents.some((f) => f.id === e.id))]
          : focusEvents;
      const events = kindFilter !== 'places' ? eventPool.filter(matchesEvent) : [];
      return assemble(places, events, allVenuesById);
    }

    const places = listPlaces ? nearbyPlaces() : [];
    const events = kindFilter !== 'places' ? timedNearbyEvents.filter(matchesEvent) : [];
    return assemble(places, events, allVenuesById);
  }, [
    panelMode,
    focusVenueIds,
    focusEvents,
    visibleVenues,
    mapCenter,
    timedNearbyEvents,
    activeCategory,
    activeSubcategory,
    searchTerm,
    searchExpansion,
    currentHits,
    allVenuesById,
    kindFilter,
    spatialFilter,
    savesMode,
    visibleSaves,
    savedItems.venuesById,
    when,
    activeFocusDay,
  ]);

  // Multi-day picks ("This weekend", a date range): a chip per day with
  // how many events it has here, to jump the agenda to one day.
  const dayStripDays: DayStripDay[] | null = useMemo(() => {
    if (!when.window || !dayCounts) return null;
    const days = windowDays(when.window, when.timeZone, 31);
    if (days.length < 2) return null;
    return days.map((key) => ({
      key,
      weekday: WEEKDAY_SHORT[weekdayOf(key)],
      day: String(keyParts(key).day),
      count: dayCounts.get(key) ?? 0,
    }));
  }, [when.window, when.timeZone, dayCounts]);

  const baseLabel = savesMode
    ? 'Your saves'
    : panelMode === 'cluster'
      ? 'In this cluster'
      : panelMode === 'viewport'
        ? 'Visible on map'
        : kindFilter === 'places'
          ? 'Nearby places'
          : kindFilter === 'events'
            ? 'Nearby events'
            : kindFilter === 'featured'
              ? 'Featured nearby'
              : 'Nearby';
  const panelLabel = when.active ? `${baseLabel} · ${when.label}` : baseLabel;
  // Places resolve synchronously (client-side filter over the already-loaded
  // venues array) while events are fetched async — gated only on the async
  // flag, "Loading…" would keep hiding perfectly-ready place results for as
  // long as the events fetch takes. Only show it when there's genuinely
  // nothing to show yet; once anything is visible, new results (events
  // included) just appear in place rather than flashing a loading state.
  const panelLoading = savesMode
    ? panelItems.length === 0 && savedItems.loading
    : panelItems.length === 0 && (panelMode === 'nearby' ? kindFilter !== 'places' && loadingNearby : loadingFocusEvents);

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
  // they always get their own branded pin, even at a permanent venue. So
  // are featured (is_featured) events: they get their own star pin, drawn
  // on top of the venue's pin. In Featured mode only featured events get a
  // pin, and always the star (an organizer's custom pin is dropped there,
  // so that mode shows nothing but stars).
  const eventPins: EventPin[] = useMemo(() => {
    if (kindFilter === 'places' || kindFilter === 'saves') return [];
    const featuredOnly = kindFilter === 'featured';
    const pins: EventPin[] = [];
    const seen = new Set<number>();
    // One pin per repeating listing: N dates at one venue used to stack N
    // identical pins, and only the top one could be clicked.
    const seenSeries = new Set<string>();
    for (const event of timedNearbyEvents) {
      if (seen.has(event.id)) continue;
      if (event.series_key && seenSeries.has(event.series_key)) continue;
      const featured = event.is_featured === true;
      if (featuredOnly && !featured) continue;
      const pin = !featuredOnly && event.organizer_id ? organizerPinStyles.get(event.organizer_id) : undefined;
      if (!pin && !featured && venueIds.has(event.venue_id)) continue; // already shown as a permanent place pin
      const built = buildEventPin(event, allVenuesById.get(event.venue_id), { featured, pin });
      if (!built) continue;
      seen.add(event.id);
      if (event.series_key) seenSeries.add(event.series_key);
      pins.push(built);
    }
    return pins;
  }, [kindFilter, timedNearbyEvents, venueIds, allVenuesById, organizerPinStyles]);

  const eventPinsRef = useRef(eventPins);
  useEffect(() => {
    // Saved event pins open the same "Add to route" card while planning.
    eventPinsRef.current = [
      ...eventPins,
      ...savedPins.flatMap((p) => (p.kind === 'event' ? [p.pin] : [])),
    ];
  }, [eventPins, savedPins]);

  useAutoTour('discover');

  function handleEventPinClick(eventId: number) {
    const pin = getDiscoverSession().route ? eventPinsRef.current.find((p) => p.eventId === eventId) : undefined;
    if (pin) {
      router.prefetch(`/event/${eventId}`);
      setRouteCandidate({
        stop: {
          key: stopKeyForEvent(eventId),
          label: pin.title,
          sublabel: pin.preview.venueName ?? undefined,
          lat: pin.lat,
          lng: pin.lng,
          eventId,
        },
        title: pin.title,
        subtitle: [pin.preview.venueName, formatEventDateTime(pin.preview.startTime, pin.preview.endTime, pin.preview.kind)]
          .filter(Boolean)
          .join(' · '),
        href: `/event/${eventId}`,
      });
      return;
    }
    noteMapExit(`/event/${eventId}`);
    router.push(`/event/${eventId}`);
  }

  function handleAddCandidate() {
    if (!routeCandidate || !routePlan) return;
    addRouteStop(routeCandidate.stop, routePlan.market);
    setRouteCandidate(null);
  }


  function handleAddNearbyItem(item: NearbyPanelItem) {
    if (!item.routeStop || !routePlan) return;
    addRouteStop(item.routeStop, routePlan.market);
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
        savedPins={savedPins}
      />
      <MapFiltersOverlay
        searchTerm={searchTerm}
        onSearchChange={handleSearchChange}
        kindFilter={kindFilter}
        onKindChange={(kind: DiscoverKindFilter) => setFilters({ kindFilter: kind })}
        activeCategory={activeCategory}
        onCategoryChange={handleCategoryChange}
        subcategories={subcategoriesForCategory}
        activeSubcategory={activeSubcategory}
        onSubcategoryChange={(sub: string | null) => setFilters({ activeSubcategory: sub })}
      />
      <NearbyPanel
        icon={
          kindFilter === 'places' ? (
            <MapPinIcon weight="regular" size={16} />
          ) : savesMode ? (
            <HeartIcon weight="regular" size={16} />
          ) : kindFilter === 'featured' ? (
            <StarIcon weight="regular" size={16} />
          ) : (
            <MapTrifoldIcon weight="regular" size={16} />
          )
        }
        label={panelLabel}
        items={panelItems}
        loading={panelLoading}
        emptyTitle={
          savesMode
            ? savedItems.signedIn
              ? 'No saves here'
              : 'Sign in to see your saves'
            : kindFilter === 'places'
            ? 'No places match here'
            : when.active
              ? `Nothing on here · ${when.label}`
            : kindFilter === 'events'
              ? 'No upcoming events here'
              : kindFilter === 'featured'
                ? 'Nothing featured here'
                : 'Nothing matches here'
        }
        emptySubtitle={
          savesMode
            ? savedItems.signedIn
              ? 'Heart events and places, or plant a flag where you\'ve been, and they show up here.'
              : 'Your hearts and flags show up here once you\'re signed in.'
            : kindFilter === 'places'
              ? 'Try a different filter or search.'
              : when.active
                ? 'Try another time, or pan the map to look somewhere else.'
                : 'Pan or zoom the map to look somewhere else.'
        }
        onClear={panelMode !== 'nearby' && !savesMode ? handleClearFocus : undefined}
        revealSignal={panelRevealSignal}
        onAddToRoute={routePlan ? handleAddNearbyItem : undefined}
        routeStopKeys={routeStopKeys}
        hiddenOnPhone={routePlan != null && !routePlan.collapsed}
        dayStrip={
          dayStripDays
            ? {
                days: dayStripDays,
                active: activeFocusDay,
                onSelect: (key) => setFocusDay(key ? { key, whenKey } : null),
              }
            : undefined
        }
      />
      {routeCandidate ? (
        <RouteStopCard
          candidate={routeCandidate}
          inRoute={routeStopKeys.has(routeCandidate.stop.key)}
          onAdd={handleAddCandidate}
          onViewDetails={() => {
            noteMapExit(routeCandidate.href);
            router.push(routeCandidate.href);
          }}
          onDismiss={() => setRouteCandidate(null)}
        />
      ) : null}
      {routeLoadError ? (
        <p className={styles.toast} role="status">
          {routeLoadError}
        </p>
      ) : null}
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
