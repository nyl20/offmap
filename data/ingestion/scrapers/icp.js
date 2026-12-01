// International Center of Photography (ICP) — icp.org/events.
//
// Deliberately NOT routed through the genericurl pipeline despite being a
// single venue URL: that pipeline's deterministic tier only understands
// JSON-LD/microdata (icp.org/events has neither), so it would fall through
// to the LLM extraction tiers for every single check — an ongoing per-run
// LLM cost for a page whose markup is actually fully static, clean, and
// stable (Drupal Views output, verified live: `.event-card`/
// `.event-date-group` classes, same shape every event). A small dedicated
// cheerio scraper here is free and more reliable, matching how moma.js/
// bbg.js already handle other single-institution sites in this codebase.
//
// Date format is "DD Mon" (day before month, e.g. "15 Oct") with a separate
// `.event-date-group__year` — NOT the "Mon DD" ordering most of this
// codebase's date parsing (utils.js extractDate, bbg.js parseBbgDate)
// assumes, so this gets its own small parser rather than reusing those.
// A multi-day event (e.g. "FUJIKINA NYC 2026") renders as two "DD Mon"
// pairs concatenated in the same text node ("16 Oct 18 Oct") — handled as
// start/end.

import fetch from 'node-fetch';
import { load } from 'cheerio';
import { extractTime } from './utils.js';

export const name = 'icp';
export const envKey = null;

const BASE         = 'https://www.icp.org';
const EVENTS_URL   = `${BASE}/events`;
const VENUE_NAME   = 'International Center of Photography';
const VENUE_ADDRESS = '79 Essex Street, New York, NY 10002'; // printed on icp.org/events itself; lat/lng left null for the geocoding pipeline to resolve.

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const MONTH_IDX = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const DAY_MONTH_RE = /(\d{1,2})\s+([A-Za-z]{3,})/g;

// "15 Oct" -> [{ day: 15, month: 9 }]; "16 Oct 18 Oct" -> two pairs
// (multi-day event — first is the start, second the end).
function parseDayMonthPairs(text) {
  const pairs = [];
  for (const m of text.matchAll(DAY_MONTH_RE)) {
    const mon = MONTH_IDX[m[2].slice(0, 3).toLowerCase()];
    if (mon === undefined) continue;
    pairs.push({ day: parseInt(m[1]), month: mon });
  }
  return pairs;
}

function buildTimestamp(year, dayMonth, timeText) {
  if (!dayMonth) return null;
  const time = extractTime(timeText) ?? '00:00:00';
  const [h, min, s] = time.split(':').map(Number);
  const d = new Date(year, dayMonth.month, dayMonth.day, h, min, s);
  return isNaN(d) ? null : d.toISOString();
}

function extractRows($, container) {
  const rows = [];
  let currentYear = null;
  let currentDayMonths = [];

  container.find('.event-date-group, .event-card').each((_, el) => {
    const $el = $(el);

    if ($el.hasClass('event-date-group')) {
      currentYear = parseInt($el.find('.event-date-group__year').text().trim()) || new Date().getFullYear();
      const dayMonthText = $el.find('.event-date-group__day-month').text().replace(/\s+/g, ' ').trim();
      currentDayMonths = parseDayMonthPairs(dayMonthText);
      return;
    }

    if (!currentDayMonths.length) return; // card with no preceding date header — skip, can't place it

    const titleEl = $el.find('.event-card__title a').first();
    const title   = titleEl.text().trim();
    const href    = titleEl.attr('href');
    if (!title || !href) return;

    const location = $el.find('.event-card__location').first().text().trim();
    if (/^online$/i.test(location)) return; // no physical venue to pin this to
    // ICP's own location field is inconsistent across cards — most say
    // "International Center of Photography", but at least one observed card
    // just says "ICP" (verified live: "Snap The Sweep: NYC At Work"). Both
    // mean the same physical place; passing the raw text through as-is
    // would upsert a second venue row at the identical address under a
    // different name instead of matching the existing one.
    const isMainVenue = /^(icp|international center of photography)\b/i.test(location);

    const timeText = $el.find('.event-card__date').first().text().trim();
    const startTime = buildTimestamp(currentYear, currentDayMonths[0], timeText);
    if (!startTime) return;
    const endTime = currentDayMonths[1] ? buildTimestamp(currentYear, currentDayMonths[1], timeText) : null;

    const tag = $el.find('.event-card__tag').first().text().trim();
    const imgSrc = $el.find('.event-card__image img').first().attr('src');

    rows.push({
      title,
      venue_name:    isMainVenue || !location ? VENUE_NAME : location,
      venue_address: VENUE_ADDRESS,
      start_time:    startTime,
      end_time:      endTime,
      timezone:      'America/New_York',
      category:      'Art',
      tags:          tag ? [tag] : [],
      description:   null,
      price_text:    null,
      is_free:       'false',
      image_url:     imgSrc ? new URL(imgSrc, BASE).toString() : null,
      source_url:    new URL(href, BASE).toString(),
      source_name:   'ICP',
      confidence_score: 0.9,
      review_status: 'candidate',
    });
  });

  return rows;
}

export async function fetchEvents() {
  let res;
  try {
    res = await fetch(EVENTS_URL, { headers: BROWSER_HEADERS });
  } catch (err) {
    throw new Error(`ICP network error: ${err.message}`);
  }

  if (res.status === 403 || res.status === 429) {
    console.warn(`[icp] blocked (HTTP ${res.status}) — returning 0 events`);
    return [];
  }
  if (!res.ok) throw new Error(`ICP HTTP ${res.status}`);

  const $ = load(await res.text());
  const container = $('.views-element-container').first();
  if (!container.length) {
    console.warn('[icp] no events container found — ICP may have changed their markup');
    return [];
  }

  const rows = extractRows($, container);
  if (!rows.length) {
    console.warn('[icp] 0 events extracted — ICP may have changed their markup');
  }
  return rows;
}
