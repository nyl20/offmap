import { CRAFT_NAME_RE, PERFORMANCE_NAME_RE } from './venue-kind.js';
import { splitUSAddress } from './utils.js';
import { queryOverpass } from './lib/overpass.js';
import { isBlockedWebsite } from '../db/blocked-websites.js';
import { enrichVenue } from './local-spots/enrichVenue.js';
import { getMarket, inBbox } from '../config/markets.js';

// General-purpose permanent-venue scraper using OpenStreetMap's free Overpass
// API. Covers museums, galleries, thrift/vintage/book/record shops, arts
// centres, and craft studios within the given market's bounding box.
// Replaces the old osm_museums scraper and refreshes those records on each run.
export const name      = 'local-spots';
export const envKey    = null;
export const venueOnly = true;
export const markets   = ['nyc', 'metro-detroit']; // OSM/Overpass is a global dataset, not city-scoped

const FALLBACK_ADDRESS = { nyc: 'New York, NY', 'metro-detroit': 'Detroit, MI' };

// Craft/shop are the two generic, overloaded category hints below — unlike
// museum/gallery/community, a bare "Craft" or "Shop" hint on its own can't
// distinguish a currently-allowlisted match (see buildQuery's tag list) from
// a stale row left over from before that allowlist existed (see
// db/purge-service-trade-venues.js's doc comment on the pre-fix bare
// craft=* bug). Recording the SPECIFIC OSM tag value as a sub-category, not
// just the collapsed top-level hint, gives every future ingestion a signal
// that survives independent of whether the venue happens to have a website
// or description — which the 20260803000000 migration then requires for
// exactly these two categories, so a row can only display as "Arts &
// Crafts"/"Shopping" if it was actually matched by name against a real
// allowlisted OSM tag, not just by having *some* content.
//
// OSM's craft=* key describes a business's TRADE (what they professionally
// make, sell, or repair) — it says nothing about whether a visitor can
// actually walk in and craft something there. pottery/weaver studios
// commonly double as both (paint-your-own-pottery, walk-in classes), but
// jeweller/sculptor/printmaker overwhelmingly turned out to be ordinary
// retail/service businesses (jewelry stores, monument/gravestone makers,
// copy shops) — see the "Ira's Golden Nugget is a jewelry store, not a
// place people craft at" report that caught this. Those three route to
// 'Shop' (→ Shopping) instead of 'Craft' (→ Arts & Crafts).
const CRAFT_STUDIO_SUBCATEGORY = { pottery: 'Pottery', weaver: 'Weaving' };
const CRAFT_RETAIL_SUBCATEGORY = { jeweller: 'Jewelry', sculptor: 'Sculpture', printmaker: 'Printing' };
const SHOP_SUBCATEGORY = {
  second_hand: 'Second-Hand', charity: 'Charity Shop', vintage: 'Vintage',
  antiques: 'Antiques', books: 'Books', music: 'Music',
};

// Maps the OSM tag that matched each element to a category hint string that
// classify.js (via CATEGORY_ALIASES) resolves to the controlled vocabulary,
// plus — for craft/shop only — the specific sub-category (see comment above).
function getCategory(tags) {
  if (tags.tourism === 'museum')           return { category: 'Museum', subCategory: null };     // → Visual Arts & Museums
  if (tags.tourism === 'gallery')          return { category: 'Gallery', subCategory: null };     // → Visual Arts & Museums
  // OSM's arts_centre covers concert halls, performing-arts centres and
  // pottery/paint studios as well as art spaces. Mapping all of them to
  // 'Art' put Carnegie Hall, Symphony Space and Bklyn Clay in Visual Arts &
  // Museums (2026-12-10 audit), so the name picks the bucket.
  if (tags.amenity === 'arts_centre') {
    const n = tags.name ?? '';
    if (!/\b(galler(y|ies)|galerie|museum)\b/i.test(n)) {
      if (CRAFT_NAME_RE.test(n))       return { category: 'Craft', subCategory: null };       // → Arts & Crafts
      if (PERFORMANCE_NAME_RE.test(n)) return { category: 'Performance', subCategory: null }; // → Arts & Performance
    }
    return { category: 'Art', subCategory: null };                                          // → Visual Arts & Museums
  }
  if (tags.craft && CRAFT_STUDIO_SUBCATEGORY[tags.craft]) return { category: 'Craft', subCategory: CRAFT_STUDIO_SUBCATEGORY[tags.craft] }; // → Arts & Crafts
  if (tags.craft && CRAFT_RETAIL_SUBCATEGORY[tags.craft]) return { category: 'Shop', subCategory: CRAFT_RETAIL_SUBCATEGORY[tags.craft] };  // → Shopping
  if (tags.shop)                           return { category: 'Shop', subCategory: SHOP_SUBCATEGORY[tags.shop] ?? null };    // → Shopping
  return null;
}

