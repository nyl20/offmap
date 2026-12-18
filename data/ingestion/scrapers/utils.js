import { load } from 'cheerio';

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Extract an ISO date string (YYYY-MM-DD) from free-form text.
 * Returns null if nothing parseable is found.
 */
export function extractDate(text) {
  if (!text) return null;
  const now = new Date();

  if (/\btonight\b/i.test(text)) return toISO(now);
  if (/\btomorrow\b/i.test(text)) { const d = new Date(now); d.setDate(d.getDate() + 1); return toISO(d); }

  // "this Saturday" / "next Friday"
  const relDay = text.match(/\b(?:this|next)?\s*(Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\b/i);
  if (relDay) {
    const target = DAYS.findIndex(d => relDay[1].toLowerCase().startsWith(d.slice(0, 3)));
    if (target !== -1) {
      let diff = target - now.getDay();
      if (diff <= 0) diff += 7;
      const d = new Date(now); d.setDate(d.getDate() + diff);
      return toISO(d);
    }
  }

  // "July 4", "July 4th", "July 4, 2026", "Jul 4"
  const monthDay = text.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/i);
  if (monthDay) {
    const month = MONTHS[monthDay[1].slice(0, 3).toLowerCase()];
    const day   = parseInt(monthDay[2]);
    const year  = monthDay[3] ? parseInt(monthDay[3]) : now.getFullYear();
    let d = new Date(year, month, day);
    if (!monthDay[3] && d < now) d = new Date(year + 1, month, day);
    if (!isNaN(d)) return toISO(d);
  }

  // "7/4" or "7/4/26"
  const numeric = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (numeric) {
    const m    = parseInt(numeric[1]) - 1;
    const day  = parseInt(numeric[2]);
    const yr   = numeric[3] ? (numeric[3].length === 2 ? 2000 + parseInt(numeric[3]) : parseInt(numeric[3])) : now.getFullYear();
    const d    = new Date(yr, m, day);
    if (!isNaN(d) && d >= now) return toISO(d);
  }

  return null;
}

/**
 * Given a day-of-week name ("Saturday"), return the ISO date of the next occurrence.
 */
export function nextWeekday(dayName) {
  const target = DAYS.findIndex(d => d.startsWith(dayName.toLowerCase().slice(0, 3)));
  if (target === -1) return null;
  const now = new Date();
  let diff = target - now.getDay();
  if (diff <= 0) diff += 7;
  const d = new Date(now); d.setDate(d.getDate() + diff);
  return toISO(d);
}

/**
 * Extract "HH:MM:SS" from text like "8pm", "8:30 PM", "10:30 a.m."
 */
