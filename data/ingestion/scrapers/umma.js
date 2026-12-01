// University of Michigan Museum of Art (umma.umich.edu/visit/events/).
//
// Like dia.js, this sits behind a Cloudflare managed challenge that blocks
// every plain HTTP request (confirmed live — even umich.edu's own central
// Localist calendar at events.umich.edu is behind the same wall, so there's
// no unprotected API shortcut to reach instead). Fetched via
// scrapers/lib/fetchViaApify.js. No JSON-LD/microdata on the page — a
// bespoke WordPress theme, cheerio selectors against the real rendered
// markup, same approach as dia.js/icp.js.
//
// This page is a short, fixed "upcoming highlights" list (verified live:
// 8 cards, no pagination/"load more") rather than a full paginated
// calendar — umma.umich.edu/full-calendar/ exists and goes deeper, but
// renders as an interactive month-grid widget with no plain listing
// markup, a meaningfully different (and messier) scrape; out of scope
// here since the user's own link was /visit/events/. If UMMA's event
// density on this page ever becomes insufficient, /full-calendar/ is a
// natural next one-off link to onboard separately.
//
// A single "Featured Event" hero block above the card list is also
// deliberately skipped: its date string has no year ("Sat, Dec 5"), unlike
// the card list's ("Fri, Nov 20, 2026") — handling it would mean guessing
// a year rather than reading one, and the featured event is typically also
// one of the 8 cards below it anyway.

import { load } from 'cheerio';
import { fetchRenderedHtml } from './lib/fetchViaApify.js';

export const name    = 'umma';
export const envKey  = 'APIFY_TOKEN';
export const markets = ['metro-detroit'];

const EVENTS_URL    = 'https://umma.umich.edu/visit/events/';
const VENUE_NAME    = 'University of Michigan Museum of Art';
const VENUE_ADDRESS = '525 S State St, Ann Arbor, MI 48109';

const MONTH_IDX = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// "Fri, Nov 20, 2026" -> ISO date components
function parseCardDate(text) {
  const m = text?.match(/([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})/);
  if (!m) return null;
  const month = MONTH_IDX[m[1].slice(0, 3).toLowerCase()];
  if (month === undefined) return null;
  return { year: parseInt(m[3], 10), month, day: parseInt(m[2], 10) };
}

// "7:00pm" / "11:30am" — each half of a range already carries its own
// meridiem in this markup (unlike dia.js's format), so parsed independently.
function parseClockTime(text) {
  const m = text?.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const meridiem = m[3].toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  return { hour, min };
}

function toISO(dateParts, time) {
  if (!dateParts || !time) return null;
  const dt = new Date(dateParts.year, dateParts.month, dateParts.day, time.hour, time.min, 0);
  return isNaN(dt) ? null : dt.toISOString();
}

function extractRows($) {
  const rows = [];

  $('.card-event').each((_, el) => {
    const $el = $(el);
    const titleLink = $el.find('a.th7').first();
    const title = titleLink.text().trim();
    const sourceUrl = titleLink.attr('href');
    if (!title || !sourceUrl) return;

    const location = $el.children('div.tp2:not(.datetime)').first().text().trim() || null;

    const dateTimeEl = $el.find('.datetime.tp2').first();
    const dateParts = parseCardDate(dateTimeEl.find('span.tmed').first().text().trim());
    const timeText = dateTimeEl.find('span').not('.tmed').first().text().trim();
    if (!dateParts) return;

    const [startText, endText] = timeText.split(/[–—-]/).map(s => s.trim());
    const startTime = toISO(dateParts, parseClockTime(startText)) ?? toISO(dateParts, { hour: 0, min: 0 });
    const endTime = endText ? toISO(dateParts, parseClockTime(endText)) : null;

    const seriesName = $el.find('.related a').first().text().trim() || null;
    const imgSrc = $el.find('.card-event-img img').first().attr('src') ?? null;
    // Room/gallery (e.g. "Helmut Stern Auditorium") goes into tags, never
    // venue_name — forking the venue name per room would create a separate
    // venue row per gallery at the identical address, the exact duplicate-
    // venue pattern icp.js/moma.js already take care to avoid.
    const tags = [seriesName, location].filter(Boolean);

    rows.push({
      title,
      external_id:      sourceUrl.replace(/\/$/, '').split('/').pop(),
      venue_name:       VENUE_NAME,
      venue_address:    VENUE_ADDRESS,
      // Venue-level enrichment fields (distinct from the event-level
      // `image_url`/`description` below) — upsertVenue reads these under
      // their own `venue_*` names (db/funnel.js); without at least one, a
      // non-permanent venue's can_display gate never passes regardless of
      // coordinates. venue_image_url is backfilled onto every row after
      // extraction, once a representative event image is known — see
      // fetchEvents below.
      venue_website_url: 'https://umma.umich.edu/',
      venue_description: "The University of Michigan's art museum, with global collections and rotating exhibitions free and open to the public.",
      venue_image_url:  null,
      start_time:       startTime,
      end_time:         endTime,
      timezone:         'America/Detroit',
      category:         'Art',
      tags,
      description:      null, // not present in the card-list view, only on each event's own detail page
      price_text:       null,
      is_free:          'false', // most UMMA programming requires registration/admission; not reliably stated per-card
      image_url:        imgSrc,
      source_url:       sourceUrl,
      source_name:      'UMMA',
      confidence_score: 0.85,
      review_status:    'candidate',
    });
  });

  return rows;
}

export async function fetchEvents() {
  const html = await fetchRenderedHtml(EVENTS_URL);
  if (!html) {
    console.warn('[umma] no rendered HTML returned — returning 0 events');
    return [];
  }

  const $ = load(html);
  const rows = extractRows($);
  if (!rows.length) {
    console.warn('[umma] 0 events extracted — umma.umich.edu may have changed its markup');
    return rows;
  }

  // Borrow one representative event image as the venue's own photo — see
  // the header comment on venue_image_url above.
  const venueImageUrl = rows.find(r => r.image_url)?.image_url ?? null;
  for (const row of rows) row.venue_image_url = venueImageUrl;

  return rows;
}