function buildQuery(bboxConfig) {
  const bbox = `${bboxConfig.minLat},${bboxConfig.minLng},${bboxConfig.maxLat},${bboxConfig.maxLng}`;
  const tags = [
    '"tourism"="museum"', '"tourism"="gallery"',
    '"shop"="second_hand"', '"shop"="charity"',
    '"shop"="vintage"',    '"shop"="antiques"',
    '"shop"="books"',      '"shop"="music"',
    // "amenity"="community_centre" deliberately NOT queried — OSM tags any
    // community center this way regardless of whether it actually hosts
    // public programming, which pulled in hundreds of generic municipal
    // rec/senior centers with no events ever attached (see
    // db/venue-quality.js's generic-municipal-facility audit). A genuinely
    // notable community center (e.g. one that's actually a cultural
    // destination) should be added deliberately, not swept in by tag alone.
    '"amenity"="arts_centre"',
    // Explicit allowlist of art/craft *studio* subtypes — NOT a bare
    // `"craft"` filter. OSM's craft=* key also covers service/repair trades
    // (craft=dry_cleaning, craft=shoemaker, craft=tailor, craft=key_cutter,
    // etc.), which pulled dry cleaners and shoe repair shops in as "Arts &
    // Crafts" venues (they all collapsed to the same generic 'Craft' hint
    // in getCategory() below). Add more values here only if they're genuine
    // art/craft studios a visitor would seek out.
    '"craft"="pottery"', '"craft"="jeweller"', '"craft"="sculptor"',
    '"craft"="printmaker"', '"craft"="weaver"',
  ];
  // A large, architecturally complex landmark (multiple wings/courtyards
  // unified into one building record) is commonly mapped as a `relation` in
  // OSM, not a `way` — confirmed directly against Overpass: the Metropolitan
  // Museum of Art is tagged tourism=museum on relation 3698894, which this
  // query silently missed for every market/run until relation[...] was
  // added here. normalizeVenue() already handles it with no further changes
  // — its lat/lng extraction only special-cases 'node' vs "anything else
  // with a center", which a relation's `out center` output satisfies the
  // same way a way's does.
  const lines = tags.flatMap(t => [`node[${t}](${bbox});`, `way[${t}](${bbox});`, `relation[${t}](${bbox});`]).join('\n      ');
  // 180s, not Overpass's more common 90s default — this query unions 15
  // node/way/relation filters across all of NYC (1300+ elements), and a
  // couple of the shop=* filters alone (books, second_hand) are large
  // enough on their own that 90s risked a silent partial/truncated
  // response under load.
  return `[out:json][timeout:180];\n    (\n      ${lines}\n    );\n    out center;`;
}

function extractAddress(tags, marketSlug) {
  const housenumber = tags['addr:housenumber'];
  const street      = tags['addr:street'];
  let line   = housenumber && street ? `${housenumber} ${street}` : (street ?? null);
  let city   = tags['addr:city']     ?? null;
  let region = tags['addr:state']    ?? null;
  let postal = tags['addr:postcode'] ?? null;

  if (!line && !city && tags['addr:full']) {
    const split = splitUSAddress(tags['addr:full']);
    line = split.line; city = split.city; region = split.region; postal = split.postal;
  }

  const cityRegion = region && postal ? `${region} ${postal}` : region;
  const full = [line, city, cityRegion].filter(Boolean).join(', ') || FALLBACK_ADDRESS[marketSlug];
  return { line, city, region, postal, full };
}

