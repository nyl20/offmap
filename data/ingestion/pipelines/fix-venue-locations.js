// Finds and fixes venues whose map pin or address text is wrong or vague,
// using Mapbox (reverse geocoding, address re-geocoding, POI search).
//
//   node pipelines/fix-venue-locations.js                         # dry run, both markets → report in logs/
//   node pipelines/fix-venue-locations.js --market=metro-detroit --limit=200
//   node pipelines/fix-venue-locations.js --ids=4682,51151        # specific venues
//   node pipelines/fix-venue-locations.js --commit --from-report=logs/fix-venue-locations-<ts>.json
//                                                                 # apply exactly what a dry run proposed
//
// Scope: venues that are displayable or have live events, have a location,
// and aren't is_source_suspect. Four problems, each fixed only on evidence:
//
//   1. Suspect pin with a real street address — coordinates rounded to 2
//      decimals (~1 km; Resident Advisor sends these, e.g. eight Detroit
//      venues at 42.00,-83.00 in Lake Erie), a pin shared with venues at
//      other addresses, or a text-geocoded pin outside the market's core.
//      Fix: forward-geocode the venue's own street address.
//   2. Suspect pin with a vague address ("Detroit, MI"; five Van Cortlandt
//      Park venues on one South Bronx point). Fix: Mapbox Search Box lookup
//      by name, accepted only when most of the name matches AND the place is
//      in the venue's own city/borough or within 15 km of its pin.
//      A suspect pin neither fix confirms is left alone (and reported).
//   3. Exact pin (OSM, Eventbrite, NYC Parks, or one fixed above), no street
//      number in the address. Fix: reverse-geocode the pin; accepted only
//      when that address point is within 35 m. Never for parks/outdoor
//      venues, area pins (host-only, or named like their own neighborhood),
//      "TBA" placeholders, or pins Mapbox placed from vague text.
//   4. City / ZIP / state that contradict the pin. For a vague address
//      ("Detroit, MI" for a Dearborn store) the city comes from the pin. For
//      a real street address whose city disagrees, the stored address is
//      re-geocoded: landing on the pin = a mailing-city variant (kept);
//      landing elsewhere = address_pin_conflict, reported for a person. NYC's
//      Mapbox `place` is always "New York", so the borough (`locality`)
//      decides, and Queens neighborhood mailing cities are accepted. A ZIP is
//      replaced only when its first three digits differ.
//
// The `address` text — what the apps print and build directions from, and
// half of upsert_venue's (name, address) match key — is rewritten only when
// a later re-send of the old text can't strand events on a duplicate: the
// venue's pin came from a source with exact coordinates (OSM, Eventbrite,
// Luma, NYC Parks — a duplicate lands on the same spot and
// merge_duplicate_venues folds it back), or it hasn't had an event in 60
// days. Otherwise only the pin and structured fields change, and the report
// says so (text_kept).

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../db/supabase.js';
import { recomputeCanDisplay } from '../db/funnel.js';
import { geocodeAddress, reverseGeocodeContext, searchPoiByName } from '../geocoding/mapbox.js';
import { getMarket, inBbox } from '../config/markets.js';
import { streetKey } from '../scrapers/lib/venueResolve.js';
import { splitUSAddress } from '../scrapers/utils.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CONCURRENCY = 4;
const REVERSE_MAX_METERS = 35;
const MIN_MOVE_METERS = 30;
const RECENT_EVENT_DAYS = 60;
const NYC_BOROUGH_NAMES = new Set(['new york', 'manhattan', 'brooklyn', 'bronx', 'the bronx', 'queens', 'staten island']);
const EXACT_PROVIDERS = new Set(['OpenStreetMap', 'Eventbrite', 'Luma', 'NYC Parks', 'curated', 'Brooklyn Botanic Garden']);

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
const commit = Boolean(flags.commit);
const token = process.env.MAPBOX_TOKEN;
if (!token) { console.error('MAPBOX_TOKEN not set'); process.exit(1); }
const db = getDb();

