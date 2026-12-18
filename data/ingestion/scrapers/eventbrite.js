// Eventbrite scraper
//
// Eventbrite's v3/events/search/ API endpoint has been deprecated (returns 404).
// Instead we scrape their public discover pages, which embed all event data as
// JSON-LD inside window.__SERVER_DATA__ — no API key required.
//
// EVENTBRITE_TOKEN is kept in .env for future use if they restore the API.


import { getMarket, inBbox } from '../config/markets.js';

export const name    = 'eventbrite';
export const envKey  = null; // HTML scraping — no token needed
export const markets = ['nyc', 'metro-detroit']; // confirmed live: eventbrite.com/d/mi--detroit/events/ exists, same __SERVER_DATA__ shape

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

// Eventbrite's per-city URL path segment — each returns up to 40 events per category page
const CITY_PATHS = { nyc: 'ny--new-york', 'metro-detroit': 'mi--detroit' };
// `<category>--classes` pages are category + "Class, Training, or Workshop"
// format. Craft events barely surface on the general/arts pages (1 of 8 on
// arts--events on 2026-12-02) but dominate these: 11/20 on arts--classes
// (figure drawing, studio classes), 12/20 on hobbies--classes (clay,
// knitting, jewelry, mending). hobbies--events catches the rest (candle
// making, leatherwork).
const CATEGORY_SLUGS = [
  'events', 'free--events', 'music--events', 'food-and-drink--events', 'arts--events', 'nightlife--events',
  'arts--classes', 'hobbies--classes', 'hobbies--events',
];
function buildPages(marketSlug) {
  const cityPath = CITY_PATHS[marketSlug];
  return CATEGORY_SLUGS.map(slug => `https://www.eventbrite.com/d/${cityPath}/${slug}/`);
}

// Structured category/price data. The discover pages' JSON-LD (what
// normalizeItem reads) carries no category, tags or price, but Eventbrite's
// own frontend batch-loads the same events by id from this endpoint, which
// returns organizer-chosen EventbriteCategory/SubCategory/Format tags plus
// ticket_availability. Unauthenticated, one call per discover page (≤ ~40
// ids). Confirmed 2026-12-01: 35/36 NYC events carried a category tag.
const DESTINATION_API = 'https://www.eventbrite.com/api/v3/destination/events/';

// Eventbrite's top-level categories → ours. Two strengths:
//  - DIRECT: unambiguous, applied as category_hints (always added).
//  - FALLBACK: broad buckets, applied only if the keyword RULES in
//    classify.js found nothing more specific (see fallbackCategoryHints).
// Food & Drink, "Auto, Boat & Air" and "Other" deliberately map to nothing —
// Food & Drink isn't a category in this app (see classify.js), and the
// other two say nothing about the event. They still become tags.
const EB_DIRECT = {
  'Music':                         ['Music'],
  'Performing & Visual Arts':      ['Arts & Performance'],
  'Film, Media & Entertainment':   ['Arts & Performance'],
  'Fashion & Beauty':              ['Fashion'],
  'Health & Wellness':             ['Wellness'],
  'Sports & Fitness':              ['Wellness'],
  'Travel & Outdoor':              ['Outdoors & Nature'],
};
const EB_FALLBACK = {
  'Community & Culture':           ['Community & Culture'],
  'Charity & Causes':              ['Community & Culture'],
  'Government & Politics':         ['Community & Culture'],
  'Religion & Spirituality':       ['Community & Culture'],
  'Seasonal & Holiday':            ['Community & Culture'],
  'Hobbies & Special Interest':    ['Community & Culture'],
  'Home & Lifestyle':              ['Community & Culture'],
  'Business & Professional':       ['Talks & Education'],
  'Science & Technology':          ['Talks & Education'],
  'Family & Education':            ['Talks & Education'],
  'School Activities':             ['Talks & Education'],
};
// Subcategory overrides — replace the parent category's mapping when matched.
// "Performing & Visual Arts" spans both visual and performing work, and
// "Hobbies & Special Interest" holds most hands-on making.
const EB_SUBCATEGORY = {
  'Performing & Visual Arts': {
    'Craft':         ['Arts & Crafts'],
    'Jewelry':       ['Arts & Crafts'],
    'Literary Arts': ['Talks & Education'],
    'Orchestra':     ['Music', 'Arts & Performance'],
  },
  'Hobbies & Special Interest': {
    'DIY':                ['Arts & Crafts'],
    'Knitting':           ['Arts & Crafts'],
    'Drawing & Painting': ['Arts & Crafts'],
  },
};
// Visual-art subcategories mean an exhibition/opening unless the format
// says it's a class — then it's hands-on making (a figure drawing session,
// a painting class), i.e. Arts & Crafts.
const EB_VISUAL_ART_SUBCATEGORIES = new Set(['Fine Art', 'Painting', 'Sculpture', 'Design']);
const EB_CLASS_FORMATS = new Set(['Class, Training, or Workshop']);
const EB_TALK_FORMATS  = new Set(['Class, Training, or Workshop', 'Seminar or Talk', 'Conference']);
const EB_SUB_CATEGORY_HINT = { 'Knitting': 'Fiber Arts', 'Jewelry': 'Jewelry Making' };

