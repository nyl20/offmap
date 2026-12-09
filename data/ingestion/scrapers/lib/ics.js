// Minimal iCalendar (RFC 5545) reader for public calendar feeds — a Google
// Calendar's public basic.ics, or any venue's .ics export. No dependency:
// handles exactly what those feeds use in practice (verified on the Detroit
// Literary Calendar's public Google feed, 2026-12-06: 650 VEVENTs, 63 with
// RRULE, 50 RECURRENCE-ID overrides, EXDATEs):
//
//   - line unfolding, TEXT unescaping (\, \; \n)
//   - DTSTART/DTEND/DURATION as UTC (…Z), TZID-local, floating, or all-day
//   - RRULE FREQ=DAILY|WEEKLY|MONTHLY (+ YEARLY on the start's month/day)
//     with INTERVAL, COUNT, UNTIL, BYDAY (incl. ordinals like 1TU, -1FR),
//     BYMONTHDAY; EXDATE; RECURRENCE-ID overrides; STATUS:CANCELLED
//
// Occurrences are expanded in local wall-clock time (so a 7pm weekly event
// stays 7pm across DST) and returned as naive local datetimes plus their
// timezone — the same shape every other scraper hands runner.js, whose
// normalizeEventTimes() pins them to UTC.

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MAX_ITERATIONS = 5000;

function unfold(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
}

function unescapeText(value) {
  return String(value ?? '')
    .replace(/\\n/gi, '\n')
    .replace(/\\([,;\\])/g, '$1')
    .trim();
}

// "DTSTART;TZID=America/Detroit:20261210T190000" → { name, params, value }
function parseLine(line) {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  if (colon === -1) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const [name, ...paramParts] = head.split(';');
  const params = {};
  for (const p of paramParts) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value };
}

// Local wall-clock parts of a UTC instant in a timezone.
function utcToLocalParts(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(p => [p.type, p.value]));
  return { y: +parts.year, m: +parts.month, d: +parts.day, hh: +parts.hour, mm: +parts.minute, ss: +parts.second };
}

/**
 * A date-time property → { y, m, d, hh, mm, ss, allDay } in the calendar's
 * local wall clock (UTC values are converted into `calendarTz`).
 */
function parseDateValue(prop, calendarTz) {
  if (!prop) return null;
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(prop.value.trim());
  if (!m) return null;
  if (m[4] == null || prop.params.VALUE === 'DATE') return { y: +m[1], m: +m[2], d: +m[3], hh: 0, mm: 0, ss: 0, allDay: true };
  if (m[7]) {
    const instant = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    return { ...utcToLocalParts(instant, calendarTz), allDay: false };
  }
  // TZID-local or floating: kept as wall-clock. A TZID different from the
  // calendar's is rare in these feeds; its wall clock is converted below.
  const local = { y: +m[1], m: +m[2], d: +m[3], hh: +m[4], mm: +m[5], ss: +m[6], allDay: false };
  if (prop.params.TZID && prop.params.TZID !== calendarTz) {
    const asUtc = wallClockToUtc(local, prop.params.TZID);
    if (asUtc) return { ...utcToLocalParts(asUtc, calendarTz), allDay: false };
  }
  return local;
}

// Wall clock in `timeZone` → UTC Date (two-pass offset correction).
function wallClockToUtc(p, timeZone) {
  try {
    let guess = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
    for (let i = 0; i < 2; i++) {
      const seen = utcToLocalParts(new Date(guess), timeZone);
      const seenMs = Date.UTC(seen.y, seen.m - 1, seen.d, seen.hh, seen.mm, seen.ss);
      guess += Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - seenMs;
    }
    return new Date(guess);
  } catch {
    return null;
  }
}