// ---------- helpers ----------

function meters(lat1, lng1, lat2, lng2) {
  const r = x => (x * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(a)));
}

// A street number: "126 Crosby St", "36-19 30th Street", "… Heights 286 Cadman Plz W" — not a ZIP.
export function hasStreetNumber(text) {
  const s = String(text ?? '').replace(/\b[A-Z]{2}\s+\d{5}(-\d{4})?\b/g, '').replace(/\b\d{5}(-\d{4})?\s*(,|$)/g, '');
  return /(^|[,\s])\d{1,6}(-?[A-Za-z])?(-\d{1,4}[A-Za-z]?)*\s+[#A-Za-z0-9]/.test(s);
}

// State a 5-digit ZIP belongs to, for the markets' states.
function zipState(zip) {
  const n = Number(String(zip).slice(0, 3));
  if (n >= 100 && n <= 149) return 'NY';
  if (n >= 70 && n <= 89) return 'NJ';
  if (n >= 60 && n <= 69) return 'CT';
  if (n >= 480 && n <= 499) return 'MI';
  if (n >= 430 && n <= 459) return 'OH';
  if (n >= 150 && n <= 196) return 'PA';
  return null;
}

const outdoorName = n => /\b(park|parkway|square|playground|garden|gardens|beach|pier|field|fields|lawn|plaza|island|trail|greenway|promenade|reservation|preserve|marsh|pond|lake|cove)\b/i.test(String(n ?? ''));

const isCoarse = v => [v.latitude, v.longitude].every(x => Math.abs(x * 100 - Math.round(x * 100)) < 1e-6);
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const NAME_STOPWORDS = new Set(['the', 'and', 'of', 'at', 'nyc', 'new', 'york', 'detroit', 'brooklyn', 'inc', 'llc', 'co']);
const stem = w => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w);
const words = s => norm(s).split(' ').filter(w => w.length >= 3 && !NAME_STOPWORDS.has(w)).map(stem);
// Stricter than utils.js looksLikeSameVenue (one shared word): most of the
// shorter name's distinctive words must appear in the other.
// Words that never identify a place on their own ("NYC Park" must not
// match "NYC AIDS Memorial Park").
const GENERIC_PLACE_WORDS = new Set(['visitor', 'park', 'parks', 'center', 'centre', 'garden', 'gardens', 'museum', 'gallery', 'house', 'library',
  'square', 'street', 'avenue', 'plaza', 'room', 'hall', 'field', 'beach', 'playground', 'school', 'church', 'store', 'shop', 'books',
  'bookstore', 'bar', 'cafe', 'studio', 'studios', 'space', 'club', 'theater', 'theatre', 'market', 'visitor', 'visitors', 'nature']);
export function nameMatchScore(a, b) {
  const wa = words(a), wb = new Set(words(b));
  if (!wa.length || !wb.size) return 0;
  const sharedWords = wa.filter(w => wb.has(w));
  if (!sharedWords.some(w => !GENERIC_PLACE_WORDS.has(w))) return 0;
  // The venue's own type words must be there too: "Pelham Bay Nature
  // Center" is not "Pelham Bay Home Center".
  if (wa.some(w => GENERIC_PLACE_WORDS.has(w) && !wb.has(w))) return 0;
  const shared = sharedWords.length;
  // Both: most of the shorter name is shared, and at least 3/4 of the
  // venue's own distinctive words appear ("VCPA Learning Garden" must not
  // match a generic "Learning Garden").
  return shared / Math.min(wa.length, wb.size) >= 0.6 && shared / wa.length >= 0.75 ? shared / wa.length : 0;
}
export const strongNameMatch = (a, b) => nameMatchScore(a, b) > 0;

