export type TravelMode = 'driving' | 'walking' | 'cycling';

export type DirectionsRoute = {
  id: string;
  coordinates: { lat: number; lng: number }[];
  distanceMeters: number;
  durationSeconds: number;
};

const DIRECTIONS_URL = 'https://api.mapbox.com/directions/v5/mapbox';

// Mapbox Directions, not Google Maps — the app already has a working
// Mapbox GL JS token and Directions returns GeoJSON geometry that drops
// straight into map-view.tsx's existing layer system, so there's no reason
// to bring in a second mapping provider/API key for this.
export async function fetchDirections(
  start: { lat: number; lng: number },
  end: { lat: number; lng: number },
  mode: TravelMode
): Promise<DirectionsRoute[]> {
  const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
  if (!token) {
    throw Object.assign(new Error('NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN is not set'), { code: 'REQUEST_FAILED' });
  }
  const coords = `${start.lng},${start.lat};${end.lng},${end.lat}`;
  const params = new URLSearchParams({
    access_token: token,
    alternatives: 'true',
    geometries: 'geojson',
    overview: 'full',
  });

  const res = await fetch(`${DIRECTIONS_URL}/${mode}/${coords}?${params.toString()}`);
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
