import { getDb } from '../db/supabase.js';
import { DEFAULT_MARKET_SLUG, getMarket, inBbox } from '../config/markets.js';

const MAPBOX_GEOCODING_URL = 'https://api.mapbox.com/geocoding/v5/mapbox.places';

// How long to wait before retrying a venue whose geocode attempt failed
// (bbox-rejected or no Mapbox match) — capped, backed-off retry rather than
// "every single night forever" (the bug this replaces) and not "never
// again" (an address might get corrected later).
const GEOCODE_RETRY_BACKOFF_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const GEOCODE_MAX_ATTEMPTS = 5;

// Connector/admin words that appear in nearly every query — useless for
// telling whether Mapbox actually matched the *specific* venue we asked for.
const ADDRESS_STOPWORDS = new Set([
  'the', 'of', 'and', 'between', 'bet', 'ave', 'avenue', 'st', 'street',
  'blvd', 'boulevard', 'rd', 'road', 'dr', 'drive', 'pl', 'place', 'plaza',
  'park', 'new', 'york', 'ny', 'nyc', 'court', 'ct', 'pkwy', 'parkway',
  'w', 'e', 'n', 's',
]);

function significantWords(text) {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length >= 3 && !ADDRESS_STOPWORDS.has(w));
}

// Mapbox's legacy geocoder will silently drop query words it can't match and
// fall back to whatever's nearest the proximity bias — while still reporting
// relevance: 1, as if it were a confident match. The only reliable tell is
// `data.query`, the token list Mapbox actually searched on: if none of the
// distinctive words from the venue's primary identifier survived into it,
// the "match" is really just "somewhere near Manhattan" and should be
// rejected rather than trusted as a precise point.
function matchedVenueIdentity(address, queryTokens) {
  const wanted = significantWords(address.split(',')[0]);
  if (!wanted.length) return true; // nothing distinctive to verify against
  const used = new Set((queryTokens ?? []).map(t => String(t).toLowerCase()));
  return wanted.some(w => used.has(w));
}

// matchedVenueIdentity above verifies a match against whatever comes before
// the query's FIRST comma — so prepending a venue name only helps when
// locationText is vague ("East Village", a bare city/neighborhood) and
// actively breaks the check when locationText is already a full street
// address, since the venue name then occupies the slot the check verifies
// the address against instead of the address itself. Confirmed live during
// the TikTok import feature's build: geocoding "Zaidi's NYC, 139 Division
// St, New York, NY 10002" returned null while the address alone resolved
// correctly. A leading digit is a reliable enough signal that a string is
// already a real street address.
const LOOKS_LIKE_STREET_ADDRESS = /^\s*\d/;

// Two-letter state at the end of an address ("…, Detroit, MI 48219, USA").
function statedRegion(address) {
  const m = /,\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*(?:,\s*(?:USA|US|United States))?\s*$/.exec(String(address ?? ''));
  return m ? m[1] : null;
}

// NYC borough named as its own comma segment ("…, Brooklyn, NY"). Queens
// mailing towns (Astoria, Flushing, LIC) aren't boroughs and aren't checked.
// Bare "New York" isn't either: people write it for every borough.
const BOROUGH_RE = /,\s*(?:the\s+)?(brooklyn|queens|bronx|staten island|manhattan)\s*(?=,|$)/gi;
export function statedBorough(address) {
  const hits = [...String(address ?? '').matchAll(BOROUGH_RE)];
  return hits.length ? hits[hits.length - 1][1].toLowerCase() : null;
}

// Borough of an NYC ZIP, for results whose context has no locality.
export function boroughOfZip(zip) {
  const z = Number(String(zip ?? '').slice(0, 5));
  if (z >= 10001 && z <= 10282) return 'manhattan';
  if (z >= 10301 && z <= 10314) return 'staten island';
  if (z >= 10451 && z <= 10475) return 'bronx';
  if (z >= 11201 && z <= 11256) return 'brooklyn';
  if ((z >= 11001 && z <= 11109) || (z >= 11351 && z <= 11697)) return 'queens';
  return null;
}

