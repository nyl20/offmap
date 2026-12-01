// Canonical market (city/region) config. Both `apps/web` and `apps/mobile`
// read from this module directly. `data/ingestion` runs plain ESM Node with
// no TS build step and can't import this file, so it keeps a hand-synced
// mirror at data/ingestion/config/markets.js — same "copy-pasted, kept in
// sync by hand" discipline this package already uses for categories.ts's
// vocabulary (see that file's header comment).
//
// Two bboxes per market, not one, because the two existing concepts they
// replace have deliberately different widths:
//  - coreBbox: tight — validates scraper-supplied raw coordinates before
//    trusting them (funnel.js's upsertVenue), and scopes the admin review API.
//  - geocodeBbox: wide — the Mapbox Geocoding bbox= search hint + post-hoc
//    result sanity check (geocoding/mapbox.js), loose enough to tolerate
//    legitimately-just-outside-the-core addresses.

export const MARKET_SLUGS = ['nyc', 'metro-detroit'] as const;

export type MarketSlug = (typeof MARKET_SLUGS)[number];

export type MarketBbox = {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
};

export type MarketConfig = {
  slug: MarketSlug;
  displayName: string;
  shortName: string;
  coreBbox: MarketBbox;
  geocodeBbox: MarketBbox;
  mapCenter: [number, number];
  mapZoom: number;
  geocodeProximity: [number, number];
  timezone: string;
};

export const DEFAULT_MARKET_SLUG: MarketSlug = 'nyc';

export const MARKETS: Record<MarketSlug, MarketConfig> = {
  nyc: {
    slug: 'nyc',
    displayName: 'New York City',
    shortName: 'NYC',
    // = today's db/funnel.js NYC const, unchanged
    coreBbox: { minLng: -74.26, maxLng: -73.70, minLat: 40.49, maxLat: 40.92 },
    // = today's geocoding/mapbox.js TRI_STATE_BBOX, unchanged
    geocodeBbox: { minLng: -75.5, maxLng: -71.5, minLat: 39.0, maxLat: 42.5 },
    // = today's map-view.tsx NYC_CENTER, unchanged
    mapCenter: [-73.99, 40.72],
    mapZoom: 12.5,
    geocodeProximity: [-73.9712, 40.7831],
    timezone: 'America/New_York',
  },
  'metro-detroit': {
    slug: 'metro-detroit',
    displayName: 'Metro Detroit',
    shortName: 'Detroit',
    coreBbox: { minLng: -84.0, maxLng: -82.8, minLat: 42.0, maxLat: 42.9 },
    geocodeBbox: { minLng: -84.3, maxLng: -82.4, minLat: 41.7, maxLat: 43.3 },
    // Wider default zoom than NYC's 12.5 — Detroit+Ann Arbor spans a
    // materially bigger footprint than NYC's single-borough-cluster default.
    mapCenter: [-83.15, 42.37],
    mapZoom: 10.5,
    geocodeProximity: [-83.0458, 42.3314],
    timezone: 'America/Detroit',
  },
};

export function getMarket(slug: string): MarketConfig | undefined {
  return MARKETS[slug as MarketSlug];
}

export function isMarketSlug(slug: string): slug is MarketSlug {
  return (MARKET_SLUGS as readonly string[]).includes(slug);
}
