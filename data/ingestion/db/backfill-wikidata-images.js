import { validateImageUrl } from '../scrapers/utils.js';

const PAGE_SIZE = 1000;
const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
const USER_AGENT = 'offmap-bot/1.0 (NYC events discovery app; venue image backfill)';
const RADIUS_KM = '0.15';
const REQUEST_DELAY_MS = 200;
const REQUEST_TIMEOUT_MS = 10_000;

// Wikidata classes (instance-of, transitively via subclass-of) whose items
// are almost always "a specific place someone would recognize by name" —
// museum, park, garden, zoo, library, botanical garden. Verified live
// against query.wikidata.org/sparql that these QIDs resolve to exactly
// those English labels, and that a real venue's coordinates (Brooklyn
// Botanic Garden) correctly round-trips to its own Wikidata item and a
// working Commons image through this exact query shape.
const CANDIDATE_CLASSES = ['Q33506', 'Q22698', 'Q1107656', 'Q43501', 'Q7075', 'Q167346'];

// Scopes this backfill to venues this app's own classifier (scrapers/
// classify.js) already tags as the kinds of places CANDIDATE_CLASSES above
// covers — keeps this from ever being attempted against a venue (a bar, a
// shop) it isn't suited for in the first place.
const TARGET_CATEGORIES = ['Visual Arts & Museums', 'Outdoors & Nature'];

// A live dry run turned up real false positives from coordinate proximity
// alone: in dense areas (NYC gallery districts especially), a 150m radius
// around a small venue routinely also contains an unrelated NYC Parks
// playground/triangle/square or library that happens to satisfy
// CANDIDATE_CLASSES — e.g. "17 Frost Gallery" matched to "Private Sonsire
// Triangle", "National Museum of Mathematics" matched to "Madison Square
// Park". Coordinate proximity alone is necessary but not sufficient;
// requiring the venue's own name to share a real word with the matched
// Wikidata item's label (same principle as enrichVenue.js's
// looksRelevant()) catches essentially all of these in practice while still
// passing the genuine hits (confirmed live: "Museum of Sex", "Hoboken
// Historical Museum", "New York Transit Museum", etc. all pass). Generic
// category words are stopworded out specifically because they're exactly
// the words a *wrong* match in this same category would also share.
const NAME_STOPWORDS = new Set([
  'the', 'and', 'for', 'new', 'york',
  'museum', 'museums', 'gallery', 'galleries', 'park', 'parks', 'garden', 'gardens',
  'library', 'libraries', 'center', 'centre', 'house', 'art', 'arts', 'collection',
  'contemporary', 'fine', 'historical', 'society', 'institute', 'performing',
  // Generic urban-geography nouns — caught a second live false-positive
  // class after the first fix: "Sixth Street Haunted House" matched to the
  // unrelated "B Street Community Garden" on the word "street" alone.
  'street', 'square', 'avenue', 'plaza', 'circle', 'road', 'boulevard', 'drive', 'place',
]);
const MIN_WORD_LENGTH = 3;

function significantWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= MIN_WORD_LENGTH && !NAME_STOPWORDS.has(w));
}

// Unlike enrichVenue.js's looksRelevant() — which trusts a venue's *own*
// website by default when there's nothing distinctive to check (a
// compromised-domain check on an already-high-trust source) — this fails
// closed when the venue name has no distinctive word to check at all,
// because the only signal tying this venue to this Wikidata item in the
// first place is raw coordinate proximity, a much weaker prior.
function looksLikeSameVenue(venueName, wikidataLabel) {
  const wanted = significantWords(venueName);
  if (!wanted.length) return false;
  const found = new Set(significantWords(wikidataLabel));
  return wanted.some((w) => found.has(w));
}

// Known residual risk, confirmed live, not fully closed by the stopword
// list above: a venue whose only non-generic word is the town/neighborhood
// it's in (e.g. "Plymouth Historical Museum") can still match an unrelated
// place in the same town that happens to share just that one word (e.g.
// "Plymouth Community Veterans Park") — there's no bounded, reusable list
// of every town name across this app's markets to stopword against the way
// street/square/etc above could be. Rare in practice (one case in 56 live
// matches) but real — pipelines/backfill-wikidata-images.js's dry run is
// the actual safety net for this, not this function: give any match extra
// scrutiny where the shared word could plausibly be "what town/block this
// is in" rather than "what this place specifically is".