// Borough of a v5 result: NYC's `place` is always "New York", the borough is
// the `locality` context ("The Bronx" → "bronx").
function resultBorough(feature) {
  const ctx = feature.context ?? [];
  const locality = ctx.find(c => c.id.startsWith('locality.'))?.text
    ?? (feature.place_type?.includes('locality') ? feature.text : null);
  const fromLocality = locality?.toLowerCase().replace(/^the\s+/, '');
  if (['brooklyn', 'queens', 'bronx', 'staten island', 'manhattan'].includes(fromLocality)) return fromLocality;
  return boroughOfZip(ctx.find(c => c.id.startsWith('postcode.'))?.text);
}

/**
 * Builds a safe geocode query from a venue name and a location string of
 * unknown specificity — used by any caller that has both a name and a
 * loosely-sourced location (as opposed to a scraper's own already-complete
 * address field, which should just be passed to geocodeAddress directly).
 */
export function buildGeocodeQuery(venueName, locationText) {
  if (venueName && !LOOKS_LIKE_STREET_ADDRESS.test(locationText)) {
    return `${venueName}, ${locationText}`;
  }
  return locationText;
}

/**
 * Geocode a single address string via the Mapbox Geocoding API.
 * Returns { longitude, latitude, neighborhood, confidence } or null on failure.
 *
 * `marketSlug` is required, not defaulted — a caller must say which
 * market's bbox/proximity bias to validate against rather than silently
 * falling back to the wrong one. See config/markets.js for the per-market
 * geocodeBbox/geocodeProximity values this builds the request from.
 *
 * Exported (unlike the rest of this file's helpers) so a synchronous,
 * one-off caller — e.g. the TikTok import preview endpoint, which needs a
 * point on the map immediately rather than waiting for the next
 * geocode-pending batch pass — can geocode a single address inline.
 */
