export type TravelMode = 'driving' | 'walking' | 'cycling';

export type DirectionsRoute = {
  id: string;
  coordinates: { lat: number; lng: number }[];
  distanceMeters: number;
  durationSeconds: number;
};

const DIRECTIONS_URL = 'https://api.mapbox.com/directions/v5/mapbox';

/** Mapbox Directions allows up to 25 coordinates per request. */
export const MAX_DIRECTIONS_POINTS = 25;

// Mapbox Directions, not Google Maps — the app already has a working
// Mapbox GL JS token and Directions returns GeoJSON geometry that drops
// straight into map-view.tsx's existing layer system, so there's no reason
// to bring in a second mapping provider/API key for this.
//
// `points` is the ordered list of stops: start, any stops along the way,
// destination. Alternatives are only offered for a plain A→B trip — Mapbox
// doesn't return them once there are waypoints in between.
export async function fetchDirections(
  points: { lat: number; lng: number }[],
  mode: TravelMode,
  opts: { signal?: AbortSignal } = {}
): Promise<DirectionsRoute[]> {
  if (points.length < 2 || points.length > MAX_DIRECTIONS_POINTS) {
    throw Object.assign(new Error('Directions need 2–25 points'), { code: 'REQUEST_FAILED' });
  }
  const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
  if (!token) {
    throw Object.assign(new Error('NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN is not set'), { code: 'REQUEST_FAILED' });
  }
  const coords = points.map((p) => `${p.lng},${p.lat}`).join(';');
  const params = new URLSearchParams({
    access_token: token,
    alternatives: points.length === 2 ? 'true' : 'false',
    geometries: 'geojson',
    overview: 'full',
  });

  const res = await fetch(`${DIRECTIONS_URL}/${mode}/${coords}?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) {
    throw Object.assign(new Error('Directions request failed'), { code: 'REQUEST_FAILED' });
  }
  const data = await res.json();
  if (data.code !== 'Ok' || !data.routes?.length) {
    // Mapbox returns e.g. 'NoRoute'/'NoSegment' for a genuinely unreachable
    // pair (a walking route across open water, etc.).
    throw Object.assign(new Error('No route found'), { code: 'NO_ROUTE' });
  }

  type MapboxRoute = { geometry: { coordinates: [number, number][] }; distance: number; duration: number };
  return (data.routes as MapboxRoute[]).map((route, index) => ({
    id: `route-${index}`,
    coordinates: route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
    distanceMeters: route.distance,
    durationSeconds: route.duration,
  }));
}

export function formatDistance(meters: number): string {
  const miles = meters / 1609.344;
  return miles < 0.1 ? `${Math.round(meters * 3.28084)} ft` : `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}
