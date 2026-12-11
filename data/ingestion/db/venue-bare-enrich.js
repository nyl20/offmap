import { searchPoiByName } from '../geocoding/mapbox.js';
import { isSamePlace } from './venue-poi-type.js';
import { websiteHost, isBlockedWebsite } from './blocked-websites.js';
import { isIrrelevantVenueName } from '../scrapers/utils.js';

// Bare OSM places (2026-12-11). local-spots.js creates a venue for every
// OSM museum, gallery, arts centre and allowlisted shop, and those rows are
// is_permanent, so venue_display_ok lets them through without the
// description/image/website check other venues need. About 500 displayed
// places came in with nothing but a name and a pin, and some names are just
// the shop type: venue 6153 is "Books" at 206 Mercer St, which is Mercer
// Street Books & Records (OSM node 5910637285 is named "Books").
//
// This looks each bare place up in Mapbox Search Box (the same API
// venue-poi-type.js uses) and fills in what Mapbox knows: website, phone,
// hours and business type. It renames a venue only when its name is just a
// generic word, and then only to a business at the same street address
// whose type fits the OSM tag.

// A name made only of these words says what the place is, not which one.
const GENERIC_WORDS = new Set([
  // Not 'new'/'old'/'hand': New Museum, The Old Stone House, The Hand are names.
  'the', 'a', 'and', 'used', 'rare', 'shop', 'store', 'books', 'book', 'bookstore', 'bookshop',
  'gallery', 'art', 'arts', 'museum', 'antique', 'antiques', 'thrift', 'vintage',
  'records', 'record', 'music', 'comics', 'comic', 'consignment', 'charity', 'studio', 'pottery',
]);

export function isGenericName(name) {
  // Digits count as a real name part: "Gallery 51", "Studio6 Gallery".
  const ws = (name ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  return ws.length > 0 && ws.every(w => GENERIC_WORDS.has(w));
}

// What to add to an address search, and which Mapbox business types fit,
// per OSM-derived sub-category. A rename needs the type to fit.
const TYPE_HINTS = [
  { sub: 'Books',        query: 'books',       fits: /book/ },
  { sub: 'Antiques',     query: 'antiques',    fits: /antique/ },
  { sub: 'Second-Hand',  query: 'thrift',      fits: /second_hand|thrift|consignment|vintage|used|clothing/ },
  { sub: 'Charity Shop', query: 'thrift',      fits: /second_hand|thrift|consignment|charity|clothing/ },
  { sub: 'Vintage',      query: 'vintage',     fits: /second_hand|thrift|consignment|vintage|clothing/ },
  { sub: 'Music',        query: 'records',     fits: /music|record/ },
  { sub: 'Exhibit',      query: 'gallery',     fits: /gallery|museum|art/ },
  { sub: 'Pottery',      query: 'pottery',     fits: /pottery|ceramic|art|craft/ },
];

function typeHint(venue) {
  const subs = venue.sub_categories ?? [];
  const hint = TYPE_HINTS.find(h => subs.includes(h.sub));
  if (hint) return hint;
  if ((venue.categories ?? []).includes('Visual Arts & Museums')) return TYPE_HINTS.find(h => h.sub === 'Exhibit');
  return null;
}

const SUFFIX = { street: 'st', avenue: 'ave', av: 'ave', boulevard: 'blvd', road: 'rd', place: 'pl', drive: 'dr',
  lane: 'ln', court: 'ct', parkway: 'pkwy', square: 'sq', highway: 'hwy', terrace: 'ter', east: 'e', west: 'w', north: 'n', south: 's' };

export function streetKey(line) {
  if (!line) return null;
  const ws = line.toLowerCase().replace(/(\d+)(st|nd|rd|th)\b/g, '$1').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!ws.length || !/^\d/.test(ws[0])) return null;
  return ws.map(w => SUFFIX[w] ?? w).join(' ');
}

/**
 * Finds the business a bare venue is. Returns { match, how } where how is
 * 'name' (same name nearby, the venue-poi-type rule) or 'address' (same
 * street address, type fits the OSM tag), or null.
 */
