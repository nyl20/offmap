import { looksLikeSameVenue } from '../scrapers/utils.js';

const PAGE_SIZE = 1000;
const TEXT_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
// websiteUri specifically triggers the Enterprise SKU (verified against
// Google's own field-to-SKU table) — displayName/formattedAddress alone
// would be the cheaper Pro tier, but there's no point requesting anything
// less than what this script exists to get.
const FIELD_MASK = 'places.displayName,places.formattedAddress,places.websiteUri';
const REQUEST_DELAY_MS = 200;
const REQUEST_TIMEOUT_MS = 10_000;
const LOCATION_BIAS_RADIUS_M = 500;

async function fetchCandidateVenues(db) {
  const rows = [];
  let from = 0;
  while (true) {
    const { data, error } = await db
      .from('venues')
      .select('id, name, address, latitude, longitude')
      .is('website_url', null)
      .is('image_url', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`venues lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

// locationBias (soft) rather than locationRestriction (hard) — a venue's
// own address is sometimes the stronger signal than its geocoded lat/lng
// (geocoding has its own error margin, see geocoding/mapbox.js), so this
// nudges the ranking toward the right neighborhood without ruling out a
// correct match that falls just outside the circle.
async function findPlaceForVenue(venue, apiKey) {
  const body = { textQuery: `${venue.name}, ${venue.address}` };
  if (venue.latitude != null && venue.longitude != null) {
    body.locationBias = {
      circle: {
        center: { latitude: venue.latitude, longitude: venue.longitude },
        radius: LOCATION_BIAS_RADIUS_M,
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(TEXT_SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) throw new Error(`Google Places Text Search failed: HTTP ${res.status}`);
  const data = await res.json();
  const place = data.places?.[0];
  if (!place?.websiteUri) return null;
  return { candidateName: place.displayName?.text ?? null, websiteUri: place.websiteUri };
}

/**
 * Finds a Google Places website for each candidate venue (website_url and
 * image_url both null — the segment nothing free could reach: no site on
 * file to run enrichVenue.js/Logo.dev against, and not a Wikidata-eligible
 * museum/park) and returns the proposed matches without writing anything —
 * same find-then-apply, dry-run-first split as the other backfill scripts.
 *
 * Text Search ranks its own results by relevance, but that's a weaker prior
 * than Wikidata's coordinate-anchored SPARQL match, so every candidate
 * still goes through looksLikeSameVenue() (scrapers/utils.js) before being
 * trusted — same gate, same reasoning, same residual town-name-only risk.
 */
export async function findGooglePlacesWebsiteMatches(db, { apiKey = process.env.GOOGLE_PLACES_API_KEY } = {}) {
  if (!apiKey) throw new Error('GOOGLE_PLACES_API_KEY is not set');

  const candidates = await fetchCandidateVenues(db);
  const matches = [];

  for (const venue of candidates) {
    try {
      const found = await findPlaceForVenue(venue, apiKey);
      if (found && looksLikeSameVenue(venue.name, found.candidateName)) {
        matches.push({ venueId: venue.id, venueName: venue.name, candidateName: found.candidateName, websiteUrl: found.websiteUri });
      }
    } catch (err) {
      console.warn(`[google-places-website] venue ${venue.id} "${venue.name}" lookup failed: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, REQUEST_DELAY_MS));
  }

  return matches;
}

/**
 * Writes each match's website_url directly, guarded by `website_url IS
 * NULL` against a value having been written by something else between
 * findGooglePlacesWebsiteMatches() and this call — same reasoning as every
 * other apply* function in this backfill family. Deliberately does NOT
 * touch image_url itself: a found website_url just makes the venue eligible
 * for the next enrich-venues.js (og:image) and backfill-logo-images.js
 * passes, which already know how to validate and apply an image safely.
 */
export async function applyGooglePlacesWebsiteMatches(db, matches) {
  const results = { applied: 0, failed: [] };
  for (const match of matches) {
    const { error } = await db
      .from('venues')
      .update({ website_url: match.websiteUrl })
      .eq('id', match.venueId)
      .is('website_url', null);
    if (error) results.failed.push({ id: match.venueId, message: error.message });
    else results.applied++;
  }
  return results;
}
