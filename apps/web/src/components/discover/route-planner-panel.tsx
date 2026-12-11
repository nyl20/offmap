'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  CaretDownIcon,
  CheckIcon,
  DotsThreeVerticalIcon,
  MapPinPlusIcon,
  PencilSimpleIcon,
  RoadHorizonIcon,
  XIcon,
} from '@phosphor-icons/react/ssr';

import { saveRoute, updateSavedRoute, type VenueRow } from '@offmap/db';

import { Button } from '@/components/ui/button';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useAuth } from '@/lib/auth-context';
import { fetchDirections, formatDistance, formatDuration, type TravelMode } from '@/lib/directions';
import {
  addRouteStop,
  MAX_ROUTE_STOPS,
  moveRouteStop,
  removeRouteStop,
  routeRequestKey,
  selectedRoute,
  showRouteBar,
  updateRoutePlan,
  type RoutePlan,
} from '@/lib/discover-session';
import type { GeocodeSuggestion } from '@/lib/geocoding';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { useMediaQuery } from '@/lib/use-media-query';
import { LocationAutocomplete } from './location-autocomplete';
import styles from './route-planner-panel.module.css';

const MODE_ITEMS = [
  { key: 'driving', label: 'Drive' },
  { key: 'walking', label: 'Walk' },
  { key: 'cycling', label: 'Bike' },
];

// Same breakpoint as the Nearby panel's bottom sheet (nearby-panel.tsx).
const SHEET_QUERY = '(max-width: 899px)';
// Re-route this long after the last stop/mode change, so adding several
// stops in a row costs one Directions request, not one per tap.
const ROUTE_DEBOUNCE_MS = 350;

type SaveState = { step: 'idle' } | { step: 'naming'; name: string } | { step: 'saving' } | { step: 'saved' } | { step: 'error'; message: string };

type RoutePlannerPanelProps = {
  plan: RoutePlan;
  /** The full, unfiltered venue list for this market — so "met museum" or
   * "whitney" resolves to the exact venue regardless of the map's filters. */
  venues: VenueRow[];
  /** A map click is armed to add a stop (map-view.tsx owns the capture). */
  picking: boolean;
  onPickingChange: (picking: boolean) => void;
  /** Clears the whole route and closes the planner. */
  onClose: () => void;
};

