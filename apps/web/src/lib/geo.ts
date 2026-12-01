// For sorting the already-loaded venues list by distance from the current
// map center in "Places" mode — no RPC round-trip needed, unlike
// nearby_events which has to query the DB (events aren't all loaded client-side).
export function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Ray-casting (PNPOLY) over lat/lng treated as flat planar (x=lng, y=lat)
// coordinates — fine at the neighborhood/city scale a hand-drawn map
// selection operates at; no projection needed since this only tests
// containment, unlike haversineMeters which measures real distance.
// Accepts either an open ring (first point implicitly connects back to the
// last) or a closed one (last point duplicates the first) — both work
// identically since the wrap-around edge is redundant/zero-area either way.
export function isPointInPolygon(
  point: { lat: number; lng: number },
  polygon: { lat: number; lng: number }[]
): boolean {
  if (polygon.length < 3) return false;
  const x = point.lng;
  const y = point.lat;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng;
    const yi = polygon[i].lat;
    const xj = polygon[j].lng;
    const yj = polygon[j].lat;
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

// Equirectangular projection centered at segment `a`, scaling lng by cos(lat)
// to correct for meridian convergence — same "flat planar, fine at
// neighborhood/city scale" reasoning as isPointInPolygon above, just applied
// to project a point onto a line segment rather than test containment.
// Returns the closest point ON the segment to `p` (clamped to the endpoints).
function closestPointOnSegment(
  p: { lat: number; lng: number },
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): { lat: number; lng: number } {
  const cosLat = Math.cos((a.lat * Math.PI) / 180) || 1e-9;
  const ax = a.lng * cosLat;
  const ay = a.lat;
  const bx = b.lng * cosLat;
  const by = b.lat;
  const px = p.lng * cosLat;
  const py = p.lat;
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) };
}

// Minimum distance from `point` to any segment of `route` — the route-mode
// equivalent of isPointInPolygon, used to decide which venues/events count
// as "along the selected route" instead of "inside the drawn shape".
export function distanceToRouteMeters(point: { lat: number; lng: number }, route: { lat: number; lng: number }[]): number {
  if (route.length < 2) return Infinity;
  let min = Infinity;
  for (let i = 0; i < route.length - 1; i++) {
    const closest = closestPointOnSegment(point, route[i], route[i + 1]);
    const d = haversineMeters(point, closest);
    if (d < min) min = d;
  }
  return min;
}
