// Shared helpers for exhibition rows (event_kind = 'exhibition') — used by
// the genericurl exhibition path (scrapers/genericurl/), its detail-page
// enrichment step, and dedicated listing scrapers (scrapers/galleriesnow.js).
//
// Exhibitions differ from one-off events in three ways that matter here:
//   1. They're dated by DAY, not by instant ("Nov 6, 2026 – Jan 23, 2027").
//      A bare "2026-11-06" passed to `new Date()` is UTC midnight, which is
//      the previous evening in New York/Detroit — so day-only dates are
//      pinned to local midnight (start) / 23:59 local (end) in the market's
//      own timezone instead.
//   2. Listings often print only a closing date ("Through May 10, 2027").
//      The start is then the day the show was first seen — see
//      firstSeenStart() — which stays stable across runs because
//      events.source_url (the per-show detail URL) is the insert conflict
//      key, so the first stored start_time is never overwritten.
//   3. Museum and gallery listings mix in other cities (Pace, Zwirner, and
//      Gagosian list London/Paris/Seoul shows on the same page), so rows are
//      filtered to the source's own market by their location text.

import { getMarket } from '../../config/markets.js';
import { toUtcIso } from '../utils.js';

const MONTH_IDX = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// Offset (minutes east of UTC) of `timeZone` at the given UTC instant.
function tzOffsetMinutes(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t) => Number(parts.find(p => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - utcMs) / 60000);
}

/** Wall-clock time in `timeZone` → ISO string (UTC). month is 0-based. */
export function zonedISO(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month, day, hour, minute, 0);
  const offset = tzOffsetMinutes(guess, timeZone);
  let ms = guess - offset * 60000;
  // Re-check once in case the guess landed across a DST boundary.
  const offset2 = tzOffsetMinutes(ms, timeZone);
  if (offset2 !== offset) ms = guess - offset2 * 60000;
  const d = new Date(ms);
  return isNaN(d) ? null : d.toISOString();
}

