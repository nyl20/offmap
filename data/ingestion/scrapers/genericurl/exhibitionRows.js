// Turns exhibition extraction output (LLM or JSON-LD ExhibitionEvent) into
// event rows with event_kind = 'exhibition', plus the row-level fixes every
// multi-item listing page needs (one source_url per item, the source's own
// venue applied). Pure functions — no network — so they're cheap to test.

import {
  exhibitionBoundaryISO, firstSeenStart, isInMarket, looksLikeStreetAddress,
  marketTimezone, syntheticItemUrl,
} from '../lib/exhibitions.js';
// West/W, Street/St, Tenth/10th normalized — "540 W 25th St" must match
// "540 West 25th Street" or a pinned gallery gets a duplicate venue row.
import { streetKey } from '../lib/venueResolve.js';

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function urlVariants(url) {
  const u = String(url ?? '').trim();
  if (!u) return [];
  const noSlash = u.replace(/\/+$/, '');
  return [u, noSlash, `${noSlash}/`];
}

// Only trust a URL the model returned if it was literally on the page.
export function pickKnown(url, known) {
  if (!url || !known) return null;
  for (const v of urlVariants(url)) if (known.has(v)) return v;
  return null;
}

/**
 * @param items  raw objects from extractExhibitionsWithLLM
 * @param opts   { pageUrl, market, urls:Set, images:Set, now?:Date }
 */
export function llmExhibitionsToRows(items, { pageUrl, market = 'nyc', urls, images, now = new Date() }) {
  const timezone = marketTimezone(market);
  const rows = [];

  for (const item of items ?? []) {
    const title = item?.title?.trim();
    if (!title) continue;
    if (!isInMarket(item.location_text, market)) continue;

    const endDay = YMD_RE.test(item.end_date ?? '') ? item.end_date : null;
    const startDay = YMD_RE.test(item.start_date ?? '') ? item.start_date : null;
    // A show with no closing date can't be placed on a calendar (and would
    // be purged on its opening day — purge_past_events uses
    // coalesce(end_time, start_time)), so it waits until the venue
    // publishes one.
    if (!endDay) continue;

    let startTime;
    let startInferred = false;
    if (startDay) {
      startTime = exhibitionBoundaryISO(startDay, 'start', timezone);
    } else {
      if (item.status === 'upcoming') continue; // no opening date to place it on
      startTime = firstSeenStart(timezone, now);
      startInferred = true;
    }
    const endTime = exhibitionBoundaryISO(endDay, 'end', timezone);
    if (!startTime || !endTime || new Date(startTime) > new Date(endTime)) continue;

    const detailUrl = pickKnown(item.detail_url, urls);
    const imageUrl = pickKnown(item.image_url, images);
    const artists = item.artists?.trim();
    const description = [
      artists && !title.toLowerCase().includes(artists.toLowerCase()) ? `${artists}.` : null,
      item.description?.trim() || null,
    ].filter(Boolean).join(' ') || null;

    rows.push({
      title,
      description,
      start_time: startTime,
      end_time: endTime,
      timezone,
      event_kind: 'exhibition',
      category: 'Art',
      tags: ['Exhibition'],
      image_url: imageUrl,
      // The closing date (not the start) goes into a synthetic URL: a
      // first-seen start moves every day until the show is stored, the
      // closing date doesn't.
      source_url: detailUrl ?? syntheticItemUrl(pageUrl, title, endDay),
      venue_name: null,
      venue_address: looksLikeStreetAddress(item.location_text) ? item.location_text.trim() : null,
      location_text: item.location_text ?? null,
      start_inferred: startInferred,
    });
  }

  return rows;
}

/**
 * Re-shapes deterministic (JSON-LD/microdata) rows from an exhibitions
 * source: market filter, day-only dates pinned to the market's timezone, a
 * city-only "location" (Zwirner's JSON-LD uses {"name": "Paris"}) cleared
 * so the source's own venue applies.
 */
export function deterministicToExhibitionRows(rows, { market = 'nyc' } = {}) {
  const timezone = marketTimezone(market);
  const out = [];
  for (const row of rows ?? []) {
    const locationText = [row.venue_name, row.venue_address].filter(Boolean).join(', ');
    if (!isInMarket(locationText, market)) continue;
    const startTime = exhibitionBoundaryISO(row.start_time, 'start', timezone);
    const endTime = exhibitionBoundaryISO(row.end_time, 'end', timezone);
    if (!startTime || !endTime) continue;
    const hasStreet = looksLikeStreetAddress(row.venue_address);
    out.push({
      ...row,
      start_time: startTime,
      end_time: endTime,
      timezone,
      event_kind: 'exhibition',
      category: 'Art',
      tags: ['Exhibition'],
      venue_name: hasStreet ? row.venue_name : null,
      venue_address: hasStreet ? row.venue_address : null,
      location_text: locationText || null,
      start_inferred: false,
    });
  }
  return out;
}

/**
 * Gives every row its own source_url. Rows that share one (an LLM tier
 * with no per-item link, or a JSON-LD node with no `url`) get a stable
 * `${url}#slug-date` fragment instead of being collapsed to one row by
 * insert_event's ON CONFLICT (source_url).
 */
export function ensureUniqueSourceUrls(rows, pageUrl) {
  const counts = new Map();
  for (const r of rows) {
    const key = r.source_url ?? pageUrl;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = r.source_url ?? pageUrl;
    let url = key;
    if (counts.get(key) > 1 || key === pageUrl) {
      url = r.event_kind === 'exhibition'
        ? syntheticItemUrl(key, r.title, String(r.end_time ?? '').slice(0, 10))
        : syntheticItemUrl(key, r.title, new Date(r.start_time).toISOString().slice(0, 16));
    }
    if (seen.has(url)) continue; // exact same item listed twice on the page
    seen.add(url);
    out.push(url === r.source_url ? r : { ...r, source_url: url });
  }
  return out;
}

/**
 * Applies the source's own venue (event_sources.venue_id) to its rows — the
 * generic equivalent of dia.js/umma.js hardcoding VENUE_NAME/VENUE_ADDRESS.
 * A row that carries a different street address of its own (a second
 * location of a multi-site gallery) keeps it.
 */
export function applyPinnedVenue(rows, venue) {
  if (!venue?.name || !venue?.address) return rows;
  const pinnedKey = streetKey(venue.address);
  return rows.map(r => {
    const ownKey = looksLikeStreetAddress(r.venue_address) ? streetKey(r.venue_address) : null;
    if (ownKey && pinnedKey && ownKey !== pinnedKey) {
      if (r.venue_name) return r;
      // No name of its own at a different address: right for a second
      // branch of the same gallery/bookstore, wrong for an off-site event
      // (a bookstore's book club at the public library). Flagged so
      // genericurl/index.js toEventRow sends event rows to review.
      return { ...r, venue_name: venue.name, pinned_name_borrowed: true };
    }
    return { ...r, venue_name: venue.name, venue_address: venue.address };
  });
}
