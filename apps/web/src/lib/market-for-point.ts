import { MARKETS, type MarketSlug } from '@offmap/shared';

/** The city whose geocoding area contains a point (e.g. a route's first
 * stop), if any. */
export function marketForPoint(point: { lat: number; lng: number }): MarketSlug | null {
  for (const config of Object.values(MARKETS)) {
    const b = config.geocodeBbox;
    if (point.lng >= b.minLng && point.lng <= b.maxLng && point.lat >= b.minLat && point.lat <= b.maxLat) return config.slug;
  }
  return null;
}
