// Detroit Institute of Arts (dia.org/events).
//
// dia.org sits behind a Cloudflare managed challenge that blocks every
// plain HTTP request (confirmed live, including with a real browser
// User-Agent — the same wall that already left moma.js/met.js/
// brooklynmuseum.js as blocked stubs). Fetched via
// scrapers/lib/fetchViaApify.js instead. No JSON-LD or microdata exists on
// the page — it's a static-after-render Drupal "Views" listing, so this
// hand-rolls cheerio selectors against the real rendered markup the same
// way icp.js/bbg.js do for other single-institution sites.
//
// The events list is a Drupal "infinite scroll" view: requesting
// `?page=N` as a plain (non-AJAX) page load returns a *cumulative*
// snapshot — page N's HTML contains every event from pages 0..N, not just
// the newest batch (verified live: `?page=6` alone returned 42 distinct
// events spanning five weeks). So this fetches a single, generously deep
// page index in one Apify call rather than looping — simpler and cheaper
// than per-page pagination, at the cost of a fixed lookahead window.
//
// Each event's DOM node is itself duplicated once per calendar day it
// occurs on (a multi-day event like a workshop running Fri-Sun appears as
// three separate <article id="node-X"> copies, one under each day
// header) — but each copy's primary link carries that specific
// occurrence's own `?event_date=YYYY-MM-DD`, so de-duplicating by that
// link (not by node id) yields exactly one row per real calendar
// occurrence, and the local "Month D" → time lookup inside each copy still
// resolves to the correct time for that specific date.
//
// Scope: the page also has a handful of "recurring/daily" teaser cards
// (e.g. a standing guided tour) rendered with different, class-less markup
// outside the dated sections — deliberately not parsed here (no stable
// date to place them on), matching icp.js's precedent of skipping listings
// it can't confidently place on a calendar.

import { load } from 'cheerio';
import { fetchRenderedHtml } from './lib/fetchViaApify.js';

export const name    = 'dia';
export const envKey  = 'APIFY_TOKEN';
export const markets = ['metro-detroit'];

const BASE          = 'https://dia.org';
const EVENTS_URL    = `${BASE}/events?page=8`; // cumulative view — see header comment
const VENUE_NAME    = 'Detroit Institute of Arts';
const VENUE_ADDRESS = '5200 Woodward Ave, Detroit, MI 48202';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

function monthDayLabel(isoDate) {
  const [, m, d] = isoDate.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

// "12 – 8:30 PM" / "7 PM" — the start half often omits its own AM/PM,
// borrowing the end half's meridiem (never the reverse in observed markup).
function parseTimeRange(text) {
  if (!text) return { start: null, end: null };
  const parts = text.split(/[–—-]/).map(s => s.trim()).filter(Boolean);
  if (!parts.length) return { start: null, end: null };

  const parseOne = (s, borrowedMeridiem) => {
    const m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (!m) return null;
    let hour = parseInt(m[1], 10);
    const min = m[2] ? parseInt(m[2], 10) : 0;
    const meridiem = (m[3] ?? borrowedMeridiem ?? 'pm').toLowerCase(); // DIA's calendar is entirely daytime/evening programming
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    return { hour, min };
  };

  const endPart = parts[parts.length - 1];
  const endMeridiem = endPart.match(/am|pm/i)?.[0]?.toLowerCase() ?? null;
  const end = parseOne(endPart, null);
  const start = parts.length > 1 ? parseOne(parts[0], endMeridiem) : end;

  return { start, end: parts.length > 1 ? end : null };
}

function toISO(isoDate, time) {
  if (!time) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d, time.hour, time.min, 0);
  return isNaN(dt) ? null : dt.toISOString();
}

function resolveUrl(href) {
  if (!href) return null;
  try { return new URL(href, BASE).toString(); } catch { return null; }
}

function extractRows($) {
  const rows = [];
  const seen = new Set();

  $('article.calendar-card.node__event').each((_, el) => {
    const $el = $(el);
    const overlay = $el.find('a.overlay').first();
    const title = overlay.attr('title')?.trim();
    const href = overlay.attr('href');
    if (!title || !href) return;

    const isoDate = href.match(/event_date=(\d{4}-\d{2}-\d{2})/)?.[1];
    if (!isoDate) return;

    const sourceUrl = resolveUrl(href);
    if (!sourceUrl || seen.has(sourceUrl)) return;
    seen.add(sourceUrl);

    const label = monthDayLabel(isoDate);
    let timeText = $el.find(`.date[data-date="${label}"]`).first().next('.time').text().trim();
    if (!timeText) timeText = $el.find('.time').first().text().trim();
    const { start, end } = parseTimeRange(timeText);
    const startTime = toISO(isoDate, start) ?? toISO(isoDate, { hour: 0, min: 0 });
    const endTime = toISO(isoDate, end);

    const eventType = $el.find('.event-type').first().text().trim() || null;
    const description = $el.find('.event-description').first().text().replace(/\s+/g, ' ').trim() || null;
    const imgSrc = $el.find('.field--name-field-image img').first().attr('src');

    rows.push({
      title,
      external_id:      `${$el.attr('id')}-${isoDate}`,
      venue_name:       VENUE_NAME,
      venue_address:    VENUE_ADDRESS,
      // Venue-level enrichment fields (distinct from the event-level
      // `image_url`/`description` below) — upsertVenue reads these under
      // their own `venue_*` names (db/funnel.js), and without at least one
      // of them a non-permanent venue's can_display gate never passes
      // regardless of coordinates; see
      // supabase/migrations_archive/20260804000000_fix_venue_can_display_permanent_bypass.sql.
      // Hardcoded rather than fetched from dia.org's own homepage: that's
      // behind the same Cloudflare wall this file already works around for
      // /events, and a second Apify render just for a hero image/blurb
      // isn't worth the extra cost — an event photo doubles as the venue
      // photo instead (see fetchEvents below).
      venue_website_url: BASE,
      venue_description: 'One of the largest art museums in the United States, with a collection spanning global art from ancient to contemporary.',
      // venue_image_url is backfilled onto every row after extraction, once
      // a representative image is known — see fetchEvents below.
      venue_image_url:  null,
      start_time:       startTime,
      end_time:         endTime,
      timezone:         'America/Detroit',
      category:         'Art',
      tags:             eventType ? [eventType] : [],
      description,
      price_text:       null,
      is_free:          'false', // DIA charges general admission for most programming; not reliably stated per-card
      image_url:        imgSrc ? resolveUrl(imgSrc) : null,
      source_url:       sourceUrl,
      source_name:      'Detroit Institute of Arts',
      confidence_score: 0.85,
      review_status:    'candidate',
    });
  });

  return rows;
}

export async function fetchEvents() {
  const html = await fetchRenderedHtml(EVENTS_URL);
  if (!html) {
    console.warn('[dia] no rendered HTML returned — returning 0 events');
    return [];
  }

  const $ = load(html);
  const rows = extractRows($);
  if (!rows.length) {
    console.warn('[dia] 0 events extracted — dia.org may have changed its markup');
    return rows;
  }

  // Borrow one representative event image as the venue's own photo — see
  // the header comment on venue_image_url above.
  const venueImageUrl = rows.find(r => r.image_url)?.image_url ?? null;
  for (const row of rows) row.venue_image_url = venueImageUrl;

  return rows;
}
