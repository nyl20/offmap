// GalleriesNow (galleriesnow.net/new-york/) — current and forthcoming NYC
// gallery exhibitions, one listing page.
//
// Why an aggregator: galleries are most of the Visual Arts & Museums venue
// table (hundreds of NYC rows), and almost none publish JSON-LD or a feed.
// One GalleriesNow page lists ~70 current NYC shows across Chelsea, the
// Lower East Side, the Upper East Side, Tribeca, and Brooklyn, each with the
// gallery's name and street address, the run dates, an image, and a short
// blurb — the same fields dia.js/icp.js read from a single institution.
// The neighborhood pages (/new-york-chelsea/ etc.) are subsets of this one
// (verified live 2026-12-01: union of all four = the 70 on /new-york/), so
// one request per run covers it.
//
// Plain static WordPress markup — cheerio, no LLM, no render. robots.txt
// allows /new-york/ (it disallows /gallery-list/, /artist-list/, /api/,
// /artist/ — none touched here).
//
// Rows are event_kind = 'exhibition'. When a gallery's own site is also an
// event_sources row, insert_event's exhibition dedup (same venue + title,
// overlapping run) folds the two together — see
// supabase/migrations/20261203000000_add_exhibitions.sql.
//
// Skipped: auction-house previews ("Auction: Tue 8 Dec") — sale viewings,
// not exhibitions — and panels outside New York (the page's rails can
// include a featured show elsewhere).

import fetch from 'node-fetch';
import { load } from 'cheerio';
import { exhibitionBoundaryISO, parseDateRangeText } from './lib/exhibitions.js';
import { loadVenueIndex, resolveVenue } from './lib/venueResolve.js';
import { getDb } from '../db/supabase.js';

export const name = 'galleriesnow';
export const envKey = null;
export const markets = ['nyc'];

const LISTING_URL = 'https://www.galleriesnow.net/new-york/';
const TIMEZONE = 'America/New_York';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const CITY_RE = /^(new york|brooklyn|queens|bronx|the bronx|staten island|long island city|astoria|ridgewood|jersey city)$/i;

// "100 11th Avenue, NY 10011, New York" -> "100 11th Avenue, New York, NY 10011"
// "112 Waterbury Street, Brooklyn, NY 11206, New York" -> "112 Waterbury Street, Brooklyn, NY 11206"
export function normalizeAddress(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const parts = text.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length && /^new york$/i.test(parts[parts.length - 1])) parts.pop();
  const zipIdx = parts.findIndex(p => /^NY\s+\d{5}$/i.test(p));
  if (zipIdx === -1) return parts.join(', ');
  const street = parts.slice(0, zipIdx);
  const stateZip = parts[zipIdx].toUpperCase();
  // No city before the "NY 10011" part (just a street, maybe a suite/floor)
  // means Manhattan's "New York".
  if (!street.some(p => CITY_RE.test(p))) street.push('New York');
  return [...street, stateZip].join(', ');
}

function largestFromSrcset(srcset) {
  if (!srcset) return null;
  const best = srcset.split(',').map(s => s.trim().split(/\s+/))
    .filter(p => p[0])
    .sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0))[0];
  return best?.[0] ?? null;
}

