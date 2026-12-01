import { splitUSAddress, validateImageUrl } from './utils.js';
import { getMarket, inBbox } from '../config/markets.js';

const WIKIDATA_ENTITY_URL = 'https://www.wikidata.org/w/api.php';
const WIKIDATA_USER_AGENT = 'offmap-bot/1.0 (NYC events discovery app; venue image backfill)';
const WIKIDATA_REQUEST_DELAY_MS = 300;

// A `File:` reference resolves directly to a working Commons image URL with
// no extra lookup (same Special:FilePath pattern verified live in
// db/backfill-wikidata-images.js). A `Category:` reference would need
// picking one representative file out of the category — not worth the
// complexity for what's a relatively rare tag value; skip it rather than
// guess.
function resolveWikimediaCommonsTag(value) {
  if (!value) return null;
  const file = value.trim();
  if (!file.toLowerCase().startsWith('file:')) return null;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.slice('file:'.length))}`;
}

// Direct Q-ID lookup (wbgetentities), not the coordinate-proximity SPARQL
// search backfill-wikidata-images.js uses — an OSM contributor's own
// `wikidata` tag is already a precise, human-verified match, so there's no
// "wrong nearby park" risk to guard against here the way there was for
// coordinate-only matching.
async function resolveWikidataTag(qid) {
  if (!qid) return null;
  try {
    const url = `${WIKIDATA_ENTITY_URL}?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=claims&format=json`;
    const res = await fetch(url, { headers: { 'User-Agent': WIKIDATA_USER_AGENT } });
    if (!res.ok) return null;
    const data = await res.json();
    const filename = data.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
    if (!filename) return null;
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename)}`;
  } catch {
    return null;
  }
}

// Permanent venue listings (museums/galleries), not time-bound events — this
// scraper supplies fetchVenues() instead of fetchEvents() and is run through
// the venue-only path in runner.js (upsertVenue only, no insertEvent).
export const name       = 'osm_museums';
export const envKey     = null;
export const venueOnly  = true;
export const markets    = ['nyc', 'metro-detroit']; // OSM/Overpass is a global dataset, not city-scoped

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

function buildQuery(bboxConfig) {
  const bbox = `${bboxConfig.minLat},${bboxConfig.minLng},${bboxConfig.maxLat},${bboxConfig.maxLng}`;
  // relation[...] added alongside node/way — a large landmark spanning
  // multiple wings/buildings is commonly mapped as a `relation` in OSM, not
  // a `way`. Confirmed directly against Overpass: the Metropolitan Museum
  // of Art is tourism=museum on relation 3698894, silently missed by this
  // query (in every market, every run) until this was added. normalizeVenue()
  // below needs no change — its lat/lng extraction already treats anything
  // that isn't a 'node' the same way, via `out center`.
  return `
    [out:json][timeout:60];
    (
      node["tourism"="museum"](${bbox});
      way["tourism"="museum"](${bbox});
      relation["tourism"="museum"](${bbox});
      node["tourism"="gallery"](${bbox});
      way["tourism"="gallery"](${bbox});
      relation["tourism"="gallery"](${bbox});
    );
    out center;
  `;
}

// OSM usually gives split address tags (addr:housenumber/addr:street/addr:city/
// addr:state/addr:postcode). A few nodes only have a single combined string
// (addr:full) instead — splitUSAddress() is the fallback for those.
const FALLBACK_ADDRESS = { nyc: 'New York, NY', 'metro-detroit': 'Detroit, MI' };

function extractAddress(tags, marketSlug) {
  const housenumber = tags['addr:housenumber'];
  const street       = tags['addr:street'];

  let line   = housenumber && street ? `${housenumber} ${street}` : (street ?? null);
  let city   = tags['addr:city']  ?? null;
  let region = tags['addr:state'] ?? null;
  let postal = tags['addr:postcode'] ?? null;

  if (!line && !city && tags['addr:full']) {
    const split = splitUSAddress(tags['addr:full']);
    line = split.line; city = split.city; region = split.region; postal = split.postal;
  }

  // Don't fabricate a city/region — a rectangular bbox can overlap a sliver of
  // a neighboring state (NYC's clips NJ; e.g. Hoboken, Fort Lee), so defaulting
  // to the market's main city would mislabel those. Join whatever OSM actually
  // gave us; upsertVenue's splitUSAddress fallback will try the combined
  // string for anything still missing.
  const cityRegion = region && postal ? `${region} ${postal}` : region;
  const full = [line, city, cityRegion].filter(Boolean).join(', ') || FALLBACK_ADDRESS[marketSlug];

  return { line, city, region, postal, full };
}

