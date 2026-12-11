'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRightIcon, HeartIcon, MagnifyingGlassIcon, MapPinPlusIcon, PathIcon } from '@phosphor-icons/react/ssr';

import {
  deleteSavedRoute,
  getBeenEventIds,
  getBeenVenueIds,
  getEventsByIds,
  getEventsByVenueIds,
  getSavedEventEntries,
  getSavedRoutes,
  getSavedVenueEntries,
  getVenuesByIds,
} from '@offmap/db';
import type { SavedRouteRow, SavedRouteStop, VenueRow } from '@offmap/db';
import { toOffmapEventWithCommunityPhoto, type OffmapEvent } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { useBeenIds } from '@/lib/been';
import { MAX_ROUTE_STOPS, loadRoutePlan, startRoutePlan, stopKeyForEvent, stopKeyForVenue } from '@/lib/discover-session';
import { useGoing } from '@/lib/going';
import { useMarket, useMarketConfig } from '@/lib/market-context';
import { useNow } from '@/lib/use-when';
import { marketForPoint } from '@/lib/market-for-point';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { EmptyState } from '@/components/ui/empty-state';
import { EventCard } from '@/components/home/event-card';
import { PlaceCard } from '@/components/home/place-card';
import { PastEventRow } from './past-event-row';
import { RouteCard } from './route-card';
import { SavedCalendar } from './saved-calendar';
import { SavedHero } from './saved-hero';
import { SavedToolbar } from './saved-toolbar';
import { SectionHead } from './section-head';
import { SelectableCard } from './selectable-card';
import {
  TIME_GROUP_LABEL,
  eventMatches,
  groupEventsByTime,
  neighborhoodCounts,
  placeMatches,
  routeMatches,
  sortEvents,
  sortPlaces,
  type SavedEvent,
  type SavedPlace,
  type SortKey,
} from './saved-filters';
import styles from './saved-experience.module.css';

type KindFilter = 'all' | 'events' | 'places' | 'routes' | 'calendar';

const KIND_ITEMS = [
  { key: 'all', label: 'All' },
  { key: 'events', label: 'Events' },
  { key: 'places', label: 'Places' },
  { key: 'routes', label: 'Routes' },
  { key: 'calendar', label: 'Calendar' },
];

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const HAPPENING_LIMIT = 12;
const PAST_PREVIEW = 4;
const FLAGS_PREVIEW = 10;

function isKindFilter(value: string | null): value is KindFilter {
  return KIND_ITEMS.some((item) => item.key === value);
}

/** Up to `limit` events, taking one venue at a time so a museum with 30
 * shows on doesn't crowd out the bar with one gig. */
function roundRobinByVenue(events: OffmapEvent[], limit: number): OffmapEvent[] {
  const byVenue = new Map<number, OffmapEvent[]>();
  for (const event of events) {
    const list = byVenue.get(event.venue.id) ?? [];
    list.push(event);
    byVenue.set(event.venue.id, list);
  }
  const queues = [...byVenue.values()];
  const out: OffmapEvent[] = [];
  for (let i = 0; out.length < limit; i++) {
    let took = false;
    for (const queue of queues) {
      if (queue[i]) {
        out.push(queue[i]);
        took = true;
        if (out.length >= limit) break;
      }
    }
    if (!took) break;
  }
  return out;
}