// A name hit is only believable where the venue is: same city/borough as
// its stored address, or close to its current (vague, but same-region) pin.
// "VCPA Learning Garden, Bronx" must not become a Learning Garden in Paterson.
const POI_MAX_KM_WITHOUT_CITY_MATCH = 15;
function poiInRightPlace(v, hit, { nearMeters = null } = {}) {
  if (nearMeters != null) return meters(v.latitude, v.longitude, hit.center[1], hit.center[0]) <= nearMeters;
  const city = norm(v.city ?? splitUSAddress(v.address).city);
  const hitPlaces = [hit.place, hit.locality, hit.neighborhood].filter(Boolean).map(norm);
  // A known city/borough must match — the venue's suspect pin can't vouch
  // for distance ("VCPA Learning Garden, Bronx" ≠ a Queens school garden).
  if (city) return hitPlaces.some(p => p === city || (city === 'new york' && p === 'new york city'));
  return meters(v.latitude, v.longitude, hit.center[1], hit.center[0]) <= POI_MAX_KM_WITHOUT_CITY_MATCH * 1000;
}

const isStreetLine = l => hasStreetNumber(l) && /^\d+[A-Za-z]?(-\d+)?\s/.test(String(l)) && !/\b(and|&|at|between|bet\.?)\s*$/i.test(String(l).trim());

async function bestNameHit(v, opts) {
  const candidates = await searchPoiByName(v.name, v.market, token).catch(() => []);
  return candidates
    .map(c => ({ c, score: nameMatchScore(v.name, c.name) }))
    .filter(x => x.score > 0 && poiInRightPlace(v, x.c, opts))
    .sort((x, y) => y.score - x.score)[0]?.c ?? null;
}

function acceptableCities(market, ctx) {
  const ok = new Set([ctx.place, ctx.locality, ctx.neighborhood].filter(Boolean).map(norm));
  if (market === 'nyc' && norm(ctx.place) === 'new york') {
    ['new york', 'nyc', 'new york city'].forEach(c => ok.add(c));
    if (norm(ctx.locality) === 'manhattan') ok.add('manhattan');
  }
  return ok;
}

function properCity(market, ctx) {
  if (market === 'nyc' && norm(ctx.place) === 'new york') {
    return !ctx.locality || norm(ctx.locality) === 'manhattan' ? 'New York' : ctx.locality;
  }
  return ctx.place;
}

// The address text from parts: street line, city, "ST ZIP". The street line
// is the (new or existing) address_line, else the first segment of the old
// text when that is a street ("445 Albee Square"); without a street, the
// text is just city/state/ZIP. Unit detail like "2nd Floor" only survives
// when nothing but the ZIP changed (in-place swap).
function rebuildAddress(v, next) {
  const old = v.address ?? '';
  const onlyZip = !next.address_line_changed && next.city === v.city && next.region === v.region;
  if (onlyZip && v.postal_code && old.includes(v.postal_code)) return old.replace(v.postal_code, next.postal_code);
  const firstSegment = old.split(',')[0].trim();
  const line = next.address_line_changed ? next.address_line
    // (only the street segment: some lines carry the city too —
    // "20 West 36th Street, New York")
    : hasStreetNumber(v.address_line) ? v.address_line.split(',')[0].trim()
      : hasStreetNumber(firstSegment) ? firstSegment : null;
  const tail = [next.city, [next.region, next.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [line, tail].filter(Boolean).join(', ');
}

// ---------- load ----------

async function loadVenues() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('venues')
      .select('id, name, address, address_line, city, region, postal_code, market, latitude, longitude, geocode_provider, neighborhood, categories, can_display, live_event_count, last_event_at, is_host_only, is_source_suspect')
      .not('location', 'is', null)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    all.push(...data);
    if (data.length < 1000) break;
  }
  return all;
}