/** Today's date (YYYY-MM-DD) in `timeZone`. */
export function todayInZone(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function ymd(value) {
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? { year: +m[1], month: +m[2] - 1, day: +m[3] } : null;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes an exhibition boundary to an ISO instant. Day-only values
 * ("2026-11-06") become local midnight (edge 'start') or 23:59 local (edge
 * 'end'); values that already carry a time are passed through unchanged.
 */
export function exhibitionBoundaryISO(value, edge, timeZone) {
  if (!value) return null;
  const s = String(value).trim();
  if (DATE_ONLY_RE.test(s)) {
    const p = ymd(s);
    return edge === 'end'
      ? zonedISO(p.year, p.month, p.day, 23, 59, timeZone)
      : zonedISO(p.year, p.month, p.day, 0, 0, timeZone);
  }
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString();
}

/**
 * An LLM-extracted wall-clock time ("2026-12-02T12:00:00", no offset) as a
 * real instant in `timeZone`, via the same toUtcIso() that
 * normalizeEventTimes() applies in runner.js/insertEvent — done earlier
 * here so validate.js scores the row with its real timezone. Date-only
 * values become local midnight; values with an offset/Z pass through.
 */
export function localDateTimeISO(value, timeZone) {
  if (!value) return null;
  const s = String(value).trim();
  if (DATE_ONLY_RE.test(s)) return exhibitionBoundaryISO(s, 'start', timeZone);
  return toUtcIso(s, timeZone);
}

/** Local midnight today — the start of a show seen with no opening date. */
export function firstSeenStart(timeZone, now = new Date()) {
  return exhibitionBoundaryISO(todayInZone(timeZone, now), 'start', timeZone);
}

function monthIndex(word) {
  return word ? MONTH_IDX[word.slice(0, 3).toLowerCase()] : undefined;
}

// "November 6, 2026 – January 23, 2027" | "Nov 6 – Jan 23, 2027" |
// "Oct 10, 2026–May 10, 2027" | "Nov 6–23, 2026" (month-first)
const MONTH_FIRST_RANGE_RE =
  /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\s*(?:[–—-]|to|through|until)\s*(?:([A-Za-z]{3,9})\.?\s+)?(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;

// "Fri 13 Nov 2026 - Sat 9 Jan 2027" | "Fri 30 Oct - Sat 19 Dec 2026" |
// "Wed 2 - Mon 7 Dec 2026" (day-first, optional weekday prefixes)
const DAY_FIRST_RANGE_RE =
  /\b(?:[A-Za-z]{3,9}\.?\s+)?(\d{1,2})(?:\s+([A-Za-z]{3,9})\.?)?(?:\s+(\d{4}))?\s*[–—-]\s*(?:[A-Za-z]{3,9}\.?\s+)?(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})\b/gi;

function isoDate(year, month, day) {
  if (month === undefined || !year || !day || day > 31) return null;
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function buildRange(sYear, sMon, sDay, eYear, eMon, eDay) {
  if (eMon === undefined) return null;
  const startMonth = sMon ?? eMon;
  if (startMonth === undefined) return null;
  // A start with no year of its own borrows the end's, minus one if that
  // would put the start after the end ("Nov 6 – Jan 23, 2027").
  let startYear = sYear ?? eYear;
  if (!sYear && (startMonth > eMon || (startMonth === eMon && sDay > eDay))) startYear = eYear - 1;
  const start = isoDate(startYear, startMonth, sDay);
  const end = isoDate(eYear, eMon, eDay);
  if (!start || !end || start > end) return null;
  return { start, end };
}

/**
 * Every exhibition-style date range found in free text, as day-only
 * { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } pairs, in text order.
 */
export function findDateRanges(text) {
  const out = [];
  const src = String(text ?? '');
  for (const m of src.matchAll(MONTH_FIRST_RANGE_RE)) {
    const sMon = monthIndex(m[1]);
    const eMon = m[4] ? monthIndex(m[4]) : sMon;
    if (sMon === undefined || eMon === undefined) continue;
    const r = buildRange(m[3] ? +m[3] : null, sMon, +m[2], +m[6], eMon, +m[5]);
    if (r) out.push({ ...r, index: m.index });
  }
  for (const m of src.matchAll(DAY_FIRST_RANGE_RE)) {
    const eMon = monthIndex(m[5]);
    if (eMon === undefined) continue;
    const sMon = m[2] ? monthIndex(m[2]) : eMon;
    if (m[2] && sMon === undefined) continue;
    const r = buildRange(m[3] ? +m[3] : null, sMon, +m[1], +m[6], eMon, +m[4]);
    if (r) out.push({ ...r, index: m.index });
  }
  return out.sort((a, b) => a.index - b.index).map(({ start, end }) => ({ start, end }));
}

/** First date range in `text`, or null. */
export function parseDateRangeText(text) {
  return findDateRanges(text)[0] ?? null;
}

// Market filter for a row's free-text location. Museum and gallery
// listings mix in other cities (Pace/Zwirner/Gagosian list London, Paris,
// Seoul shows on the same page), but most location text on a single
// venue's own page is a building, floor, or gallery name ("Cooper Hewitt",
// "Floor 5", "Main Gallery") with no city at all — rejecting anything that
// doesn't positively name the market dropped every show at Cooper Hewitt in
// the first dry run. So: reject only text that names somewhere ELSE and
// doesn't also name this market; keep everything else (it inherits the
// source's own venue).
const MARKET_LOCATION_RE = {
  nyc: /\b(new york|nyc|manhattan|brooklyn|queens|bronx|staten island|harlem|chelsea|soho|tribeca|long island city|ny\s*\d{5}|,\s*ny\b)/i,
  'metro-detroit': /\b(detroit|michigan|ann arbor|bloomfield|birmingham|ferndale|royal oak|dearborn|hamtramck|pontiac|troy|grosse pointe|ypsilanti|mi\s*\d{5}|,\s*mi\b)/i,
};

const ELSEWHERE_RE = /\b(london|paris|berlin|hong kong|seoul|tokyo|kyoto|osaka|shanghai|beijing|taipei|singapore|dubai|abu dhabi|doha|mumbai|delhi|sydney|melbourne|geneva|zurich|z\u00fcrich|basel|gstaad|st\.? moritz|milan|rome|venice|naples|florence|athens|madrid|barcelona|bilbao|lisbon|brussels|antwerp|amsterdam|vienna|copenhagen|stockholm|oslo|monaco|munich|cologne|d\u00fcsseldorf|hamburg|frankfurt|arles|mexico city|s\u00e3o paulo|sao paulo|buenos aires|toronto|montreal|vancouver|los angeles|beverly hills|west hollywood|san francisco|chicago|miami|palm beach|aspen|houston|dallas|seattle|boston|philadelphia|washington,? d\.?c|santa fe|marfa|beacon|hudson,? ny|east hampton|southampton|bridgehampton|new jersey|connecticut|online|virtual)\b/i;

const OTHER_STATE_RE = /,\s*(?!NY\b|MI\b)(A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMV]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\s*\d{5}\b/;

export function isInMarket(locationText, marketSlug) {
  const text = String(locationText ?? '').trim();
  if (!text) return true;
  const own = MARKET_LOCATION_RE[marketSlug];
  if (own?.test(text)) return true;
  // The other market's own place names count as "elsewhere" too.
  const otherMarkets = Object.entries(MARKET_LOCATION_RE).filter(([slug]) => slug !== marketSlug);
  if (otherMarkets.some(([, re]) => re.test(text))) return false;
  if (OTHER_STATE_RE.test(text)) return false;
  return !ELSEWHERE_RE.test(text);
}

/** True when text looks like a street address (leading house number). */
export function looksLikeStreetAddress(text) {
  return /^\s*\d{1,5}[A-Za-z]?\s+\S+/.test(String(text ?? ''));
}

export function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Stable per-item URL for a row extracted from a multi-item listing page
 * with no per-item link of its own. Every row from one page would otherwise
 * share the page URL, and insert_event's ON CONFLICT (source_url) would
 * keep only the first.
 */
export function syntheticItemUrl(pageUrl, title, dateHint) {
  const base = String(pageUrl).split('#')[0];
  // A day ('2026-12-02') for exhibitions; day + time ('2026-12-02T17:00')
  // for events, so two same-day occurrences of one recurring tour that
  // share a detail page stay distinct.
  const date = String(dateHint ?? '').slice(0, 16).replace(/:/g, '');
  return `${base}#${slugify(title)}${date ? `-${date}` : ''}`;
}

export function marketTimezone(marketSlug) {
  return getMarket(marketSlug)?.timezone ?? 'America/New_York';
}