export async function geocodeAddress(address, token, marketSlug) {
  const market = getMarket(marketSlug);
  if (!market) throw new Error(`geocodeAddress: unknown market "${marketSlug}"`);

  const encoded = encodeURIComponent(address);
  const { geocodeBbox, geocodeProximity } = market;
  const bbox = `${geocodeBbox.minLng},${geocodeBbox.minLat},${geocodeBbox.maxLng},${geocodeBbox.maxLat}`;
  // country + bbox keep Mapbox from matching same-named POIs outside the
  // region entirely; proximity nudges ties toward the market's center.
  // "place" is deliberately excluded from types — it lets vague queries (a
  // bare facility name + borough, no street) fall back to a city-level
  // centroid, which silently collapses many distinct unrelated venues onto
  // the same point instead of honestly failing to geocode.
  const url = `${MAPBOX_GEOCODING_URL}/${encoded}.json?access_token=${token}&limit=1&types=address,poi`
    + `&country=US&bbox=${bbox}&proximity=${geocodeProximity[0]},${geocodeProximity[1]}`;

  const res = await fetch(url);

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Mapbox API error ${res.status}: ${text}`);
  }

  const data = await res.json();

  if (!data.features?.length) return null;
  if (!matchedVenueIdentity(address, data.query)) return null;

  const feature = data.features[0];
  const [longitude, latitude] = feature.center;

  // Defense in depth in case a result still slips outside the sanity bounds.
  if (!inBbox(latitude, longitude, geocodeBbox)) return null;

  // An address that names its state must land in that state: inside the
  // NYC bbox "17340 Lahser Rd, Detroit, MI" otherwise matched a Lahser Road
  // in New York (a venue filed under the wrong market, 2026-12-06).
  const wantedState = statedRegion(address);
  const gotState = feature.context?.find(c => c.id.startsWith('region.'))?.short_code?.split('-').pop()?.toUpperCase();
  if (wantedState && gotState && wantedState !== gotState) return null;

  // Same for an NYC borough. Numbered streets repeat across boroughs, so
  // "43rd Street at 7th Avenue, Brooklyn" (Sunset Park) matched Long Island
  // City and "Vermont St & Linden Blvd, Brooklyn" matched Whitestone
  // (2026-12-07). Failing honestly beats a pin in the wrong borough.
  const wantedBorough = statedBorough(address);
  const gotBorough = wantedBorough ? resultBorough(feature) : null;
  if (wantedBorough && gotBorough && wantedBorough !== gotBorough) return null;

  // Mapbox returns relevance 0–1 as its confidence proxy
  const confidence = feature.relevance ?? null;

  // Extract neighborhood from context array
  const neighborhood = feature.context
    ?.find(c => c.id.startsWith('neighborhood.') || c.id.startsWith('locality.'))
    ?.text ?? null;

  return { longitude, latitude, neighborhood, confidence };
}

// Records a failed geocode attempt so geocodePendingVenues's WHERE clause
// below backs off instead of re-billing the same address every run forever.
async function recordGeocodeFailure(db, venue) {
  const { error } = await db
    .from('venues')
    .update({
      geocode_failed_at: new Date().toISOString(),
      geocode_attempt_count: (venue.geocode_attempt_count ?? 0) + 1,
    })
    .eq('id', venue.id);
  if (error) console.error(`[geocode] failed to record failure for venue ${venue.id}: ${error.message}`);
}

/**
 * Geocode all venues that have no coordinates yet.
 * Respects a configurable per-call delay to stay within rate limits.
 *
 * Returns { resolved, failed, skipped }
 */
export async function geocodePendingVenues({ delayMs = 200 } = {}) {
  const token = process.env.MAPBOX_TOKEN;
  if (!token) throw new Error('MAPBOX_TOKEN env variable is not set');

  const db = getDb();

  // Capped, backed-off retry: a venue that has already failed
  // GEOCODE_MAX_ATTEMPTS times, or failed more recently than the backoff
  // window, is skipped entirely — no Mapbox call, no re-billing — until
  // either threshold clears.
  const retryCutoff = new Date(Date.now() - GEOCODE_RETRY_BACKOFF_MS).toISOString();
  const { data: pending, error } = await db
    .from('venues')
    .select('id, name, address, market, geocode_attempt_count')
    .is('location', null)
    .lt('geocode_attempt_count', GEOCODE_MAX_ATTEMPTS)
    .or(`geocode_failed_at.is.null,geocode_failed_at.lt.${retryCutoff}`);
  if (error) throw new Error(`fetching pending venues failed: ${error.message}`);

  const summary = { resolved: 0, failed: 0, skipped: 0 };

  // Addresses that are too generic to geocode accurately on their own
  const GENERIC_ADDR_RE = /^new york,?\s*ny$/i;

  // Multiple pending venues can share the same address string in one run
  // (e.g. several spaces in the same building) — cache by market+geocode
  // query so each distinct (market, address) pair only ever costs one
  // Mapbox call per run, not one per venue row. Keying by market too (not
  // just the address string) matters once more than one market is live: an
  // identical generic address string from two unrelated venues in different
  // cities must never share a cached result.
  const geocodeCache = new Map();

  for (let i = 0; i < pending.length; i++) {
    const venue = pending[i];
    const market = venue.market ?? DEFAULT_MARKET_SLUG;
    // Skip "New York City" placeholder venues — they have no specific location
    if (/^new york city$/i.test(venue.name) && GENERIC_ADDR_RE.test(venue.address)) {
      console.log(`[geocode] skipping generic placeholder venue ${venue.id}: "${venue.name}"`);
      summary.skipped++;
      continue;
    }

    // When address is just "New York, NY", prepend the venue name so Mapbox can resolve it
    const geocodeQuery = GENERIC_ADDR_RE.test(venue.address)
      ? `${venue.name}, New York, NY`
      : venue.address;
    const cacheKey = `${market}:${geocodeQuery}`;

    let calledMapbox = false;
    try {
      let result;
      if (geocodeCache.has(cacheKey)) {
        result = geocodeCache.get(cacheKey);
      } else {
        calledMapbox = true;
        result = await geocodeAddress(geocodeQuery, token, market);
        geocodeCache.set(cacheKey, result);
      }

      if (!result) {
        console.warn(`[geocode] No result for venue ${venue.id}: "${geocodeQuery}"`);
        await recordGeocodeFailure(db, venue);
        summary.failed++;
      } else {
        const { error: rpcError } = await db.rpc('set_venue_geocode', {
          p_venue_id:     venue.id,
          p_lat:          result.latitude,
          p_lng:          result.longitude,
          p_neighborhood: result.neighborhood,
          p_confidence:   result.confidence,
          p_provider:     'mapbox',
        });
        if (rpcError) throw new Error(rpcError.message);
        console.log(`[geocode] ✓ venue ${venue.id} "${venue.name}" → [${result.longitude}, ${result.latitude}]`);
        summary.resolved++;
      }
    } catch (err) {
      console.error(`[geocode] ✗ venue ${venue.id} "${venue.name}": ${err.message}`);
      await recordGeocodeFailure(db, venue);
      summary.failed++;
    }

    // No need to rate-limit a cache hit — no Mapbox call was made.
    if (calledMapbox && delayMs > 0 && i < pending.length - 1) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  if (pending.length === 0) {
    console.log('[geocode] No pending venues to geocode.');
  }

  return summary;
}

/**
 * Reverse-geocode a single lng/lat pair to a neighborhood name via Mapbox.
 * Returns the neighborhood string, or null if none is found.
 */
async function reverseGeocodeNeighborhood(lng, lat, token) {
  const url = `${MAPBOX_GEOCODING_URL}/${lng},${lat}.json?access_token=${token}&types=neighborhood,locality&limit=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Mapbox reverse geocode error ${res.status}`);
  const data = await res.json();
  return data.features?.[0]?.text ?? null;
}

/**
 * Backfill `neighborhood` for venues that already have coordinates but no
 * neighborhood — this happens for scrapers that supply their own lat/lng
 * (BBG, Luma, Eventbrite, Do NYC, Resident Advisor) and therefore skip the
 * forward-geocoding pass entirely. Costs one Mapbox call per venue, once —
 * cached forever after via the `neighborhood IS NULL` filter.
 *
 * Returns { resolved, failed }
 */
export async function backfillNeighborhoods({ delayMs = 200 } = {}) {
  const token = process.env.MAPBOX_TOKEN;
  if (!token) throw new Error('MAPBOX_TOKEN env variable is not set');

  const db = getDb();

  const { data: pending, error } = await db
    .from('venues')
    .select('id, name, latitude, longitude')
    .is('neighborhood', null)
    .not('location', 'is', null);
  if (error) throw new Error(`fetching neighborhood-pending venues failed: ${error.message}`);

  const summary = { resolved: 0, failed: 0 };

  for (let i = 0; i < pending.length; i++) {
    const venue = pending[i];
    try {
      const neighborhood = await reverseGeocodeNeighborhood(venue.longitude, venue.latitude, token);
      if (neighborhood) {
        const { error: updateError } = await db.from('venues').update({ neighborhood }).eq('id', venue.id);
        if (updateError) throw new Error(updateError.message);
        console.log(`[geocode] ✓ neighborhood for venue ${venue.id} "${venue.name}" → ${neighborhood}`);
        summary.resolved++;
      } else {
        console.warn(`[geocode] no neighborhood found for venue ${venue.id} "${venue.name}"`);
        summary.failed++;
      }
    } catch (err) {
      console.error(`[geocode] ✗ neighborhood lookup for venue ${venue.id}: ${err.message}`);
      summary.failed++;
    }

    if (delayMs > 0 && i < pending.length - 1) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  if (pending.length === 0) console.log('[geocode] No venues need neighborhood backfill.');

  return summary;
}

/**
 * Reverse-geocode a single lng/lat pair to street/city/postal details via
 * Mapbox. Returns { addressLine, city, postalCode } (any field may be null
 * if Mapbox's response doesn't include it), or null if no address feature
 * is found.
 */
async function reverseGeocodeAddressDetails(lng, lat, token) {
  const url = `${MAPBOX_GEOCODING_URL}/${lng},${lat}.json?access_token=${token}&types=address&limit=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Mapbox reverse geocode error ${res.status}`);
  const data = await res.json();

  const feature = data.features?.[0];
  if (!feature) return null;

  // Mapbox's address features split the street number into `address` and
  // the street name into `text` — same convention as the venue's own
  // `address_line` elsewhere in this codebase (splitUSAddress in
  // scrapers/utils.js), so this stays consistent with rows populated that
  // way instead of by reverse geocoding.
  const addressLine = [feature.address, feature.text].filter(Boolean).join(' ') || null;
  const city = feature.context?.find(c => c.id.startsWith('place.'))?.text ?? null;
  const postalCode = feature.context?.find(c => c.id.startsWith('postcode.'))?.text ?? null;

  return { addressLine, city, postalCode };
}

function contextOf(feature) {
  const ctx = {};
  for (const c of feature?.context ?? []) {
    const kind = c.id.split('.')[0];
    ctx[kind] = c.text;
    if (kind === 'region' && c.short_code) ctx.regionCode = c.short_code.split('-').pop();
    if (kind === 'country' && c.short_code) ctx.countryCode = c.short_code.toUpperCase();
  }
  return ctx;
}

/**
 * Reverse-geocode a point to its nearest street address with the full
 * administrative context. Unlike reverseGeocodeAddressDetails above, also
 * returns where that address point actually is (`center`) so a caller can
 * reject one that's too far from the venue to be its own address, and the
 * locality/neighborhood levels — in NYC Mapbox's `place` is always
 * "New York" and the borough only appears as `locality`.
 *
 * Returns { center: [lng, lat], addressLine, place, locality, neighborhood,
 * district, regionCode, postcode, countryCode } or null.
 */
export async function reverseGeocodeContext(lng, lat, token) {
  const url = `${MAPBOX_GEOCODING_URL}/${lng},${lat}.json?access_token=${token}&types=address&limit=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Mapbox reverse geocode error ${res.status}`);
  const data = await res.json();
  const feature = data.features?.[0];
  if (!feature) return null;
  const ctx = contextOf(feature);
  return {
    center: feature.center,
    addressLine: [feature.address, feature.text].filter(Boolean).join(' ') || null,
    place: ctx.place ?? null,
    locality: ctx.locality ?? null,
    neighborhood: ctx.neighborhood ?? null,
    district: ctx.district ?? null,
    regionCode: ctx.regionCode ?? null,
    postcode: ctx.postcode ?? null,
    countryCode: ctx.countryCode ?? null,
  };
}

/**
 * Search places by name inside a market's geocode bbox — for venues whose
 * stored address is too vague to geocode ("Detroit, MI") and whose pin is
 * therefore a city centroid. Uses the Search Box API (/search/searchbox/v1/
 * forward): the Geocoding v5 endpoint above returns no POIs for this account
 * (verified 2026-12-06 — "Icahn Stadium" types=poi → 0 results, Search Box →
 * "10 Central Rd"). Returns up to 5 candidates [{ name, center: [lng, lat],
 * addressLine, place, locality, neighborhood, regionCode, postcode }]; the
 * caller must check the name actually matches.
 */
export async function searchPoiByName(name, marketSlug, token) {
  const market = getMarket(marketSlug);
  if (!market) throw new Error(`searchPoiByName: unknown market "${marketSlug}"`);
  const { geocodeBbox, geocodeProximity } = market;
  const bbox = `${geocodeBbox.minLng},${geocodeBbox.minLat},${geocodeBbox.maxLng},${geocodeBbox.maxLat}`;
  const url = `https://api.mapbox.com/search/searchbox/v1/forward?q=${encodeURIComponent(name)}&access_token=${token}`
    + `&limit=5&types=poi&country=US&bbox=${bbox}&proximity=${geocodeProximity[0]},${geocodeProximity[1]}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Mapbox Search Box error ${res.status}`);
  const data = await res.json();
  return (data.features ?? [])
    .filter(f => inBbox(f.geometry.coordinates[1], f.geometry.coordinates[0], geocodeBbox))
    .map(f => {
      const p = f.properties ?? {};
      const c = p.context ?? {};
      const street = p.address ?? c.address?.name ?? null;
      return {
        name: p.name,
        center: f.geometry.coordinates,
        addressLine: street && /^\d/.test(street) ? street : null,
        place: c.place?.name ?? null,
        locality: c.locality?.name ?? null,
        neighborhood: c.neighborhood?.name ?? null,
        regionCode: c.region?.region_code ?? null,
        postcode: c.postcode?.name ?? null,
        // Business type ids, e.g. ["food","food_and_drink","restaurant"],
        // ["bar","nightlife"], ["event_space","services"]. Read by
        // db/venue-poi-type.js.
        poiCategoryIds: p.poi_category_ids ?? [],
        // Contact details Mapbox holds for the business, when it has them.
        // Read by db/venue-bare-enrich.js.
        website: p.metadata?.website ?? null,
        phone: p.metadata?.phone ?? null,
        openHours: p.metadata?.open_hours ?? null,
      };
    });
}

