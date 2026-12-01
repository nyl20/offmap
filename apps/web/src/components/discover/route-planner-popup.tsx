'use client';

import { useEffect, useState } from 'react';
import { MapPinPlusIcon, XIcon } from '@phosphor-icons/react/ssr';

import type { VenueRow } from '@offmap/db';

import { Button } from '@/components/ui/button';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { fetchDirections, type DirectionsRoute, type TravelMode } from '@/lib/directions';
import type { GeocodeSuggestion } from '@/lib/geocoding';
import { LocationAutocomplete } from './location-autocomplete';
import styles from './route-planner-popup.module.css';

const MODE_ITEMS = [
  { key: 'driving', label: 'Drive' },
  { key: 'walking', label: 'Walk' },
  { key: 'cycling', label: 'Bike' },
];

export type PickTarget = 'start' | 'end' | null;

type RoutePlannerPopupProps = {
  onClose: () => void;
  onRouteFound: (routes: DirectionsRoute[]) => void;
  /** The full, unfiltered venue list for this market — passed straight
   * through to each LocationAutocomplete so "met museum" or "whitney" can
   * resolve to the exact venue this site already knows about, regardless
   * of whatever category/search filters the map itself currently has set. */
  venues: VenueRow[];
  /** Which field (if any) is currently waiting for a map click. While set,
   * this popup steps aside into a small non-blocking banner so the map
   * underneath stays fully clickable — map-view.tsx owns the actual click
   * capture/cursor, this just reflects and requests that state. */
  pickTarget: PickTarget;
  onRequestPick: (target: PickTarget) => void;
  /** A map click resolved to a point for `result.role` — applied to the
   * matching field, then map-view.tsx clears it back to null once consumed. */
  pickedResult: { role: 'start' | 'end'; point: GeocodeSuggestion } | null;
  /** Fired whenever either field's resolved point changes, by any means
   * (typing+selecting or map-pick) — lets map-view.tsx keep the "A"/"B"
   * endpoint markers in sync with the form in real time, not just on submit. */
  onEndpointsChange: (start: GeocodeSuggestion | null, end: GeocodeSuggestion | null) => void;
};

export function RoutePlannerPopup({
  onClose,
  onRouteFound,
  venues,
  pickTarget,
  onRequestPick,
  pickedResult,
  onEndpointsChange,
}: RoutePlannerPopupProps) {
  const [startPoint, setStartPoint] = useState<GeocodeSuggestion | null>(null);
  const [endPoint, setEndPoint] = useState<GeocodeSuggestion | null>(null);
  const [mode, setMode] = useState<TravelMode>('driving');
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    onEndpointsChange(startPoint, endPoint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startPoint, endPoint]);

  // Escape cancels whichever is active: an in-progress map pick first (so
  // the user can back out of picking without losing the rest of the form),
  // otherwise the whole popup — mirrors the draw tool's own
  // Escape-to-cancel convention (map-view.tsx's handleDrawEscape).
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (pickTarget) onRequestPick(null);
      else onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [pickTarget, onRequestPick, onClose]);

  async function handleSubmit() {
    if (!startPoint || !endPoint) return;
    setStatus('loading');
    setErrorMessage(null);
    try {
      const routes = await fetchDirections(startPoint, endPoint, mode);
      onRouteFound(routes);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      setErrorMessage(
        code === 'NO_ROUTE'
          ? `No ${mode} route found between those two points.`
          : 'Something went wrong finding a route — try again.'
      );
      setStatus('error');
    }
  }

  if (pickTarget) {
    return (
      <div className={styles.pickBanner}>
        <MapPinPlusIcon weight="bold" size={16} />
        <span>Tap the map to set your {pickTarget === 'start' ? 'start' : 'end'} point</span>
        <button type="button" className={styles.pickBannerCancel} onClick={() => onRequestPick(null)}>
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.popup} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <h2 className={styles.title}>Plan a route</h2>
          <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>
            <XIcon weight="bold" size={15} />
          </button>
        </div>

        <div className={styles.field}>
          <span className={styles.label}>Start</span>
          <div className={styles.inputWithPick}>
            <LocationAutocomplete
              placeholder="Starting point"
              aria-label="Start point"
              onSelect={setStartPoint}
              venues={venues}
              externalSelection={pickedResult?.role === 'start' ? pickedResult.point : null}
            />
            <button
              type="button"
              className={styles.pickButton}
              aria-label="Choose start point on the map"
              onClick={() => onRequestPick('start')}
            >
              <MapPinPlusIcon weight="regular" size={16} />
            </button>
          </div>
        </div>

        <div className={styles.field}>
          <span className={styles.label}>End</span>
          <div className={styles.inputWithPick}>
            <LocationAutocomplete
              placeholder="Destination"
              aria-label="End point"
              onSelect={setEndPoint}
              venues={venues}
              externalSelection={pickedResult?.role === 'end' ? pickedResult.point : null}
            />
            <button
              type="button"
              className={styles.pickButton}
              aria-label="Choose end point on the map"
              onClick={() => onRequestPick('end')}
            >
              <MapPinPlusIcon weight="regular" size={16} />
            </button>
          </div>
        </div>

        <div className={styles.field}>
          <span className={styles.label}>Travel mode</span>
          <SegmentedToggle
            items={MODE_ITEMS}
            activeKey={mode}
            onChange={(key) => setMode(key as TravelMode)}
            size="sm"
            aria-label="Travel mode"
          />
        </div>

        {status === 'error' && errorMessage ? <p className={styles.error}>{errorMessage}</p> : null}

        <Button
          variant="primary"
          block
          disabled={!startPoint || !endPoint || status === 'loading'}
          onClick={handleSubmit}
        >
          {status === 'loading' ? 'Finding route…' : 'Find route'}
        </Button>
      </div>
    </div>
  );
}
