// Resolves an aggregator's (venue name, street address) to a venue row we
// already have, so its events attach to that venue instead of creating a
// near-duplicate one.
//
// upsert_venue only matches on the exact (lower(name), normalized address)
// pair, and aggregators name galleries their own way: GalleriesNow says
// "Pace" and "Hauser & Wirth 18th Street" where our rows (from OSM and
// first-party sources) say "Pace Gallery" and "Hauser & Wirth". A new venue
// row means a second pin on the map and, worse, the exhibition dedup in
// insert_event (same venue_id + title + overlapping run) can't fold the
// aggregator's copy of a show into the gallery's own copy.
//
// Match rule: same street key (house number + street, with West/W,
// Street/St, Tenth/10th etc. normalized) AND the names share a significant
// word (utils.js looksLikeSameVenue — same check the image/website
// backfills use). Both are required: a Chelsea building at "524 West 19th
// Street" can house several unrelated galleries.

import { looksLikeSameVenue } from '../utils.js';

const WORD_ORDINALS = {
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th',
  seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th', eleventh: '11th', twelfth: '12th',
};
const ABBREV = {
  west: 'w', east: 'e', north: 'n', south: 's',
  street: 'st', avenue: 'ave', av: 'ave', place: 'pl', road: 'rd', boulevard: 'blvd', drive: 'dr',
};

export function streetKey(address) {
  const first = String(address ?? '').split(',')[0].toLowerCase().replace(/[.#]/g, ' ');
  const tokens = first.split(/\s+/).filter(Boolean).map(t => WORD_ORDINALS[t] ?? ABBREV[t] ?? t);
  if (!/^\d+[a-z]?$/.test(tokens[0] ?? '') && !/^\d+-\d+$/.test(tokens[0] ?? '')) return null;
  // number + up to the first two street tokens ("540 w 25th", "100 11th ave")
  return tokens.slice(0, 3).join(' ');
}

export async function loadVenueIndex(db, market) {
  const index = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('venues')
      .select('id, name, address, can_display')
      .eq('market', market)
      .range(from, from + 999);
    if (error) throw new Error(`loadVenueIndex failed: ${error.message}`);
    for (const v of data ?? []) {
      const key = streetKey(v.address);
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(v);
    }
    if (!data || data.length < 1000) break;
  }
  return index;
}

/** The existing venue for (name, address), or null. */
export function resolveVenue(index, name, address) {
  const key = streetKey(address);
  if (!key || !index?.has(key)) return null;
  const matches = index.get(key).filter(v => looksLikeSameVenue(name, v.name) || looksLikeSameVenue(v.name, name));
  if (!matches.length) return null;
  // Prefer the row the app already shows, then the oldest.
  matches.sort((a, b) => Number(b.can_display) - Number(a.can_display) || a.id - b.id);
  return matches[0];
}