export function extractTime(text) {
  if (!text) return null;
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i);
  if (!m) return null;
  let h = parseInt(m[1]);
  const min = m[2] ?? '00';
  const period = m[3].toLowerCase();
  if (period === 'p' && h !== 12) h += 12;
  if (period === 'a' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${min.padStart(2, '0')}:00`;
}

/**
 * Return a price object from free-text.
 */
export function extractPrice(text) {
  if (!text) return { price_text: null, is_free: 'false' };
  // Negative lookbehind excludes "feel free to ..." — a common idiom in
  // longer free-text descriptions (RSVP invites, etc.) that isn't a price
  // signal at all, unlike "free entry"/"free with RSVP"/"FREE SHOW".
  if (/(?<!feel )\bfree\b/i.test(text)) return { price_text: 'Free', is_free: 'true' };
  const m = text.match(/\$(\d+(?:\.\d{2})?)/);
  return m ? { price_text: `$${m[1]}`, is_free: 'false' } : { price_text: null, is_free: 'false' };
}

function toISO(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Lowercase + strip punctuation/extra whitespace, for dedup matching
 * (normalized_title, normalized_venue_name).
 */
export function normalizeText(str) {
  if (!str) return null;
  const out = str.toLowerCase()
    .replace(/['’‘"“”]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out || null;
}

/**
 * Normalize a scraper's `tags` field (array, comma-separated string, or
 * missing) into a clean array of trimmed, non-empty strings.
 */
export function normalizeTags(tags) {
  const raw = tags
    ? (Array.isArray(tags) ? tags : String(tags).split(','))
    : [];
  return raw.map(t => String(t).trim()).filter(Boolean);
}

/**
 * Concatenate searchable fields into one lowercased blob for simple LIKE search.
 */
export function buildSearchText(...parts) {
  const joined = parts
    .flat()
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return joined || null;
}

/**
 * Best-effort parse of "21+", "18+", "must be 21" etc. from free text.
 * Returns a normalized string like "21+", or null if no restriction is mentioned.
 */
export function extractAgeRestriction(text) {
  if (!text) return null;
  const plus = text.match(/\b(\d{2})\s*\+/);
  if (plus) return `${plus[1]}+`;
  const must = text.match(/must be\s+(\d{2})\s*(?:years?|or older)/i);
  if (must) return `${must[1]}+`;
  if (/\ball ages\b/i.test(text)) return 'All ages';
  return null;
}

/**
 * Best-effort split of a US-style free-text address into parts. Handles the
 * common comma-separated form ("123 Main St, Brooklyn, NY 11201"), semicolon
 * delimiters, trailing "USA"/"United States" markers, and city+state+zip
 * combined into one segment without a comma ("Brooklyn NY 11237").
 * Returns nulls for any part it can't confidently extract — never guesses.
 */
export function splitUSAddress(addressStr) {
  const empty = { line: null, city: null, region: null, postal: null, country: null };
  if (!addressStr) return empty;

  // Normalize delimiters and strip a trailing country marker
  let cleaned = addressStr.replace(/;/g, ',');
  cleaned = cleaned.replace(/,?\s*(USA|US|United States)\.?\s*$/i, '').trim();

  const parts = cleaned.split(',').map(p => p.trim()).filter(Boolean);
  if (!parts.length) return empty;

  const last = parts[parts.length - 1];

  // Form 1: last segment is exactly "ST" or "ST ZIP"
  const stateZip = last.match(/^([A-Z]{2})\s*(\d{5}(?:-\d{4})?)?$/i);
  if (stateZip) {
    // With only 2 segments, the first is the city ONLY if it doesn't start
    // with a number — "56-06 Cooper Ave. Ridgewood, NY" has street+city
    // merged with no delimiter, and we can't safely split that further.
    const soleSegmentIsCity = parts.length === 2 && !/^\d/.test(parts[0]);
    return {
      line:   parts.length >= 3 ? parts[0] : null,
      // "123 Main St, Brooklyn, NY" → city is the part just before state/zip.
      city:   parts.length >= 3 ? parts[parts.length - 2] : (soleSegmentIsCity ? parts[0] : null),
      region: stateZip[1].toUpperCase(),
      postal: stateZip[2] ?? null,
      country: 'US',
    };
  }

  // Form 2: city+state+zip combined in one segment, e.g. "Brooklyn NY 11237"
  const combined = last.match(/^(.+?)\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i);
  if (combined) {
    return {
      line:   parts.length >= 2 ? parts.slice(0, -1).join(', ') : null,
      city:   combined[1].trim(),
      region: combined[2].toUpperCase(),
      postal: combined[3],
      country: 'US',
    };
  }

  return empty;
}

/**
 * Build an RFC 5545 RRULE string from a list of weekday names.
 * e.g. ["Wednesday", "Friday"] → "FREQ=WEEKLY;BYDAY=WE,FR"
 */
export function buildWeeklyRRule(dayNames) {
  if (!dayNames?.length) return null;
  const map = { sun: 'SU', mon: 'MO', tue: 'TU', wed: 'WE', thu: 'TH', fri: 'FR', sat: 'SA' };
  const codes = dayNames
    .map(d => map[d.toLowerCase().slice(0, 3)])
    .filter(Boolean);
  if (!codes.length) return null;
  return `FREQ=WEEKLY;BYDAY=${codes.join(',')}`;
}

// Kept in sync with the DELETE ... ILIKE ANY(...) list in
// offmap/supabase/reviews/bulk_actions.sql — update both together.
export const EXCLUDED_AUDIENCE_PATTERNS = [
  // Kids
  'kids', 'for kids', 'for children', 'kid-friendly', 'kidfriendly', "children's",
  'childrens', 'toddler', 'storytime', 'story time', 'youth', 'junior',
  'after school', 'afterschool', 'school break', 'camp', 'little ones',
  'baby', 'babies', 'ages 5', 'ages 3', 'under 12',
  // Seniors
  'seniors', 'senior center', 'elderly', '55+', '60+', '65+', '70+',
  'aging', 'older adults', 'caregiver', 'dementia', 'memory care',
  'retirement', 'aarp',
  // Family-only
  'family friendly', 'family-friendly', 'all ages', 'all-ages',
  'bring the kids', 'bring your kids', 'families welcome',
  'kids welcome', 'children welcome',
];

/**
 * True when an event's title/description matches a kids-only, senior-only,
 * or general "family friendly"/"all ages" audience pattern. Events that
 * match are dropped before insertion — see runner.js.
 */
export function isExcludedAudience(title, description) {
  const text = `${title ?? ''} ${description ?? ''}`.toLowerCase();
  return EXCLUDED_AUDIENCE_PATTERNS.some(pattern => text.includes(pattern));
}

// ── Services listed as events ───────────────────────────────────────────
// Things a city agency, clinic or charity posts on an events calendar that
// aren't something to go out for: blood drives, giveaways, job fairs,
// resident meetings (2026-12-15: "Marine Park Blood Drive" from NYC Parks).
// Narrow on purpose: a "toy drive" is often a party collecting toys
// ("TOP2BTTM TOY DRIVE" at SOS), so only giveaway/distribution count.
const NON_EVENT_TITLE = /\b(blood (drive|donation)|flu shots?|vaccin(e|ation)s? (clinic|event)|health screenings?|mobile (medical|health) unit|food (distribution|giveaway)|(toy|coat|turkey|backpack|school supply) (giveaway|distribution)|toy giveaway|job fair|career fair|resident (update )?meeting|tenant (association )?meeting|tax prep(aration)? (clinic|help))\b/i;

export function isNonEventListing(title) {
  return NON_EVENT_TITLE.test(String(title ?? ''));
}

// ── Event times ──────────────────────────────────────────────────────────
// Several sources hand us local wall-clock times with no UTC offset —
// Resident Advisor's GraphQL ("2026-12-19T21:00:00.000"), NYC Open Data, and
// scrapers that build `${dateStr}T20:00:00` (donyc, timeout, reddit, bbg,
// untappedcities). insert_event's p_start_time is timestamptz, and Postgres
// reads an offset-less string in the *session* time zone, which is UTC on
// Supabase — so a 9pm Detroit club night was stored as 21:00Z and shown in
// the app (format.ts renders in America/New_York) as 4pm. Same problem in
// runner.js's already-over check, where Node reads it in the machine's zone.
//
// Fix at the one chokepoint every event passes through: interpret a naive
// timestamp as wall-clock time in the event's own time zone (row.timezone,
// else the market's) and convert it to an explicit UTC ISO string.
// Strings that already carry Z/±hh:mm, and date-only strings, are left alone.
//
// One deliberate exception: a naive 00:00:00 start paired with a naive
// 23:59 end is the "date only, no specific time" convention (Eventbrite's
// date-only listings — see isAllDay() in packages/shared/src/format.ts,
// which detects exactly 00:00Z → 23:59Z). Converting those would break the
// "All day" label, so that pair is passed through unchanged.
const NAIVE_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;

function tzOffsetMs(utcMs, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

// Wall-clock fields in `timeZone` → UTC ISO. Two-pass so a time near a DST
// transition uses the offset in effect at the resulting instant.
function wallClockToUtcIso(m, timeZone) {
  const [, y, mo, d, h, mi, s = '0', frac = '0'] = m;
  const ms = Math.round(Number(`0.${frac}`) * 1000);
  const guess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, ms);
  let utc = guess - tzOffsetMs(guess, timeZone);
  utc = guess - tzOffsetMs(utc, timeZone);
  return new Date(utc).toISOString();
}

export function isNaiveDateTime(value) {
  return typeof value === 'string' && NAIVE_DATETIME.test(value.trim());
}

/** Naive local timestamp → UTC ISO in `timeZone`; anything else returned unchanged. */
export function toUtcIso(value, timeZone) {
  if (!timeZone || typeof value !== 'string') return value;
  const m = NAIVE_DATETIME.exec(value.trim());
  return m ? wallClockToUtcIso(m, timeZone) : value;
}

const isNaiveMidnight = v => isNaiveDateTime(v) && /[T ]00:00(:00(\.0+)?)?$/.test(v.trim());
const isNaiveEndOfDay = v => isNaiveDateTime(v) && /[T ]23:59(:\d{2}(\.\d+)?)?$/.test(v.trim());

/**
 * Normalizes row.start_time / row.end_time in place (see block comment
 * above). Idempotent — safe to call from both runner.js and insertEvent().
 */
export function normalizeEventTimes(row, fallbackTimeZone) {
  const tz = row.timezone ?? fallbackTimeZone;
  if (!tz) return row;
  if (isNaiveMidnight(row.start_time) && isNaiveEndOfDay(row.end_time)) return row; // all-day sentinel
  row.start_time = toUtcIso(row.start_time, tz);
  if (row.end_time) row.end_time = toUtcIso(row.end_time, tz);
  return row;
}

// Canceled listings. NYC Parks doesn't remove a canceled event — it
// republishes it with "CANCELED: " prefixed to the title and a NEW url slug
// (/events/2026/12/03/canceled-dance-fitness-thursdays), so the canceled
// copy would otherwise be inserted as a brand-new event. Anchored to the
// start/end of the title (or the start of the URL slug) so an event merely
// *named* with the word mid-title isn't dropped.
// Prefix requires a delimiter after the word ("CANCELED: …", "[Cancelled] …")
// so a show titled "Cancelled Plans Comedy Night" survives.
// "Postponed" is treated the same (2026-12-15: "Postponed - The Pilgrims …"
// was still listed on its original date).
const CANCELED_TITLE_PREFIX = /^\s*(?:[[(]\s*(?:cancel+ed|postponed)\s*[)\]]|(?:cancel+ed|postponed)\s*[:\-–—!|])/i;
const CANCELED_TITLE_SUFFIX = /(?:^|\s)(?:-|–|—|\(|\[)\s*(?:cancel+ed|postponed)\s*[)\]]?\s*$/i;
const CANCELED_URL_SLUG     = /\/(?:cancel+ed|postponed)-[^/]*\/?(?:[?#].*)?$/i;
// A notice posted as an event: "All Rose Events by Gino are Herby Cancelled
// due to …", "Tonight's show has been postponed".
const CANCELED_NOTICE       = /\b(?:are|is|has been|have been|been|now)\s+(?:now\s+)?(?:here?by\s+|officially\s+)?(?:cancel+ed|postponed)\b/i;

export function isCanceledEvent(title, sourceUrl) {
  return CANCELED_TITLE_PREFIX.test(title ?? '')
      || CANCELED_TITLE_SUFFIX.test(title ?? '')
      || CANCELED_NOTICE.test(title ?? '')
      || CANCELED_URL_SLUG.test(sourceUrl ?? '');
}

// "CANCELED: Zumba" → "Zumba", "Zumba (Cancelled)" → "Zumba" — used to find
// the original, still-live listing a canceled copy replaces.
export function stripCanceledMarker(title) {
  return String(title ?? '')
    .replace(/^\s*[[(]?\s*(?:cancel+ed|postponed)\s*[)\]]?\s*[:\-–—]?\s*/i, '')
    .replace(CANCELED_TITLE_SUFFIX, '')
    .trim();
}

// Structural venue-name patterns for things that aren't a destination a
// visitor would seek out — a street segment, a parking lot, a veterans
// post, a generic park facility, or a placeholder — as opposed to a real
// place. Only patterns with near-zero false-positive risk belong here:
// "visitor center", "pool" (Union Pool is a real live-music venue), and
// "community center" (NYC LGBT Community Center hosts real public
// programming) are deliberately excluded — those need human review, not an
// automatic reject. See db/venue-quality.js for the report-only audit that
// covers those riskier buckets against already-ingested rows.
//
// NYC Open Data's permit/facility feeds are the main source of these — a
// street-closure permit's "location" is literally the closed street
// segment, and a parks-event permit's location is often just the park
// facility name — so venue_name ends up being the raw location string
// rather than an actual place name.
const IRRELEVANT_VENUE_NAME_PATTERNS = [
  // Street segment, e.g. "WEST 97 STREET between COLUMBUS AVENUE and
  // AMSTERDAM AVENUE" or "76th Avenue and Springfield Boulevard".
  /\b(street|avenue|boulevard|blvd|place|road|drive|parkway)\b.*\b(between|and)\b/i,
  // Parking lot/garage/field.
  /\bparking\s+(lot|garage|field)\b/i,
  // Veterans/memorial posts — VFW, American Legion, Amvets.
  /\b(VFW|veterans?\s+of\s+foreign\s+wars|american\s+legion(\s+post)?|memorial\s+post|amvets)\b/i,
  // NYC Parks playgrounds — never a destination in their own right.
  /\bplayground\b/i,
  // The literal placeholder row scrapers fall back to when an event has no
  // real physical venue (see scrapers/*.js `|| 'Virtual/Online Events'`).
  /^virtual\/online events$/i,
  // Vape and smoke shops — excluded by product decision (2026-12-07), not
  // because they're unreal places. OSM mis-tags some as shop=books
  // ("Liquids Vapor Shoppe"), so the name is the only reliable signal.
  // Deliberately narrow: bare "smoke" is NOT matched (Smoke Jazz Club,
  // Holy Smokes BBQ), nor are hookah/cigar lounges (bars, not shops).
  /\bvap(e|es|or|ors|ing)\b|\be-?cig(arette)?s?\b|\btobacconists?\b|\bsmokeshops?\b/i,
  /\b(smoke|smokes|tobacco|cigars?|cigarettes?)\s+(shop|shoppe|store|mart|outlet|depot|emporium)s?\b/i,
  // Religious places that are never a general-audience destination —
  // excluded by product decision (2026-12-10). The line the user drew: a
  // church/mosque/synagogue hosting an open community event is fine (those
  // are NOT matched here, so the event still comes in and the venue goes
  // through the normal host-only/series-evidence rule), and famous ones
  // (Trinity Church, St. Patrick's) stay. What goes: Scientology-like orgs,
  // Christian Science reading rooms, Chabad houses and JCCs, and religious
  // book/goods shops (OSM tags these shop=books, so they arrive as
  // "Shopping"). Matching drops the venue AND its events, so keep this to
  // names that say outright what the place is.
  /\bscientolog(y|ists?)\b|\bdianetics\b/i,
  /\bchristian\s+science\b|\bchurch\s+of\s+christ,?\s+scientist\b/i,
  /\bchabad\b|\bJCC\b|\bjewish\s+community\s+(center|centre|house)\b/i,
  /\b(christian|catholic|bible|religious|islamic|orthodox)\s+(books?|book\s*stores?|bookshops?|supplies|articles|gifts?|goods)\b/i,
  /\bjudaica\b|\bbibles?\b/i,
  // Salvation Army worship halls ("Queens Temple Corps"), not its thrift
  // stores ("Salvation Army Family Store"), which stay.
  /\b(temple|citadel)\s+corps\b/i,
  // Membership gyms/social-service Ys — excluded by product decision
  // (2026-12-10). YMCA, YWCA, and the Jewish YM-YWHAs ("Shorefront YM-YWHA",
  // "YM&YWHA of Washington Heights", "YM/WCA of Newark"), the same kind of
  // place as the JCCs above. The 92nd Street Y (92NY) is a real cultural
  // venue and is NOT matched — none of these patterns hit a bare "Y".
  /\bY\.?\s?[MW]\.?\s?C\.?\s?A\b|\bYM\s*[-&/]?\s*YWHA\b|\bYM\s*\/\s*WCA\b/i,
  // Senior centers (user decision 2026-12-10; they used to be host-only).
  // Their programs are senior-only (chair yoga, "Golden Age" classes), the
  // audience isExcludedAudience() already drops by event text.
  /\bsenior\s+(citizens?'?s?\s+)?(recreation\s+|activity\s+|social\s+)?(cent(er|re)|club|building|home|residence)s?\b/i,
  /\bolder\s+adults?\s+(cent(er|re)|club)\b|\bcent(er|re)\s+for\s+successful\s+aging\b|\badult\s+(day|activity)\s+cent(er|re)\b/i,
  // Government offices: NYC community boards ("Manhattan Community Board 8",
  // "Community Board Eleven of Manhattan", "CB1"), elected officials'
  // district offices and police precincts. They hold public meetings, not
  // events anyone would browse for. OSM tags most community boards
  // amenity=community_centre or office=government.
  /\bcommunity\s+(board|district)\b|^((manhattan|brooklyn|bronx|queens|staten\s+island)\s+)?CB\s*#?\s*\d+$/i,
  /\b(district|constituent)\s+(service\s+)?office\b|\b(council\s*member|assembly\s*(member|woman|man)|state\s+senator|congress(wo)?man|congress\s*member)\b.*\boffice\b/i,
  /\b\d+(st|nd|rd|th)\s+precinct\b/i,
  // A bare building number standing in for a venue ("Building 8" — a
  // Polo Grounds Towers block that OSM tagged amenity=community_centre).
  // Whole-name only, so "Fort Totten Park-Building 422 - NE Queens
  // Headquarters" and "Brooklyn Navy Yard BLDG 92" still pass.
  /^(building|bldg)\.?\s*#?\s*\d+[a-z]?$/i,
];

/**
 * True when a venue's name structurally indicates it isn't a real
 * destination — a street segment, parking lot, veterans post, playground,
 * bare building number, or virtual placeholder — or is a vape/smoke shop,
 * a religious-only place (Scientology, Christian Science reading room,
 * Chabad/JCC, religious book/goods shop), a YMCA/YWCA/YM-YWHA, a senior
 * center, or a government office (community board, district office,
 * precinct), rather than an actual place we list. Venues that match
 * are dropped before insertion — see runner.js, csv-intake.js, server.js.
 */
export function isIrrelevantVenueName(name) {
  const text = String(name ?? '').trim();
  if (!text) return false;
  return IRRELEVANT_VENUE_NAME_PATTERNS.some(pattern => pattern.test(text));
}

// A room or sub-area *inside* a facility ("Dance Room", "Multi-Use Room B",
// "Fitness Room - 2nd Floor", "Gymnasium (Court)", "Ballfield 11") rather
// than a place in its own right. Only meaningful when the source also names
// the containing facility — nycparks.js uses it to decide whether to swap in
// the "(in Hamilton Fish Recreation Center)" parent, which it must NOT do
// for real sub-places like "Arsenal (in Central Park)" or "Conference House
// Museum (in Conference House Park)". Whole-name anchored on purpose.
// Kept close to the room clauses of venue_host_only_name_match() in
// supabase/migrations/20261212000000_add_venue_host_only.sql.
const GENERIC_ROOM_PATTERNS = [
  /^(multi-?use|multi-?purpose|dance|game|fitness|spin|arts? and crafts|community|conference|meeting|activity|weight|exercise|rock climbing wall|golden age|computer|teen|kids|senior|party|program|music|art)\s+(room|classroom|lounge|studio)\b/i,
  /^(gymnasium|gym|ballroom|auditorium|lobby|classroom|play area|lawn area|athletic (courts?|fields?)|basketball courts?|tennis courts?|ballfield\s*\d+|(indoor |outdoor )?pool|fitness cent(er|re)|weight room)\b/i,
  /^room\s+\w+$/i,
];

export function isGenericRoomName(name) {
  const text = String(name ?? '').trim();
  if (!text) return false;
  return GENERIC_ROOM_PATTERNS.some(pattern => pattern.test(text));
}

// A meeting point *within* a park rather than a place in its own right:
// a race start/finish ("St. Mary's Annual 5K Start (in St. Mary's Park)"),
// an entrance, a street corner, a bare street address, or an unnamed patch
// of the park ("Pine Grove", "Lawn Near 79th Street Entrance"). Like
// isGenericRoomName, only meaningful when the source also names the
// containing park — nycparks.js swaps the parent in, so the event lands on
// the park instead of creating a "St. Mary's Annual 5K Start" venue. Real
// sub-places ("Arsenal", "Old Stone House", "Salt Marsh Nature Center",
// "Icahn Stadium") match none of these.
const STREET_WORD = '(street|st|avenue|ave|road|rd|boulevard|blvd|place|pl|lane|ln|drive|dr|parkway|pkwy|terrace|broadway|boardwalk|turnpike|tpke)';
const PARK_MEETING_POINT_PATTERNS = [
  /\b(start|finish)(ing)?(\s+(line|area|point))?\b|\bmeet(ing)?\s+(point|spot|place|location)\b/i,
  /\bentrances?\b|\bnear\b/i,
  // Street corner: a street word on either side of "and"/"&".
  new RegExp(`\\b${STREET_WORD}\\b\\.?.*\\s(and|&)\\s|\\s(and|&)\\s.*\\b${STREET_WORD}\\b`, 'i'),
  // Bare street address: "10 Central Road".
  new RegExp(`^\\d+[a-z]?(-\\d+)?\\s+([\\w.']+\\s+){0,3}${STREET_WORD}\\.?$`, 'i'),
  /\b(open area|picnic area|dog run|bocce courts?|parking lot)\b/i,
  // A named patch of the park — whole name only, so "Brooklyn Public
  // Library - Bay Ridge" and "Williamsbridge Oval Recreation Center" pass.
  /^([\w'.-]+\s+){0,3}(lawn|meadow|grove|ridge|plaza|circle|oval|arch)$/i,
];

export function isParkMeetingPointName(name) {
  const text = String(name ?? '').trim();
  if (!text) return false;
  return PARK_MEETING_POINT_PATTERNS.some(pattern => pattern.test(text));
}

// Several scrapers (nycparks.js, moma.js, timeout.js, bbg.js) extract an
// image by grabbing the first <img>/img[srcset] in a page or tile, with no
// awareness of what that element actually is — a nav logo, a share/social
// icon, or an ADA accessibility icon, all of which happen to be the first
// <img> on some source pages. This is a cheap, synchronous first pass on the
// URL itself, same spirit as isIrrelevantVenueName above.
//
// `\b` treats underscore and digits as "word" characters, so `\blogo\b`
// misses exactly the filenames this needs to catch most —
// "lunchrunners_logo1.png" has no boundary on either side of "logo" (an
// underscore before it, a digit after) and silently passes through. Using
// (?<![a-z])...(?![a-z]) instead — only an adjacent LETTER blocks the match,
// so "catalogo"/"iconic" are still correctly left alone — catches that case.
// This is safe to do for every keyword below EXCEPT "ada": every letter in
// "ada" is also a valid lowercase hex digit (a, d), so inside any hex-looking
// token (CDN cache-busting hashes and signed-URL signatures are common —
// confirmed in production: an Eventbrite image URL's `s=...` signature
// param contains "ada" by pure chance) the lenient boundary matches it
// coincidentally. "ada" alone keeps the strict \b boundary — true word
// boundaries can't appear mid-hash since hex strings have no non-word
// characters in them to begin with. accessib(le|ility)/wheelchair stay
// lenient: both contain letters outside a-f, so a pure-hex collision is
// structurally impossible for them.
//
// nav/header/footer as a chrome-detection signal was tried and removed: a
// CMS's own "header image" field is frequently just its name for "the
// photo featured at the top of this page" (a real, often large photo), not
// a nav/chrome graphic — confirmed flagging The High Line's official
// S3-hosted hero photo (filename "overview_header_iwan_baan.jpg", a real
// architectural photo credited to photographer Iwan Baan) as if it were
// site navigation. Too high a false-positive rate for a keyword list meant
// to be near-zero-false-positive (see isIrrelevantVenueName's doc comment
// for the same design principle) — the dimension check below is what
// should catch an actually-tiny nav icon.
// Even the lenient (?<![a-z])...(?![a-z]) boundary above still misses a lot
// of real-world asset filenames: "TUMlogo1200socialthumb.png" has a letter
// ("M") immediately before "logo", "bpmmLogo-without-text-120px-tall.png"
// has one too, "NEWLOGO.png" has one on both sides (an all-caps acronym
// glued to an all-caps keyword) — all three are genuine logos a backfill
// pass still found by image_url after the lenient check above cleared
// everything it could catch (confirmed empirically — not a single false
// positive like "catalogo"/"iconic"/"falcon"/"beacon" exists anywhere in
// the actual venues/events image_url data, despite checking). So for these
// specific keywords, plain substring matching — no boundary at all — is
// the better-calibrated choice: the false-positive risk is theoretical and
// unobserved, while the missed-logo cost above was real and already
// happened. "ada" is the one exception that keeps a strict \b (see below).
const IRRELEVANT_IMAGE_URL_PATTERNS = [
  /logo|icon|favicon|sprite|avatar|placeholder|badge|thumb-default/i,
  /\bada\b/i,
  /accessib(le|ility)|wheelchair/i,
];

/**
 * True when an image URL's path structurally indicates it's a logo, icon,
 * nav/chrome graphic, or accessibility badge rather than an actual photo —
 * the same kind of asset a naive "grab the first <img> on the page"
 * extraction (nycparks.js, moma.js, timeout.js, bbg.js) is prone to pick up.
 */
export function isIrrelevantImageUrl(url) {
  const text = String(url ?? '').trim();
  if (!text) return false;
  return IRRELEVANT_IMAGE_URL_PATTERNS.some(pattern => pattern.test(text));
}

// Icons/logos that dodge the keyword filter above are almost always small in
// BOTH dimensions (a 96x96 avatar, a 120px-tall logo) — real event/venue
// photography is never this tiny on its longer edge. Checking only the
// longer edge (rather than rejecting if *either* edge is small) matters
// because platforms like Eventbrite deliberately serve intentionally
// wide/short crops for listing thumbnails (e.g. 512x200 via their CDN's own
// `h=200&w=512` resize params) — a real, sharp photo that a naive "reject if
// either axis < 300" check was wrongly flagging as "too small" (confirmed:
// img.evbuc.com URLs probe at exactly 512x200 and are legitimate JPEGs).
const MIN_IMAGE_DIMENSION_PX = 200;
const PROBE_TIMEOUT_MS = 5000;

/**
 * Probes an image URL's actual pixel dimensions without downloading the
 * full file (probe-image-size reads only the header bytes it needs). Returns
 * true only when the probe succeeds AND both dimensions come back below
 * MIN_IMAGE_DIMENSION_PX — i.e. confirmed small on every axis, not just a
 * deliberately cropped thumbnail.
 *
 * A probe failure (network error, timeout, non-2xx) is NOT treated as "too
 * small" — it fails OPEN, passing the url through unless the keyword filter
 * already caught it. Confirmed in production: Firebase Storage (Partiful's
 * image host) 403s probe-image-size's request for every single partiful.com
 * event photo, which would otherwise have mass-nulled an entire source's
 * real images on every probe-layer hiccup. The keyword filter in
 * isIrrelevantImageUrl remains the first line of defense; this dimension
 * check is a secondary catch for images reachable over plain HTTP, not a
 * gate every image must pass to be trusted.
 */
export async function isImageTooSmall(url) {
  const text = String(url ?? '').trim();
  if (!text) return true;

  try {
    const probe = (await import('probe-image-size')).default;
    // probe-image-size's HTTP fetch is needle-based, not fetch/AbortController
    // — these are needle's own timeout knobs (see http.js defaults).
    const { width, height } = await probe(text, {
      open_timeout: PROBE_TIMEOUT_MS,
      response_timeout: PROBE_TIMEOUT_MS,
      read_timeout: PROBE_TIMEOUT_MS,
    });
    return width < MIN_IMAGE_DIMENSION_PX && height < MIN_IMAGE_DIMENSION_PX;
  } catch {
    return false;
  }
}

/**
 * Full image-quality gate for a scraped image_url: rejects logo/icon/nav
 * URLs by keyword, then rejects anything too small to be real photography.
 * Returns the url unchanged if it passes, otherwise null. Used in place of
 * ever overwriting a bad image_url — see runner.js and enrichVenue.js.
 */
export async function validateImageUrl(url) {
  if (!url) return null;
  if (isIrrelevantImageUrl(url)) return null;
  if (await isImageTooSmall(url)) return null;
  return url;
}

/**
 * Best-effort page-level image lookup for pages with no per-event image
 * field at all — specifically the genericurl LLM tiers (extract/llmSmall.js,
 * llmLarge.js), which read trimmed plain text and never see an <img> tag.
 * Tries JSON-LD's `image` field first (same shape genericurl/extract/
 * deterministic.js already reads per-event: a string, an ImageObject, or the
 * first element of an array — structured markup is trusted at face value,
 * same assumption deterministic.js's own comment makes), then falls back to
 * the og:image/twitter:image meta tags every platform publishes specifically
 * to be reused by an external viewer. No relevance check against anything —
 * unlike enrichVenue.js's venue-name check, there's no "this page should be
 * about X" to verify against here. Returns a raw candidate or null; callers
 * still run it through validateImageUrl().
 */
export function extractPageImageCandidate(html) {
  const $ = load(html);

  let jsonLdImage = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (jsonLdImage) return;
    let data;
    try { data = JSON.parse($(el).contents().text()); } catch { return; }

    const nodes = Array.isArray(data) ? data : (Array.isArray(data?.['@graph']) ? data['@graph'] : [data]);
    for (const node of nodes) {
      const img = node?.image;
      if (!img) continue;
      if (typeof img === 'string') jsonLdImage = img;
      else if (img.url) jsonLdImage = img.url;
      else if (Array.isArray(img) && img[0]) jsonLdImage = typeof img[0] === 'string' ? img[0] : (img[0]?.url ?? null);
      if (jsonLdImage) break;
    }
  });
  if (jsonLdImage) return jsonLdImage;

  return (
    $('meta[property="og:image"]').attr('content')
    ?? $('meta[name="twitter:image"]').attr('content')
    ?? null
  );
}

// A live dry run of db/backfill-wikidata-images.js turned up real false
// positives from coordinate proximity alone: in dense areas (NYC gallery
// districts especially), a small radius around a venue routinely also
// contains an unrelated place that happens to satisfy the same category
// filter — e.g. "17 Frost Gallery" matched to "Private Sonsire Triangle",
// "National Museum of Mathematics" matched to "Madison Square Park".
// Proximity alone is necessary but not sufficient; requiring the venue's
// own name to share a real word with the candidate match's name (same
// principle as enrichVenue.js's own relevance check, a few lines up) catches
// essentially all of these in practice while still passing genuine hits.
// Generic category/geography words are stopworded out specifically because
// they're exactly the words a *wrong* match in the same category or
// neighborhood would also share. Shared by every proximity/name-based
// backfill script (currently db/backfill-wikidata-images.js and
// db/backfill-google-places-website.js) rather than duplicated per script.
const NAME_MATCH_STOPWORDS = new Set([
  'the', 'and', 'for', 'new', 'york',
  'museum', 'museums', 'gallery', 'galleries', 'park', 'parks', 'garden', 'gardens',
  'library', 'libraries', 'center', 'centre', 'house', 'art', 'arts', 'collection',
  'contemporary', 'fine', 'historical', 'society', 'institute', 'performing',
  'street', 'square', 'avenue', 'plaza', 'circle', 'road', 'boulevard', 'drive', 'place',
]);
const NAME_MATCH_MIN_WORD_LENGTH = 3;

function nameMatchSignificantWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= NAME_MATCH_MIN_WORD_LENGTH && !NAME_MATCH_STOPWORDS.has(w));
}

