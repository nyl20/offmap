'use client';

import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import type { FeatureCollection, LineString, Point } from 'geojson';
import { MapTrifoldIcon, PaintBrushIcon, RoadHorizonIcon, XIcon } from '@phosphor-icons/react/ssr';

import type { VenueRow } from '@offmap/db';

import { EmptyState } from '@/components/ui/empty-state';
import { useMarketConfig } from '@/lib/market-context';
import { adaptMapToPageZoom } from '@/lib/mapbox-page-zoom';
import { getPageZoom } from '@/lib/page-zoom';
import type { DirectionsRoute } from '@/lib/directions';
import { reverseGeocode } from '@/lib/geocoding';
import {
  addRouteStop,
  clearRoutePlan,
  dropOtherMarketTools,
  getDiscoverSession,
  selectedRoute,
  setDrawnArea,
  setViewport,
  startRoutePlan,
  updateRoutePlan,
  useDiscoverSession,
  type RouteStop,
} from '@/lib/discover-session';
import { MapToolRail } from './map-tool-rail';
import { EventPreviewCard, type EventPinPreview } from './event-preview-card';
import { PointPreviewCard } from './point-preview-card';
import { RoutePlannerPanel } from './route-planner-panel';
import styles from './map-view.module.css';

const SOURCE_ID = 'venues';
const FEATURED_SOURCE_ID = 'featured-venues';
const EVENT_SOURCE_ID = 'event-pins';
const DRAW_SOURCE_ID = 'draw-shape';
const ROUTE_SOURCE_ID = 'route-lines';
const ROUTE_ENDPOINTS_SOURCE_ID = 'route-endpoints';
const SAVED_SOURCE_ID = 'saved-pins';
const SAVED_PIN_LAYER = 'saved-pin';

// Granite (--color-granite), static in both themes. Map paint can't take
// the CSS metal gradient, so markers use the flat color.
const ENDPOINT_END_COLOR = '#395d52';
// Numbered stops between the start and the destination.
const ENDPOINT_VIA_COLOR = '#4a5878';

const EMPTY_COLLECTION: FeatureCollection = { type: 'FeatureCollection', features: [] };

// Minimum points captured on release for a stroke to count as a real shape
// rather than an accidental click/tiny jitter.
const MIN_DRAW_POINTS = 3;

// The same Phosphor "PaintBrushIcon" glyph used on the button itself,
// redrawn as an outline-only cursor (no fill) so it reads on the light
// streets basemap regardless of the app's own light/dark UI theme (the map
// style itself never changes). The hotspot (3, 23) lands on the bristle
// tip, the icon's bottom-left point in its native 256x256 viewBox, scaled
// to this 27px cursor.
const PAINTBRUSH_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='27' height='27' viewBox='0 0 256 256'>` +
    `<path d='M232,32a8,8,0,0,0-8-8c-44.08,0-89.31,49.71-114.43,82.63A60,60,0,0,0,32,164c0,30.88-19.54,44.73-20.47,45.37A8,8,0,0,0,16,224H92a60,60,0,0,0,57.37-77.57C182.3,121.31,232,76.08,232,32ZM124.42,113.55q5.14-6.66,10.09-12.55A76.23,76.23,0,0,1,155,121.49q-5.9,4.94-12.55,10.09A60.54,60.54,0,0,0,124.42,113.55Zm42.7-2.68a92.57,92.57,0,0,0-22-22c31.78-34.53,55.75-45,69.9-47.91C212.17,55.12,201.65,79.09,167.12,110.87Z' fill='none' stroke='#25150A' stroke-width='10' stroke-linejoin='round' stroke-linecap='round'/>` +
    `</svg>`
)}") 3 23, crosshair`;

// How long a mouse has to dwell on a dot before the preview card appears —
// long enough that a mouse just passing over a point on its way elsewhere
// doesn't trigger it, short enough to still feel responsive.
const HOVER_DELAY_MS = 400;

// Synthetic origin size for the card-expand transition when it's triggered
// by a raw dot click (no real card DOM exists yet to measure a rect from).
const CLICK_ORIGIN_SIZE = 24;

// Below this distance from the top of the map, the preview card (280px
// tall) opens downward instead of upward, so it doesn't render on top of
// the search bar / category chips (map-filters-overlay.tsx, ~120px tall).
const TOP_FLIP_THRESHOLD = 320;

// Grace period after the mouse leaves a pin before the preview card closes —
// without this, moving the mouse from the pin toward the card itself (which
// sits a little above/below the point, not on top of it) would immediately
// close the card before the user could ever reach it. Re-entering the pin
// or the card within this window cancels the pending close.
const CLOSE_GRACE_MS = 180;

type VenueProperties = { id: number; name: string };
type EventPinProperties = { eventId: number; featured: boolean; pinKey?: string };

// Featured (is_featured) venues and events draw as a star instead of the
// plain circle. Each pair is the circle layer and the star layer that
// together show one kind of pin, so hover/click wiring registers on both.
const VENUE_POINT_LAYERS = ['unclustered-point', 'featured-point'];
const EVENT_POINT_LAYERS = ['event-point', 'event-featured-point', 'event-custom-pin'];

/** An organizer's custom marker (emoji or logo on their page color). `key`
 * is the map image id; one per organizer. */
export type EventPinStyle = { key: string; kind: 'emoji' | 'logo'; emoji: string | null; logoUrl: string | null; color: string };

/** A one-off event's location — never a standalone place, only ever shown
 * as the event's own pin on the map while it's upcoming. Organizer events
 * with a custom pin also use this, even at permanent venues. */
export type EventPin = {
  eventId: number;
  venueId: number;
  lat: number;
  lng: number;
  title: string;
  /** is_featured — drawn as a star instead of a circle (unless it has a
   * custom organizer pin, which always wins). */
  featured: boolean;
  pin?: EventPinStyle;
  /** What its hover card shows (EventPreviewCard). */
  preview: EventPinPreview;
};

/** Saved = hearted, been = flag planted, both = a flag with a heart badge. */
export type SavedPinStatus = 'saved' | 'been' | 'both';

/** One of your own saves / flags on the map ("Saves" mode). Opens and
 * previews exactly like a place or event pin. */
export type SavedMapPin = { key: string; lat: number; lng: number; status: SavedPinStatus } & (
  | { kind: 'venue'; venue: VenueRow }
  | { kind: 'event'; pin: EventPin }
);

type SavedPinProperties = { key: string; icon: string; sort: number };

const EMPTY_SAVED_PINS: SavedMapPin[] = [];

/** The hover card currently open: a place pin's, or an event pin's. */
type HoverPreview = { point: { x: number; y: number }; anchor: 'above' | 'below' } & (
  | { kind: 'venue'; venue: VenueRow }
  | { kind: 'event'; pin: EventPin }
);

function previewKey(preview: HoverPreview): string {
  return preview.kind === 'venue' ? `venue:${preview.venue.id}` : `event:${preview.pin.eventId}`;
}

// Half the preview card's width plus a small margin. A tapped pin near the
// screen edge would otherwise put half the card off-screen, since phones
// have no room to spare.
const PREVIEW_EDGE_INSET = 118;

// Custom organizer pins are canvas-drawn bitmaps registered with the map on
// demand (styleimagemissing), since symbol text can't render color emoji
// and logos are remote images.
const PIN_CSS_PX = 34;
const PIN_RATIO = 2;