// Eventbrite taxonomy → classify() inputs. Exported for tests/backfills.
export function mapEventbriteTaxonomy(category, subCategory, format) {
  const isClass = EB_CLASS_FORMATS.has(format);
  let direct = EB_SUBCATEGORY[category]?.[subCategory];
  if (!direct && category === 'Performing & Visual Arts' && EB_VISUAL_ART_SUBCATEGORIES.has(subCategory)) {
    direct = isClass ? ['Arts & Crafts'] : ['Visual Arts & Museums'];
  }
  direct ??= EB_DIRECT[category] ?? [];

  // A class/talk is Talks & Education only as a last resort — and never for
  // Food & Drink (cooking/mixology classes stay uncategorized, like every
  // other Food & Drink event).
  const fallback = [...(EB_FALLBACK[category] ?? [])];
  if (EB_TALK_FORMATS.has(format) && category !== 'Food & Drink' && !fallback.length) {
    fallback.push('Talks & Education');
  }
  return {
    category_hints: direct,
    fallback_category_hints: fallback,
    sub_category_hint: EB_SUB_CATEGORY_HINT[subCategory] ?? null,
  };
}

function formatPrice(ta) {
  if (!ta) return { price_text: null, is_free: null };
  if (ta.is_free) return { price_text: 'Free', is_free: true };
  const min = parseFloat(ta.minimum_ticket_price?.major_value);
  const max = parseFloat(ta.maximum_ticket_price?.major_value);
  const fmt = n => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
  if (!Number.isFinite(min) && !Number.isFinite(max)) return { price_text: null, is_free: false };
  if (!Number.isFinite(max) || min === max) return { price_text: fmt(Number.isFinite(min) ? min : max), is_free: false };
  return { price_text: `${fmt(min)} – ${fmt(max)}`, is_free: false };
}

// Mutates rows in place with category hints, tags and price. Never throws:
// a failed batch leaves those rows exactly as normalizeItem built them.
export async function enrichFromDestinationApi(rows) {
  const ids = rows.map(r => r.external_id).filter(Boolean);
  if (!ids.length) return 0;
  let events;
  try {
    const url = `${DESTINATION_API}?event_ids=${ids.join(',')}&page_size=${ids.length}&expand=ticket_availability`;
    const res = await fetch(url, { headers: { ...BROWSER_HEADERS, Accept: 'application/json' } });
    if (!res.ok) { console.warn(`[eventbrite] destination API → HTTP ${res.status}`); return 0; }
    events = (await res.json())?.events ?? [];
  } catch (err) {
    console.warn(`[eventbrite] destination API failed: ${err.message}`);
    return 0;
  }

  const byId = new Map(events.map(e => [String(e.id), e]));
  let categorized = 0;
  for (const row of rows) {
    const ev = byId.get(row.external_id);
    if (!ev) continue;
    const tagOf = prefix => (ev.tags ?? []).filter(t => t.prefix === prefix).map(t => t.display_name);
    const [category]    = tagOf('EventbriteCategory');
    const [subCategory] = tagOf('EventbriteSubCategory');
    const [format]      = tagOf('EventbriteFormat');

    // Organizer-written OrganizerTag hashtags ("libra", "tequlia") are too
    // noisy to show; Eventbrite's own taxonomy labels are clean. The format
    // ("Class, Training, or Workshop") is deliberately NOT a tag: tags are
    // keyword-matched by classify.js, so it made every Eventbrite class hit
    // the generic `workshop` rule → Talks & Education, including craft and
    // cooking classes. Format is used structurally in mapEventbriteTaxonomy.
    // Online-only listings (webinars, livestreams, "(WATCH ONLINE)" talks)
    // have no venue; normalizeItem gave them the city as one, which pinned
    // them to the middle of the city map. Dropped in fetchEvents.
    row.is_online = ev.is_online_event === true;

    row.tags = [category, subCategory].filter(Boolean);
    row.category = category ?? null;
    Object.assign(row, mapEventbriteTaxonomy(category, subCategory, format));
    if (category) categorized++;

    // JSON-LD descriptions are frequently empty; the API summary isn't.
    if (!row.description && ev.summary) row.description = ev.summary.slice(0, 500);

    const { price_text, is_free } = formatPrice(ev.ticket_availability);
    if (price_text) row.price_text = price_text;
    if (is_free != null) row.is_free = is_free;
  }
  return categorized;
}

