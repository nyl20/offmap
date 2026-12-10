import { getMarket, inBbox } from '../config/markets.js';

export const name    = 'luma';
export const envKey  = null;
export const markets = ['nyc', 'metro-detroit']; // both have a Luma discover place — see PLACE_IDS

const BASE = 'https://lu.ma';

// Luma's discover "place" ids (from api.lu.ma/discover/bootstrap-page) —
// the same feed lu.ma/<city> renders, but paginated: the HTML page's
// __NEXT_DATA__ only ever embedded the first 20 events (104 via the API for
// NYC on 2026-12-01).
const API              = 'https://api.lu.ma';
const PLACE_IDS        = { nyc: 'discplace-Izx1rQVSh8njYpP', 'metro-detroit': 'discplace-nkE8zpyEW5OBLlE' };
const MAX_PAGES        = 6;   // × 50 events
const DETAIL_DELAY_MS  = 200; // between per-event /event/get calls
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json',
};

// Luma's discover categories (api.lu.ma/discover/category/list-categories)
// → ours. Not in the list feed — only on each event's /event/get, where 51
// of 60 sampled NYC events had at least one. Same DIRECT/FALLBACK split as
// eventbrite.js: FALLBACK only applies when classify.js's keyword RULES
// found nothing more specific. Food & Drink and Family map to nothing (no
// Food & Drink category in this app; family-only events are excluded at
// ingestion anyway) but still become tags.
const LUMA_DIRECT = {
  'Wellness': ['Wellness'],
  'Fitness':  ['Wellness'],
  'Running':  ['Wellness'],
};
const LUMA_FALLBACK = {
  'Arts & Culture': ['Community & Culture'],
  'Games':          ['Community & Culture'],
  'Books':          ['Talks & Education'],
  'Tech':           ['Talks & Education'],
  'AI':             ['Talks & Education'],
  'Climate':        ['Talks & Education'],
  'Crypto':         ['Talks & Education'],
};

const FALLBACK_CITY    = { nyc: 'New York City',  'metro-detroit': 'Detroit' };
const FALLBACK_ADDRESS = { nyc: 'New York, NY',   'metro-detroit': 'Detroit, MI' };
// City-level pin for an event whose address Luma hides until you register
// (geo_address_info.mode = 'obfuscated'). Matches the existing "New York" /
// "Detroit" rows, which venue_host_only_name_match() treats as an area
// pin, not a place. NOT the neighborhood: "SoHo", "Glendale", "Rose Hill"
// aren't in that rule, so each became a public "place" (2026-12-10 cleanup).
const AREA_PIN = {
  nyc:             { name: 'New York', address: 'New York, New York' }, // = venue 33448's key
  'metro-detroit': { name: 'Detroit',  address: 'Detroit, MI' },
};

/**
 * The venue for a Luma event, from geo_address_info. When the address is
 * shown, `address` is the place's own name ("Lightning Society", "UnionDocs")
 * or a bare street address ("166 Crosby St 11th floor"), and `full_address`
 * is "<address>, <street>, <city>, <ST> <zip>, USA".
 *
 * This used to use `sublocality` — the neighborhood — as the venue name for
 * every event, so all Luma events in SoHo were merged into one "SoHo" venue,
 * whatever building they were in.
 */
export function lumaVenueFields(geo, marketSlug) {
  const shown = geo?.mode !== 'obfuscated' && geo?.address?.trim();
  if (!shown) {
    const pin = AREA_PIN[marketSlug] ?? { name: FALLBACK_CITY[marketSlug], address: FALLBACK_ADDRESS[marketSlug] };
    return { venue_name: pin.name, venue_address: pin.address, venue_city: null, area_pin: true };
  }
  const name = geo.address.trim();
  const full = String(geo.full_address ?? '').trim();
  // Drop the leading "<name>, " so the address is the street address —
  // unless the "name" IS the street address ("166 Crosby St 11th floor").
  const street = !/^\d/.test(name) && full.toLowerCase().startsWith(name.toLowerCase() + ',')
    ? full.slice(name.length + 1).trim()
    : full;
  return {
    venue_name:    name,
    venue_address: street || geo.city_state || FALLBACK_ADDRESS[marketSlug],
    venue_city:    geo.city ?? null,
    area_pin:      false,
  };
}

function formatPrice(ticketInfo) {
  if (!ticketInfo || ticketInfo.is_free) return null;
  const cents = ticketInfo.price?.cents;
  const currency = ticketInfo.price?.currency;
  if (cents == null || !currency) return null;
  const amount = (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
  return currency.toUpperCase() === 'USD' ? `$${amount}` : `${amount} ${currency.toUpperCase()}`;
}

// `entry` is the sibling structure the /nyc feed returns per item: { event,
// ticket_info, hosts, tags, ... } — ticket_info/hosts sit alongside event,
// not inside it.
// description_mirror is a ProseMirror doc — flatten to plain text, one line
// per block.
function proseMirrorToText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hard_break') return '\n';
  const inner = (node.content ?? []).map(proseMirrorToText).join('');
  return ['paragraph', 'heading', 'list_item', 'blockquote'].includes(node.type) ? `${inner}\n` : inner;
}