// Venues sharing (to ~11 m) a pin with a venue at a DIFFERENT street address —
// a forward geocode that fell back to one point. Same-building neighbors
// (526 West 26th Street's galleries) don't count.
function sharedPinIds(all) {
  const groups = new Map();
  for (const v of all) {
    const k = `${v.latitude.toFixed(4)},${v.longitude.toFixed(4)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(v);
  }
  const ids = new Set();
  for (const vs of groups.values()) {
    if (vs.length < 2) continue;
    const keys = vs.map(v => streetKey(v.address) ?? `vague:${v.id}`);
    vs.forEach((v, i) => { if (keys.some((k, j) => j !== i && k !== keys[i])) ids.add(v.id); });
  }
  return ids;
}

// ---------- evaluate one venue ----------

async function evaluate(v, shared) {
  const out = { id: v.id, name: v.name, market: v.market, provider: v.geocode_provider, reasons: [], changes: {}, notes: [] };
  const placeholder = /^\s*(TBA|TBD|near|secret|address (in|on|provided))\b/i.test(v.name) || v.is_host_only;
  // Parks, piers, squares… have no single street address — keep their
  // descriptive text even when a pin or a name hit offers one ("Times
  // Square" ≠ "1553 Broadway").
  const openSpace = outdoorName(v.name) || (v.categories ?? []).includes('Outdoors & Nature');
  const streetAddress = hasStreetNumber(v.address_line) || hasStreetNumber(v.address);
  // The printed text names a street — the only case where its city can
  // genuinely conflict with the pin (a text of just "Detroit, MI" is a
  // placeholder, even when address_line has the street).
  const textHasStreet = hasStreetNumber(v.address);
  const exactPin = EXACT_PROVIDERS.has(v.geocode_provider);
  const core = getMarket(v.market)?.coreBbox;
  let lat = v.latitude, lng = v.longitude;
  let newLine = null;

  // 1 / 2: the pin itself. A text-geocoded pin far outside the market's core
  // ("Highland Park, Queens" pinned in Easton, PA) is as suspect as a coarse
  // or shared one; an exact (OSM etc.) pin outside the core is just a
  // suburban venue.
  const outsideCore = core && !exactPin && !inBbox(lat, lng, core);
  // "Shared" only counts against pins Mapbox placed from text: OSM/Luma/
  // Eventbrite neighbors on one building legitimately share coordinates
  // (Depot Town's 9, 23 and 27 E Cross St), and re-geocoding their
  // placeholder text ("…, Detroit, MI") would throw them 59 km.
  // A text-placed pin whose text has no street at all is just as suspect:
  // it's wherever Mapbox put "Ruppert Park, Manhattan" (Weehawken).
  const vagueTextPin = !exactPin && !streetAddress;
  const pinSuspect = isCoarse(v) || (!exactPin && shared.has(v.id)) || outsideCore || vagueTextPin;
  if (pinSuspect && !placeholder) {
    if (streetAddress) {
      const g = await geocodeAddress(v.address, token, v.market).catch(() => null);
      if (g && meters(lat, lng, g.latitude, g.longitude) >= MIN_MOVE_METERS) {
        out.reasons.push(isCoarse(v) ? 'coarse_pin_regeocoded' : outsideCore ? 'out_of_market_pin_regeocoded' : 'shared_pin_regeocoded');
        out.pin = { lat: g.latitude, lng: g.longitude, confidence: g.confidence ?? 0.9, moved_m: meters(lat, lng, g.latitude, g.longitude) };
        lat = g.latitude; lng = g.longitude;
      } else if (g) {
        out.pin_confirmed = true; // the address lands on the current pin after all
      } else out.notes.push('pin_suspect_but_address_did_not_geocode');
    } else {
      const hit = await bestNameHit(v);
      if (hit && meters(lat, lng, hit.center[1], hit.center[0]) >= MIN_MOVE_METERS) {
        out.reasons.push('vague_pin_matched_by_name');
        out.pin = { lat: hit.center[1], lng: hit.center[0], confidence: 0.8, moved_m: meters(lat, lng, hit.center[1], hit.center[0]), matched: hit.name };
        lat = hit.center[1]; lng = hit.center[0];
        if (isStreetLine(hit.addressLine) && !openSpace) newLine = hit.addressLine;
      } else if (hit) {
        out.pin_confirmed = true;
      } else out.notes.push('pin_suspect_no_name_match');
    }
  }

  // 3 / 4 read the pin — only once it's trustworthy. A pin that's still
  // suspect would just reverse-geocode to some other building's address.
  if (pinSuspect && !out.pin && !out.pin_confirmed) {
    out.notes.push('pin_untrusted_left_as_is');
    return out;
  }
  const pinTrusted = exactPin || Boolean(out.pin) || Boolean(out.pin_confirmed);

  const ctx = await reverseGeocodeContext(lng, lat, token).catch(() => null);
  if (!ctx) { out.notes.push('reverse_geocode_failed'); return out; }
  if (ctx.countryCode && ctx.countryCode !== 'US') { out.notes.push(`outside_us_${ctx.countryCode}`); return out; }

  // 3: street address from the pin — only from a pin that is itself exact,
  // never from one Mapbox placed from vague text (a neighborhood centroid
  // sits next to SOME address, which isn't the venue's).
  const isArea = [ctx.neighborhood, ctx.locality, ctx.place].some(n => n && norm(n) === norm(v.name));
  if (!streetAddress && !newLine && !openSpace && !placeholder && !isArea) {
    if (!pinTrusted) out.notes.push('vague_address_pin_not_exact');
    else {
      const d = ctx.addressLine ? meters(lat, lng, ctx.center[1], ctx.center[0]) : Infinity;
      if (d <= REVERSE_MAX_METERS && isStreetLine(ctx.addressLine)) { newLine = ctx.addressLine; out.reasons.push('street_address_from_pin'); }
      else {
        // A campus or big building whose own address point is far from its
        // pin (Cranbrook: nearest address 112 m), or whose nearest point is a
        // bare street name: look it up by name near the pin instead.
        const hit = await bestNameHit(v, { nearMeters: 400 });
        if (hit && isStreetLine(hit.addressLine)) { newLine = hit.addressLine; out.reasons.push('street_address_by_name_near_pin'); }
        else out.notes.push(Number.isFinite(d) ? `nearest_address_${d}m_away` : 'no_nearby_street_address');
      }
    }
  }
  if (openSpace && !streetAddress) out.notes.push('outdoor_kept_descriptive_address');
  if (isArea) out.notes.push('area_pin_kept');

  const next = {
    address_line: newLine ?? v.address_line,
    address_line_changed: Boolean(newLine),
    city: v.city,
    region: v.region,
    postal_code: v.postal_code,
  };

  // 4: city / ZIP / state — only from a pin we trust; a pin Mapbox placed
  // from street text keeps its city unless the conflict check below runs.
  const goodCity = properCity(v.market, ctx);
  const cityOk = c => {
    if (!c) return false;
    if (acceptableCities(v.market, ctx).has(norm(c))) return true;
    // Queens addresses use neighborhood mailing cities (Long Island City,
    // Astoria, Flushing…): fine unless it names another borough.
    return v.market === 'nyc' && norm(ctx.locality) === 'queens' && !NYC_BOROUGH_NAMES.has(norm(c));
  };
  let conflict = false;
  if (textHasStreet && !newLine && v.city && !cityOk(v.city) && !out.pin) {
    // A real street address whose city disagrees with the pin: either the
    // pin or the street is wrong. Re-geocode the stored address — landing on
    // the pin means its city is just a mailing-city variant (Shelby Township
    // / Utica); landing elsewhere is a conflict for a person to resolve.
    const g = await geocodeAddress(v.address, token, v.market).catch(() => null);
    if (!g || meters(lat, lng, g.latitude, g.longitude) > 400) {
      conflict = true;
      out.notes.push(`address_pin_conflict: "${v.address}" vs pin in ${goodCity}${g ? ` (address geocodes ${Math.round(meters(lat, lng, g.latitude, g.longitude) / 100) / 10} km away)` : ''}`);
    }
  } else if (goodCity && !cityOk(v.city) && pinTrusted) {
    // The printed text was only a placeholder city. If an older street line
    // is going to be reused with the corrected city, it must actually be
    // at the pin (a Luma "Glendale" carried a Brooklyn street with a
    // Queens pin) — otherwise drop the line from the text.
    // (Skipped when the pin was just geocoded from this very address.)
    if (!newLine && !out.pin && hasStreetNumber(v.address_line)) {
      const g = await geocodeAddress(`${v.address_line}, ${goodCity}, ${ctx.regionCode ?? ''}`, token, v.market).catch(() => null);
      if (!g || meters(lat, lng, g.latitude, g.longitude) > 400) {
        next.address_line = null;
        next.address_line_changed = true;
        out.notes.push(`stale_street_line_dropped: "${v.address_line}"`);
      }
    }
    next.city = goodCity;
    out.reasons.push(v.city ? 'wrong_city' : 'missing_city');
  }
  // ZIP and state must agree (Ellis Island reverse-geocodes to Jersey City
  // with region NY) — if they don't, leave the venue for a person.
  if (!conflict && ctx.postcode && ctx.regionCode && zipState(ctx.postcode) && zipState(ctx.postcode) !== ctx.regionCode) {
    conflict = true;
    out.notes.push(`zip_state_mismatch: ${ctx.postcode} vs ${ctx.regionCode}`);
    next.city = v.city;
    out.reasons = out.reasons.filter(r => r !== 'wrong_city' && r !== 'missing_city');
  }
  if (!conflict && pinTrusted) {
    if (ctx.postcode && /^\d{5}$/.test(ctx.postcode) && (!v.postal_code || v.postal_code.slice(0, 3) !== ctx.postcode.slice(0, 3))) {
      // A ZIP printed with a real street address ("888 Newark Avenue,
      // Jersey City, NJ 07306") is only replaced if that address doesn't
      // land on the pin; a ZIP that lives only in the structured field
      // (McNally City Point's 10020) is replaced outright.
      let keep = false;
      if (textHasStreet && v.postal_code && String(v.address).includes(v.postal_code) && !out.pin) {
        const g = await geocodeAddress(v.address, token, v.market).catch(() => null);
        keep = Boolean(g && meters(lat, lng, g.latitude, g.longitude) <= 400);
        if (keep) out.notes.push(`zip_kept: printed ${v.postal_code} matches its street (pin reverse-geocodes to ${ctx.postcode})`);
      }
      if (!keep) {
        next.postal_code = ctx.postcode;
        out.reasons.push(v.postal_code ? 'wrong_zip' : 'missing_zip');
      }
    }
    if (ctx.regionCode && v.region !== ctx.regionCode && (!v.region || !streetAddress || out.pin || next.city !== v.city)) {
      next.region = ctx.regionCode;
      if (v.region) out.reasons.push('wrong_state');
    }
  }

  for (const f of ['address_line', 'city', 'region', 'postal_code']) {
    if ((next[f] ?? null) !== (v[f] ?? null)) out.changes[f] = [v[f] ?? null, next[f] ?? null];
  }
  // Text rewrite only when the printed text was wrong or a placeholder:
  // a street line was added, or a city/ZIP/state was WRONG, or the text has
  // no street at all. Filling an empty city/ZIP field never rewrites a text
  // that already has its street ("4892 Grand River Ave Detroit, MI…").
  const textWrong = out.changes.address_line
    || out.reasons.some(r => r === 'wrong_city' || r === 'wrong_zip' || r === 'wrong_state')
    || (!textHasStreet && (out.changes.city || out.changes.postal_code));
  if (textWrong) {
    // Printed NYC addresses name the borough ("445 Albee Square, Brooklyn"),
    // even though "New York" is an accepted stored city for any borough.
    if (v.market === 'nyc' && norm(next.city) === 'new york' && goodCity && goodCity !== 'New York') {
      next.city = goodCity;
      out.changes.city = [v.city ?? null, goodCity];
    }
    const text = rebuildAddress(v, next);
    if (text && text !== v.address) {
      const recent = v.last_event_at && Date.now() - new Date(v.last_event_at).getTime() < RECENT_EVENT_DAYS * 86400_000;
      if (exactPin || !recent) out.changes.address = [v.address, text];
      else out.notes.push(`text_kept: would be "${text}" (pin from ${v.geocode_provider}, events in the last ${RECENT_EVENT_DAYS} days)`);
    }
  }
  if (out.pin) out.neighborhood = ctx.neighborhood ?? ctx.locality ?? null;
  return out;
}

async function runPool(items, worker) {
  const results = [];
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try { results.push(await worker(item)); } catch (err) { results.push({ id: item.id, name: item.name, error: err.message, reasons: [], changes: {} }); }
      if (++done % 200 === 0) console.log(`  … ${done}/${items.length}`);
    }
  }));
  return results;
}

// ---------- apply ----------

async function apply(results) {
  let pins = 0, rows = 0;
  for (const r of results) {
    if (r.pin) {
      const { error } = await db.rpc('set_venue_geocode', {
        p_venue_id: r.id, p_lat: r.pin.lat, p_lng: r.pin.lng,
        p_neighborhood: r.neighborhood ?? null, p_confidence: r.pin.confidence, p_provider: 'mapbox',
      });
      if (error) { console.warn(`pin ${r.id}: ${error.message}`); continue; }
      pins++;
    }
    const patch = Object.fromEntries(Object.entries(r.changes ?? {}).map(([f, [, to]]) => [f, to]));
    if (Object.keys(patch).length) {
      const { error } = await db.from('venues').update(patch).eq('id', r.id);
      if (error) { console.warn(`fields ${r.id}: ${error.message}`); continue; }
      rows++;
    }
  }
  return { pins, rows };
}

// ---------- main ----------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {

let results;
if (flags['from-report']) {
  const report = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), String(flags['from-report'])), 'utf8'));
  results = report.results;
  console.log(`Using ${results.length} proposal(s) from ${flags['from-report']}`);
} else {
  const all = await loadVenues();
  const shared = sharedPinIds(all);
  let scope = all.filter(v => (v.can_display || (v.live_event_count ?? 0) > 0) && !v.is_source_suspect);
  if (flags.market) scope = scope.filter(v => v.market === flags.market);
  if (flags.ids) { const ids = new Set(String(flags.ids).split(',').map(Number)); scope = all.filter(v => ids.has(v.id)); }
  if (flags.limit) scope = scope.slice(0, Number(flags.limit));
  console.log(`Checking ${scope.length} venue(s) (${shared.size} on a pin shared with other addresses, ${scope.filter(isCoarse).length} with ~1 km-rounded coordinates)…`);
  const evaluated = await runPool(scope, v => evaluate(v, shared));
  results = evaluated.filter(r => r.pin || Object.keys(r.changes ?? {}).length);

  const tally = {};
  for (const r of evaluated) for (const k of [...r.reasons, ...r.notes.map(n => n.split(/[:_]\d|:/)[0])]) tally[k] = (tally[k] ?? 0) + 1;
  console.log('\nFindings:', JSON.stringify(tally, null, 1));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(ROOT, 'logs', `fix-venue-locations-${stamp}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({ createdAt: new Date().toISOString(), results, unresolved: evaluated.filter(r => !r.pin && !Object.keys(r.changes ?? {}).length && r.notes.length) }, null, 2));
  console.log(`\n${results.length} venue(s) with proposed changes. Report: ${path.relative(process.cwd(), reportPath)}`);
}

if (!commit) {
  console.log('Dry run — nothing written. Re-run with --commit --from-report=<report> to apply.');
  process.exit(0);
}
const { pins, rows } = await apply(results);
console.log(`Applied: ${pins} pin(s) moved, ${rows} venue row(s) updated.`);
const n = await recomputeCanDisplay(db).catch(err => { console.warn(`recompute_can_display failed: ${err.message}`); return null; });
if (n != null) console.log('recompute_can_display done');
process.exit(0);
}
