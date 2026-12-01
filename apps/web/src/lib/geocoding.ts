import type { MarketConfig } from '@offmap/shared';

export type GeocodeSuggestion = {
  id: string;
  label: string;
  lat: number;
  lng: number;
  /** Secondary line shown in the suggestion dropdown only — e.g. a venue's
   * neighborhood — never written into the input on selection. */
  sublabel?: string;
  /** Set only for a match against the app's own venue database — lets the
   * dropdown show that venue's category icon instead of a generic pin. */
  categoryId?: string;
};

const GEOCODING_URL = 'https://api.mapbox.com/geocoding/v5/mapbox.places';

// Interactive forward-geocoding for the route planner's start/end inputs —
// a sibling to the server-side geocoder in data/ingestion/geocoding/mapbox.js
// but deliberately different in three ways, since the use case differs:
// 1. Uses the public NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN (client-side), not the
//    server's private token.
// 2. Returns up to `limit` ranked candidates instead of forcing a single
//    best guess — this is an interactive picker where the user disambiguates.
// 3. Includes `place`/`neighborhood` in `types` (the ingestion script
//    deliberately excludes them to avoid collapsing a known venue onto its
//    city/neighborhood centroid) — a route endpoint is legitimately often
//    just an area name like "Chinatown" with no single building to anchor to.
export async function geocodeForward(query: string, market: MarketConfig, opts: { limit?: number } = {}): Promise<GeocodeSuggestion[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
  if (!token) {
    throw Object.assign(new Error('NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN is not set'), { code: 'REQUEST_FAILED' });
  }
  const { minLng, minLat, maxLng, maxLat } = market.geocodeBbox;
  const params = new URLSearchParams({
    access_token: token,
    limit: String(opts.limit ?? 5),
    types: 'address,poi,place,neighborhood',
    bbox: `${minLng},${minLat},${maxLng},${maxLat}`,
    proximity: market.geocodeProximity.join(','),
  });

  const res = await fetch(`${GEOCODING_URL}/${encodeURIComponent(trimmed)}.json?${params.toString()}`);
  if (!res.ok) {
    throw Object.assign(new Error('Geocoding request failed'), { code: 'REQUEST_FAILED' });
  }
  const data = await res.json();
  const features: { id: string; place_name: string; center: [number, number] }[] = data.features ?? [];
  return features.map((f) => ({ id: f.id, label: f.place_name, lng: f.center[0], lat: f.center[1] }));
}

// Resolves a map click (exact coordinates) to a human-readable label for the
// route planner's "pick on map" affordance. Unlike geocodeForward, there's no
// ambiguity to bias away with a market's bbox/proximity — the coordinates
// are already exact — so this takes no market param. Returns null (not a
// throw) when Mapbox has nothing at that exact spot (open water, etc.); the
// caller falls back to a plain "Dropped pin" label in that case.
export async function reverseGeocode(point: { lat: number; lng: number }): Promise<GeocodeSuggestion | null> {
  const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
  if (!token) {
    throw Object.assign(new Error('NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN is not set'), { code: 'REQUEST_FAILED' });
  }
  const params = new URLSearchParams({ access_token: token, types: 'address,poi,place,neighborhood', limit: '1' });
  const res = await fetch(`${GEOCODING_URL}/${point.lng},${point.lat}.json?${params.toString()}`);
  if (!res.ok) {
    throw Object.assign(new Error('Reverse geocoding request failed'), { code: 'REQUEST_FAILED' });
  }
  const data = await res.json();
  const feature: { id: string; place_name: string } | undefined = data.features?.[0];
  if (!feature) return null;
  return { id: feature.id, label: feature.place_name, lat: point.lat, lng: point.lng };
}