function renderPin(style: EventPinStyle, logo?: HTMLImageElement): ImageData {
  const size = PIN_CSS_PX * PIN_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.arc(c, c, c - 6, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.beginPath();
  ctx.arc(c, c, c - 11, 0, Math.PI * 2);
  ctx.fillStyle = style.color;
  ctx.fill();
  if (logo) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, c - 11, 0, Math.PI * 2);
    ctx.clip();
    const scale = Math.max((size - 22) / logo.width, (size - 22) / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    ctx.drawImage(logo, c - w / 2, c - h / 2, w, h);
    ctx.restore();
  } else if (style.emoji) {
    ctx.font = `${Math.round(size * 0.42)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(style.emoji, c, c + size * 0.03);
  }
  return ctx.getImageData(0, 0, size, size);
}

// The featured-pin star, canvas-drawn like the organizer pins above: the
// pin's color with a white rim and the same soft drop shadow the circle
// pins get. Bigger than the 13px circle (radius 5 + 1.5 stroke) so it reads
// as a promotion, not just a different shape. Not an SDF image, so a theme
// change re-renders it with updateImage instead of a paint property.
const STAR_CSS_PX = 24;
const FEATURED_VENUE_STAR = 'featured-star-venue';
const FEATURED_EVENT_STAR = 'featured-star-event';

function renderStar(color: string): ImageData {
  const size = STAR_CSS_PX * PIN_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const outer = c - 5 * PIN_RATIO; // 14px star; the margin keeps the rim and shadow unclipped
  const inner = outer * 0.48;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = c + r * Math.cos(a);
    const y = c + r * Math.sin(a) + 0.5 * PIN_RATIO; // optical centering
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.lineJoin = 'round';
  // White underlay (fill + stroke) carries the shadow, then the color fill
  // covers its inner half, leaving a 1.5px white rim like the circles'.
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = 3 * PIN_RATIO;
  ctx.shadowOffsetY = 1.5 * PIN_RATIO;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3 * PIN_RATIO;
  ctx.fill();
  ctx.stroke();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = color;
  ctx.fill();
  return ctx.getImageData(0, 0, size, size);
}

// "Saves" mode pins: a heart (coral, like a saved FavoriteButton) or a flag
// (gold, like a marked BeenButton) on a white-rimmed disc. Glyphs are the
// Phosphor fill-weight paths (256 viewBox) the buttons themselves use.
const SAVED_PIN_CSS_PX = 30;
const HEART_PATH =
  'M240,102c0,70-103.79,126.66-108.21,129a8,8,0,0,1-7.58,0C119.79,228.66,16,172,16,102A62.07,62.07,0,0,1,78,40c20.65,0,38.73,8.88,50,23.89C139.27,48.88,157.35,40,178,40A62.07,62.07,0,0,1,240,102Z';
const FLAG_PATH =
  'M232,56V176a8,8,0,0,1-2.76,6c-15.28,13.23-29.89,18-43.82,18-18.91,0-36.57-8.74-53-16.85C105.87,170,82.79,158.61,56,179.77V224a8,8,0,0,1-16,0V56a8,8,0,0,1,2.77-6h0c36-31.18,68.31-15.21,96.79-1.12C167,62.46,190.79,74.2,218.76,50A8,8,0,0,1,232,56Z';
const SAVED_PIN_COLORS = { heart: '#e2694f', flag: '#395d52', flagGlyph: '#e6efec' };
const SAVED_PIN_IMAGE: Record<SavedPinStatus, string> = {
  saved: 'saved-pin-heart',
  been: 'saved-pin-flag',
  both: 'saved-pin-both',
};

function drawGlyph(ctx: CanvasRenderingContext2D, path: string, cx: number, cy: number, size: number, color: string) {
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 256, size / 256);
  ctx.fillStyle = color;
  ctx.fill(new Path2D(path));
  ctx.restore();
}

function renderSavedPin(status: SavedPinStatus): ImageData {
  const size = SAVED_PIN_CSS_PX * PIN_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const flag = status !== 'saved';
  const r = c - 5 * PIN_RATIO;
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 3 * PIN_RATIO;
  ctx.shadowOffsetY = 1.5 * PIN_RATIO;
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.beginPath();
  ctx.arc(c, c, r - 1.5 * PIN_RATIO, 0, Math.PI * 2);
  if (flag) {
    // Brushed granite, like --metal-granite: dark base with a silver glint.
    const metal = ctx.createLinearGradient(c - r, c - r, c + r, c + r);
    metal.addColorStop(0, '#2a453d');
    metal.addColorStop(0.36, '#5f8478');
    metal.addColorStop(0.46, '#b9ccc5');
    metal.addColorStop(0.58, SAVED_PIN_COLORS.flag);
    metal.addColorStop(1, '#2e4c43');
    ctx.fillStyle = metal;
  } else {
    ctx.fillStyle = SAVED_PIN_COLORS.heart;
  }
  ctx.fill();
  if (flag) drawGlyph(ctx, FLAG_PATH, c + 0.5 * PIN_RATIO, c, r * 1.15, SAVED_PIN_COLORS.flagGlyph);
  else drawGlyph(ctx, HEART_PATH, c, c + 0.5 * PIN_RATIO, r * 1.1, '#ffffff');
  if (status === 'both') {
    // A small heart badge on the flag's shoulder: been there and saved it.
    const bx = c + r * 0.72;
    const by = c - r * 0.72;
    const br = 5 * PIN_RATIO;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    drawGlyph(ctx, HEART_PATH, bx, by + 0.3 * PIN_RATIO, br * 1.5, SAVED_PIN_COLORS.heart);
  }
  return ctx.getImageData(0, 0, size, size);
}

function addSavedPinImages(map: mapboxgl.Map) {
  for (const status of ['saved', 'been', 'both'] as const) {
    if (!map.hasImage(SAVED_PIN_IMAGE[status])) {
      map.addImage(SAVED_PIN_IMAGE[status], renderSavedPin(status), { pixelRatio: PIN_RATIO });
    }
  }
}

function toSavedPinFeatureCollection(pins: SavedMapPin[]): FeatureCollection<Point, SavedPinProperties> {
  return {
    type: 'FeatureCollection',
    features: pins.map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
      // Flags draw above hearts where they overlap.
      properties: { key: p.key, icon: SAVED_PIN_IMAGE[p.status], sort: p.status === 'saved' ? 0 : 1 },
    })),
  };
}

function setStarImages(map: mapboxgl.Map, colors: { pinColor: string; eventPinColor: string }) {
  for (const [key, color] of [
    [FEATURED_VENUE_STAR, colors.pinColor],
    [FEATURED_EVENT_STAR, colors.eventPinColor],
  ] as const) {
    if (map.hasImage(key)) map.updateImage(key, renderStar(color));
    else map.addImage(key, renderStar(color), { pixelRatio: PIN_RATIO });
  }
}

function addPinImage(map: mapboxgl.Map, style: EventPinStyle) {
  if (map.hasImage(style.key)) return;
  map.addImage(style.key, renderPin(style), { pixelRatio: PIN_RATIO });
  if (style.kind === 'logo' && style.logoUrl) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (map.hasImage(style.key)) map.updateImage(style.key, renderPin(style, img));
    };
    img.src = style.logoUrl;
  }
}

// Mapbox paint properties are canvas-rendered, not CSS — they can't read
// --icon-line, so the theme's colors are duplicated here and kept in sync
// by watching data-theme directly (see the MutationObserver below), same
// source of truth, different mechanism.
function getMapPaintColors() {
  const isLight = document.documentElement.dataset.theme === 'light';
  const pinColor = isLight ? '#437742' : '#935ABF';
  return {
    clusterColor: isLight ? '#97acc8' : '#9AA8E8',
    clusterTextColor: isLight ? '#10261f' : '#25150A',
    pinColor,
    // A one-off event's location, not a standalone place — granite with a
    // silver ring (the site's metal accent). Light mode uses a paler,
    // silvered granite so it doesn't blur into the moss-green place pins.
    eventPinColor: isLight ? '#7f9f95' : '#395d52',
    eventPinStroke: isLight ? '#2a453d' : '#d3e0db',
    // Reuses the pin color so the drawn shape reads as "the same accent",
    // not a fourth unrelated hue.
    drawColor: pinColor,
  };
}

/** Featured venues go in their own unclustered source (stars always show
 * individually, never folded into a count bubble); everything else goes in
 * the clustered one. `featured` picks which half. */
function toFeatureCollection(venues: VenueRow[], featured: boolean): FeatureCollection<Point, VenueProperties> {
  return {
    type: 'FeatureCollection',
    features: venues
      .filter((v) => v.latitude != null && v.longitude != null && (v.is_featured === true) === featured)
      .map((v) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [v.longitude as number, v.latitude as number] },
        properties: { id: v.id, name: v.name },
      })),
  };
}

function toEventFeatureCollection(pins: EventPin[]): FeatureCollection<Point, EventPinProperties> {
  return {
    type: 'FeatureCollection',
    features: pins.map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
      properties: p.pin
        ? { eventId: p.eventId, featured: p.featured, pinKey: p.pin.key }
        : { eventId: p.eventId, featured: p.featured },
    })),
  };
}

type RouteProperties = { routeId: string; isPrimary: boolean };

function buildRouteFeatureCollection(routes: DirectionsRoute[], selectedId: string): FeatureCollection<LineString, RouteProperties> {
  return {
    type: 'FeatureCollection',
    features: routes.map((route) => ({
      type: 'Feature',
      properties: { routeId: route.id, isPrimary: route.id === selectedId },
      geometry: { type: 'LineString', coordinates: route.coordinates.map((p) => [p.lng, p.lat]) },
    })),
  };
}

type EndpointProperties = { role: 'start' | 'end' | 'via'; label: string };

// Start "A", destination "B", and the stops in between numbered 1, 2, …
function toStopsFeatureCollection(stops: RouteStop[]): FeatureCollection<Point, EndpointProperties> {
  return {
    type: 'FeatureCollection',
    features: stops.map((stop, i) => {
      const role = i === 0 ? 'start' : i === stops.length - 1 ? 'end' : 'via';
      return {
        type: 'Feature',
        properties: { role, label: role === 'start' ? 'A' : role === 'end' ? 'B' : String(i) },
        geometry: { type: 'Point', coordinates: [stop.lng, stop.lat] },
      };
    }),
  };
}

function endpointColorExpression(pinColor: string): mapboxgl.ExpressionSpecification {
  return ['match', ['get', 'role'], 'start', pinColor, 'end', ENDPOINT_END_COLOR, ENDPOINT_VIA_COLOR];
}

/** Which spatial tool is currently narrowing the map's pins — a hand-drawn
 * area, or proximity to a chosen route. Mutually exclusive by construction:
 * there's no state representing both at once. */
export type SpatialFilter =
  | { kind: 'polygon'; ring: { lat: number; lng: number }[] }
  | { kind: 'route'; path: { lat: number; lng: number }[] };

type MapViewProps = {
  venues: VenueRow[];
  /** The full, unfiltered venue list for this market — distinct from
   * `venues` above (which already reflects the map's own category/search
   * filtering, so museums could be filtered out of it entirely). Used only
   * by the route popup's location search, which should always be able to
   * find any venue regardless of what's currently filtered on the map. */
  allVenues: VenueRow[];
  /** One-off event locations — never a standalone place, shown as a visually
   * distinct pin only while their event is upcoming (see EventPin). */
  eventPins: EventPin[];
  onMoveEnd: (center: { lat: number; lng: number }) => void;
  /** Fired when a cluster (grouped dot) is clicked, with every venue id it contains. */
  onClusterClick: (venueIds: number[]) => void;
  /** Fired after each pan/zoom once individual (unclustered) dots are visible —
   * with every currently-visible venue id, or `null` while dots are still
   * clustered (i.e. not "zoomed in enough" for this to apply). */
  onViewportVenuesChange: (venueIds: number[] | null) => void;
  /** A dot (or its preview card) was clicked and should navigate — `originRect`
   * is where the card-expand transition should visually grow from. */
  onPointClick: (venue: VenueRow, originRect: DOMRect) => void;
  /** An event pin was clicked and should navigate straight to that event. */
  onEventPinClick: (eventId: number) => void;
  /** Your saves and flags, drawn as heart / flag pins ("Saves" mode). */
  savedPins?: SavedMapPin[];
};

export function MapView({
  venues,
  allVenues,
  eventPins,
  onMoveEnd,
  onClusterClick,
  onViewportVenuesChange,
  onPointClick,
  onEventPinClick,
  savedPins = EMPTY_SAVED_PINS,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const loadedRef = useRef(false);
  const reportViewportVenuesRef = useRef<() => void>(() => {});
  // A ref (not the raw value) so the mount effect below — deps: [] — can
  // read "whichever market was selected at mount" without needing to list
  // it as a dependency (refs don't trigger exhaustive-deps).
  const marketConfig = useMarketConfig();
  const marketConfigRef = useRef(marketConfig);
  const venuesRef = useRef(venues);
  const venuesByIdRef = useRef<Map<number, VenueRow>>(new Map());
  const eventPinsRef = useRef(eventPins);
  const eventPinsByIdRef = useRef<Map<number, EventPin>>(new Map());
  const pinStylesRef = useRef<Map<string, EventPinStyle>>(new Map());
  const savedPinsRef = useRef(savedPins);
  const savedPinsByKeyRef = useRef<Map<string, SavedMapPin>>(new Map());
  const [failed, setFailed] = useState(false);

  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);
  // `venue:<id>` or `event:<id>` — place and event ids are separate
  // sequences, so a bare number could match the wrong kind of pin.
  const hoveredIdRef = useRef<string | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  // Which pin's card is open, for the mount-once tap handlers: on touch,
  // the first tap on a pin opens its card and a second tap on that same
  // pin opens its page.
  const previewKeyRef = useRef<string | null>(null);

  // The drawn area and the route being planned live in the discover session
  // store (lib/discover-session.ts), not in this component, so they survive
  // this page unmounting when a pin opens its detail page. Only gesture
  // state that means nothing after leaving stays local.
  const session = useDiscoverSession();
  const route = session.route;
  const drawn = session.drawn;
  const [mapLoaded, setMapLoaded] = useState(false);

  // Draw tool armed (waiting for, or in the middle of, a stroke).
  // drawArmedRef is what the mount-once effect's closures read (its deps
  // array is `[]`, so captured state would go stale — same reasoning as
  // venuesRef/hoveredIdRef above); drawArmed (state) drives rendering.
  const drawArmedRef = useRef(false);
  const [drawArmed, setDrawArmedState] = useState(false);
  const drawPathRef = useRef<{ lng: number; lat: number }[]>([]);
  const drawRafRef = useRef<number | null>(null);
  // The button (render scope) triggers these; they're bound to the mount-once
  // effect's `map` instance and assigned there, once.
  const startDrawRef = useRef<() => void>(() => {});
  const resetDrawRef = useRef<() => void>(() => {});

  // "Tap the map to add a stop" for the route planner. Same ref/state split.
  const pickingRef = useRef(false);
  const [picking, setPickingState] = useState(false);

  function setDrawArmed(next: boolean) {
    drawArmedRef.current = next;
    setDrawArmedState(next);
  }

  function setPicking(next: boolean) {
    pickingRef.current = next;
    setPickingState(next);
  }

  // Both the armed draw tool and the point-picker suspend the map's normal
  // click interactions (pin/cluster navigation, hover previews), so every
  // one of those handlers shares this one check.
  function isMapInteractionSuspended() {
    return drawArmedRef.current || pickingRef.current;
  }

  function scheduleClose() {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => setHoverPreview(null), CLOSE_GRACE_MS);
  }

  function cancelClose() {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  useEffect(() => {
    venuesRef.current = venues;
    venuesByIdRef.current = new Map(venues.map((v) => [v.id, v]));
  }, [venues]);

  // Re-centers on every market switch (not on mount — the init effect
  // already opened at the right place) — matches the admin review tool's
  // map.jumpTo() on its own market dropdown. Goes back to wherever the user
  // last left that city's map this session, else the city's default view.
  // The map is never bounded (no maxBounds anywhere in this file) — a user
  // can still freely pan away afterward.
  //
  // Skipping unchanged markets matters on a reload: MarketProvider starts at
  // the default city and settles on the stored one a moment after mount, and
  // only that real change should move the camera.
  const lastMarketRef = useRef(marketConfig.slug);
  useEffect(() => {
    marketConfigRef.current = marketConfig;
    if (lastMarketRef.current === marketConfig.slug) return;
    lastMarketRef.current = marketConfig.slug;
    dropOtherMarketTools(marketConfig.slug);
    const saved = getDiscoverSession().viewports[marketConfig.slug];
    mapRef.current?.jumpTo(
      saved
        ? { center: saved.center, zoom: saved.zoom, bearing: saved.bearing, pitch: saved.pitch }
        : { center: marketConfig.mapCenter, zoom: marketConfig.mapZoom, bearing: 0, pitch: 0 }
    );
  }, [marketConfig]);

  useEffect(() => {
    savedPinsRef.current = savedPins;
    savedPinsByKeyRef.current = new Map(savedPins.map((p) => [p.key, p]));
  }, [savedPins]);

  useEffect(() => {
    eventPinsRef.current = eventPins;
    eventPinsByIdRef.current = new Map(eventPins.map((p) => [p.eventId, p]));
    for (const p of eventPins) if (p.pin) pinStylesRef.current.set(p.pin.key, p.pin);
  }, [eventPins]);

  useEffect(() => {
    previewKeyRef.current = hoverPreview ? previewKey(hoverPreview) : null;
  }, [hoverPreview]);

  // Dismiss the preview card on a click outside of it — deliberately not
  // stopping propagation, so an underlying map click (e.g. a different dot)
  // still fires its own handler normally. Presses on the map itself are left
  // to the map's click handlers (a pin swaps or opens the card, empty map
  // closes it): closing here first would make a phone's second tap on the
  // same pin look like a first tap and just reopen the card.
  useEffect(() => {
    if (!hoverPreview) return;
    function handlePointerDown(e: MouseEvent) {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      if (anchorRef.current && !anchorRef.current.contains(target)) {
        setHoverPreview(null);
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [hoverPreview]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
    if (!token) {
      console.error('NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN is not set — copy apps/web/.env.example to .env.local.');
    }
    mapboxgl.accessToken = token ?? '';

    // mapboxgl.Map() throws synchronously if WebGL can't be initialized
    // (disabled, unsupported browser/hardware) — degrade to a message
    // instead of taking the whole page down with an unhandled exception.
    // Coming back to Discover (swipe back from a pin, or the header link)
    // reopens the camera exactly where it was left for this city.
    const savedView = getDiscoverSession().viewports[marketConfigRef.current.slug];
    let map: mapboxgl.Map;
    try {
      map = new mapboxgl.Map({
        container: containerRef.current,
        // Light streets style (route shields, transit/POI icons, labeled
        // neighborhoods) — matches the reference mockup, not a dark map.
        style: 'mapbox://styles/mapbox/streets-v12',
        center: savedView?.center ?? marketConfigRef.current.mapCenter,
        zoom: savedView?.zoom ?? marketConfigRef.current.mapZoom,
        bearing: savedView?.bearing ?? 0,
        pitch: savedView?.pitch ?? 0,
      });
    } catch (err) {
      console.error('Mapbox failed to initialize', err);
      // Synchronous failure right after construction, not a normal render
      // path — there's no non-effect place to catch this one-shot init error.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
      return;
    }

    // Async failures (bad token, style load error) surface here instead.
    map.on('error', (e) => {
      console.error('Mapbox error', e.error);
      setFailed(true);
    });

    // 'top-right' sits directly underneath the side panel at desktop widths
    // (and in the narrow gap next to the filters overlay's kind toggle even
    // after nudging it left), so the zoom buttons end up unreachable —
    // bottom-left is the only corner clear of both the panel and the top
    // filters overlay; Mapbox already stacks its own attribution control
    // there without conflict.
    //
    // Phones are the exception: there the Nearby panel is a bottom sheet that
    // covers bottom-left, so the buttons go top-right, under the filters
    // (map-view.module.css pushes that corner down below them).
    const phoneLayout = window.matchMedia('(max-width: 899px)').matches;
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), phoneLayout ? 'top-right' : 'bottom-left');
    adaptMapToPageZoom(map);

    // The Nearby panel (right side on desktop, bottom sheet on mobile) and
    // the filters bar sit on top of the map, so the canvas's geometric
    // center is not what the user sees as the middle — with the panel over
    // the right 380px, the market center (Manhattan) appeared to open over
    // the Hudson. Camera padding makes every center (initial open, market
    // switch, cluster zoom, and the "nearby" search, which reads getCenter)
    // the middle of the uncovered area instead. Elements opt in with
    // data-map-obstruction and are measured, so this follows the layout.
    const container = containerRef.current;
    function updatePadding() {
      const box = container.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const zoom = getPageZoom(); // rects are on-screen px; Mapbox padding is CSS px
      const pad = { top: 0, right: 0, bottom: 0, left: 0 };
      for (const el of document.querySelectorAll('[data-map-obstruction]')) {
        const r = el.getBoundingClientRect();
        const top = Math.max(r.top, box.top) - box.top;
        const bottom = Math.min(r.bottom, box.bottom) - box.top;
        const left = Math.max(r.left, box.left) - box.left;
        const right = Math.min(r.right, box.right) - box.left;
        if (right <= left || bottom <= top) continue; // not over the map
        if (bottom - top >= box.height * 0.9) {
          // Full-height column: covers one side.
          if (left > box.width / 2) pad.right = Math.max(pad.right, box.width - left);
          else pad.left = Math.max(pad.left, right);
        } else if (top < box.height / 2) {
          pad.top = Math.max(pad.top, bottom);
        } else {
          pad.bottom = Math.max(pad.bottom, box.height - top);
        }
      }
      map.setPadding({
        top: Math.round(pad.top / zoom),
        right: Math.round(pad.right / zoom),
        bottom: Math.round(pad.bottom / zoom),
        left: Math.round(pad.left / zoom),
      });
    }
    const paddingObserver = new ResizeObserver(() => updatePadding());
    // Overlays that come and go (the route planner sheet) announce it, so
    // newly added ones get observed too.
    function observeObstructions() {
      paddingObserver.disconnect();
      paddingObserver.observe(container);
      for (const el of document.querySelectorAll('[data-map-obstruction]')) paddingObserver.observe(el);
      updatePadding();
    }
    observeObstructions();
    window.addEventListener('offmap:map-obstruction-change', observeObstructions);

    // A pan/zoom in flight means the card's frozen pixel position is about
    // to go stale — closing it here is the technical stand-in for "the user
    // clicked away" for that case.
    map.on('dragstart', () => setHoverPreview(null));
    map.on('zoomstart', () => setHoverPreview(null));

    map.on('moveend', () => {
      const c = map.getCenter();
      onMoveEnd({ lat: c.lat, lng: c.lng });
      setViewport(marketConfigRef.current.slug, {
        center: [c.lng, c.lat],
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      });

      reportViewportVenues();
    });

    // Clusters on screen → the list stays "nearby"; none (zoomed in) → it
    // lists exactly the venues in view. Also re-run when the pins change
    // without the camera moving (see the venues effect below).
    function reportViewportVenues() {
      if (!loadedRef.current) return;
      const clustersOnScreen = map.queryRenderedFeatures({ layers: ['clusters'] });
      if (clustersOnScreen.length > 0) {
        onViewportVenuesChange(null);
        return;
      }
      const visible = map.queryRenderedFeatures({ layers: VENUE_POINT_LAYERS });
      const ids = [...new Set(visible.map((f) => f.properties?.id as number).filter((id) => id != null))];
      onViewportVenuesChange(ids);
    }
    reportViewportVenuesRef.current = reportViewportVenues;

    map.on('load', () => {
      const mapColors = getMapPaintColors();

      map.addSource(SOURCE_ID, {
        type: 'geojson',
        data: toFeatureCollection(venuesRef.current, false),
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 44,
      });
      map.addSource(FEATURED_SOURCE_ID, { type: 'geojson', data: toFeatureCollection(venuesRef.current, true) });

      // Clusters — a single circle sized by how many venues it's standing in
      // for, matching the reference's tight bundle-of-dots look at city zoom
      // instead of scattering hundreds of individual pins everywhere.
      map.addLayer({
        id: 'clusters',
        type: 'circle',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': mapColors.clusterColor,
          'circle-radius': ['step', ['get', 'point_count'], 16, 10, 21, 30, 27],
          'circle-stroke-width': 3,
          'circle-stroke-color': '#ffffff',
        },
      });
      map.addLayer({
        id: 'cluster-count',
        type: 'symbol',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Open Sans Semibold', 'Arial Unicode MS Bold'],
          'text-size': 12,
        },
        paint: { 'text-color': mapColors.clusterTextColor },
      });
      // A soft grounding shadow beneath each point, for a touch of lift
      // without adding visual weight — rendered first so the point layer
      // paints on top of it.
      setStarImages(map, mapColors);
      const notFeatured: mapboxgl.FilterSpecification = ['!=', ['get', 'featured'], true];
      const isFeatured: mapboxgl.FilterSpecification = ['==', ['get', 'featured'], true];

      map.addLayer({
        id: 'unclustered-point-shadow',
        type: 'circle',
        source: SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': '#000000',
          'circle-opacity': 0.25,
          'circle-blur': 0.7,
          'circle-radius': 4,
          'circle-translate': [0, 1.5],
        },
      });
      // Minimalist marker — a small translucent sphere with a crisp white
      // outline, matching the same white-stroke language the cluster
      // bubbles already use. Deliberately small so dense areas don't feel
      // cluttered with dozens of pins.
      map.addLayer({
        id: 'unclustered-point',
        type: 'circle',
        source: SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': mapColors.pinColor,
          'circle-opacity': 0.9,
          'circle-radius': 5,
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff',
        },
      });
      // Featured venues: a star in the same pin color (shadow baked into the
      // image), from the unclustered source so it shows at every zoom.
      map.addLayer({
        id: 'featured-point',
        type: 'symbol',
        source: FEATURED_SOURCE_ID,
        layout: {
          'icon-image': FEATURED_VENUE_STAR,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      // One-off event locations — never clustered (counts are small, and
      // clicking one should always go straight to that one event, not a
      // cluster-of-events interaction nobody asked for).
      map.addSource(EVENT_SOURCE_ID, { type: 'geojson', data: toEventFeatureCollection(eventPinsRef.current) });
      map.addLayer({
        id: 'event-point-shadow',
        type: 'circle',
        source: EVENT_SOURCE_ID,
        filter: ['all', ['!', ['has', 'pinKey']], notFeatured],
        paint: {
          'circle-color': '#000000',
          'circle-opacity': 0.25,
          'circle-blur': 0.7,
          'circle-radius': 4,
          'circle-translate': [0, 1.5],
        },
      });
      map.addLayer({
        id: 'event-point',
        type: 'circle',
        source: EVENT_SOURCE_ID,
        filter: ['all', ['!', ['has', 'pinKey']], notFeatured],
        paint: {
          'circle-color': mapColors.eventPinColor,
          'circle-opacity': 0.9,
          'circle-radius': 5,
          'circle-stroke-width': 1.75,
          'circle-stroke-color': mapColors.eventPinStroke,
        },
      });
      // Featured events: a granite star. Organizer custom pins still win
      // (they're excluded here and drawn by event-custom-pin below).
      map.addLayer({
        id: 'event-featured-point',
        type: 'symbol',
        source: EVENT_SOURCE_ID,
        filter: ['all', ['!', ['has', 'pinKey']], isFeatured],
        layout: {
          'icon-image': FEATURED_EVENT_STAR,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      // Organizer custom pins (emoji / logo), drawn above everything else.
      map.on('styleimagemissing', (e: { id: string }) => {
        const style = pinStylesRef.current.get(e.id);
        if (style) addPinImage(map, style);
      });
      map.addLayer({
        id: 'event-custom-pin',
        type: 'symbol',
        source: EVENT_SOURCE_ID,
        filter: ['has', 'pinKey'],
        layout: {
          'icon-image': ['get', 'pinKey'],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      // Your saves and flags ("Saves" mode) — above every other pin.
      addSavedPinImages(map);
      map.addSource(SAVED_SOURCE_ID, { type: 'geojson', data: toSavedPinFeatureCollection(savedPinsRef.current) });
      map.addLayer({
        id: SAVED_PIN_LAYER,
        type: 'symbol',
        source: SAVED_SOURCE_ID,
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'symbol-sort-key': ['get', 'sort'],
        },
      });
      // Hover cards are a mouse affordance. Phones fire emulated mousemove
      // on every tap, which would start the hover timer in a race with the
      // tap's own click, so touch-first devices skip hover cards — and get
      // the card from a tap instead (previewOnTap below).
      const canHover = window.matchMedia('(hover: hover)').matches;

      // Touch only: the first tap on a pin opens its preview card, and
      // returns true so the caller stops there; a second tap on the same pin
      // (or a tap on the card) goes on to open the page. While a route is
      // being planned the pin opens the planner's own "Add to route" card
      // instead, so this steps aside.
      function previewOnTap(next: HoverPreview): boolean {
        if (canHover || getDiscoverSession().route) return false;
        const key = previewKey(next);
        if (previewKeyRef.current === key) return false;
        cancelClose();
        previewKeyRef.current = key;
        const width = map.getContainer().clientWidth;
        const x =
          width > PREVIEW_EDGE_INSET * 2
            ? Math.min(Math.max(next.point.x, PREVIEW_EDGE_INSET), width - PREVIEW_EDGE_INSET)
            : width / 2;
        setHoverPreview({ ...next, point: { x, y: next.point.y } });
        return true;
      }

      function tapPoint(e: mapboxgl.MapMouseEvent) {
        const point = { x: e.point.x, y: e.point.y };
        return { point, anchor: point.y < TOP_FLIP_THRESHOLD ? ('below' as const) : ('above' as const) };
      }

      map.on('click', SAVED_PIN_LAYER, (e) => {
        if (isMapInteractionSuspended()) return;
        const key = e.features?.[0]?.properties?.key as string | undefined;
        const saved = key ? savedPinsByKeyRef.current.get(key) : undefined;
        if (!saved) return;
        if (
          previewOnTap(
            saved.kind === 'venue'
              ? { kind: 'venue', venue: saved.venue, ...tapPoint(e) }
              : { kind: 'event', pin: saved.pin, ...tapPoint(e) }
          )
        )
          return;
        setHoverPreview(null);
        if (saved.kind === 'event') {
          onEventPinClick(saved.pin.eventId);
          return;
        }
        onPointClick(
          saved.venue,
          new DOMRect(e.point.x - CLICK_ORIGIN_SIZE / 2, e.point.y - CLICK_ORIGIN_SIZE / 2, CLICK_ORIGIN_SIZE, CLICK_ORIGIN_SIZE)
        );
      });

      for (const layer of EVENT_POINT_LAYERS) {
        map.on('click', layer, (e) => {
          if (isMapInteractionSuspended()) return;
          const eventId = e.features?.[0]?.properties?.eventId;
          if (eventId == null) return;
          const pin = eventPinsByIdRef.current.get(eventId);
          if (pin && previewOnTap({ kind: 'event', pin, ...tapPoint(e) })) return;
          setHoverPreview(null);
          onEventPinClick(eventId);
        });
      }

      // The freehand draw tool's live stroke / settled shape. Always holds
      // zero features, one LineString (mid-stroke), or one Polygon (settled)
      // — never both — so the two geometry-type filters below never fight
      // over what to show.
      map.addSource(DRAW_SOURCE_ID, { type: 'geojson', data: EMPTY_COLLECTION });
      map.addLayer({
        id: 'draw-stroke-line',
        type: 'line',
        source: DRAW_SOURCE_ID,
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': mapColors.drawColor, 'line-width': 3, 'line-opacity': 0.9 },
      });
      map.addLayer({
        id: 'draw-polygon-fill',
        type: 'fill',
        source: DRAW_SOURCE_ID,
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': mapColors.drawColor, 'fill-opacity': 0.12 },
      });
      map.addLayer({
        id: 'draw-polygon-outline',
        type: 'line',
        source: DRAW_SOURCE_ID,
        filter: ['==', ['geometry-type'], 'Polygon'],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': mapColors.drawColor, 'line-width': 2, 'line-opacity': 0.9 },
      });

      // Route planner's primary + alternate lines. Both inserted with an
      // explicit beforeId so routes always paint beneath venue/event pins —
      // pins stay legible where they cross a route line.
      map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: EMPTY_COLLECTION });
      map.addLayer(
        {
          id: 'route-line-alt',
          type: 'line',
          source: ROUTE_SOURCE_ID,
          filter: ['==', ['get', 'isPrimary'], false],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          // Same hue as the primary route/pins, just visually de-emphasized
          // — "that color but a bit greyed out", not a different color.
          paint: { 'line-color': mapColors.pinColor, 'line-width': 4, 'line-opacity': 0.35 },
        },
        'unclustered-point-shadow'
      );
      map.addLayer(
        {
          id: 'route-line-primary',
          type: 'line',
          source: ROUTE_SOURCE_ID,
          filter: ['==', ['get', 'isPrimary'], true],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': mapColors.pinColor, 'line-width': 5, 'line-opacity': 0.95 },
        },
        'unclustered-point-shadow'
      );

      // Clicking a de-emphasized alternate promotes it to the selected
      // route — swaps which line reads as "primary" and re-filters the
      // visible pins to whatever's now closest to it.
      map.on('click', 'route-line-alt', (e) => {
        if (isMapInteractionSuspended()) return;
        const routeId = e.features?.[0]?.properties?.routeId as string | undefined;
        if (!routeId) return;
        updateRoutePlan((plan) => (plan.selectedRouteId === routeId ? plan : { ...plan, selectedRouteId: routeId }));
      });

      // Route stop markers ("A", 1, 2, …, "B"). No beforeId — appended
      // last, so they paint above venue/event pins and route lines, always
      // legible regardless of pin density underneath.
      map.addSource(ROUTE_ENDPOINTS_SOURCE_ID, { type: 'geojson', data: EMPTY_COLLECTION });
      map.addLayer({
        id: 'route-endpoint-circle',
        type: 'circle',
        source: ROUTE_ENDPOINTS_SOURCE_ID,
        paint: {
          'circle-color': endpointColorExpression(mapColors.pinColor),
          'circle-radius': 11,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });
      map.addLayer({
        id: 'route-endpoint-label',
        type: 'symbol',
        source: ROUTE_ENDPOINTS_SOURCE_ID,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold', 'Arial Unicode MS Bold'],
          'text-size': 11,
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#ffffff' },
      });

      // Resolves a "pick on map" click to a label via reverse geocoding,
      // falling back to a plain coordinate label if Mapbox has nothing at
      // that exact spot (open water, etc.) rather than failing the pick.
      async function resolveMapPick(point: { lat: number; lng: number }) {
        const market = marketConfigRef.current.slug;
        let label = `Dropped pin (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)})`;
        try {
          const resolved = await reverseGeocode(point);
          if (resolved) label = resolved.label;
        } catch (err) {
          console.error('reverseGeocode failed', err);
        }
        addRouteStop({ key: `pin:${point.lng.toFixed(5)},${point.lat.toFixed(5)}`, label, lat: point.lat, lng: point.lng }, market);
      }

      // The generic (not layer-scoped) click handler for "pick a point on
      // the map" — deliberately not filtered to a layer, since the user
      // should be able to drop a pin anywhere, including on top of an
      // existing venue pin or cluster (those handlers no-op during a pick
      // via isMapInteractionSuspended, same as they already do mid-draw).
      map.on('click', (e) => {
        if (pickingRef.current) {
          setPicking(false);
          resolveMapPick({ lat: e.lngLat.lat, lng: e.lngLat.lng });
          return;
        }
        // A click on empty map closes the preview card (a pin's own handler
        // takes care of clicks on pins).
        const pinLayers = ['clusters', ...VENUE_POINT_LAYERS, ...EVENT_POINT_LAYERS, SAVED_PIN_LAYER].filter((id) => map.getLayer(id));
        if (map.queryRenderedFeatures(e.point, { layers: pinLayers }).length === 0) setHoverPreview(null);
      });

      map.on('click', 'clusters', (e) => {
        if (isMapInteractionSuspended()) return;
        const [feature] = map.queryRenderedFeatures(e.point, { layers: ['clusters'] });
        const clusterId = feature?.properties?.cluster_id;
        const pointCount = (feature?.properties?.point_count as number | undefined) ?? 1000;
        const source = map.getSource(SOURCE_ID) as mapboxgl.GeoJSONSource;
        if (clusterId == null) return;

        source.getClusterLeaves(clusterId, pointCount, 0, (err, leaves) => {
          if (err || !leaves) return;
          const ids = leaves.map((leaf) => leaf.properties?.id as number).filter((id) => id != null);
          onClusterClick(ids);
        });

        source.getClusterExpansionZoom(clusterId, (err, zoom) => {
          if (err || zoom == null) return;
          map.easeTo({ center: (feature.geometry as Point).coordinates as [number, number], zoom });
        });
      });

      for (const layer of VENUE_POINT_LAYERS) {
        map.on('click', layer, (e) => {
          if (isMapInteractionSuspended()) return;
          const id = e.features?.[0]?.properties?.id;
          if (id == null) return;
          const venue = venuesByIdRef.current.get(id);
          if (!venue) return;
          if (previewOnTap({ kind: 'venue', venue, ...tapPoint(e) })) return;
          setHoverPreview(null);
          const rect = new DOMRect(
            e.point.x - CLICK_ORIGIN_SIZE / 2,
            e.point.y - CLICK_ORIGIN_SIZE / 2,
            CLICK_ORIGIN_SIZE,
            CLICK_ORIGIN_SIZE
          );
          onPointClick(venue, rect);
        });
      }

      for (const layer of VENUE_POINT_LAYERS) {
        map.on('mousemove', layer, (e) => {
          if (!canHover || isMapInteractionSuspended()) return;
          // Moving over any pin means the mouse hasn't actually left the
          // hover area — cancel a close that started on the way here (e.g.
          // re-entering the same pin, or arriving at a different one).
          cancelClose();
          const feature = e.features?.[0];
          const id = feature?.properties?.id as number | undefined;
          if (id == null || hoveredIdRef.current === `venue:${id}`) return;
          hoveredIdRef.current = `venue:${id}`;
          if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
          const point = { x: e.point.x, y: e.point.y };
          const anchor = point.y < TOP_FLIP_THRESHOLD ? 'below' : 'above';
          hoverTimerRef.current = setTimeout(() => {
            const hoveredVenue = venuesByIdRef.current.get(id);
            if (!hoveredVenue) return;
            setHoverPreview({ kind: 'venue', venue: hoveredVenue, point, anchor });
          }, HOVER_DELAY_MS);
        });
      }

      // Event pins (plain, featured and organizer custom) get the same hover
      // card behavior, with the event's own card.
      for (const layer of EVENT_POINT_LAYERS) {
        map.on('mousemove', layer, (e) => {
          if (!canHover || isMapInteractionSuspended()) return;
          cancelClose();
          const id = e.features?.[0]?.properties?.eventId as number | undefined;
          if (id == null || hoveredIdRef.current === `event:${id}`) return;
          hoveredIdRef.current = `event:${id}`;
          if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
          const point = { x: e.point.x, y: e.point.y };
          const anchor = point.y < TOP_FLIP_THRESHOLD ? 'below' : 'above';
          hoverTimerRef.current = setTimeout(() => {
            const pin = eventPinsByIdRef.current.get(id);
            if (!pin) return;
            setHoverPreview({ kind: 'event', pin, point, anchor });
          }, HOVER_DELAY_MS);
        });
      }

      map.on('mousemove', SAVED_PIN_LAYER, (e) => {
        if (!canHover || isMapInteractionSuspended()) return;
        cancelClose();
        const key = e.features?.[0]?.properties?.key as string | undefined;
        if (!key || hoveredIdRef.current === `saved:${key}`) return;
        hoveredIdRef.current = `saved:${key}`;
        if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
        const point = { x: e.point.x, y: e.point.y };
        const anchor = point.y < TOP_FLIP_THRESHOLD ? 'below' : 'above';
        hoverTimerRef.current = setTimeout(() => {
          const saved = savedPinsByKeyRef.current.get(key);
          if (!saved) return;
          setHoverPreview(
            saved.kind === 'venue'
              ? { kind: 'venue', venue: saved.venue, point, anchor }
              : { kind: 'event', pin: saved.pin, point, anchor }
          );
        }, HOVER_DELAY_MS);
      });

      function handlePinMouseLeave() {
        // Phones fire emulated mouse events on each tap; without this the
        // next tap anywhere would start closing a tapped-open card.
        if (!canHover) return;
        hoveredIdRef.current = null;
        if (hoverTimerRef.current) {
          clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = null;
        }
        // A visible card gets a brief grace period rather than closing
        // instantly — cancelled if the mouse lands back on a pin or on the
        // card itself (see the anchor's onMouseEnter below), which is what
        // lets a user actually move the mouse onto the card to interact
        // with it instead of it vanishing the moment they leave the pin.
        scheduleClose();
      }
      for (const layer of [...VENUE_POINT_LAYERS, ...EVENT_POINT_LAYERS, SAVED_PIN_LAYER]) {
        map.on('mouseleave', layer, handlePinMouseLeave);
      }

      for (const layer of ['clusters', ...VENUE_POINT_LAYERS, ...EVENT_POINT_LAYERS, SAVED_PIN_LAYER, 'route-line-alt']) {
        // Unguarded, these fight the draw tool's cursor: crossing a pin
        // mid-stroke would flip it to 'pointer' on enter and '' on leave,
        // stomping the paintbrush cursor set in handleStartDraw below.
        map.on('mouseenter', layer, () => {
          if (isMapInteractionSuspended()) return;
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layer, () => {
          if (isMapInteractionSuspended()) return;
          map.getCanvas().style.cursor = '';
        });
      }

      loadedRef.current = true;
      setMapLoaded(true);
    });

    // --- Freehand draw tool -------------------------------------------
    // Bound to this specific `map` instance, exposed to the button in
    // render scope via startDrawRef/resetDrawRef (this effect only runs
    // once, so those refs get set exactly once, here).
    //
    // Gestures while armed: one finger (or a mouse drag) draws, two fingers
    // still pinch/pan the map. dragPan is deliberately left ENABLED — Mapbox
    // derives the canvas's CSS touch-action from it, and disabling it handed
    // one-finger drags to the browser, which scrolled / pull-to-refreshed
    // the page mid-stroke on phones. Instead each drawing gesture's own
    // mousedown/touchstart is preventDefault()ed on the map event, which
    // stops Mapbox's pan/zoom handlers for that gesture only.

    function getDrawSource() {
      return map.getSource(DRAW_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined;
    }

    function clearDrawLayer() {
      getDrawSource()?.setData(EMPTY_COLLECTION);
    }

    function redrawStroke() {
      drawRafRef.current = null;
      getDrawSource()?.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: drawPathRef.current.map((p) => [p.lng, p.lat]) },
          },
        ],
      });
    }

    // Which input is mid-stroke: the drawing finger's touch identifier, or
    // the mouse. Both null = armed but not drawing right now.
    let strokeTouchId: number | null = null;
    let mouseStrokeActive = false;

    function handleDrawMouseMove(e: mapboxgl.MapMouseEvent | mapboxgl.MapTouchEvent) {
      drawPathRef.current.push({ lng: e.lngLat.lng, lat: e.lngLat.lat });
      // Raw mousemove can fire well above 60/s during a fast drag —
      // coalesce redraws to one per animation frame instead of jank.
      if (drawRafRef.current == null) {
        drawRafRef.current = requestAnimationFrame(redrawStroke);
      }
    }

    // Mapbox registers its own touch listeners as passive, so nothing it
    // calls can stop the browser scrolling the page; this native,
    // non-passive one can. Only blocks while a finger is actually drawing.
    function blockNativeTouchMove(ev: TouchEvent) {
      if (strokeTouchId != null && ev.cancelable) ev.preventDefault();
    }

    function teardownStrokeListeners() {
      map.off('mousemove', handleDrawMouseMove);
      map.off('mouseup', handleDrawMouseUp);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      map.off('touchmove', handleDrawTouchMove);
      map.off('touchend', handleDrawTouchEnd);
      map.off('touchcancel', handleDrawTouchCancel);
      strokeTouchId = null;
      mouseStrokeActive = false;
      if (drawRafRef.current != null) {
        cancelAnimationFrame(drawRafRef.current);
        drawRafRef.current = null;
      }
    }

    // Throws away a half-drawn stroke but stays armed for another try.
    function discardStroke() {
      teardownStrokeListeners();
      drawPathRef.current = [];
      clearDrawLayer();
    }

    function disarm() {
      teardownStrokeListeners();
      drawPathRef.current = [];
      map.getCanvas().style.cursor = '';
      document.removeEventListener('keydown', handleDrawEscape);
      map.off('mousedown', handleDrawMouseDown);
      map.off('touchstart', handleDrawTouchStart);
      container.removeEventListener('touchmove', blockNativeTouchMove);
      setDrawArmed(false);
    }

    function finishStroke() {
      // Guards against Mapbox's own 'mouseup' and the window fallback both
      // firing for the same release (the canvas event bubbles to window
      // too) — without this, a release over the map would run this twice.
      if (!mouseStrokeActive && strokeTouchId == null) return;
      const path = drawPathRef.current;
      if (path.length < MIN_DRAW_POINTS) {
        // A tap or a tiny jitter, not a shape — keep the tool armed rather
        // than kicking the user out of it.
        discardStroke();
        return;
      }
      // Auto-close the shape, connecting the release point back to the
      // start — a lasso stroke, not an open line. The settled polygon is
      // drawn by the render-scope effect that watches session.drawn.
      const closedRing = [...path, path[0]];
      disarm();
      setDrawnArea({ market: marketConfigRef.current.slug, ring: closedRing });
    }

    function handleDrawMouseUp() {
      finishStroke();
    }

    function handleWindowMouseUp() {
      // Covers a stroke that's dragged off the map div and released
      // outside it — Mapbox's own 'mouseup' only fires for releases over
      // the canvas, so without this the tool would stay stuck mid-draw.
      finishStroke();
    }

    function handleDrawMouseDown(e: mapboxgl.MapMouseEvent) {
      if (e.originalEvent.button !== 0) return;
      e.preventDefault(); // this drag draws; Mapbox skips its pan for it
      e.originalEvent.preventDefault(); // no text selection while dragging
      mouseStrokeActive = true;
      drawPathRef.current = [{ lng: e.lngLat.lng, lat: e.lngLat.lat }];
      map.on('mousemove', handleDrawMouseMove);
      map.on('mouseup', handleDrawMouseUp);
      window.addEventListener('mouseup', handleWindowMouseUp, { once: true });
    }

    function handleDrawTouchStart(e: mapboxgl.MapTouchEvent) {
      if (e.originalEvent.touches.length !== 1) {
        // A second finger landed: the user is moving the map, not drawing.
        // Drop the partial stroke and let Mapbox's pinch/pan take over.
        if (strokeTouchId != null) discardStroke();
        return;
      }
      e.preventDefault(); // this finger draws; Mapbox skips pan/zoom for it
      strokeTouchId = e.originalEvent.changedTouches[0]?.identifier ?? 0;
      drawPathRef.current = [{ lng: e.lngLat.lng, lat: e.lngLat.lat }];
      map.on('touchmove', handleDrawTouchMove);
      map.on('touchend', handleDrawTouchEnd);
      map.on('touchcancel', handleDrawTouchCancel);
    }

    function handleDrawTouchMove(e: mapboxgl.MapTouchEvent) {
      if (strokeTouchId == null || e.originalEvent.touches.length !== 1) return;
      handleDrawMouseMove(e);
    }

    function handleDrawTouchEnd(e: mapboxgl.MapTouchEvent) {
      if (strokeTouchId == null) return;
      // Only the drawing finger lifting ends the stroke.
      const ended = Array.from(e.originalEvent.changedTouches).some((t) => t.identifier === strokeTouchId);
      if (ended) finishStroke();
    }

    function handleDrawTouchCancel() {
      // The OS took the touch away (e.g. a system gesture) — drop the
      // half-drawn stroke but stay armed so the user can try again.
      discardStroke();
    }

    function handleDrawEscape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !drawArmedRef.current) return;
      discardStroke();
      disarm();
    }

    function handleStartDraw() {
      if (drawArmedRef.current) return;
      setHoverPreview(null);
      map.getCanvas().style.cursor = PAINTBRUSH_CURSOR;
      map.on('mousedown', handleDrawMouseDown);
      map.on('touchstart', handleDrawTouchStart);
      container.addEventListener('touchmove', blockNativeTouchMove, { passive: false });
      document.addEventListener('keydown', handleDrawEscape);
      drawPathRef.current = [];
      clearDrawLayer();
      setDrawArmed(true);
    }

    function handleResetDraw() {
      if (drawArmedRef.current) {
        discardStroke();
        disarm();
      }
      clearDrawLayer();
      setDrawnArea(null);
    }

    startDrawRef.current = handleStartDraw;
    resetDrawRef.current = handleResetDraw;
    // --------------------------------------------------------------------

    mapRef.current = map;
    const initial = map.getCenter();
    onMoveEnd({ lat: initial.lat, lng: initial.lng });

    // The pull chain toggles theme by mutating data-theme directly (no
    // React state/context involved), so this is the only way for the map's
    // canvas-rendered paint properties to find out it changed.
    const themeObserver = new MutationObserver(() => {
      if (!loadedRef.current) return;
      const colors = getMapPaintColors();
      map.setPaintProperty('clusters', 'circle-color', colors.clusterColor);
      map.setPaintProperty('cluster-count', 'text-color', colors.clusterTextColor);
      map.setPaintProperty('unclustered-point', 'circle-color', colors.pinColor);
      map.setPaintProperty('event-point', 'circle-color', colors.eventPinColor);
      map.setPaintProperty('event-point', 'circle-stroke-color', colors.eventPinStroke);
      setStarImages(map, colors);
      map.setPaintProperty('draw-stroke-line', 'line-color', colors.drawColor);
      map.setPaintProperty('draw-polygon-fill', 'fill-color', colors.drawColor);
      map.setPaintProperty('draw-polygon-outline', 'line-color', colors.drawColor);
      map.setPaintProperty('route-line-primary', 'line-color', colors.pinColor);
      map.setPaintProperty('route-line-alt', 'line-color', colors.pinColor);
      map.setPaintProperty('route-endpoint-circle', 'circle-color', endpointColorExpression(colors.pinColor));
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      loadedRef.current = false;
      themeObserver.disconnect();
      paddingObserver.disconnect();
      window.removeEventListener('offmap:map-obstruction-change', observeObstructions);
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      // map.remove() tears down the map's own listeners, but these
      // document/window-level ones would otherwise outlive it.
      document.removeEventListener('keydown', handleDrawEscape);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      container.removeEventListener('touchmove', blockNativeTouchMove);
      if (drawRafRef.current != null) cancelAnimationFrame(drawRafRef.current);
      startDrawRef.current = () => {};
      resetDrawRef.current = () => {};
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    (map.getSource(SOURCE_ID) as mapboxgl.GeoJSONSource | undefined)?.setData(toFeatureCollection(venues, false));
    (map.getSource(FEATURED_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined)?.setData(toFeatureCollection(venues, true));
    // A different set of pins (a filter, a time pick, events arriving) can
    // add or remove clusters with no camera move — re-check once drawn.
    const recheck = () => reportViewportVenuesRef.current();
    map.once('idle', recheck);
    return () => {
      map.off('idle', recheck);
    };
  }, [venues]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const source = map.getSource(EVENT_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined;
    source?.setData(toEventFeatureCollection(eventPins));
  }, [eventPins]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    (map.getSource(SAVED_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined)?.setData(toSavedPinFeatureCollection(savedPins));
  }, [savedPins, mapLoaded]);

  // The settled drawn area (session.drawn) ↔ the draw layer. Also what
  // redraws it after coming back to the page. Skipped while armed: the
  // layer is showing the live stroke then.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || drawArmedRef.current) return;
    const source = map.getSource(DRAW_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined;
    source?.setData(
      drawn
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'Polygon', coordinates: [drawn.ring.map((p) => [p.lng, p.lat])] },
              },
            ],
          }
        : EMPTY_COLLECTION
    );
  }, [drawn, mapLoaded]);

  // While the draw tool is armed on a phone, the page itself must not move:
  // no scroll, no rubber-banding, no pull-to-refresh under the finger.
  useEffect(() => {
    if (!drawArmed) return;
    const { body, documentElement } = document;
    const prev = { overflow: body.style.overflow, overscroll: documentElement.style.overscrollBehavior };
    body.style.overflow = 'hidden';
    documentElement.style.overscrollBehavior = 'none';
    return () => {
      body.style.overflow = prev.overflow;
      documentElement.style.overscrollBehavior = prev.overscroll;
    };
  }, [drawArmed]);

  // Route lines: the chosen route bold, alternates faded (tap one to switch).
  const routeLines = route && route.stops.length >= 2 ? route.routes : null;
  const chosenRouteId = selectedRoute(route)?.id ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const source = map.getSource(ROUTE_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined;
    source?.setData(routeLines && chosenRouteId ? buildRouteFeatureCollection(routeLines, chosenRouteId) : EMPTY_COLLECTION);
  }, [routeLines, chosenRouteId, mapLoaded]);

  // Stop markers appear the moment a stop is added, before any directions.
  const routeStops = route?.stops ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const source = map.getSource(ROUTE_ENDPOINTS_SOURCE_ID) as mapboxgl.GeoJSONSource | undefined;
    source?.setData(routeStops ? toStopsFeatureCollection(routeStops) : EMPTY_COLLECTION);
  }, [routeStops, mapLoaded]);

  // A saved route just opened: frame all of its stops once — after the
  // switch to the route's city, if it needed one (the city jump would
  // otherwise land on top of the fit).
  const fitPending = route?.fitPending === true && route.market === marketConfig.slug;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || !fitPending) return;
    const stops = getDiscoverSession().route?.stops ?? [];
    if (stops.length > 0) {
      const bounds = new mapboxgl.LngLatBounds();
      for (const stop of stops) bounds.extend([stop.lng, stop.lat]);
      map.fitBounds(bounds, { padding: 60, maxZoom: 15 });
    }
    updateRoutePlan((plan) => ({ ...plan, fitPending: false }));
  }, [fitPending, mapLoaded]);

  // Planner gone (cleared, or dropped by a city switch) → stop any pick.
  const routeOpen = route != null;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing with the external session store
    if (!routeOpen) setPicking(false);
  }, [routeOpen]);

  // Crosshair cursor while a map click is armed to add a stop — doesn't
  // need the mount-once effect's indirection since it only touches cursor
  // style, not event-listener registration.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = picking ? 'crosshair' : '';
  }, [picking]);

  // Rail tools are mutually exclusive (the session store keeps only one of
  // drawn / route at a time) — activating one tears down the other.
  const drawActive = drawArmed || drawn != null;

  function handleDrawToolClick() {
    if (drawActive) {
      resetDrawRef.current();
      return;
    }
    setPicking(false);
    if (route) clearRoutePlan();
    startDrawRef.current();
  }

  function handleRouteToolClick() {
    if (route) {
      setPicking(false);
      clearRoutePlan();
      return;
    }
    if (drawActive) resetDrawRef.current();
    setHoverPreview(null);
    startRoutePlan(marketConfig.slug);
  }

  function handleCloseRoute() {
    setPicking(false);
    clearRoutePlan();
  }

  if (failed) {
    return (
      <div className={styles.map}>
        <EmptyState
          icon={<MapTrifoldIcon weight="duotone" size={32} />}
          title="Map couldn't load"
          subtitle="Your browser may not support WebGL, or the map failed to load. Try a different browser, or check NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN."
        />
      </div>
    );
  }

  return (
    <div className={`${styles.mapWrap} ${drawArmed ? styles.drawArmed : ''}`}>
      <div ref={containerRef} className={styles.map} />
      <MapToolRail
        tools={[
          {
            key: 'draw',
            label: drawActive ? 'Clear drawn area' : 'Draw an area to filter the map',
            icon: drawActive ? <XIcon weight="bold" size={18} /> : <PaintBrushIcon weight="bold" size={18} />,
            active: drawActive,
            onClick: handleDrawToolClick,
          },
          {
            key: 'route',
            label: route ? 'Clear route' : 'Plan a route and show nearby places',
            icon: route ? <XIcon weight="bold" size={18} /> : <RoadHorizonIcon weight="bold" size={18} />,
            active: route != null,
            onClick: handleRouteToolClick,
          },
        ]}
      />
      {drawArmed ? (
        // The paintbrush cursor is desktop's only sign the tool is armed —
        // touch has no cursor, so say it in words for everyone.
        <div className={styles.drawHint} role="status">
          <span className={styles.drawHintTouch}>Draw with one finger · two fingers move the map</span>
          <span className={styles.drawHintMouse}>Click and drag around an area · Esc to cancel</span>
          <button type="button" className={styles.drawHintCancel} onClick={() => resetDrawRef.current()}>
            Cancel
          </button>
        </div>
      ) : null}
      {route ? (
        <RoutePlannerPanel
          plan={route}
          venues={allVenues}
          picking={picking}
          onPickingChange={setPicking}
          onClose={handleCloseRoute}
        />
      ) : null}
      {hoverPreview ? (
        <div
          ref={anchorRef}
          className={`${styles.previewAnchor} ${hoverPreview.anchor === 'below' ? styles.previewAnchorBelow : ''}`}
          style={{ left: hoverPreview.point.x, top: hoverPreview.point.y }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          {hoverPreview.kind === 'venue' ? (
            <PointPreviewCard
              venue={hoverPreview.venue}
              onDismiss={() => setHoverPreview(null)}
              onOpen={(rect) => {
                const venue = hoverPreview.venue;
                setHoverPreview(null);
                onPointClick(venue, rect);
              }}
            />
          ) : (
            <EventPreviewCard
              event={hoverPreview.pin.preview}
              onDismiss={() => setHoverPreview(null)}
              onOpen={() => {
                const eventId = hoverPreview.pin.eventId;
                setHoverPreview(null);
                onEventPinClick(eventId);
              }}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