const FALLBACK_CITY   = { nyc: 'New York', 'metro-detroit': 'Detroit' };
const FALLBACK_REGION = { nyc: 'NY',       'metro-detroit': 'MI' };

function extractServerData(html) {
  const start = html.indexOf('window.__SERVER_DATA__');
  if (start === -1) return null;
  const brace = html.indexOf('{', start);
  if (brace === -1) return null;
  let depth = 0, end = brace;
  for (let i = brace; i < Math.min(html.length, brace + 600000); i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  try { return JSON.parse(html.slice(brace, end)); } catch { return null; }
}

function normalizeItem(item, marketSlug, marketConfig) {
  if (!item?.name || !item?.url || !item?.startDate) return null;

  const loc    = item.location;
  const addr   = loc?.address ?? {};
  const geo    = loc?.geo ?? {};

  const street   = addr.streetAddress ?? '';
  const city     = addr.addressLocality ?? FALLBACK_CITY[marketSlug];
  const region   = addr.addressRegion ?? FALLBACK_REGION[marketSlug];
  const zip      = addr.postalCode ?? '';
  const fullAddr = street
    ? `${street}, ${city}, ${region} ${zip}`.trim()
    : `${city}, ${region}`;

  const lat       = geo.latitude  ? parseFloat(geo.latitude)  : null;
  const lng       = geo.longitude ? parseFloat(geo.longitude) : null;
  const hasCoords = lat != null && lng != null && inBbox(lat, lng, marketConfig.coreBbox);

  const startTime = item.startDate.includes('T') ? item.startDate : `${item.startDate}T00:00:00`;
  const endTime   = item.endDate
    ? (item.endDate.includes('T') ? item.endDate : `${item.endDate}T23:59:59`)
    : null;

  // The trailing digits in the URL are Eventbrite's own event ID
  const externalId = item.url.match(/-(\d+)\/?$/)?.[1] ?? null;

  return {
    title:         item.name,
    external_id:   externalId,
    venue_name:    loc?.name ?? city,
    venue_address: fullAddr,
    venue_address_line: street || null,
    venue_city:    city,
    venue_region:  region,
    venue_postal:  zip || null,
    venue_country: 'US',
    venue_lat:     hasCoords ? lat : null,
    venue_lng:     hasCoords ? lng : null,
    start_time:    startTime,
    end_time:      endTime,
    timezone:      marketConfig.timezone,
    category:      null,
    tags:          [],
    description:   item.description?.slice(0, 500) ?? null,
    // Filled in by enrichFromDestinationApi — JSON-LD has no price. Left
    // unknown (null) rather than asserting "not free" if that call fails.
    price_text:    null,
    is_free:       null,
    image_url:     item.image ?? null,
    source_url:    item.url,
    source_name:   'Eventbrite',
    confidence_score: 0.85,
    review_status: 'candidate',
    no_location:   !loc || loc['@type'] === 'VirtualLocation',
  };
}

export async function fetchEvents(marketSlug = 'nyc') {
  const marketConfig = getMarket(marketSlug);
  const pages = buildPages(marketSlug);
  const rows = [];
  const seen = new Set();

  for (const pageUrl of pages) {
    let html;
    try {
      const res = await fetch(pageUrl, { headers: BROWSER_HEADERS });
      if (!res.ok) { console.warn(`[eventbrite] ${pageUrl} → HTTP ${res.status}`); continue; }
      html = await res.text();
    } catch (err) {
      console.warn(`[eventbrite] ${pageUrl} fetch failed: ${err.message}`);
      continue;
    }

    const data  = extractServerData(html);
    if (!data) { console.warn(`[eventbrite] no SERVER_DATA on ${pageUrl}`); continue; }

    const items = data.jsonld?.[0]?.itemListElement ?? [];
    const pageRows = [];
    for (const { item } of items) {
      if (!item?.url || seen.has(item.url)) continue;
      seen.add(item.url);
      const row = normalizeItem(item, marketSlug, marketConfig);
      if (row) pageRows.push(row);
    }
    const categorized = await enrichFromDestinationApi(pageRows);
    // Online events aren't places to go. If the destination API call failed
    // (is_online unknown), a listing with no location at all is treated the
    // same way: the JSON-LD omits `location` for online events.
    const inPerson = pageRows.filter(r => !(r.is_online ?? r.no_location));
    for (const r of inPerson) { delete r.is_online; delete r.no_location; }
    rows.push(...inPerson);

    console.log(`[eventbrite] ${pageUrl}: ${inPerson.length} new events (${categorized} with an Eventbrite category, ${pageRows.length - inPerson.length} online skipped)`);
    await new Promise(r => setTimeout(r, 500));
  }

  return rows;
}
