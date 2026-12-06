import { splitUSAddress } from './utils.js';
import { getMarket, inBbox } from '../config/markets.js';

export const name    = 'residentadvisor';
export const envKey  = null;
export const markets = ['nyc', 'metro-detroit']; // confirmed live via RA's areas() GraphQL query: Detroit = area id 19

const GRAPHQL_URL = 'https://ra.co/graphql';
// RA's integer area IDs, confirmed live via `query { areas(searchTerm:"Detroit") { id } }`
const AREA_IDS   = { nyc: 8, 'metro-detroit': 19 };
const REFERERS   = { nyc: 'https://ra.co/events/us/newyork', 'metro-detroit': 'https://ra.co/events/us/detroit' };
const FALLBACK_VENUE   = { nyc: 'New York City', 'metro-detroit': 'Detroit' };
const FALLBACK_ADDRESS = { nyc: 'New York, NY',  'metro-detroit': 'Detroit, MI' };
const PAGE_SIZE   = 50;
const MAX_PAGES   = 5;       // 5 × 50 = 250 events max per run

const QUERY = `
  query GetEvents($filters: FilterInputDtoInput, $pageSize: Int, $page: Int) {
    eventListings(filters: $filters, pageSize: $pageSize, page: $page) {
      data {
        event {
          id title date startTime endTime cost contentUrl minimumAge content
          venue {
            name address area { name }
            location { latitude longitude }
            country { name }
          }
          images { filename type }
          genres { name }
          artists { name }
          promoters { name }
        }
      }
      totalResults
    }
  }
`;

// A start at 21:00 or later (or in the small hours) local time is a club
// night rather than an afternoon/day party — RA lists both. RA's startTime
// is local wall-clock time with no offset ("2026-12-19T21:00:00.000"), so
// the hour is read straight off the string rather than via Date parsing.
function isLateNightStart(startIso) {
  const m = /T(\d{2}):/.exec(startIso ?? '');
  if (!m) return false;
  const hour = Number(m[1]);
  return hour >= 21 || hour < 5;
}

function normalizeEvent(e, marketSlug, marketConfig) {
  if (!e?.title || !e?.date) return null;

  const venue = e.venue;
  const loc   = venue?.location;
  const lat   = loc?.latitude  ? parseFloat(loc.latitude)  : null;
  const lng   = loc?.longitude ? parseFloat(loc.longitude) : null;
  const hasCoords = lat != null && lng != null && inBbox(lat, lng, marketConfig.coreBbox);

  // Build address from the single venue.address string (RA stores full address as one field)
  const address = venue?.address ?? FALLBACK_ADDRESS[marketSlug];

  // startTime/endTime are already full ISO datetimes, not bare times
  const startTime = e.startTime ?? e.date;
  const endTime   = e.endTime   ?? null;

  // RA is an electronic-music listings site, so every event is Music. This
  // used to be `genres[0] ?? 'Music'`, but genre names ("Techno", "House")
  // aren't in classify.js's CATEGORY_ALIASES, and with description null
  // nothing else matched, so most RA events got no categories at all.
  // Genres now go in tags (searchable, and first so they survive the slice).
  const artists  = (e.artists ?? []).map(a => a.name).filter(Boolean);
  const genres   = (e.genres  ?? []).map(g => g.name).filter(Boolean);
  const category = 'Music';
  const nightlife = isLateNightStart(e.startTime);
  const description = e.content?.trim() ? e.content.trim().slice(0, 2000) : null;

  // images[].filename is already a full CDN URL despite the field name
  const imageUrl = e.images?.find(i => i.type === 'FLYERFRONT')?.filename
                ?? e.images?.[0]?.filename ?? null;

  // Cost text
  const priceText = e.cost?.trim() || null;
  const isFree    = !priceText || /free/i.test(priceText) ? 'true' : 'false';

  // RA event URL
  const sourceUrl = e.contentUrl
    ? `https://ra.co${e.contentUrl}`
    : `https://ra.co/events/${e.id}`;

  // RA stores the full address as one string — best-effort split for structured parts
  const addrParts = splitUSAddress(address);

  return {
    title:         e.title,
    external_id:   e.id ? String(e.id) : null,
    venue_name:    venue?.name ?? FALLBACK_VENUE[marketSlug],
    venue_address: address,
    venue_address_line: addrParts.line,
    venue_city:    addrParts.city,
    venue_region:  addrParts.region,
    venue_postal:  addrParts.postal,
    venue_country: venue?.country?.name === 'United States of America' ? 'US' : (addrParts.country ?? 'US'),
    venue_lat:     hasCoords ? lat : null,
    venue_lng:     hasCoords ? lng : null,
    start_time:    startTime,
    end_time:      endTime,
    timezone:      marketConfig.timezone,
    category,
    category_hints:    nightlife ? ['Nightlife'] : [],
    sub_category_hint: nightlife ? 'Club Night' : null,
    tags:          [...genres, ...artists].slice(0, 12),
    description,
    classify_skip_description: true, // see db/funnel.js classifyRow()
    price_text:    priceText,
    is_free:       isFree,
    age_restriction: e.minimumAge ? `${e.minimumAge}+` : null,
    organizer_name: e.promoters?.[0]?.name ?? null,
    image_url:     imageUrl,
    source_url:    sourceUrl,
    source_name:   'Resident Advisor',
    confidence_score: 0.88,
    review_status: 'approved',
  };
}

async function queryPage(page, dateFilter, areaId, referer) {
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'Referer': referer,
      'Accept': 'application/json',
    },
    body: JSON.stringify({
      query: QUERY,
      variables: {
        filters: {
          areas: { eq: areaId },
          listingDate: { gte: dateFilter },
        },
        pageSize: PAGE_SIZE,
        page,
      },
    }),
  });

  if (!res.ok) throw new Error(`RA GraphQL HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(`RA GraphQL error: ${json.errors[0].message}`);
  return json.data?.eventListings ?? { data: [], totalResults: 0 };
}

export async function fetchEvents(marketSlug = 'nyc') {
  const areaId = AREA_IDS[marketSlug];
  if (areaId == null) throw new Error(`residentadvisor: no area id configured for market "${marketSlug}"`);
  const marketConfig = getMarket(marketSlug);
  const referer = REFERERS[marketSlug];

  const now  = new Date().toISOString();
  const rows = [];

  let totalResults = Infinity;
  let page         = 1;

  while (page <= MAX_PAGES && rows.length < totalResults) {
    const result = await queryPage(page, now, areaId, referer);
    totalResults = result.totalResults;

    for (const listing of result.data) {
      const row = normalizeEvent(listing.event, marketSlug, marketConfig);
      if (row) rows.push(row);
    }

    console.log(`[ra] page ${page}/${Math.min(MAX_PAGES, Math.ceil(totalResults / PAGE_SIZE))}: ${result.data.length} events`);
    page++;
    if (page <= MAX_PAGES && rows.length < totalResults) {
      await new Promise(r => setTimeout(r, 300));
    }
  }

  return rows;
}
