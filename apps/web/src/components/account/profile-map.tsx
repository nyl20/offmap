'use client';

import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';

import { EmptyState } from '@/components/ui/empty-state';
import { adaptMapToPageZoom } from '@/lib/mapbox-page-zoom';
import { useMarketConfig } from '@/lib/market-context';
import type { PlaceStatus, ProfilePlace } from '@/lib/use-profile-activity';
import { FLAG_OUTLINE_SVG, HEART_OUTLINE_SVG, markerStyleFor } from './profile-map-pins';
import styles from './profile-map.module.css';

export type MapMode = PlaceStatus | 'all';

type ProfileMapProps = {
  places: ProfilePlace[]; // already filtered to the active mode
  mode: MapMode;
  spotlightKey: string | null;
  hoverKey: string | null;
  onPinClick: (key: string) => void;
  onBackgroundClick: () => void;
};

const STYLE_CLASS: Record<PlaceStatus, string> = {
  been: styles.markerBeen,
  saved: styles.markerSaved,
  shared: styles.markerShared,
};

// A small, purpose-built map — deliberately not discover/map-view.tsx, which
// is coupled to clustering/filters/route planning and sized for every venue
// in a market rather than one person's (much smaller) activity. Pins are DOM
// markers so each can carry its own glyph or photo thumbnail.
export function ProfileMap({ places, mode, spotlightKey, hoverKey, onPinClick, onBackgroundClick }: ProfileMapProps) {
  const marketConfig = useMarketConfig();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markersRef = useRef<Map<string, mapboxgl.Marker>>(new Map());
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);

  // Latest callbacks behind refs so the mount-once map/marker listeners never
  // capture a stale closure.
  const onPinClickRef = useRef(onPinClick);
  const onBackgroundClickRef = useRef(onBackgroundClick);
  useEffect(() => {
    onPinClickRef.current = onPinClick;
    onBackgroundClickRef.current = onBackgroundClick;
  });

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    mapboxgl.accessToken = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN ?? '';

    let map: mapboxgl.Map;
    try {
      map = new mapboxgl.Map({
        container: containerRef.current,
        style: 'mapbox://styles/mapbox/streets-v12',
        center: marketConfig.mapCenter,
        zoom: marketConfig.mapZoom - 2,
        attributionControl: false,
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
    map.on('load', () => setReady(true));
    map.on('click', (e) => {
      // Marker elements live inside the map container, so a pin click can
      // also surface here — only treat genuine empty-map clicks as "clear".
      const target = e.originalEvent.target as HTMLElement | null;
      if (target?.closest('[data-profile-pin]')) return;
      onBackgroundClickRef.current();
    });
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'top-right');
    adaptMapToPageZoom(map);
    map.addControl(new mapboxgl.AttributionControl({ compact: true }), 'bottom-right');
    mapRef.current = map;

    const markers = markersRef.current;
    return () => {
      markers.forEach((m) => m.remove());
      markers.clear();
      map.remove();
      mapRef.current = null;
    };
    // marketConfig only seeds the initial viewport — markers fitBounds right
    // after, so re-creating the map on a market switch would be wasted work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rebuild markers whenever the visible set or mode changes. Spotlight and
  // hover are handled separately below (class toggles only, no rebuild).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markersRef.current.forEach((m) => m.remove());
    markersRef.current.clear();
    if (places.length === 0) return;

    const bounds = new mapboxgl.LngLatBounds();
    for (const place of places) {
      const style = markerStyleFor(place, mode);
      // Mapbox owns the outer element's `transform` (it positions the marker
      // with it), so all visual scaling happens on the inner pin instead.
      const wrap = document.createElement('div');
      wrap.className = styles.pinWrap;
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.dataset.profilePin = place.key;
      pin.className = `${styles.marker} ${STYLE_CLASS[style]}`;
      pin.title = place.name;
      pin.setAttribute('aria-label', place.name);
      if (style === 'shared' && place.photos[0]) {
        pin.style.backgroundImage = `url(${place.photos[0].url})`;
      } else {
        pin.innerHTML = style === 'been' ? FLAG_OUTLINE_SVG : HEART_OUTLINE_SVG;
      }
      pin.addEventListener('click', (event) => {
        event.stopPropagation();
        onPinClickRef.current(place.key);
      });
      wrap.appendChild(pin);

      const marker = new mapboxgl.Marker({ element: wrap }).setLngLat([place.lng, place.lat]).addTo(map);
      markersRef.current.set(place.key, marker);
      bounds.extend([place.lng, place.lat]);
    }

    if (places.length === 1) {
      map.flyTo({ center: [places[0].lng, places[0].lat], zoom: 13, duration: 0 });
    } else {
      map.fitBounds(bounds, { padding: 64, maxZoom: 14, duration: 0 });
    }
  }, [places, mode, ready]);

  useEffect(() => {
    markersRef.current.forEach((marker, key) => {
      const wrap = marker.getElement();
      const pin = wrap.firstElementChild as HTMLElement | null;
      if (!pin) return;
      const active = key === spotlightKey;
      const hovered = key === hoverKey && !active;
      pin.classList.toggle(styles.markerActive, active);
      pin.classList.toggle(styles.markerHover, hovered);
      pin.classList.toggle(styles.markerDimmed, spotlightKey != null && !active);
      wrap.style.zIndex = active ? '3' : hovered ? '2' : '';
    });
  }, [spotlightKey, hoverKey, places, mode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !spotlightKey) return;
    const marker = markersRef.current.get(spotlightKey);
    if (!marker) return;
    map.easeTo({ center: marker.getLngLat(), zoom: Math.max(map.getZoom(), 13), duration: 600 });
  }, [spotlightKey]);

  if (failed) {
    return (
      <div className={styles.mapFallback}>
        <EmptyState title="Map couldn't load" subtitle="Your browser may not support WebGL, or the map failed to load." />
      </div>
    );
  }

  return (
    <div className={styles.mapShell}>
      <div className={styles.map} ref={containerRef} />
      <div className={styles.legend} aria-hidden="true">
        <span className={styles.legendItem}>
          <span className={`${styles.legendDot} ${styles.markerBeen}`} />
          Been
        </span>
        <span className={styles.legendItem}>
          <span className={`${styles.legendDot} ${styles.markerSaved}`} />
          Saved
        </span>
        <span className={styles.legendItem}>
          <span className={`${styles.legendDot} ${styles.legendPhoto}`} />
          Shared Pics
        </span>
      </div>
    </div>
  );
}