/**
 * Backfill address_line/city/postal_code for venues that already have a
 * geocoded location but are missing one or more of those fields — this
 * happens for scrapers whose source data has no structured address (OSM
 * nodes without addr:housenumber/addr:street, an Instagram post that only
 * names a venue) but that DID resolve to real coordinates. Only fills
 * currently-null columns (progressive enrichment, same principle as
 * upsert_venue's COALESCE and backfillNeighborhoods above) — never
 * overwrites a value a scraper already supplied.
 *
 * Returns { resolved, failed }
 */
export async function backfillAddressDetails({ delayMs = 200 } = {}) {
  const token = process.env.MAPBOX_TOKEN;
  if (!token) throw new Error('MAPBOX_TOKEN env variable is not set');

  const db = getDb();

  const { data: pending, error } = await db
    .from('venues')
    .select('id, name, latitude, longitude, address_line, city, postal_code')
    .not('location', 'is', null)
    .or('address_line.is.null,city.is.null,postal_code.is.null');
  if (error) throw new Error(`fetching address-pending venues failed: ${error.message}`);

  const summary = { resolved: 0, failed: 0 };

  for (let i = 0; i < pending.length; i++) {
    const venue = pending[i];
    try {
      const result = await reverseGeocodeAddressDetails(venue.longitude, venue.latitude, token);
      if (result) {
        const patch = {};
        if (!venue.address_line && result.addressLine) patch.address_line = result.addressLine;
        if (!venue.city && result.city) patch.city = result.city;
        if (!venue.postal_code && result.postalCode) patch.postal_code = result.postalCode;

        if (Object.keys(patch).length) {
          const { error: updateError } = await db.from('venues').update(patch).eq('id', venue.id);
          if (updateError) throw new Error(updateError.message);
          console.log(`[geocode] ✓ address details for venue ${venue.id} "${venue.name}" → ${JSON.stringify(patch)}`);
        }
        summary.resolved++;
      } else {
        console.warn(`[geocode] no address details found for venue ${venue.id} "${venue.name}"`);
        summary.failed++;
      }
    } catch (err) {
      console.error(`[geocode] ✗ address backfill for venue ${venue.id}: ${err.message}`);
      summary.failed++;
    }

    if (delayMs > 0 && i < pending.length - 1) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  if (pending.length === 0) console.log('[geocode] No venues need address-detail backfill.');

  return summary;
}

/**
 * Geocode a single venue by ID (useful for targeted re-geocoding).
 */
export async function geocodeVenueById(venueId) {
  const token = process.env.MAPBOX_TOKEN;
  if (!token) throw new Error('MAPBOX_TOKEN env variable is not set');

  const db = getDb();
  const { data: venue, error } = await db.from('venues').select('id, name, address, market').eq('id', venueId).single();
  if (error || !venue) throw new Error(`Venue ${venueId} not found`);

  const result = await geocodeAddress(venue.address, token, venue.market ?? DEFAULT_MARKET_SLUG);
  if (!result) {
    console.warn(`[geocode] No result for "${venue.address}"`);
    return null;
  }

  const { error: rpcError } = await db.rpc('set_venue_geocode', {
    p_venue_id:     venue.id,
    p_lat:          result.latitude,
    p_lng:          result.longitude,
    p_neighborhood: result.neighborhood,
    p_confidence:   result.confidence,
    p_provider:     'mapbox',
  });
  if (rpcError) throw new Error(rpcError.message);

  return result;
}