/**
 * True when two names share at least one distinctive (non-generic, non-
 * geography) word — the gate every proximity/name-based match in this
 * codebase runs before trusting a third-party result. Fails closed when
 * `ourName` has no distinctive word to check at all: unlike enrichVenue.js's
 * own relevance check (which trusts a venue's *own* website by default),
 * there's no prior trust to fall back on here — the only signal tying this
 * venue to the candidate match in the first place (coordinates, a fuzzy
 * text-search result) is comparatively weak, so an unverifiable name should
 * not be waved through.
 *
 * Known residual risk, confirmed live, not fully closed by the stopword
 * list: a name whose only non-generic word is its own town/neighborhood
 * (e.g. "Plymouth Historical Museum") can still match an unrelated place in
 * the same town sharing just that word (e.g. "Plymouth Community Veterans
 * Park") — there's no bounded, reusable list of every town name across this
 * app's markets to stopword against the way street/square/etc above could
 * be. Rare in practice but real — every caller of this function should
 * treat its own matches as dry-run-reviewable, not silently auto-applied.
 */
export function looksLikeSameVenue(ourName, candidateName) {
  const wanted = nameMatchSignificantWords(ourName);
  if (!wanted.length) return false;
  const found = new Set(nameMatchSignificantWords(candidateName));
  return wanted.some((w) => found.has(w));
}