async function fetchCandidateVenues(db) {
  const rows = [];
  let from = 0;
  while (true) {
    const { data, error } = await db
      .from('venues')
      .select('id, name, latitude, longitude, categories')
      .is('image_url', null)
      .not('latitude', 'is', null)
      .not('longitude', 'is', null)
      .overlaps('categories', TARGET_CATEGORIES)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`venues lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

// Matches by coordinate proximity, not name — a fuzzy name match risks
// picking the wrong "City Park"/"Riverside Museum" out of Wikidata's many
// same-named items; a tight radius around a venue's own already-geocoded
// lat/lng doesn't have that problem. Mirrors this codebase's existing
// caution about unverified third-party matches (enrichVenue.js's
// looksRelevant(), geocoding/mapbox.js's matchedVenueIdentity()).
async function findWikidataImage(lat, lng) {
  const sparql = `
    SELECT DISTINCT ?item ?itemLabel ?image WHERE {
      SERVICE wikibase:around {
        ?item wdt:P625 ?location .
        bd:serviceParam wikibase:center "Point(${lng} ${lat})"^^geo:wktLiteral .
        bd:serviceParam wikibase:radius "${RADIUS_KM}" .
      }
      ?item wdt:P31/wdt:P279* ?class .
      VALUES ?class { ${CANDIDATE_CLASSES.map((id) => `wd:${id}`).join(' ')} }
      ?item wdt:P18 ?image .
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 5
  `;
  const url = `${SPARQL_ENDPOINT}?query=${encodeURIComponent(sparql)}&format=json`;

  // Without an explicit timeout, a stalled connection to this public
  // endpoint hangs forever — confirmed live: a real backfill run stopped
  // making progress entirely (same log line for 400+ seconds, CPU time
  // barely moving) on a request that never returned any response at all,
  // not even an error.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/sparql-results+json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`Wikidata SPARQL request failed: HTTP ${res.status}`);
  const data = await res.json();
  const binding = data.results?.bindings?.[0];
  if (!binding) return null;
  return {
    wikidataItem: binding.item?.value ?? null,
    wikidataLabel: binding.itemLabel?.value ?? null,
    imageUrl: binding.image?.value ?? null,
  };
}

/**
 * Finds a Wikidata/Wikimedia Commons photo for each candidate venue and
 * returns the proposed matches without writing anything — callers decide
 * whether/when to apply them (applyWikidataImageMatches below). Kept
 * separate so pipelines/backfill-wikidata-images.js can print every match
 * for a quick eyeball pass before any write, same dry-run-first convention
 * as pipelines/clean-images.js.
 */
export async function findWikidataImageMatches(db) {
  const candidates = await fetchCandidateVenues(db);
  const matches = [];

  // One request at a time with a short pause — polite-crawling toward a
  // shared public SPARQL endpoint, not enrich-venues.js's bounded-
  // concurrency pool (which is safe there because each venue hits a
  // different, distinct domain).
  for (const venue of candidates) {
    try {
      const found = await findWikidataImage(venue.latitude, venue.longitude);
      if (found?.imageUrl && looksLikeSameVenue(venue.name, found.wikidataLabel)) {
        const validated = await validateImageUrl(found.imageUrl);
        if (validated) {
          matches.push({
            venueId: venue.id,
            venueName: venue.name,
            wikidataLabel: found.wikidataLabel,
            wikidataItem: found.wikidataItem,
            imageUrl: validated,
          });
        }
      }
    } catch (err) {
      console.warn(`[wikidata-backfill] venue ${venue.id} "${venue.name}" lookup failed: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, REQUEST_DELAY_MS));
  }

  return matches;
}

/**
 * Writes each match's image_url directly, bypassing upsert_venue's
 * coalesce(venues.image_url, excluded.image_url) — that guard only matters
 * for routine re-scrapes; this is a one-time gap-fill, same as
 * enrich-venues.js's plain .update(). The `.is('image_url', null)` re-check
 * guards against a real image having been written by something else
 * between findWikidataImageMatches() and this call.
 */
export async function applyWikidataImageMatches(db, matches) {
  const results = { applied: 0, failed: [] };
  for (const match of matches) {
    const { error } = await db
      .from('venues')
      .update({ image_url: match.imageUrl })
      .eq('id', match.venueId)
      .is('image_url', null);
    if (error) results.failed.push({ id: match.venueId, message: error.message });
    else results.applied++;
  }
  return results;
}
