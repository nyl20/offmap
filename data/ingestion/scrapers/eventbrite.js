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
const CATEGORY_SLUGS = ['events', 'free--events', 'music--events', 'food-and-drink--events', 'arts--events', 'nightlife--events'];
function buildPages(marketSlug) {
  const cityPath = CITY_PATHS[marketSlug];
  return CATEGORY_SLUGS.map(slug => `https://www.eventbrite.com/d/${cityPath}/${slug}/`);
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
    price_text:    null, // not exposed in Eventbrite's JSON-LD; would need their (deprecated) API
    is_free:       'false',
    image_url:     item.image ?? null,
    source_url:    item.url,
    source_name:   'Eventbrite',
    confidence_score: 0.85,
    review_status: 'candidate',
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
    let added   = 0;
    for (const { item } of items) {
      if (!item?.url || seen.has(item.url)) continue;
      seen.add(item.url);
      const row = normalizeItem(item, marketSlug, marketConfig);
      if (row) { rows.push(row); added++; }
    }

    console.log(`[eventbrite] ${pageUrl}: ${added} new events`);
    await new Promise(r => setTimeout(r, 500));
  }

  return rows;
}