// A shop/gallery/arts centre that OSM also marks as religious — a Christian
// or Catholic bookstore, a Judaica shop, an Orthodox church's gift shop, a
// Christian Science Reading Room (all tagged shop=books + religion=*) — is
// not a place we list (product decision 2026-12-10). Museums are exempt:
// the Jewish Museum, Living Torah Museum and Museum of Catholic Art are
// destinations. Catches the ones whose names don't give it away
// ("Chinese Christian Herald Crusades", "Saint Pauls Gifts & Books"), which
// isIrrelevantVenueName can't.
function isReligiousNonMuseum(tags) {
  if (tags.tourism === 'museum') return false;
  if (tags.amenity === 'place_of_worship') return true;
  return Boolean(tags.religion) && tags.religion !== 'none';
}

function normalizeVenue(el, marketSlug, bboxConfig) {
  const tags = el.tags ?? {};
  const name = tags.name?.trim();
  if (!name) return null;
  if (isReligiousNonMuseum(tags)) return null;

  const lat = el.type === 'node' ? el.lat  : el.center?.lat;
  const lng = el.type === 'node' ? el.lon  : el.center?.lon;
  if (lat == null || lng == null || !inBbox(lat, lng, bboxConfig)) return null;

  const { line, city, region, postal, full } = extractAddress(tags, marketSlug);
  const categoryInfo = getCategory(tags);

  return {
    venue_name:          name,
    venue_address:       full,
    venue_address_line:  line,
    venue_city:          city,
    venue_region:        region,
    venue_postal:        postal,
    venue_country:       'US',
    venue_lat:           lat,
    venue_lng:           lng,
    venue_opening_hours: tags.opening_hours ?? null,
    neighborhood:        tags['addr:suburb'] ?? tags['is_in:neighbourhood'] ?? null,
    category:            categoryInfo?.category ?? null,
    sub_category_hint:   categoryInfo?.subCategory ?? null,
    source_name:         'OpenStreetMap',
    website_url:         tags.website ?? tags['contact:website'] ?? null,
    phone:               tags.phone   ?? tags['contact:phone']   ?? null,
    description:         null,
    image_url:           null,
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function fetchVenues(marketSlug = 'nyc') {
  const bboxConfig = getMarket(marketSlug).coreBbox;
  // queryOverpass falls back through mirrors and throws on ban/error bodies
  // (overpass-api.de answers a banned IP with HTTP 200 + {"error": ...}).
  // It also logs a `remark`, which is how Overpass signals a truncated
  // result under load (e.g. the large shop=* filters cut off while the
  // craft=* ones came through — observed in production).
  const { elements } = await queryOverpass(buildQuery(bboxConfig), { label: 'local-spots' });
  if (!elements.length) {
    console.warn(`[local-spots] 0 elements returned for ${marketSlug} — Overpass may be rate-limited`);
  }

  const venues = elements.map(el => normalizeVenue(el, marketSlug, bboxConfig)).filter(Boolean);

  // Drop websites whose domain lapsed and now serves spam (see
  // db/blocked-websites.js) BEFORE enrichment, or enrichVenue would scrape
  // the spam page's description and logo, and runner.js writes those
  // straight onto the venue.
  for (const venue of venues) {
    if (venue.website_url && await isBlockedWebsite(venue.website_url)) {
      console.log(`[local-spots] ignoring blocked website ${venue.website_url} for "${venue.venue_name}"`);
      venue.website_url = null;
    }
  }
  console.log(`[local-spots] ${venues.length} venues from OSM for ${marketSlug}; enriching those with websites…`);

  let enriched = 0;
  for (const venue of venues) {
    if (!venue.website_url) continue;
    await sleep(1500);
    const extra = await enrichVenue(venue.website_url, venue.venue_name);
    if (extra.description)   venue.description          = extra.description;
    if (extra.image_url)     venue.image_url            = extra.image_url;
    if (extra.phone)         venue.phone                = extra.phone;
    if (extra.opening_hours) venue.venue_opening_hours  = extra.opening_hours;
    enriched++;
  }

  console.log(`[local-spots] enriched ${enriched} venues from their websites`);
  return venues;
}
