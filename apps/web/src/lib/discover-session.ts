'use client';

// The Discover map's "where was I" state: camera per city, filters, the
// drawn area and the route being planned. /discover unmounts on every pin
// tap (router.push to /venue or /event), and its own component state goes
// with it — this module-level store outlives the page, so swiping back (or
// opening Discover again from the header) puts the map back exactly as it
// was. Mirrored to sessionStorage so a reload in the same tab keeps it too;
// a new tab starts fresh.
//
// Same module-cache + useSyncExternalStore pattern as lib/saved.ts. The
// server snapshot is always DEFAULT_SESSION, so SSR and hydration agree;
// React re-renders with the restored session right after hydrating.

import { useSyncExternalStore } from 'react';
import type { SavedRouteStop } from '@offmap/db';
import { ANY_TIME, type MarketSlug, type OffmapCategory, type WhenFilter } from '@offmap/shared';

import type { DiscoverKindFilter } from '@/components/discover/map-filters-overlay';
import type { DirectionsRoute, TravelMode } from './directions';

export type MapViewport = { center: [number, number]; zoom: number; bearing: number; pitch: number };

export type DiscoverFilters = {
  searchTerm: string;
  kindFilter: DiscoverKindFilter;
  activeCategory: OffmapCategory | null;
  activeSubcategory: string | null;
  /** The "When" filter — shared with Home, so a pick there carries over. */
  when: WhenFilter;
};

/** One stop. `key` is its stable identity: `venue:<id>`, `event:<id>`, or
 * a geocoder/dropped-pin id. Same shape saved_routes.stops stores. */
export type RouteStop = SavedRouteStop;

export type RoutePlan = {
  market: MarketSlug;
  stops: RouteStop[];
  mode: TravelMode;
  /** Last directions result, valid for `routesKey`. Never persisted to
   * sessionStorage (geometry is large) — after a reload the key no longer
   * matches and the route is simply fetched again. */
  routes: DirectionsRoute[] | null;
  routesKey: string | null;
  selectedRouteId: string | null;
  /** Mobile sheet / desktop panel folded down to its one-line summary. */
  collapsed: boolean;
  /** Set when opened from (or saved to) Saved → Routes; Save then updates. */
  savedRouteId: string | null;
  name: string | null;
  /** Ask the map to frame every stop once (set when a saved route opens). */
  fitPending?: boolean;
  /** The "Add to route" bar on venue/event pages was swiped away. The plan
   * itself stays; the bar comes back once the planner is open on the map
   * again (RoutePlannerPanel calls showRouteBar on mount). */
  barHidden?: boolean;
};

export type DrawnArea = { market: MarketSlug; ring: { lat: number; lng: number }[] };

export type DiscoverSession = {
  viewports: Partial<Record<MarketSlug, MapViewport>>;
  filters: DiscoverFilters;
  /** The draw tool's settled shape. Mutually exclusive with `route`. */
  drawn: DrawnArea | null;
  /** A route being planned (planner open), with or without directions yet. */
  route: RoutePlan | null;
};

export const MAX_ROUTE_STOPS = 10;

const STORAGE_KEY = 'offmap-discover-session';
const PERSIST_DELAY_MS = 250;

const DEFAULT_FILTERS: DiscoverFilters = {
  searchTerm: '',
  kindFilter: 'all',
  activeCategory: null,
  activeSubcategory: null,
  when: ANY_TIME,
};

const DEFAULT_SESSION: DiscoverSession = { viewports: {}, filters: DEFAULT_FILTERS, drawn: null, route: null };

let state: DiscoverSession | null = null; // null = not read from sessionStorage yet
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function load(): DiscoverSession {
  if (typeof window === 'undefined') return DEFAULT_SESSION;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SESSION;
    const parsed = JSON.parse(raw) as Partial<DiscoverSession>;
    return {
      viewports: parsed.viewports ?? {},
      filters: { ...DEFAULT_FILTERS, ...parsed.filters },
      drawn: parsed.drawn ?? null,
      route: parsed.route ? { ...parsed.route, routes: null, routesKey: null } : null,
    };
  } catch {
    return DEFAULT_SESSION;
  }
}

function persist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!state) return;
    const { route } = state;
    const stored: DiscoverSession = { ...state, route: route ? { ...route, routes: null, routesKey: null } : null };
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
      // Private mode / quota — in-memory state still covers client navigation.
    }
  }, PERSIST_DELAY_MS);
}

export function getDiscoverSession(): DiscoverSession {
  if (state === null) state = load();
  return state;
}

function setState(next: DiscoverSession) {
  state = next;
  persist();
  listeners.forEach((listener) => listener());
}

function update(fn: (prev: DiscoverSession) => DiscoverSession) {
  const prev = getDiscoverSession();
  const next = fn(prev);
  if (next !== prev) setState(next);
}

export function useDiscoverSession(): DiscoverSession {
  return useSyncExternalStore(
    (onStoreChange) => {
      listeners.add(onStoreChange);
      return () => listeners.delete(onStoreChange);
    },
    getDiscoverSession,
    () => DEFAULT_SESSION
  );
}

// --- viewport / filters --------------------------------------------------