// isSamePlace lets either name have one extra word, which is fine for a
// business-type label but not for copying a website: "Psychedelic Assembly"
// matched an ad agency called "Assembly", "Liberty Island Bookstore" matched
// the island. Here every distinctive word of our name must be in theirs.
const nameWords = n => (n ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/['’]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
  .filter(w => w.length > 2 && !['the', 'and', 'inc', 'llc', 'corp'].includes(w));

export function coversName(venueName, candidateName) {
  const theirList = nameWords(candidateName);
  const theirs = new Set(theirList);
  const ours = nameWords(venueName);
  if (!ours.length) return false;
  // One distinctive word is too little to go on ("The Depot" matched the
  // Depot Town district): then the names must be the same.
  if (ours.length === 1) return theirList.length === 1 && theirList[0] === ours[0];
  return ours.every(w => theirs.has(w));
}

export async function findPlaceForVenue(venue, token) {
  const market = venue.market ?? 'nyc';
  // Generic names go through this too: a business really called "The
  // Pottery Studio" matches here and keeps its name.
  const byName = await searchPoiByName([venue.name, venue.address_line].filter(Boolean).join(' '), market, token);
  const nameMatch = byName.find(c => isSamePlace(venue, c) && coversName(venue.name, c.name));
  if (nameMatch) return { match: nameMatch, how: 'name' };
  const key = streetKey(venue.address_line);
  const hint = typeHint(venue);
  if (!key || !hint) return null;
  const byAddress = await searchPoiByName(`${venue.address_line} ${hint.query}`, market, token);
  const match = byAddress.find(c => streetKey(c.addressLine) === key && c.poiCategoryIds.some(id => hint.fits.test(id)));
  return match ? { match, how: 'address' } : null;
}

const DAY = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const hhmm = t => (t && t.length === 4 ? `${t.slice(0, 2)}:${t.slice(2)}` : null);

/** Mapbox open_hours.periods → the OSM-style string venues already use ("Mo-Sa 11:00-19:00; Su 12:00-18:00"). */
export function mapboxHoursToOsm(openHours) {
  const periods = openHours?.periods;
  if (!Array.isArray(periods) || !periods.length) return null;
  const byDay = new Map();
  for (const p of periods) {
    const open = hhmm(p.open?.time);
    let close = hhmm(p.close?.time);
    if (!open || !close || p.open?.day == null) return null;
    if (close === '00:00') close = '24:00';
    const prev = byDay.get(p.open.day);
    byDay.set(p.open.day, prev ? `${prev},${open}-${close}` : `${open}-${close}`);
  }
  const runs = [];
  for (const d of ORDER) {
    const hours = byDay.get(d);
    const last = runs.at(-1);
    if (hours && last && last.hours === hours && last.end === ORDER[ORDER.indexOf(d) - 1]) last.end = d;
    else if (hours) runs.push({ start: d, end: d, hours });
  }
  return runs.map(r => `${DAY[r.start]}${r.end !== r.start ? `-${DAY[r.end]}` : ''} ${r.hours}`).join('; ');
}

// Never attach these: one domain shared by unrelated venues would let
// merge_cross_name_duplicate_venues (same website domain within 2 km) fuse them.
const SHARED_HOSTS = /(^|\.)(facebook|instagram|twitter|x|yelp|tripadvisor|google|linktr|tiktok|squareup)\.(com|ee|site)$/;
const CHAIN_RADIUS_M = 3000;

function meters(a, b) {
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * Tracks which venues hold which website host, so a chain's site isn't
 * given to two branches within merge range (the McNally Jackson hazard).
 */
export class WebsiteHostIndex {
  constructor(rows) {
    this.byHost = new Map();
    for (const r of rows) this.add(r.id, r.website_url, r.latitude, r.longitude);
  }
  add(id, url, lat, lng) {
    const host = websiteHost(url);
    if (!host || lat == null) return;
    if (!this.byHost.has(host)) this.byHost.set(host, []);
    this.byHost.get(host).push({ id, lat, lng });
  }
  /** Why `url` can't go on this venue, or null if it can. */
  conflict(id, url, lat, lng) {
    const host = websiteHost(url);
    if (!host) return 'unparseable';
    if (SHARED_HOSTS.test(host)) return `shared host ${host}`;
    const near = (this.byHost.get(host) ?? []).find(o => o.id !== id && meters(o, { lat, lng }) < CHAIN_RADIUS_M);
    return near ? `${host} already on venue ${near.id} within ${CHAIN_RADIUS_M / 1000} km` : null;
  }
}

export const RECHECK_DAYS = 180;

/**
 * Displayed places with no website, phone, description, image, events or
 * reviews (or whose name is just a generic word), not looked up in the last RECHECK_DAYS (poi_checked_at, shared
 * with venue-poi-type.js, which only covers event-derived venues).
 * With `ids`, those venues whatever their state.
 */
export async function fetchBarePlaces(db, { ids = null, all = false } = {}) {
  const cutoff = new Date(Date.now() - RECHECK_DAYS * 86_400_000).toISOString();
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from('venues')
      .select('id, name, address, address_line, market, latitude, longitude, categories, sub_categories, website_url, phone, description, image_url, community_image_path, venue_opening_hours, live_event_count, lifetime_event_count, rating_count, poi_checked_at')
      .order('id').range(from, from + 999);
    q = ids?.length ? q.in('id', ids) : q.eq('can_display', true).eq('is_host_only', false);
    const { data, error } = await q;
    if (error) throw new Error(`fetchBarePlaces: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  if (ids?.length) return rows;
  const blank = s => !s || !String(s).trim();
  const bare = v => blank(v.website_url) && blank(v.phone) && blank(v.description) && blank(v.image_url)
    && blank(v.community_image_path) && !v.live_event_count && !v.lifetime_event_count && !v.rating_count;
  // A generic name ("Antiques") is useless on a pin even when the row has a phone number.
  return rows.filter(v => (bare(v) || isGenericName(v.name)) && (all || !v.poi_checked_at || v.poi_checked_at < cutoff));
}

// A matched business of one of these types isn't somewhere people go out to,
// and a bare row (no events, nothing else) has nothing to argue otherwise.
// Kept narrow on purpose: 'nongovernmental_organization'/'office' covers
// Henry Street Settlement and BAM, 'education' covers pottery studios.
// Dollar/discount and convenience stores come in through OSM's
// shop=second_hand/charity tags (user decision 2026-12-11: hide them).
const NOT_A_PLACE_RE = /^(discount_store|dollar_store|variety_store|convenience_store|grocery|supermarket|assisted_living_facility|nursing_home|kindergarten|school|preschool|child_care|social_club|community_center|place_of_worship|advertising_agency|medical_practice|doctor|dentist|clinic|hospital|pharmacy|bank|insurance_agency|real_estate_agency|lawyer|accountant)$/;

const RESALE_NAME_RE = /thrift|vintage|consign|antique|second[- ]?hand|resale|used/i;

// Mapbox websites often carry listing-sync tracking (?y_source=…, utm_*).
function cleanWebsite(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|y_source|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return null;
  }
}

async function loadWebsiteHosts(db) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('venues').select('id, website_url, latitude, longitude')
      .not('website_url', 'is', null).order('id').range(from, from + 999);
    if (error) throw new Error(`loadWebsiteHosts: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return new WebsiteHostIndex(rows);
}

/**
 * Looks up bare places in Mapbox and fills empty website/phone/hours, renames
 * generic-named ones (with a venue_aliases row so the next OSM scrape maps
 * back to it), and hides (is_source_suspect) ones that are clearly not
 * places: a generic name nothing resolves, a non-destination business type,
 * or a resolved name isIrrelevantVenueName blocks (YMCA, senior center…).
 * Every looked-up venue gets poi_checked_at so it isn't re-queried for
 * RECHECK_DAYS. Returns the per-venue report; writes only when `commit`.
 */
export async function enrichBareVenues(db, { limit = 100, ids = null, all = false, commit = false, delayMs = 150, log = () => {} } = {}) {
  const token = process.env.MAPBOX_TOKEN;
  if (!token) return null;
  const venues = (await fetchBarePlaces(db, { ids, all })).slice(0, limit);
  const hosts = await loadWebsiteHosts(db);
  const report = [];
  for (const v of venues) {
    let found;
    try {
      found = await findPlaceForVenue(v, token);
    } catch (err) {
      log(`  [${v.id}] ${v.name}: ${err.message}`);
      continue;
    }
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    const m = found?.match;
    const row = { id: v.id, name: v.name, address: v.address, market: v.market, sub: (v.sub_categories ?? []).join(','),
      generic: isGenericName(v.name), how: found?.how ?? null, mapboxName: m?.name ?? null, poi: m?.poiCategoryIds ?? [],
      update: { poi_categories: m?.poiCategoryIds ?? [], poi_checked_at: new Date().toISOString() }, hide: null, skipped: [] };
    report.push(row);

    if (m) {
      const website = cleanWebsite(m.website);
      if (website && !v.website_url) {
        const why = (await isBlockedWebsite(website, db)) ? 'blocked domain' : hosts.conflict(v.id, website, v.latitude, v.longitude);
        if (why) row.skipped.push(`website ${website}: ${why}`);
        else { row.update.website_url = website; hosts.add(v.id, website, v.latitude, v.longitude); }
      }
      if (m.phone && !v.phone) row.update.phone = m.phone;
      const hours = mapboxHoursToOsm(m.openHours);
      if (hours && !v.venue_opening_hours) row.update.venue_opening_hours = hours;
      if (row.generic && m.name && !isGenericName(m.name)) {
        row.update.name = m.name;
        row.update.normalized_venue_name = m.name.trim().toLowerCase();
      }
      // Mapbox types many thrift stores discount_store; thrift/vintage shops stay.
      const resale = RESALE_NAME_RE.test(`${v.name} ${m.name}`);
      const badType = m.poiCategoryIds.find(id => NOT_A_PLACE_RE.test(id) && !(resale && /discount|variety/.test(id)));
      if (badType) row.hide = `business type ${badType}`;
      else if (isIrrelevantVenueName(m.name)) row.hide = `blocked name "${m.name}"`;
    } else if (row.generic) {
      row.hide = 'generic name, no business found at the address';
    }
    // Anything with events or reviews is a real venue to someone: report, don't hide.
    if (row.hide && (v.live_event_count || v.lifetime_event_count || v.rating_count)) {
      row.skipped.push(`not hidden (${row.hide}): has events or reviews`);
      row.hide = null;
    }
    if (row.hide) row.update.is_source_suspect = true;

    const shown = Object.entries(row.update).filter(([k]) => !['poi_categories', 'poi_checked_at', 'normalized_venue_name'].includes(k))
      .map(([k, val]) => `${k}=${val}`).join(' | ');
    if (m || row.hide) log(`  [${v.id}] ${v.name}${m ? ` = ${m.name} (${found.how}) {${m.poiCategoryIds.join(',')}}` : ''} ${shown}${row.hide ? `  HIDE: ${row.hide}` : ''}${row.skipped.length ? `  SKIPPED ${row.skipped.join('; ')}` : ''}`);

    if (!commit) continue;
    const { error } = await db.from('venues').update(row.update).eq('id', v.id);
    if (error) throw new Error(`enrichBareVenues update ${v.id}: ${error.message}`);
    if (row.update.name) {
      const { error: aliasErr } = await db.from('venue_aliases').upsert({
        name_key: v.name.trim().toLowerCase(),
        address_key: v.address.trim().replace(/\s+/g, ' ').toLowerCase(),
        venue_id: v.id,
        note: `generic OSM name, renamed from Mapbox ${new Date().toISOString().slice(0, 10)}`,
      });
      if (aliasErr) throw new Error(`enrichBareVenues alias ${v.id}: ${aliasErr.message}`);
    }
  }
  return report;
}