// Category/tag/description fields from an /event/get response. Exported
// for one-off backfills of rows inserted before these fields existed.
export function detailFields(details) {
  const lumaCategories = (details?.categories ?? []).map(c => c?.name).filter(Boolean);
  const description = proseMirrorToText(details?.description_mirror).replace(/\n{3,}/g, '\n\n').trim();
  return {
    category:      lumaCategories[0] ?? null,
    tags:          lumaCategories,
    category_hints:          [...new Set(lumaCategories.flatMap(c => LUMA_DIRECT[c] ?? []))],
    fallback_category_hints: [...new Set(lumaCategories.flatMap(c => LUMA_FALLBACK[c] ?? []))],
    // Real event description. host.bio_short (what this scraper used to
    // read) describes the host, not the event.
    description:   description ? description.slice(0, 2000) : null,
  };
}

function normalizeEvent(entry, marketSlug, marketConfig, details = null) {
  const e = entry?.event ?? entry;
  if (!e?.name || !e?.start_at) return null;

  const start  = new Date(e.start_at);
  const end    = e.end_at ? new Date(e.end_at) : null;
  if (isNaN(start)) return null;

  const coord  = e.coordinate;
  const lat    = coord?.latitude  ? parseFloat(coord.latitude)  : null;
  const lng    = coord?.longitude ? parseFloat(coord.longitude) : null;
  const hasCoords = lat != null && lng != null && inBbox(lat, lng, marketConfig.coreBbox);

  const geo    = e.geo_address_info;
  const venue  = lumaVenueFields(geo, marketSlug);

  // Build a canonical lu.ma event URL
  const sourceUrl = e.url
    ? (e.url.startsWith('http') ? e.url : `${BASE}/${e.url}`)
    : `${BASE}/${e.api_id}`;

  const ticketInfo = entry?.ticket_info ?? null;
  const host = entry?.hosts?.[0] ?? null;


  return {
    title:         e.name,
    external_id:   e.api_id ?? null,
    venue_name:    venue.venue_name,
    venue_address: venue.venue_address,
    venue_city:    venue.venue_city,
    venue_region:  geo?.region_short ?? geo?.region ?? null,
    venue_country: geo?.country_code ?? 'US',
    // A hidden address's coordinate is approximate — don't pin the city
    // row to it.
    venue_lat:     hasCoords && !venue.area_pin ? lat : null,
    venue_lng:     hasCoords && !venue.area_pin ? lng : null,
    start_time:    start.toISOString(),
    end_time:      end ? end.toISOString() : null,
    timezone:      e.timezone ?? marketConfig.timezone,
    ...detailFields(details),
    organizer_name: host?.name ?? null,
    price_text:    formatPrice(ticketInfo),
    is_free:       ticketInfo?.is_free ?? false,
    image_url:     e.cover_url ?? null,
    // No venue_website_url / venue_image_url / venue_description: the only
    // ones Luma offers are the HOST's (website, avatar, bio), and the host
    // is the organizer, not the place — "SoHo" got doors.nyc, "Glendale"
    // got the NYC Disc Golf Association, The Met would have got
    // nyphilosophy.org. enrich-venues fills real venue websites.
    source_url:    sourceUrl,
    source_name:   'Luma',
    confidence_score: 0.8,
    review_status: 'candidate',
  };
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Luma HTTP ${res.status} for ${url}`);
  return res.json();
}

export async function fetchEvents(marketSlug = 'nyc') {
  const placeId = PLACE_IDS[marketSlug];
  if (!placeId) throw new Error(`luma: no discover place id configured for market "${marketSlug}"`);
  const marketConfig = getMarket(marketSlug);

  const entries = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const qs = new URLSearchParams({ discover_place_api_id: placeId, pagination_limit: '50' });
    if (cursor) qs.set('pagination_cursor', cursor);
    const data = await getJson(`${API}/discover/get-paginated-events?${qs}`);
    entries.push(...(data?.entries ?? []));
    if (!data?.has_more || !data?.next_cursor) break;
    cursor = data.next_cursor;
  }
  if (!entries.length) console.warn(`[luma] 0 events in discover feed for ${marketSlug}`);

  // Categories + real description live only on the per-event endpoint. A
  // failed detail call keeps the event (just uncategorized) rather than
  // dropping it.
  const rows = [];
  let categorized = 0;
  for (const entry of entries) {
    let details = null;
    const apiId = entry?.event?.api_id;
    if (apiId) {
      try {
        details = await getJson(`${API}/event/get?event_api_id=${encodeURIComponent(apiId)}`);
      } catch (err) {
        console.warn(`[luma] details for ${apiId} failed: ${err.message}`);
      }
      await new Promise(r => setTimeout(r, DETAIL_DELAY_MS));
    }
    const row = normalizeEvent(entry, marketSlug, marketConfig, details);
    if (!row) continue;
    if (row.tags.length) categorized++;
    rows.push(row);
  }
  console.log(`[luma] ${marketSlug}: ${rows.length} events, ${categorized} with a Luma category`);
  return rows;
}