export function extractRows($) {
  const rows = [];
  const seen = new Set();

  $('.exhibition-panel').each((_, el) => {
    const $el = $(el);
    const id = $el.attr('data-exhibition-id');
    if (!id || seen.has(id)) return; // same show appears in several rails
    seen.add(id);

    const area = $el.find('.exhibition-panel__gallery__logo__text small').first().text().trim();
    if (!/new york/i.test(area)) return;

    const titleEl = $el.find('a.exhibition-panel__info__main__text__title').first();
    const title = titleEl.text().replace(/\s+/g, ' ').trim();
    const href = titleEl.attr('href');
    if (!title || !href) return;

    const dateText = $el.find('.exhibition-panel__info__main__text__date').map((_, d) => $(d).text()).get().join(' ');
    if (/auction/i.test(dateText)) return;
    const range = parseDateRangeText(dateText);
    if (!range) return;

    const gallery = $el.find('.exhibition-panel__gallery__logo__text a').first().text().replace(/\s+/g, ' ').trim();
    const address = normalizeAddress($el.find('.exhibition-panel__info__main__text__address').first().text());
    if (!gallery || !address) return;

    const $img = $el.find('.exhibition-panel__image img').first();
    const image = largestFromSrcset($el.find('.exhibition-panel__image source').first().attr('srcset')) || $img.attr('src') || null;
    const snippet = $el.find('.exhibition-panel__info__snippet').first().text().replace(/\s+/g, ' ').trim() || null;
    const hours = $el.find('.exhibition-panel__info__main__text__opening-times').first().text().trim() || null;

    rows.push({
      title,
      external_id: `galleriesnow-${id}`,
      event_kind: 'exhibition',
      venue_name: gallery,
      venue_address: address,
      start_time: exhibitionBoundaryISO(range.start, 'start', TIMEZONE),
      end_time: exhibitionBoundaryISO(range.end, 'end', TIMEZONE),
      timezone: TIMEZONE,
      category: 'Art',
      tags: ['Exhibition', 'Gallery'],
      // GalleriesNow's blurbs are lowercase sentence fragments ("a group
      // exhibition of …") — capitalized so they read as a description.
      description: snippet ? snippet.charAt(0).toUpperCase() + snippet.slice(1) : null,
      notes: hours ? `Gallery hours: ${hours}` : null,
      price_text: 'Free',
      is_free: 'true', // commercial galleries don't charge admission
      image_url: image ? new URL(image, LISTING_URL).toString() : null,
      // The show's photo doubles as the gallery's own (dia.js precedent).
      // A gallery first seen here has no description/image/website, and
      // recompute_venue_can_display never shows a non-permanent venue
      // without one of them — 20 of the first run's ~40 galleries stayed
      // hidden for exactly that. upsert_venue only fills an empty
      // image_url, so a gallery we already have keeps its own photo.
      venue_image_url: image ? new URL(image, LISTING_URL).toString() : null,
      source_url: new URL(href, LISTING_URL).toString(),
      source_name: 'GalleriesNow',
      confidence_score: 0.85,
      review_status: 'candidate',
    });
  });

  return rows;
}

// Every row here is an exhibition, which insert_event only accepts once
// supabase/migrations/20261203000000_add_exhibitions.sql is applied.
// Without this check a run before that would still create ~30 new gallery
// venue rows (upsertVenue runs first) and then fail every insert.
async function exhibitionsSupported() {
  try {
    const { error } = await getDb().from('events').select('event_kind').limit(1);
    return !error;
  } catch {
    return false;
  }
}

export async function fetchEvents() {
  if (!(await exhibitionsSupported())) {
    console.warn('[galleriesnow] events.event_kind missing — apply supabase/migrations/20261203000000_add_exhibitions.sql first; skipping');
    return [];
  }

  let res;
  try {
    res = await fetch(LISTING_URL, { headers: HEADERS });
  } catch (err) {
    throw new Error(`GalleriesNow network error: ${err.message}`);
  }
  if (res.status === 403 || res.status === 429) {
    console.warn(`[galleriesnow] blocked (HTTP ${res.status}) — returning 0 events`);
    return [];
  }
  if (!res.ok) throw new Error(`GalleriesNow HTTP ${res.status}`);

  const rows = extractRows(load(await res.text()));
  if (!rows.length) {
    console.warn('[galleriesnow] 0 exhibitions extracted — markup may have changed');
    return rows;
  }

  // Attach each show to the gallery row we already have (see
  // lib/venueResolve.js) rather than letting "Pace" create a second venue
  // next to "Pace Gallery". Best-effort: without DB access the rows still
  // go through with GalleriesNow's own name/address.
  let resolved = 0;
  try {
    const index = await loadVenueIndex(getDb(), 'nyc');
    for (const row of rows) {
      const venue = resolveVenue(index, row.venue_name, row.venue_address);
      if (!venue) continue;
      row.venue_name = venue.name;
      row.venue_address = venue.address;
      resolved++;
    }
  } catch (err) {
    console.warn(`[galleriesnow] venue resolution skipped: ${err.message}`);
  }
  console.log(`[galleriesnow] ${rows.length} exhibitions, ${resolved} matched to existing venues`);
  return rows;
}
