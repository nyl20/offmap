import { searchPoiByName } from '../geocoding/mapbox.js';

// What kind of business a venue is, from Mapbox's place data (2026-12-10).
//
// Venues created from events take their categories from those events (see
// supabase/migrations_archive/20261217000000_venue_categories_not_from_events.sql
// for why they must). So a restaurant that hosts a comedy night ends up
// labelled Comedy. Spicy Moon (a Szechuan restaurant on the Bowery) became a
// green "Arts & Performance › Comedy" place off two Partiful events. offmap
// has no food category, so a restaurant can never be a correctly labelled
// place. Its events should show, with the restaurant as their location.
//
// This module only records the business type (venues.poi_categories, the
// Mapbox Search Box poi_category_ids of the matched place). The decision is
// made in SQL by venue_poi_says_host_only(), inside venue_host_only_target(),
// so recompute_venue_host_only applies it, it stays two-way, and
// host_only_locked overrides it. See
// supabase/migrations/20261219000000_venue_business_type.sql.
//
// Only venues whose place status comes from their events are checked
// (permanence_source 'legacy' or 'evidence'). OSM/venue-scraper and curated
// venues were added for what they are, not for what they hosted.

export const RECHECK_DAYS = 180;
// The matched place must sit this close to the venue's pin. Two branches of
// the same restaurant (Spicy Moon has one on the Bowery and one in LIC) are
// kilometres apart; a same-building match is well inside this.
const MAX_MATCH_METERS = 150;

const STOP = new Set(['the', 'and', 'of', 'at', 'in', 'on', 'for', 'nyc', 'new', 'york', 'brooklyn', 'queens', 'bronx', 'detroit',
  'bar', 'cafe', 'restaurant', 'club', 'lounge', 'house', 'room', 'kitchen', 'company', 'co', 'inc', 'llc']);