export function SavedExperience() {
  const { user } = useAuth();
  const router = useRouter();
  const { market, setMarket } = useMarket();
  const beenIds = useBeenIds(user?.id ?? null);
  const going = useGoing(user?.id ?? null);

  const [kind, setKind] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('recent');
  const [hood, setHood] = useState<string | null>(null);
  const [showAllPast, setShowAllPast] = useState(false);
  const [showAllFlags, setShowAllFlags] = useState(false);

  const [events, setEvents] = useState<SavedEvent[]>([]);
  const [places, setPlaces] = useState<SavedPlace[]>([]);
  const [routes, setRoutes] = useState<SavedRouteRow[]>([]);
  const [happening, setHappening] = useState<OffmapEvent[]>([]);
  // Every not-saved event at saved places (happening is a sample of it) —
  // the calendar marks the days something's on there.
  const [placeEvents, setPlaceEvents] = useState<OffmapEvent[]>([]);
  const { timezone } = useMarketConfig();
  const now = useNow();
  // Everything you'd planted a flag on when the page loaded — saved or not,
  // so un-hearting something you went to doesn't take it off your flags.
  const [flaggedEvents, setFlaggedEvents] = useState<OffmapEvent[]>([]);
  const [flaggedPlaces, setFlaggedPlaces] = useState<VenueRow[]>([]);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);

  // "Plot a route from saves": picks are stop keys in the order tapped,
  // which becomes the route's stop order.
  const [picking, setPicking] = useState(false);
  const [picks, setPicks] = useState<string[]>([]);

  // /saved?kind=routes (the route planner's "Saved → Routes" link) opens on
  // that tab. Read once from the URL on mount.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('kind');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot sync from the URL
    if (isKindFilter(fromUrl)) setKind(fromUrl);
  }, []);

  useEffect(() => {
    if (!user) {
      // Resets state when there's no signed-in user (e.g. the brief window
      // before AuthProvider resolves, or a sign-out while this page is
      // open) — a one-shot sync with external auth state.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEvents([]);
      setPlaces([]);
      setRoutes([]);
      setHappening([]);
      setPlaceEvents([]);
      setFlaggedEvents([]);
      setFlaggedPlaces([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function load() {
      const supabase = getBrowserSupabase();
      let venueIds: number[] = [];
      let savedEventIds = new Set<number>();
      try {
        const [eventEntries, venueEntries, routeRows, beenEventIds, beenVenueIds] = await Promise.all([
          getSavedEventEntries(supabase, user!.id),
          getSavedVenueEntries(supabase, user!.id),
          // Routes / flags failing shouldn't hide saved events and places.
          getSavedRoutes(supabase).catch((err) => {
            console.error('failed to load saved routes', err);
            return [] as SavedRouteRow[];
          }),
          getBeenEventIds(supabase, user!.id).catch((err) => {
            console.error('failed to load been events', err);
            return [] as number[];
          }),
          getBeenVenueIds(supabase, user!.id).catch((err) => {
            console.error('failed to load been places', err);
            return [] as number[];
          }),
        ]);
        venueIds = venueEntries.map((entry) => entry.id);
        savedEventIds = new Set(eventEntries.map((entry) => entry.id));
        const savedVenueIds = new Set(venueIds);
        // One fetch per table covers saved and flagged rows alike.
        const allEventIds = [...new Set([...savedEventIds, ...beenEventIds])];
        const allVenueIds = [...new Set([...venueIds, ...beenVenueIds])];
        const [eventRows, venueRows] = await Promise.all([
          getEventsByIds(supabase, allEventIds),
          getVenuesByIds(supabase, allVenueIds),
        ]);
        if (cancelled) return;
        const eventSavedAt = new Map(eventEntries.map((entry) => [entry.id, entry.savedAt]));
        const venueSavedAt = new Map(venueEntries.map((entry) => [entry.id, entry.savedAt]));
        const offmapEvents = eventRows.map((row) => toOffmapEventWithCommunityPhoto(row, SUPABASE_URL));
        const beenEventSet = new Set(beenEventIds);
        const beenVenueSet = new Set(beenVenueIds);
        setEvents(
          offmapEvents
            .filter((event) => savedEventIds.has(event.id))
            .map((event) => ({ ...event, savedAt: eventSavedAt.get(event.id) ?? '' }))
        );
        setPlaces(
          venueRows.filter((row) => savedVenueIds.has(row.id)).map((row) => ({ ...row, savedAt: venueSavedAt.get(row.id) ?? '' }))
        );
        setFlaggedEvents(offmapEvents.filter((event) => beenEventSet.has(event.id)));
        setFlaggedPlaces(venueRows.filter((row) => beenVenueSet.has(row.id)));
        setRoutes(routeRows);
        setLoadedAt(new Date());
      } catch (err) {
        console.error('failed to load saved items', err);
        if (!cancelled) {
          setEvents([]);
          setPlaces([]);
          setRoutes([]);
          setFlaggedEvents([]);
          setFlaggedPlaces([]);
          setLoadedAt(new Date());
        }
      } finally {
        if (!cancelled) setLoading(false);
      }

      // Secondary: what's on at saved places. Loads after the page is up so
      // it never holds the main content back.
      if (cancelled || venueIds.length === 0) return;
      try {
        const rows = await getEventsByVenueIds(supabase, venueIds);
        if (cancelled) return;
        const fresh = rows.filter((row) => !savedEventIds.has(row.id)).map((row) => toOffmapEventWithCommunityPhoto(row, SUPABASE_URL));
        setHappening(roundRobinByVenue(fresh, HAPPENING_LIMIT));
        setPlaceEvents(fresh);
      } catch (err) {
        console.error('failed to load events at saved places', err);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Escape leaves picking mode.
  useEffect(() => {
    if (!picking) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setPicking(false);
        setPicks([]);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking]);

  // --- derived ------------------------------------------------------------

  const neighborhoods = useMemo(() => neighborhoodCounts(events, places), [events, places]);
  const filteredEvents = useMemo(
    () => sortEvents(events.filter((e) => eventMatches(e, query, hood)), sort),
    [events, query, hood, sort]
  );
  const groups = useMemo(
    () => (loadedAt ? groupEventsByTime(filteredEvents, loadedAt, timezone) : { upcoming: [], past: [] }),
    [filteredEvents, loadedAt, timezone]
  );
  const filteredPlaces = useMemo(
    () => sortPlaces(places.filter((p) => placeMatches(p, query, hood)), sort),
    [places, query, hood, sort]
  );
  const filteredRoutes = useMemo(() => {
    const list = routes.filter((r) => routeMatches(r, query, hood));
    return sort === 'az' ? [...list].sort((a, b) => a.name.localeCompare(b.name)) : list;
  }, [routes, query, hood, sort]);
  const filteredHappening = useMemo(() => happening.filter((e) => eventMatches(e, query, hood)), [happening, query, hood]);
  const filteredPlaceEvents = useMemo(() => {
    const saved = new Set(events.map((e) => e.id));
    return placeEvents.filter((e) => !saved.has(e.id) && eventMatches(e, query, hood));
  }, [placeEvents, events, query, hood]);

  const stopsByKey = useMemo(() => {
    const map = new Map<string, SavedRouteStop>();
    for (const event of events) {
      const { venue } = event;
      if (venue.latitude == null || venue.longitude == null) continue;
      map.set(stopKeyForEvent(event.id), {
        key: stopKeyForEvent(event.id),
        label: event.title,
        sublabel: venue.name,
        lat: venue.latitude,
        lng: venue.longitude,
        venueId: venue.id,
        eventId: event.id,
      });
    }
    for (const place of places) {
      if (place.latitude == null || place.longitude == null) continue;
      map.set(stopKeyForVenue(place.id), {
        key: stopKeyForVenue(place.id),
        label: place.name,
        sublabel: place.neighborhood ?? place.address ?? undefined,
        lat: place.latitude,
        lng: place.longitude,
        venueId: place.id,
      });
    }
    return map;
  }, [events, places]);

  // Flags planted: what was flagged at load plus anything flagged since
  // (from a saved card or the happening rail), following the live been
  // cache so planting / pulling a flag here updates the section at once.
  const flags = useMemo(() => {
    const eventPool = new Map<number, OffmapEvent>();
    for (const event of [...flaggedEvents, ...events, ...happening]) if (!eventPool.has(event.id)) eventPool.set(event.id, event);
    const placePool = new Map<number, VenueRow>();
    for (const place of [...flaggedPlaces, ...places]) if (!placePool.has(place.id)) placePool.set(place.id, place);
    const flagPlaces = [...placePool.values()]
      .filter((p) => beenIds.venues.has(p.id) && placeMatches(p, query, hood))
      .sort((a, b) => a.name.localeCompare(b.name));
    const flagEvents = [...eventPool.values()]
      .filter((e) => beenIds.events.has(e.id) && eventMatches(e, query, hood))
      // Most recent first — the night out you just had at the top.
      .sort((a, b) => b.startTime.localeCompare(a.startTime));
    return { places: flagPlaces, events: flagEvents };
  }, [flaggedEvents, flaggedPlaces, events, places, happening, beenIds, query, hood]);

  const filtering = query.trim() !== '' || hood != null;
  const upcomingCount = groups.upcoming.reduce((sum, g) => sum + g.events.length, 0);
  const flagCount = beenIds.events.size + beenIds.venues.size;

  const showRoutes = kind === 'all' || kind === 'routes';
  const showUpcoming = (kind === 'all' || kind === 'events') && upcomingCount > 0;
  const showPlaces = (kind === 'all' || kind === 'places') && filteredPlaces.length > 0;
  const showHappening = (kind === 'all' || kind === 'places') && filteredHappening.length > 0;
  const showPast = (kind === 'all' || kind === 'events') && groups.past.length > 0;
  const visibleFlags =
    kind === 'all'
      ? [...flags.places.map((p) => ({ kind: 'place' as const, place: p })), ...flags.events.map((e) => ({ kind: 'event' as const, event: e }))]
      : kind === 'places'
        ? flags.places.map((p) => ({ kind: 'place' as const, place: p }))
        : kind === 'events'
          ? flags.events.map((e) => ({ kind: 'event' as const, event: e }))
          : [];
  const showFlags = visibleFlags.length > 0;
  const nothingSaved =
    events.length === 0 && places.length === 0 && routes.length === 0 && flaggedEvents.length === 0 && flaggedPlaces.length === 0;
  const routesVisible = showRoutes && (filteredRoutes.length > 0 || (!filtering && kind === 'routes'));
  const nothingShown = !routesVisible && !showUpcoming && !showPlaces && !showHappening && !showPast && !showFlags;

  // --- actions ------------------------------------------------------------

  function dropEvent(id: number, saved: boolean) {
    if (saved) return;
    setEvents((prev) => prev.filter((event) => event.id !== id));
    setPicks((prev) => prev.filter((key) => key !== stopKeyForEvent(id)));
  }

  function dropPlace(id: number, saved: boolean) {
    if (saved) return;
    setPlaces((prev) => prev.filter((venue) => venue.id !== id));
    setPicks((prev) => prev.filter((key) => key !== stopKeyForVenue(id)));
  }

  // Hearting something from "Happening at your places" moves it up into
  // your saved events.
  function keepHappening(event: OffmapEvent, saved: boolean) {
    if (!saved) return;
    setHappening((prev) => prev.filter((e) => e.id !== event.id));
    setEvents((prev) => [...prev, { ...event, savedAt: new Date().toISOString() }]);
  }

  // Hearting / un-hearting from the flags section keeps the saved lists in
  // step without dropping the card (it stays while its flag is planted).
  function flaggedEventSaveChange(event: OffmapEvent, saved: boolean) {
    if (!saved) return dropEvent(event.id, false);
    setEvents((prev) => (prev.some((e) => e.id === event.id) ? prev : [...prev, { ...event, savedAt: new Date().toISOString() }]));
  }

  function flaggedPlaceSaveChange(place: VenueRow, saved: boolean) {
    if (!saved) return dropPlace(place.id, false);
    setPlaces((prev) => (prev.some((p) => p.id === place.id) ? prev : [...prev, { ...place, savedAt: new Date().toISOString() }]));
  }

  async function handleRouteDelete(id: string) {
    await deleteSavedRoute(getBrowserSupabase(), id);
    setRoutes((prev) => prev.filter((route) => route.id !== id));
  }

  function stopPicking() {
    setPicking(false);
    setPicks([]);
  }

  function startPicking() {
    if (stopsByKey.size === 0) {
      // Nothing with a map location to pick — go plan from scratch.
      startRoutePlan(market);
      router.push('/discover');
      return;
    }
    if (kind === 'routes' || kind === 'calendar') setKind('all');
    setPicking(true);
    requestAnimationFrame(() => {
      document.getElementById('saved-pickable')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function togglePick(key: string) {
    setPicks((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key);
      if (prev.length >= MAX_ROUTE_STOPS) return prev;
      return [...prev, key];
    });
  }

  function plotPicks() {
    const stops = picks.map((key) => stopsByKey.get(key)).filter((s): s is SavedRouteStop => s != null);
    if (stops.length < 2) return;
    const routeMarket = marketForPoint(stops[0]) ?? market;
    loadRoutePlan({ market: routeMarket, stops, mode: 'walking', collapsed: false, savedRouteId: null, name: null });
    if (routeMarket !== market) setMarket(routeMarket);
    router.push('/discover');
  }

  function clearFilters() {
    setQuery('');
    setHood(null);
  }

  // --- render helpers -----------------------------------------------------

  function goingNote(event: OffmapEvent) {
    const count = event.goingCount + (going.countDelta.get(event.id) ?? 0);
    const youre = going.ids.has(event.id);
    if (!youre && count <= 0) return null;
    return (
      <>
        {youre ? <span className={styles.youGoing}>You&apos;re going</span> : null}
        {youre && count > 1 ? ' · ' : null}
        {count > (youre ? 1 : 0) ? `${count} going` : null}
      </>
    );
  }

  function pickable(key: string, label: string, child: React.ReactNode) {
    const index = picks.indexOf(key);
    const canPick = stopsByKey.has(key) && (index >= 0 || picks.length < MAX_ROUTE_STOPS);
    return (
      <SelectableCard
        key={key}
        selecting={picking}
        selected={index >= 0}
        order={index >= 0 ? index + 1 : undefined}
        disabled={!canPick}
        label={label}
        onToggle={() => togglePick(key)}
      >
        {child}
      </SelectableCard>
    );
  }

  function renderEvent(event: SavedEvent) {
    return pickable(
      stopKeyForEvent(event.id),
      event.title,
      <EventCard event={event} note={goingNote(event)} onFavoriteChange={(saved) => dropEvent(event.id, saved)} />
    );
  }

  const newRouteTile = (
    <button type="button" className={styles.newRoute} onClick={startPicking}>
      <span className={styles.newRouteIcon}>
        <MapPinPlusIcon weight="duotone" size={26} />
      </span>
      <span className={styles.newRouteTitle}>Plot a new route</span>
      <span className={styles.newRouteText}>Pick a few saves and we&apos;ll string them into a walk.</span>
    </button>
  );

  // --- render -------------------------------------------------------------

  return (
    <div className={picking ? styles.pickingPage : undefined}>
      <SavedHero
        saved={events.length + places.length}
        neighborhoods={neighborhoods.length}
        routes={routes.length}
        flags={flagCount}
        picking={picking}
        onPlot={picking ? stopPicking : startPicking}
      />

      <SavedToolbar
        kindItems={KIND_ITEMS}
        kind={kind}
        onKindChange={(key) => setKind(key as KindFilter)}
        query={query}
        onQueryChange={setQuery}
        sort={sort}
        onSortChange={setSort}
        neighborhoods={neighborhoods}
        hood={hood}
        onHoodChange={setHood}
      />

      {loading ? (
        <SavedSkeleton />
      ) : nothingSaved ? (
        <div className={styles.firstRun}>
          <EmptyState
            icon={<HeartIcon weight="duotone" size={34} />}
            title="Nothing kept yet"
            subtitle="Heart a show, a shop or a park you'd tell a friend about — it lands here, ready to plan around."
          />
          <div className={styles.firstRunLinks}>
            <Link href="/" className={styles.pillLink}>
              See what&apos;s on <ArrowRightIcon weight="bold" size={13} />
            </Link>
            <Link href="/discover" className={styles.pillLinkGhost}>
              Wander the map
            </Link>
          </div>
        </div>
      ) : kind === 'calendar' ? (
        <SavedCalendar
          events={filteredEvents}
          placeEvents={filteredPlaceEvents}
          goingIds={going.ids}
          timeZone={timezone}
          now={now}
          renderEvent={renderEvent}
          renderPlaceEvent={(event) => (
            <EventCard
              key={event.id}
              event={event}
              note={goingNote(event)}
              onFavoriteChange={(saved) => keepHappening(event, saved)}
            />
          )}
        />
      ) : (
        <>
          {routesVisible ? (
            <section className={styles.section} aria-labelledby="saved-routes">
              <SectionHead
                id="saved-routes"
                title="Your routes"
                count={filteredRoutes.length}
                action={kind === 'all' && filteredRoutes.length > 2 ? { label: 'See all', onClick: () => setKind('routes') } : undefined}
              />
              {filteredRoutes.length === 0 ? (
                <div className={styles.routeGrid}>{newRouteTile}</div>
              ) : (
                <div className={kind === 'routes' ? styles.routeGrid : styles.routeRail}>
                  {filteredRoutes.map((route) => (
                    <RouteCard key={route.id} route={route} onDelete={handleRouteDelete} />
                  ))}
                  {filtering ? null : newRouteTile}
                </div>
              )}
            </section>
          ) : kind === 'all' && routes.length === 0 && !filtering ? (
            <button type="button" className={styles.routeInvite} onClick={startPicking}>
              <PathIcon weight="duotone" size={20} />
              <span>
                <strong>No routes yet.</strong> Pick a few saves and plot an evening around them.
              </span>
              <ArrowRightIcon weight="bold" size={14} />
            </button>
          ) : null}

          <div id="saved-pickable" className={styles.anchor} />

          {showUpcoming ? (
            <section className={styles.section} aria-labelledby="saved-upcoming">
              <SectionHead id="saved-upcoming" title="Coming up" count={upcomingCount} />
              <div className={styles.groups}>
                {groups.upcoming.map((group) => (
                  <div key={group.key} className={styles.group}>
                    <p className={`${styles.groupLabel} ${styles[`group_${group.key}`]}`}>
                      {TIME_GROUP_LABEL[group.key]}
                      <span className={styles.groupCount}>{group.events.length}</span>
                    </p>
                    <div className={styles.grid}>{group.events.map(renderEvent)}</div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {showPlaces ? (
            <section className={styles.section} aria-labelledby="saved-places">
              <SectionHead id="saved-places" title="Places" count={filteredPlaces.length} />
              <div className={styles.grid}>
                {filteredPlaces.map((venue) =>
                  pickable(
                    stopKeyForVenue(venue.id),
                    venue.name,
                    <PlaceCard venue={venue} onFavoriteChange={(saved) => dropPlace(venue.id, saved)} />
                  )
                )}
              </div>
            </section>
          ) : null}

          {showHappening && !picking ? (
            <section className={styles.section} aria-labelledby="saved-happening">
              <SectionHead
                id="saved-happening"
                title="Happening at your places"
                subtitle="Coming up at spots you've saved. Heart one to keep it."
              />
              <div className={styles.rail}>
                {filteredHappening.map((event) => (
                  <EventCard
                    key={event.id}
                    event={event}
                    note={goingNote(event)}
                    onFavoriteChange={(saved) => keepHappening(event, saved)}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {showPast && !picking ? (
            <section className={styles.section} aria-labelledby="saved-past">
              <SectionHead
                id="saved-past"
                title="Did you make it?"
                count={groups.past.length}
                subtitle="These have wrapped. Plant a flag on the ones you went to — it counts toward your explorer level."
              />
              <ul className={styles.pastList}>
                {(showAllPast ? groups.past : groups.past.slice(0, PAST_PREVIEW)).map((event) => (
                  <PastEventRow
                    key={event.id}
                    event={event}
                    been={beenIds.events.has(event.id)}
                    onFavoriteChange={(saved) => dropEvent(event.id, saved)}
                  />
                ))}
              </ul>
              {groups.past.length > PAST_PREVIEW ? (
                <button type="button" className={styles.moreButton} onClick={() => setShowAllPast((v) => !v)}>
                  {showAllPast ? 'Show fewer' : `Show ${groups.past.length - PAST_PREVIEW} more`}
                </button>
              ) : null}
            </section>
          ) : null}

          {showFlags && !picking ? (
            <section id="saved-flags" className={`${styles.section} ${styles.flagsSection}`} aria-labelledby="saved-flags-title">
              <SectionHead
                id="saved-flags-title"
                title="Flags planted"
                count={visibleFlags.length}
                subtitle="Everywhere you've been — the spots you made it to and the nights you showed up for."
              />
              <div className={styles.grid}>
                {(showAllFlags ? visibleFlags : visibleFlags.slice(0, FLAGS_PREVIEW)).map((item) =>
                  item.kind === 'place' ? (
                    <PlaceCard
                      key={`venue:${item.place.id}`}
                      venue={item.place}
                      onFavoriteChange={(saved) => flaggedPlaceSaveChange(item.place, saved)}
                    />
                  ) : (
                    <EventCard
                      key={`event:${item.event.id}`}
                      event={item.event}
                      onFavoriteChange={(saved) => flaggedEventSaveChange(item.event, saved)}
                    />
                  )
                )}
              </div>
              {visibleFlags.length > FLAGS_PREVIEW ? (
                <button type="button" className={styles.moreButton} onClick={() => setShowAllFlags((v) => !v)}>
                  {showAllFlags ? 'Show fewer' : `Show ${visibleFlags.length - FLAGS_PREVIEW} more`}
                </button>
              ) : null}
            </section>
          ) : null}

          {nothingShown ? (
            filtering ? (
              <div className={styles.noMatch}>
                <EmptyState
                  icon={<MagnifyingGlassIcon weight="duotone" size={32} />}
                  title={query.trim() ? `Nothing matches “${query.trim()}”` : `Nothing saved in ${hood}`}
                  subtitle="Try another word or neighborhood."
                />
                <button type="button" className={styles.pillLinkGhost} onClick={clearFilters}>
                  Clear filters
                </button>
              </div>
            ) : kind === 'events' ? (
              <EmptyState
                icon={<HeartIcon weight="duotone" size={32} />}
                title="No saved events"
                subtitle="Heart a show, talk or market and it'll wait for you here."
              />
            ) : kind === 'places' ? (
              <EmptyState
                icon={<HeartIcon weight="duotone" size={32} />}
                title="No saved places"
                subtitle="Heart a bar, bookshop or gallery to keep tabs on what's on there."
              />
            ) : null
          ) : null}
        </>
      )}

      {picking ? (
        <div className={styles.pickBar} role="region" aria-label="Route picker">
          <span className={styles.pickDots} aria-hidden>
            {Array.from({ length: Math.max(picks.length, 2) }).map((_, i) => (
              <span key={i} className={i < picks.length ? styles.pickDotOn : styles.pickDot}>
                {i + 1}
              </span>
            ))}
          </span>
          <span className={styles.pickText} aria-live="polite">
            {picks.length === 0
              ? 'Tap saves to add stops'
              : picks.length === 1
                ? 'Pick one more stop'
                : picks.length >= MAX_ROUTE_STOPS
                  ? `${picks.length} stops — that's the max`
                  : `${picks.length} stops picked`}
          </span>
          <button type="button" className={styles.pickCancel} onClick={stopPicking}>
            Cancel
          </button>
          <button type="button" className={styles.pickGo} disabled={picks.length < 2} onClick={plotPicks}>
            Plot route <ArrowRightIcon weight="bold" size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function SavedSkeleton() {
  return (
    <div className={styles.skeletonWrap} aria-busy="true" aria-label="Loading your saves">
      <div className={styles.skeletonHead} />
      <div className={styles.routeRail}>
        {[0, 1, 2].map((i) => (
          <div key={i} className={`${styles.skeleton} ${styles.skeletonRoute}`} />
        ))}
      </div>
      <div className={styles.skeletonHead} />
      <div className={styles.grid}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className={`${styles.skeleton} ${styles.skeletonCard}`} />
        ))}
      </div>
    </div>
  );
}