export function setViewport(market: MarketSlug, viewport: MapViewport) {
  update((s) => ({ ...s, viewports: { ...s.viewports, [market]: viewport } }));
}

export function setFilters(patch: Partial<DiscoverFilters>) {
  update((s) => ({ ...s, filters: { ...s.filters, ...patch } }));
}

export function setWhen(when: WhenFilter) {
  setFilters({ when });
}

// --- draw ----------------------------------------------------------------

/** Setting an area ends any route being planned (one spatial tool at a time). */
export function setDrawnArea(area: DrawnArea | null) {
  update((s) => ({ ...s, drawn: area, route: area ? null : s.route }));
}

/** A city switch drops the drawn area / route if they belong to another city. */
export function dropOtherMarketTools(market: MarketSlug) {
  update((s) => {
    const dropDrawn = s.drawn != null && s.drawn.market !== market;
    const dropRoute = s.route != null && s.route.market !== market;
    if (!dropDrawn && !dropRoute) return s;
    return { ...s, drawn: dropDrawn ? null : s.drawn, route: dropRoute ? null : s.route };
  });
}

// --- route ---------------------------------------------------------------

function emptyPlan(market: MarketSlug): RoutePlan {
  return {
    market,
    stops: [],
    mode: 'driving',
    routes: null,
    routesKey: null,
    selectedRouteId: null,
    collapsed: false,
    savedRouteId: null,
    name: null,
  };
}

/** Opens the planner (keeps an existing plan). Clears any drawn area. */
export function startRoutePlan(market: MarketSlug) {
  update((s) => ({ ...s, drawn: null, route: s.route ?? emptyPlan(market) }));
}

/** Replaces the plan outright — e.g. opening a saved route. */
export function loadRoutePlan(plan: Omit<RoutePlan, 'routes' | 'routesKey' | 'selectedRouteId'>) {
  update((s) => ({ ...s, drawn: null, route: { ...plan, routes: null, routesKey: null, selectedRouteId: null, fitPending: true } }));
}

export function clearRoutePlan() {
  update((s) => (s.route ? { ...s, route: null } : s));
}

export function updateRoutePlan(fn: (plan: RoutePlan) => RoutePlan) {
  update((s) => (s.route ? { ...s, route: fn(s.route) } : s));
}

export function hideRouteBar() {
  updateRoutePlan((plan) => (plan.barHidden ? plan : { ...plan, barHidden: true }));
}

export function showRouteBar() {
  updateRoutePlan((plan) => (plan.barHidden ? { ...plan, barHidden: false } : plan));
}

export type AddStopResult = 'added' | 'duplicate' | 'full';

/** Adds a stop to the current plan (starting one if needed). With a start
 * and destination already set, the new stop goes just before the
 * destination — a place to visit on the way, not a new end point. */
export function addRouteStop(stop: RouteStop, market: MarketSlug): AddStopResult {
  const plan = getDiscoverSession().route ?? emptyPlan(market);
  if (plan.stops.some((s) => s.key === stop.key)) return 'duplicate';
  if (plan.stops.length >= MAX_ROUTE_STOPS) return 'full';
  const stops =
    plan.stops.length >= 2
      ? [...plan.stops.slice(0, -1), stop, plan.stops[plan.stops.length - 1]]
      : [...plan.stops, stop];
  update((s) => ({ ...s, drawn: null, route: { ...plan, stops } }));
  return 'added';
}

export function removeRouteStop(key: string) {
  updateRoutePlan((plan) => ({ ...plan, stops: plan.stops.filter((s) => s.key !== key) }));
}

export function moveRouteStop(key: string, delta: -1 | 1) {
  updateRoutePlan((plan) => {
    const index = plan.stops.findIndex((s) => s.key === key);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= plan.stops.length) return plan;
    const stops = [...plan.stops];
    [stops[index], stops[target]] = [stops[target], stops[index]];
    return { ...plan, stops };
  });
}

/** Identifies the directions request a plan needs right now. */
export function routeRequestKey(plan: Pick<RoutePlan, 'stops' | 'mode'>): string {
  return `${plan.mode}|${plan.stops.map((s) => `${s.lng.toFixed(5)},${s.lat.toFixed(5)}`).join(';')}`;
}

/** The route line currently chosen. While a changed plan is being
 * re-fetched this keeps returning the previous result, so the map and the
 * along-the-route filter don't blink empty between requests. */
export function selectedRoute(plan: RoutePlan | null): DirectionsRoute | null {
  if (!plan?.routes || plan.stops.length < 2) return null;
  return plan.routes.find((r) => r.id === plan.selectedRouteId) ?? plan.routes[0] ?? null;
}

export function stopKeyForVenue(venueId: number) {
  return `venue:${venueId}`;
}

export function stopKeyForEvent(eventId: number) {
  return `event:${eventId}`;
}

// --- leaving the map -----------------------------------------------------
// The detail page a Discover map tap last opened. Lets that page's
// "Add to route" go *back* to the map (keeping history tidy) when it really
// came from there, and push /discover otherwise. In-memory only.

let mapExitHref: string | null = null;

export function noteMapExit(href: string) {
  mapExitHref = href;
}

export function cameFromMap(pathname: string): boolean {
  return mapExitHref === pathname;
}