const pad = n => String(n).padStart(2, '0');
// Day-precision key for comparisons / EXDATE / RECURRENCE-ID matching.
const dayKey = p => `${p.y}${pad(p.m)}${pad(p.d)}`;
export const toNaiveIso = p => (p.allDay ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}`);

function addDays(p, n) {
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return { ...p, y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
const weekday = p => new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function parseDuration(value) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value ?? '').trim());
  if (!m) return null;
  return ((+(m[1] ?? 0) * 7 + +(m[2] ?? 0)) * 86400 + +(m[3] ?? 0) * 3600 + +(m[4] ?? 0) * 60 + +(m[5] ?? 0)) * 1000;
}

function parseRRule(value) {
  const rule = {};
  for (const part of String(value ?? '').split(';')) {
    const [k, v] = part.split('=');
    if (k && v != null) rule[k.toUpperCase()] = v;
  }
  return rule;
}

// The nth (1-based; negative = from the end) given weekday of a month.
function nthWeekdayOfMonth(y, m, dow, n) {
  if (n > 0) {
    const first = weekday({ y, m, d: 1 });
    const d = 1 + ((dow - first + 7) % 7) + (n - 1) * 7;
    return d <= daysInMonth(y, m) ? d : null;
  }
  const last = daysInMonth(y, m);
  const lastDow = weekday({ y, m, d: last });
  const d = last - ((lastDow - dow + 7) % 7) + (n + 1) * 7;
  return d >= 1 ? d : null;
}

/**
 * Expands one VEVENT's start into local wall-clock occurrence starts,
 * honoring COUNT from the series start, UNTIL, and EXDATE, and returns only
 * those within [windowStart, windowEnd] (day keys, inclusive).
 */
function expand(start, rule, exdates, windowStartKey, windowEndKey) {
  if (!rule) return dayKey(start) >= windowStartKey && dayKey(start) <= windowEndKey ? [start] : [];
  const freq = rule.FREQ;
  const interval = Math.max(1, +(rule.INTERVAL ?? 1));
  const count = rule.COUNT ? +rule.COUNT : null;
  const untilKey = rule.UNTIL ? rule.UNTIL.slice(0, 8) : null;
  const byDay = rule.BYDAY ? rule.BYDAY.split(',').map(s => {
    const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(s.trim());
    return m ? { n: m[1] ? +m[1] : null, dow: DAY_CODES.indexOf(m[2]) } : null;
  }).filter(Boolean) : null;
  const byMonthDay = rule.BYMONTHDAY ? rule.BYMONTHDAY.split(',').map(Number) : null;

  const out = [];
  let produced = 0;
  const consider = occ => {
    const k = dayKey(occ);
    if (k < dayKey(start)) return true;
    if (untilKey && k > untilKey) return false;
    if (k > windowEndKey) return false;
    produced++;
    if (count && produced > count) return false;
    if (k >= windowStartKey && !exdates.has(k)) out.push(occ);
    return true;
  };

  for (let i = 0, cursor = { ...start }; i < MAX_ITERATIONS; i++) {
    let candidates;
    if (freq === 'DAILY') {
      candidates = [cursor];
    } else if (freq === 'WEEKLY') {
      const days = byDay?.length ? byDay.map(b => b.dow) : [weekday(start)];
      const weekStart = addDays(cursor, -weekday(cursor)); // Sunday of this week
      candidates = [...new Set(days)].sort((a, b) => a - b).map(dow => ({ ...addDays(weekStart, dow), hh: start.hh, mm: start.mm, ss: start.ss, allDay: start.allDay }));
    } else if (freq === 'MONTHLY') {
      const { y, m } = cursor;
      let days;
      if (byDay?.length) days = byDay.map(b => (b.n != null ? nthWeekdayOfMonth(y, m, b.dow, b.n) : null)).filter(Boolean);
      else if (byMonthDay?.length) days = byMonthDay.map(d => (d > 0 ? d : daysInMonth(y, m) + d + 1)).filter(d => d >= 1 && d <= daysInMonth(y, m));
      else days = start.d <= daysInMonth(y, m) ? [start.d] : [];
      candidates = [...new Set(days)].sort((a, b) => a - b).map(d => ({ ...start, y, m, d }));
    } else if (freq === 'YEARLY') {
      candidates = start.d <= daysInMonth(cursor.y, start.m) ? [{ ...start, y: cursor.y }] : [];
    } else {
      return out; // unsupported (e.g. HOURLY) — skip rather than guess
    }

    for (const occ of candidates) {
      if (!consider(occ)) return out;
    }

    if (freq === 'DAILY') cursor = addDays(cursor, interval);
    else if (freq === 'WEEKLY') cursor = addDays(cursor, 7 * interval);
    else if (freq === 'MONTHLY') {
      const mi = cursor.m - 1 + interval;
      cursor = { ...cursor, y: cursor.y + Math.floor(mi / 12), m: (mi % 12) + 1, d: 1 };
    } else cursor = { ...cursor, y: cursor.y + interval };
  }
  return out;
}

/**
 * Parses an .ics feed into event occurrences within [now - pastDays,
 * now + futureDays] (by local date).
 * @returns {{ calendarName, timezone, events: Array<{ uid, title, description, location, url, start, end, allDay, timezone }> }}
 */
export function parseIcs(text, { now = new Date(), pastDays = 1, futureDays = 60, defaultTimezone = 'America/New_York' } = {}) {
  const lines = unfold(text).split('\n');
  const calProps = {};
  const vevents = [];
  let current = null;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === 'BEGIN:VEVENT') { current = {}; continue; }
    if (line === 'END:VEVENT') { if (current) vevents.push(current); current = null; continue; }
    const prop = parseLine(line);
    if (!prop) continue;
    if (current) {
      if (prop.name === 'EXDATE') (current.EXDATE ??= []).push(prop);
      else current[prop.name] = prop;
    } else if (!calProps[prop.name]) {
      calProps[prop.name] = prop;
    }
  }

  const tz = calProps['X-WR-TIMEZONE']?.value?.trim() || defaultTimezone;
  const today = utcToLocalParts(now, tz);
  const windowStartKey = dayKey(addDays(today, -pastDays));
  const windowEndKey = dayKey(addDays(today, futureDays));

  // RECURRENCE-ID overrides: uid → (original occurrence day key → VEVENT)
  const overrides = new Map();
  for (const ev of vevents) {
    if (!ev['RECURRENCE-ID'] || !ev.UID) continue;
    const rid = parseDateValue(ev['RECURRENCE-ID'], tz);
    if (!rid) continue;
    const uid = ev.UID.value;
    if (!overrides.has(uid)) overrides.set(uid, new Map());
    overrides.get(uid).set(dayKey(rid), ev);
  }

  const out = [];
  const emit = (ev, start) => {
    if (ev.STATUS?.value?.toUpperCase() === 'CANCELLED') return;
    const seriesStart = parseDateValue(ev.DTSTART, tz);
    const seriesEnd = parseDateValue(ev.DTEND, tz);
    let end = null;
    if (seriesStart && seriesEnd && !start.allDay) {
      const durationMs = Date.UTC(seriesEnd.y, seriesEnd.m - 1, seriesEnd.d, seriesEnd.hh, seriesEnd.mm, seriesEnd.ss)
        - Date.UTC(seriesStart.y, seriesStart.m - 1, seriesStart.d, seriesStart.hh, seriesStart.mm, seriesStart.ss);
      if (durationMs > 0) {
        const e = new Date(Date.UTC(start.y, start.m - 1, start.d, start.hh, start.mm, start.ss) + durationMs);
        end = { y: e.getUTCFullYear(), m: e.getUTCMonth() + 1, d: e.getUTCDate(), hh: e.getUTCHours(), mm: e.getUTCMinutes(), ss: e.getUTCSeconds(), allDay: false };
      }
    } else if (ev.DURATION && !start.allDay) {
      const ms = parseDuration(ev.DURATION.value);
      if (ms) {
        const e = new Date(Date.UTC(start.y, start.m - 1, start.d, start.hh, start.mm, start.ss) + ms);
        end = { y: e.getUTCFullYear(), m: e.getUTCMonth() + 1, d: e.getUTCDate(), hh: e.getUTCHours(), mm: e.getUTCMinutes(), ss: e.getUTCSeconds(), allDay: false };
      }
    }
    out.push({
      uid: ev.UID?.value ?? null,
      title: unescapeText(ev.SUMMARY?.value),
      description: unescapeText(ev.DESCRIPTION?.value) || null,
      location: unescapeText(ev.LOCATION?.value) || null,
      url: ev.URL?.value?.trim() || null,
      start: toNaiveIso(start),
      end: end ? toNaiveIso(end) : null,
      allDay: start.allDay,
      timezone: tz,
    });
  };

  for (const ev of vevents) {
    if (ev['RECURRENCE-ID']) continue; // emitted through its series below
    const start = parseDateValue(ev.DTSTART, tz);
    if (!start) continue;
    const rule = ev.RRULE ? parseRRule(ev.RRULE.value) : null;
    const exdates = new Set();
    for (const ex of ev.EXDATE ?? []) {
      for (const v of ex.value.split(',')) {
        const p = parseDateValue({ value: v, params: ex.params }, tz);
        if (p) exdates.add(dayKey(p));
      }
    }
    const series = overrides.get(ev.UID?.value);
    for (const occ of expand(start, rule, exdates, windowStartKey, windowEndKey)) {
      const override = series?.get(dayKey(occ));
      if (override) {
        const moved = parseDateValue(override.DTSTART, tz);
        if (moved && dayKey(moved) >= windowStartKey && dayKey(moved) <= windowEndKey) emit(override, moved);
        series.delete(dayKey(occ));
      } else {
        emit(ev, occ);
      }
    }
  }
  // Overrides whose original slot fell outside the window but were moved into it.
  for (const series of overrides.values()) {
    for (const override of series.values()) {
      const moved = parseDateValue(override.DTSTART, tz);
      if (moved && dayKey(moved) >= windowStartKey && dayKey(moved) <= windowEndKey && !out.some(o => o.uid === override.UID?.value && o.start === toNaiveIso(moved))) {
        emit(override, moved);
      }
    }
  }

  return { calendarName: unescapeText(calProps['X-WR-CALNAME']?.value) || null, timezone: tz, events: out };
}
