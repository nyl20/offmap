// Mirrors packages/shared/src/markets.ts — keep in sync by hand. data/ingestion
// runs plain ESM Node with no TS build step, so it can't import the .ts file
// directly. Same "copy-pasted, kept in sync by hand" discipline this repo
// already uses for the category vocabulary (see packages/shared/src/categories.ts's
// header comment).

export const MARKET_SLUGS = ['nyc', 'metro-detroit'];

export const DEFAULT_MARKET_SLUG = 'nyc';

export const MARKETS = {
  nyc: {
    slug: 'nyc',
    displayName: 'New York City',
    shortName: 'NYC',
    // = today's db/funnel.js NYC const, unchanged
    coreBbox: { minLng: -74.26, maxLng: -73.70, minLat: 40.49, maxLat: 40.92 },
    // = today's geocoding/mapbox.js TRI_STATE_BBOX, unchanged
    geocodeBbox: { minLng: -75.5, maxLng: -71.5, minLat: 39.0, maxLat: 42.5 },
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
    mapCenter: [-83.15, 42.37],
    mapZoom: 10.5,
    geocodeProximity: [-83.0458, 42.3314],
    timezone: 'America/Detroit',
  },
};

export function getMarket(slug) {
  return MARKETS[slug];
}

export function isMarketSlug(slug) {
  return MARKET_SLUGS.includes(slug);
}

export function inBbox(lat, lng, bbox) {
  return lat >= bbox.minLat && lat <= bbox.maxLat
      && lng >= bbox.minLng && lng <= bbox.maxLng;
}