export function RoutePlannerPanel({ plan, venues, picking, onPickingChange, onClose }: RoutePlannerPanelProps) {
  const router = useRouter();
  const { user } = useAuth();
  const isSheet = useMediaQuery(SHEET_QUERY);
  const panelRef = useRef<HTMLElement | null>(null);
  // The last failed directions request, by request key — an error only
  // shows while the plan still matches the request that failed.
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ step: 'idle' });

  // Back on the map with the planner open: a swiped-away "Add to route" bar
  // (add-to-route-bar.tsx) shows again on the next venue/event page.
  useEffect(() => {
    showRouteBar();
  }, []);
  // Phone only: while the stop search has focus the sheet becomes a
  // full-height overlay pinned to the *visible* viewport, so the on-screen
  // keyboard can't cover the input or its suggestions.
  const [searchFocused, setSearchFocused] = useState(false);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fullScreen = isSheet && searchFocused && !plan.collapsed;

  const { stops, mode, collapsed } = plan;
  const requestKey = routeRequestKey(plan);
  const route = selectedRoute(plan);
  const upToDate = plan.routesKey === requestKey;
  const errorMessage = failure?.key === requestKey ? failure.message : null;
  const status = errorMessage ? 'error' : stops.length >= 2 && !upToDate ? 'loading' : 'idle';

  // Directions follow the stops automatically: any change to the stop list
  // or travel mode re-routes (debounced). The result is written into the
  // session store only if the plan still matches what was asked for, so a
  // slow response can never overwrite a newer plan.
  useEffect(() => {
    if (stops.length < 2) {
      if (plan.routes) updateRoutePlan((p) => ({ ...p, routes: null, routesKey: null, selectedRouteId: null }));
      return;
    }
    if (upToDate) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const routes = await fetchDirections(stops, mode, { signal: controller.signal });
        updateRoutePlan((p) =>
          routeRequestKey(p) === requestKey
            ? {
                ...p,
                routes,
                routesKey: requestKey,
                selectedRouteId: routes[0]?.id ?? null,
                // First route for a fresh A→B: frame it. Later edits leave
                // the camera where the user put it.
                fitPending: p.fitPending || (p.routes === null && p.stops.length === 2),
              }
            : p
        );
      } catch (err) {
        if (controller.signal.aborted) return;
        const code = (err as { code?: string } | undefined)?.code;
        setFailure({
          key: requestKey,
          message:
            code === 'NO_ROUTE'
              ? `No ${mode === 'driving' ? 'driving' : mode === 'walking' ? 'walking' : 'biking'} route connects these stops.`
              : 'Something went wrong finding a route. Change a stop or the travel mode to try again.',
        });
      }
    }, ROUTE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // stops/mode are covered by requestKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, upToDate]);

  // Keep the full-screen overlay glued to the visible viewport while the
  // keyboard animates in/out (iOS Safari doesn't resize the layout
  // viewport for it), and keep the page underneath from scrolling.
  useEffect(() => {
    if (!fullScreen) return;
    const el = panelRef.current;
    const vv = window.visualViewport;
    function sync() {
      if (!el) return;
      el.style.setProperty('--vv-height', `${vv ? vv.height : window.innerHeight}px`);
      el.style.setProperty('--vv-top', `${vv ? vv.offsetTop : 0}px`);
    }
    sync();
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
      document.body.style.overflow = prevOverflow;
    };
  }, [fullScreen]);

  // The sheet's size changes what part of the map is uncovered — tell
  // map-view to re-measure its camera padding (data-map-obstruction).
  useEffect(() => {
    window.dispatchEvent(new Event('offmap:map-obstruction-change'));
  }, [collapsed, isSheet, picking]);
  useEffect(() => () => {
    window.dispatchEvent(new Event('offmap:map-obstruction-change'));
  }, []);

  useEffect(() => () => {
    if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
  }, []);

  // Short-lived confirmations ("Already in your route", …).
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  function handleSearchFocus() {
    if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    setSearchFocused(true);
  }

  function handleSearchBlur() {
    // Deferred so the layout doesn't jump out from under a tap that's
    // landing on a suggestion or a button at that very moment.
    blurTimerRef.current = setTimeout(() => setSearchFocused(false), 120);
  }

  function handleSelect(point: GeocodeSuggestion | null) {
    if (!point) return;
    const venueId = point.id.startsWith('venue-') ? Number(point.id.slice('venue-'.length)) : undefined;
    const result = addRouteStop(
      {
        key: venueId != null ? `venue:${venueId}` : `geo:${point.id}`,
        label: point.label,
        sublabel: point.sublabel,
        lat: point.lat,
        lng: point.lng,
        ...(venueId != null ? { venueId } : {}),
      },
      plan.market
    );
    if (result === 'duplicate') setNotice('That place is already in your route.');
    else if (result === 'full') setNotice(`Routes can have up to ${MAX_ROUTE_STOPS} stops.`);
  }

  function setMode(next: TravelMode) {
    updateRoutePlan((p) => ({ ...p, mode: next }));
  }

  function setCollapsed(next: boolean) {
    setMenuKey(null);
    if (next) (document.activeElement as HTMLElement | null)?.blur?.();
    updateRoutePlan((p) => ({ ...p, collapsed: next }));
  }

  function defaultName() {
    if (stops.length < 2) return 'My route';
    const short = (label: string) => label.split(',')[0].trim();
    return `${short(stops[0].label)} → ${short(stops[stops.length - 1].label)}`.slice(0, 80);
  }

  function handleSaveClick() {
    if (!user) {
      // The route lives in the session store, so it's still here after
      // signing in and coming back.
      router.push(`/sign-in?next=${encodeURIComponent('/discover')}`);
      return;
    }
    setSave({ step: 'naming', name: plan.name ?? defaultName() });
  }

  async function handleSaveConfirm(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSave({ step: 'saving' });
    const input = {
      name: trimmed.slice(0, 80),
      mode,
      stops,
      distance_meters: upToDate && route ? route.distanceMeters : null,
      duration_seconds: upToDate && route ? route.durationSeconds : null,
    };
    try {
      const supabase = getBrowserSupabase();
      const row = plan.savedRouteId
        ? await updateSavedRoute(supabase, plan.savedRouteId, input)
        : await saveRoute(supabase, input);
      updateRoutePlan((p) => ({ ...p, savedRouteId: row.id, name: row.name }));
      setSave({ step: 'saved' });
    } catch (err) {
      console.error('saving route failed', err);
      setSave({ step: 'error', message: 'Couldn’t save this route — try again.' });
    }
  }

  const canSave = stops.length >= 2;
  const summary =
    stops.length < 2
      ? stops.length === 0
        ? 'Add a start and a destination'
        : 'Add a destination'
      : status === 'loading'
        ? 'Finding route…'
        : status === 'error'
          ? 'No route found'
          : route
            ? `${formatDuration(route.durationSeconds)} · ${formatDistance(route.distanceMeters)}`
            : 'Finding route…';

  const pickBanner = picking ? (
    <div className={styles.pickBanner} role="status">
      <MapPinPlusIcon weight="bold" size={16} />
      <span>Tap the map to add a stop</span>
      <button type="button" className={styles.pickBannerCancel} onClick={() => onPickingChange(false)}>
        Cancel
      </button>
    </div>
  ) : null;

  if (collapsed) {
    return (
      <>
        {pickBanner}
        <section className={styles.summaryCard} aria-label="Route" hidden={picking}>
          <span className={styles.summaryIcon}>
            <RoadHorizonIcon weight="bold" size={18} />
          </span>
          <button type="button" className={styles.summaryText} onClick={() => setCollapsed(false)}>
            <strong>{plan.name ?? `${stops.length} ${stops.length === 1 ? 'stop' : 'stops'}`}</strong>
            <span>{summary}</span>
          </button>
          <button type="button" className={styles.iconButton} aria-label="Edit route" onClick={() => setCollapsed(false)}>
            <PencilSimpleIcon weight="bold" size={17} />
          </button>
          <button type="button" className={styles.iconButton} aria-label="Clear route" onClick={onClose}>
            <XIcon weight="bold" size={17} />
          </button>
        </section>
      </>
    );
  }

  const searchPlaceholder =
    stops.length === 0 ? 'Search a starting point' : stops.length === 1 ? 'Search a destination' : 'Add another stop';

  return (
    <>
      {pickBanner}
      <section
        ref={panelRef}
        className={`${styles.panel} ${fullScreen ? styles.fullScreen : ''}`}
        aria-label="Plan a route"
        hidden={picking}
        data-map-obstruction={isSheet ? '' : undefined}
      >
        {isSheet && !fullScreen ? (
          <button type="button" className={styles.grabBar} aria-label="Minimize route planner" onClick={() => setCollapsed(true)}>
            <span />
          </button>
        ) : null}
        <header className={styles.header}>
          <h2 className={styles.title}>Plan a route</h2>
          <span className={styles.summaryLine} aria-live="polite">
            {summary}
          </span>
          <div className={styles.headActions}>
            {fullScreen ? (
              <button type="button" className={styles.textButton} onClick={() => (document.activeElement as HTMLElement | null)?.blur?.()}>
                Done
              </button>
            ) : (
              <>
                <button type="button" className={styles.iconButton} aria-label="Minimize route planner" onClick={() => setCollapsed(true)}>
                  <CaretDownIcon weight="bold" size={17} />
                </button>
                <button type="button" className={styles.iconButton} aria-label="Clear route" onClick={onClose}>
                  <XIcon weight="bold" size={17} />
                </button>
              </>
            )}
          </div>
        </header>

        <div className={styles.body}>
          {stops.length > 0 ? (
            <ol className={styles.stops}>
              {stops.map((stop, i) => {
                const role = i === 0 ? 'start' : i === stops.length - 1 ? 'end' : 'via';
                const menuOpen = menuKey === stop.key;
                return (
                  <li key={stop.key} className={styles.stop}>
                    <div className={styles.stopRow}>
                      <span className={`${styles.badge} ${styles[`badge_${role}`]}`} aria-hidden>
                        {role === 'start' ? 'A' : role === 'end' ? 'B' : i}
                      </span>
                      <span className={styles.stopText}>
                        <span className={styles.stopLabel}>{stop.label}</span>
                        {stop.sublabel ? <span className={styles.stopSublabel}>{stop.sublabel}</span> : null}
                      </span>
                      <button
                        type="button"
                        className={styles.iconButton}
                        aria-label={`Options for ${stop.label}`}
                        aria-expanded={menuOpen}
                        onClick={() => setMenuKey(menuOpen ? null : stop.key)}
                      >
                        <DotsThreeVerticalIcon weight="bold" size={18} />
                      </button>
                    </div>
                    {menuOpen ? (
                      <div className={styles.stopMenu}>
                        <button type="button" disabled={i === 0} onClick={() => moveRouteStop(stop.key, -1)}>
                          Move up
                        </button>
                        <button type="button" disabled={i === stops.length - 1} onClick={() => moveRouteStop(stop.key, 1)}>
                          Move down
                        </button>
                        <button
                          type="button"
                          className={styles.danger}
                          onClick={() => {
                            setMenuKey(null);
                            removeRouteStop(stop.key);
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : null}

          {stops.length < MAX_ROUTE_STOPS ? (
            <div className={styles.addRow}>
              <LocationAutocomplete
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                onSelect={handleSelect}
                venues={venues}
                clearOnSelect
                inlineSuggestions={isSheet}
                onFocus={handleSearchFocus}
                onBlur={handleSearchBlur}
              />
              <button
                type="button"
                className={styles.pickButton}
                aria-label="Choose a stop on the map"
                title="Choose on the map"
                onClick={() => onPickingChange(true)}
              >
                <MapPinPlusIcon weight="regular" size={18} />
              </button>
            </div>
          ) : (
            <p className={styles.hint}>This route has the maximum of {MAX_ROUTE_STOPS} stops.</p>
          )}

          {notice ? (
            <p className={styles.notice} role="status">
              {notice}
            </p>
          ) : null}

          {!fullScreen ? (
            <>
              <p className={styles.hint}>Tip: tap any pin on the map, or the + next to a Nearby place, to add it as a stop.</p>

              <div className={styles.modeRow}>
                <SegmentedToggle
                  items={MODE_ITEMS}
                  activeKey={mode}
                  onChange={(key) => setMode(key as TravelMode)}
                  size="sm"
                  className={styles.modeToggle}
                  aria-label="Travel mode"
                />
              </div>

              {status === 'error' && errorMessage ? <p className={styles.error}>{errorMessage}</p> : null}
              {plan.routes && plan.routes.length > 1 && stops.length === 2 ? (
                <p className={styles.hint}>Tap a faded line on the map to switch to another route.</p>
              ) : null}

              {save.step === 'naming' ? (
                <form
                  className={styles.saveForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveConfirm(save.name);
                  }}
                >
                  <label className={styles.saveLabel} htmlFor="route-name">
                    Route name
                  </label>
                  <div className={styles.saveInputRow}>
                    <input
                      id="route-name"
                      className={styles.saveInput}
                      value={save.name}
                      maxLength={80}
                      autoFocus
                      onChange={(e) => setSave({ step: 'naming', name: e.target.value })}
                    />
                    <Button type="submit" variant="primary" disabled={!save.name.trim()}>
                      Save
                    </Button>
                  </div>
                  <button type="button" className={styles.textButton} onClick={() => setSave({ step: 'idle' })}>
                    Cancel
                  </button>
                </form>
              ) : save.step === 'saved' ? (
                <p className={styles.saved} role="status">
                  <CheckIcon weight="bold" size={14} /> Saved — find it under{' '}
                  <Link href="/saved?kind=routes">Saved → Routes</Link>
                </p>
              ) : save.step === 'error' ? (
                <p className={styles.error}>{save.message}</p>
              ) : null}
            </>
          ) : null}
        </div>

        {!fullScreen ? (
          <footer className={styles.footer}>
            <Button
              variant="secondary"
              block
              disabled={!canSave || save.step === 'saving' || save.step === 'naming'}
              onClick={handleSaveClick}
            >
              {save.step === 'saving' ? 'Saving…' : plan.savedRouteId ? 'Update saved route' : 'Save route'}
            </Button>
            <Button variant="primary" block disabled={stops.length === 0} onClick={() => setCollapsed(true)}>
              Show map
            </Button>
          </footer>
        ) : null}
      </section>
    </>
  );
}
