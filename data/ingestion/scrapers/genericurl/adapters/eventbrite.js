// Eventbrite adapter — generalizes the window.__SERVER_DATA__ + JSON-LD
// mining technique already proven in scrapers/eventbrite.js (built for NYC
// discovery/category pages) to an arbitrary Eventbrite URL, most usefully
// an organizer's page (eventbrite.com/o/<slug>) listing several upcoming
// events, which is the Eventbrite equivalent of "a venue's calendar page."
//
// A single EVENT page's own JSON-LD is typically simple enough that the
// generic tier-1 deterministic JSON-LD scan (extract/deterministic.js)
// already handles it without needing this adapter at all — extract() below
// only returns rows when it finds the itemListElement shape (multi-event
// listing pages); otherwise it returns null and lets the generic pipeline
// pick up whatever JSON-LD/embedded state is on the page.
//
// UNVERIFIED, flagged rather than guessed: whether an organizer page's
// __SERVER_DATA__ has the exact same jsonld[0].itemListElement shape as the
// category discovery pages the existing scraper targets — confirm against a
// real organizer URL before trusting this in production.

export const platform = 'eventbrite';

export function matches(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') === 'eventbrite.com';
  } catch {
    return false;
  }
}

function extractServerData(html) {
  const start = html.indexOf('window.__SERVER_DATA__');
  if (start === -1) return null;
  const brace = html.indexOf('{', start);
  if (brace === -1) return null;
  let depth = 0, end = brace;
  for (let i = brace; i < Math.min(html.length, brace + 600_000); i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  try { return JSON.parse(html.slice(brace, end)); } catch { return null; }
}

function normalizeItem(item) {
  if (!item?.name || !item?.url || !item?.startDate) return null;

  const loc  = item.location;
  // Online-only listing: no location, or a schema.org VirtualLocation. Same
  // rule as the API path below (is_online_event) and scrapers/eventbrite.js.
  if (!loc || loc['@type'] === 'VirtualLocation') return null;
  const addr = loc?.address ?? {};
  const geo  = loc?.geo ?? {};

  const street   = addr.streetAddress ?? '';
  const city     = addr.addressLocality ?? null;
  const region   = addr.addressRegion ?? null;
  const zip      = addr.postalCode ?? '';
  const fullAddr = street
    ? `${street}, ${city ?? ''}, ${region ?? ''} ${zip}`.replace(/\s+/g, ' ').trim()
    : [city, region].filter(Boolean).join(', ') || null;

  const lat = geo.latitude  ? parseFloat(geo.latitude)  : null;
  const lng = geo.longitude ? parseFloat(geo.longitude) : null;

  const startTime = item.startDate.includes('T') ? item.startDate : `${item.startDate}T00:00:00`;
  const endTime   = item.endDate
    ? (item.endDate.includes('T') ? item.endDate : `${item.endDate}T23:59:59`)
    : null;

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
    venue_lat:     lat,
    venue_lng:     lng,
    start_time:    startTime,
    end_time:      endTime,
    timezone:      null,
    category:      null,
    tags:          [],
    description:   item.description?.slice(0, 500) ?? null,
    price_text:    null,
    is_free:       'false',
    image_url:     item.image ?? null,
    source_url:    item.url,
    source_name:   'Eventbrite',
    confidence_score: 0.85,
    review_status: 'candidate',
  };
}

// Organizer profile pages (eventbrite.com/o/<slug>-<id>) are a Next.js page
// with no __SERVER_DATA__; their upcoming events sit in the page payload as
// a plain JSON array — "upcomingEvents":[{name, url, start_date,
// start_time, timezone, primary_venue: {name, address{…}}, …}] — verified
// live 2026-12-06 on Literati Bookstore's organizer page. This is the free,
// plain-HTTP route to stores whose own site sits behind a Cloudflare
// challenge but which ticket every event through Eventbrite.
function extractUpcomingEventsArray(html) {
  const key = '"upcomingEvents":[';
  const at = html.indexOf(key);
  if (at === -1) return null;
  const open = at + key.length - 1;
  let depth = 0, inString = false, escaped = false, end = -1;
  for (let i = open; i < Math.min(html.length, open + 2_000_000); i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end === -1) return null;
  try { return JSON.parse(html.slice(open, end)); } catch { return null; }
}

function normalizeOrganizerEvent(e) {
  if (!e?.name || !e?.url || !e?.start_date || e.is_online_event || e.is_cancelled) return null;
  const venue = e.primary_venue ?? {};
  const addr = venue.address ?? {};
  const start = e.start_time ? `${e.start_date}T${e.start_time}` : e.start_date;
  const endRaw = e.end_date && e.end_time ? `${e.end_date}T${e.end_time}` : null;
  const lat = addr.latitude ? parseFloat(addr.latitude) : null;
  const lng = addr.longitude ? parseFloat(addr.longitude) : null;
  return {
    title:         e.name,
    external_id:   String(e.eventbrite_event_id ?? e.id ?? '') || null,
    venue_name:    venue.name ?? null,
    venue_address: addr.localized_address_display ?? null,
    venue_address_line: addr.address_1 ?? null,
    venue_city:    addr.city ?? null,
    venue_region:  addr.region ?? null,
    venue_postal:  addr.postal_code ?? null,
    venue_lat:     Number.isFinite(lat) ? lat : null,
    venue_lng:     Number.isFinite(lng) ? lng : null,
    start_time:    start,
    // Organizer cards often repeat the start as the end ("18:30"→"18:30").
    end_time:      endRaw && endRaw !== start ? endRaw : null,
    timezone:      e.timezone ?? null,
    category:      null,
    tags:          [],
    description:   e.summary?.trim() ? e.summary.trim().slice(0, 500) : null,
    price_text:    null,
    is_free:       null,
    image_url:     e.image?.url || null,
    ticket_url:    e.url,
    source_url:    e.url,
    source_name:   'Eventbrite',
    confidence_score: 0.85,
    review_status: 'candidate',
  };
}

export async function extract(html) {
  const organizerEvents = extractUpcomingEventsArray(html);
  if (organizerEvents?.length) {
    const rows = organizerEvents.map(normalizeOrganizerEvent).filter(Boolean);
    if (rows.length) return { rows, confidence: 0.85, detectionTier: 'platform_adapter', renderMode: 'http' };
  }

  const data = extractServerData(html);
  if (!data) return null;

  const items = data.jsonld?.[0]?.itemListElement ?? [];
  if (!items.length) return null;

  const seen = new Set();
  const rows = [];
  for (const { item } of items) {
    if (!item?.url || seen.has(item.url)) continue;
    seen.add(item.url);
    const row = normalizeItem(item);
    if (row) rows.push(row);
  }

  return rows.length ? { rows, confidence: 0.85, detectionTier: 'platform_adapter', renderMode: 'http' } : null;
}