function normalizeVenue(el, marketSlug, bboxConfig) {
  const tags = el.tags ?? {};
  const name = tags.name?.trim();
  if (!name) return null;

  const lat = el.type === 'node' ? el.lat : el.center?.lat;
  const lng = el.type === 'node' ? el.lon : el.center?.lon;
  if (lat == null || lng == null || !inBbox(lat, lng, bboxConfig)) return null;

  const { line, city, region, postal, full } = extractAddress(tags, marketSlug);
  const neighborhood = tags['addr:suburb'] ?? tags['is_in:neighbourhood'] ?? null;
  const openingHours = tags.opening_hours ?? null;

  // Priority: a direct `image` tag is the OSM contributor's own explicit
  // choice, so it wins over the less-direct `wikimedia_commons` File:
  // reference. Both are free/synchronous. A `wikidata` Q-ID (resolved
  // separately in fetchVenues, since it needs a network call) is the last
  // resort when neither of these is present.
  const directImage = tags.image?.trim().startsWith('http') ? tags.image.trim() : null;
  const commonsImage = resolveWikimediaCommonsTag(tags.wikimedia_commons);

  return {
    venue_name:         name,
    venue_address:      full,
    venue_address_line: line,
    venue_city:         city,
    venue_region:       region,
    venue_postal:       postal,
    venue_country:      'US',
    venue_lat:          lat,
    venue_lng:          lng,
    venue_opening_hours: openingHours,
    neighborhood,
    venue_website_url:  tags.website?.trim() || tags['contact:website']?.trim() || null,
    venue_image_url:    directImage ?? commonsImage ?? null,
    // Passthrough of the OSM tag this scraper already filtered on (tourism=
    // museum|gallery) — same `category` hint convention every other scraper
    // hands the funnel. Not a classification decision made here:
    // db/funnel.js -> scrapers/classify.js is still the
    // only place that maps it to the controlled-vocabulary 'Visual Arts &
    // Museums' category, via CATEGORY_ALIASES.
    category:           tags.tourism === 'gallery' ? 'Gallery' : 'Museum',
    source_name:        'OpenStreetMap',
  };
}

export async function fetchVenues(marketSlug = 'nyc') {
  const bboxConfig = getMarket(marketSlug).coreBbox;
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    // Overpass now 406s a request with no Accept header at all (confirmed
    // live — this scraper was silently failing on every run before this
    // fix, unrelated to the image/website extraction added alongside it).
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
      'User-Agent': 'offmap-bot/1.0 (NYC events discovery app)',
    },
    body: `data=${encodeURIComponent(buildQuery(bboxConfig))}`,
  });

  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);

  const data = await res.json();
  const elements = data.elements ?? [];
  if (!elements.length) {
    console.warn(`[osm_museums] 0 elements returned for ${marketSlug} — Overpass query may be rate-limited or have changed`);
  }

  const rows = elements.map(el => normalizeVenue(el, marketSlug, bboxConfig));

  // Second pass: a `wikidata` Q-ID tag needs its own network call (unlike
  // the synchronous `image`/`wikimedia_commons` tags above), so it's
  // resolved here rather than inside normalizeVenue — only for rows that
  // didn't already get an image from one of those, and paced with a delay
  // since this hits Wikidata's shared public API (same politeness lesson
  // learned the hard way in db/backfill-wikidata-images.js).
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.venue_image_url) continue;
    const qid = elements[i].tags?.wikidata;
    if (!qid) continue;
    const resolved = await resolveWikidataTag(qid);
    if (resolved) row.venue_image_url = resolved;
    await new Promise(r => setTimeout(r, WIKIDATA_REQUEST_DELAY_MS));
  }

  // Validate every image candidate (direct tag, Commons file, or resolved
  // Q-ID alike) through the same logo/icon/too-small quality gate every
  // other scraper's image goes through, before handing rows to the funnel.
  for (const row of rows) {
    if (row?.venue_image_url) row.venue_image_url = await validateImageUrl(row.venue_image_url);
  }

  return rows.filter(Boolean);
}