function words(name) {
  return (name ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
}

function distinctive(name) {
  return words(name).filter(w => w.length > 2 && !STOP.has(w));
}

function metersBetween([lng1, lat1], [lng2, lat2]) {
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
}

// A candidate is the venue when it's within MAX_MATCH_METERS of the pin and
// either has the same name once punctuation is dropped, or the shorter
// name's distinctive words all appear in the longer one with at most one
// word left over ("La Casa del Mofongo & Piano Bar" = "La Casa del
// Mofongo"). The one-word cap stops an area-name venue matching a business
// named after the area: "Midtown East" ≠ "Madras Dosa Co. - Midtown East".
export function isSamePlace(venue, candidate) {
  if (!candidate?.center || venue.latitude == null || venue.longitude == null) return false;
  if (metersBetween([venue.longitude, venue.latitude], candidate.center) > MAX_MATCH_METERS) return false;
  const a = words(venue.name).join(' ');
  const b = words(candidate.name).join(' ');
  if (a && a === b) return true;
  const da = [...new Set(distinctive(venue.name))];
  const db = [...new Set(distinctive(candidate.name))];
  if (!da.length || !db.length) return false;
  const [short, long] = da.length <= db.length ? [da, db] : [db, da];
  const longSet = new Set(long);
  return short.every(w => longSet.has(w)) && long.length - short.length <= 1;
}

// Mirrors venue_poi_says_host_only() in the 20261219000000 migration, so
// reports can show what the SQL rule will do. Keep the two in sync.
// Restaurants and cafés are told apart on purpose: see poiSaysHostOnly.
const RESTAURANT_RE = /^(restaurant|.+_restaurant|fast_food|diner|deli|pizza|pizzeria|steakhouse|taqueria)$/;
const CAFE_RE = /^(cafe|coffee|coffee_shop|tea_house|bakery|ice_cream|dessert_shop|juice_bar|donut_shop|bagel_shop)$/;
const DRINK_RE = /^(bar|pub|.+_bar|beer_garden|brewery|winery|distillery|nightlife)$/;
// The business is itself a venue: never overridden by this rule.
const VENUE_RE = /^(night_club|nightclub|music_venue|live_music_venue|jazz_club|comedy_club|karaoke|theater|theatre|performing_arts_theater|concert_hall|event_space|event_venue|entertainment|art_gallery|museum|cinema|book_store|bookstore|dance_hall)$/;

/**
 * True when the business type says this venue should only be an event
 * location, not a place. `variedProgramming` is venue_has_varied_programming
 * (>= 3 distinct series, >= 2 exhibitions, or an owner's organizer claim).
 */
export function poiSaysHostOnly(poiCategoryIds, categories, variedProgramming = false) {
  const ids = poiCategoryIds ?? [];
  const cats = categories ?? [];
  if (!ids.length || ids.some(id => VENUE_RE.test(id))) return false;
  const isDrink = ids.some(id => DRINK_RE.test(id));
  // Restaurant: the Spicy Moon case. Never a place, however many shows it
  // hosts, unless it runs club nights (Avenida's rooftop parties, Idle Mind
  // Tavern's DJ nights), which make it a real nightlife spot.
  if (ids.some(id => RESTAURANT_RE.test(id)) && !isDrink) return !cats.includes('Nightlife');
  // Café: a place only if it's a real programming hub (The Congregation in
  // Detroit), not because it hosted a couple of open mics.
  if (ids.some(id => CAFE_RE.test(id)) && !isDrink) return !variedProgramming;
  // Bar: a fine Nightlife/Music place, but not a Talks & Education one off
  // a single book club night (Blazers Sports Bar). Bibliotheque, a wine bar
  // with readings, comedy and talks every week, keeps its pin.
  if (isDrink) return !cats.includes('Nightlife') && !cats.includes('Music') && !variedProgramming;
  return false;
}

/**
 * Looks one venue up in Mapbox Search Box. Returns the matched place's
 * poi_category_ids, or [] when nothing nearby matches by name (recorded so
 * the venue isn't re-queried every run).
 */
export async function lookupVenuePoiType(venue, token) {
  const query = [venue.name, venue.address_line].filter(Boolean).join(' ');
  const candidates = await searchPoiByName(query, venue.market ?? 'nyc', token);
  const match = candidates.find(c => isSamePlace(venue, c));
  return { match: match ?? null, poiCategoryIds: match?.poiCategoryIds ?? [] };
}

// JS approximation of venue_has_varied_programming() for logs and reports;
// it skips the organizer-claim clause, which the SQL rule does check.
export function hasVariedProgramming(venue) {
  return (venue.distinct_series_count ?? 0) >= 3 || (venue.exhibition_series_count ?? 0) >= 2;
}

const SELECT = 'id, name, address_line, market, latitude, longitude, categories, distinct_series_count, exhibition_series_count, permanence_source, is_host_only, host_only_locked, poi_categories, poi_checked_at';

/**
 * Fetches venues due a business-type check: places by event evidence
 * (legacy/evidence), pinned, open, and never checked or checked more than
 * RECHECK_DAYS ago. Returns null when the migration isn't applied.
 */
export async function venuesDueForPoiCheck(db, { limit = 100, ids = null, all = false } = {}) {
  let q = db.from('venues').select(SELECT)
    .eq('is_permanent', true)
    .in('permanence_source', ['legacy', 'evidence'])
    .not('latitude', 'is', null)
    .is('permanently_closed_at', null)
    .order('id');
  if (ids?.length) q = q.in('id', ids);
  else if (!all) {
    const cutoff = new Date(Date.now() - RECHECK_DAYS * 86_400_000).toISOString();
    q = q.or(`poi_checked_at.is.null,poi_checked_at.lt.${cutoff}`);
  }
  const { data, error } = await q.limit(limit);
  if (error) {
    if (error.code === '42703') return null;
    throw new Error(`venuesDueForPoiCheck: ${error.message}`);
  }
  return data;
}

/**
 * Runner stage: records the business type of up to `limit` due venues.
 * recompute_venue_host_only (which runs after this) turns that into the
 * host-only flag. Returns { checked, matched, hostOnly } or null if the
 * migration isn't applied yet.
 */
export async function classifyVenuePoiTypes(db, { limit = 100, delayMs = 150 } = {}) {
  const token = process.env.MAPBOX_TOKEN;
  if (!token) return null;
  const venues = await venuesDueForPoiCheck(db, { limit });
  if (venues == null) {
    console.warn('[poi-type] venues.poi_categories missing — apply supabase/migrations/20261219000000_venue_business_type.sql');
    return null;
  }
  let matched = 0;
  let hostOnly = 0;
  for (const venue of venues) {
    let poiCategoryIds;
    try {
      ({ poiCategoryIds } = await lookupVenuePoiType(venue, token));
    } catch (err) {
      console.warn(`[poi-type] ${venue.id} ${venue.name}: ${err.message}`);
      continue;
    }
    if (poiCategoryIds.length) matched++;
    if (poiSaysHostOnly(poiCategoryIds, venue.categories, hasVariedProgramming(venue))) hostOnly++;
    const { error } = await db.from('venues')
      .update({ poi_categories: poiCategoryIds, poi_checked_at: new Date().toISOString() })
      .eq('id', venue.id);
    if (error) throw new Error(`[poi-type] update ${venue.id}: ${error.message}`);
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
  }
  return { checked: venues.length, matched, hostOnly };
}
