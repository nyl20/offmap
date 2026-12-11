import { isAllDay } from './format';
import { zonedLocalToUtcIso } from './organizers';

// "When" — the time filter shared by Home, Discover and Saved's calendar.
// Pure and time-zone aware (always the market's zone, never the browser's),
// with no date library. Times are epoch ms internally; day keys are
// "YYYY-MM-DD" in the market's zone.

export type WhenPreset = 'any' | 'now' | 'today' | 'tonight' | 'tomorrow' | 'weekend' | 'week' | 'dates';
export type TimeOfDay = 'morning' | 'afternoon' | 'evening' | 'late';

export type WhenFilter = {
  preset: WhenPreset;
  /** 'dates' only: first and last day (inclusive), "YYYY-MM-DD". */
  from?: string;
  to?: string;
  /** Optional time-of-day buckets; empty / absent = any time of day. */
  tod?: TimeOfDay[];
};

export type TimeWindow = { start: number; end: number };

export const ANY_TIME: WhenFilter = { preset: 'any' };

export const WHEN_PRESETS: { key: Exclude<WhenPreset, 'any' | 'dates'>; label: string }[] = [
  { key: 'now', label: 'Now' },
  { key: 'today', label: 'Today' },
  { key: 'tonight', label: 'Tonight' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: 'weekend', label: 'This weekend' },
  { key: 'week', label: 'Next 7 days' },
];

export const TIME_OF_DAY: { key: TimeOfDay; label: string; hint: string }[] = [
  { key: 'morning', label: 'Morning', hint: 'before 12' },
  { key: 'afternoon', label: 'Afternoon', hint: '12–5' },
  { key: 'evening', label: 'Evening', hint: '5–9' },
  { key: 'late', label: 'Late', hint: 'after 9' },
];

/** Presets that already pin the time of day, so the buckets don't apply. */
export function whenAllowsTimeOfDay(filter: WhenFilter): boolean {
  return filter.preset !== 'now' && filter.preset !== 'tonight';
}

const HOUR_MS = 60 * 60 * 1000;
// Same "still going on" grace the DB uses when end_time is unknown
// (getEventsByVenueIds / refresh_venue_live_event_counts / nearby_events).
export const IN_PROGRESS_GRACE_MS = 3 * HOUR_MS;
// "Now" = going on now, or starting within this long.
const NOW_LOOKAHEAD_MS = 2 * HOUR_MS;
// "Tonight" runs 5pm → 4am; before 4am it still means the night in progress.
const EVENING_HOUR = 17;
const NIGHT_ENDS_HOUR = 4;
const ALL_DAY_START_HOUR = 6;
const OVERNIGHT_SPILL_MS = 6 * HOUR_MS;
// All-day rows are stamped 00:00Z–23:59Z (see isAllDay) and get re-anchored
// to local midnights here, which can land up to the zone's UTC offset later
// than the raw row (the end can land up to the offset later). Server-side
// windows start this much earlier so the rough DB filter never drops a row
// the exact client filter would keep.
const SERVER_PAD_MS = 6 * HOUR_MS;

// Minutes from local midnight. Late runs past midnight to 5am (1740 = 29:00).
const TOD_RANGES: Record<TimeOfDay, [number, number]> = {
  morning: [5 * 60, 12 * 60],
  afternoon: [12 * 60, 17 * 60],
  evening: [17 * 60, 21 * 60],
  late: [21 * 60, 29 * 60],
};

// ------------------------------------------------------------ day keys ---

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
const clockFormatters = new Map<string, Intl.DateTimeFormat>();

function dayFormatter(timeZone: string) {
  let f = dayFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(timeZone, f);
  }
  return f;
}

/** "YYYY-MM-DD" of an instant in `timeZone`. */
export function dayKey(at: Date | number | string, timeZone: string): string {
  return dayFormatter(timeZone).format(new Date(at));
}

function parseKey(key: string): [number, number, number] {
  const [y, m, d] = key.split('-').map(Number);
  return [y, m, d];
}

export function addDays(key: string, days: number): string {
  const [y, m, d] = parseKey(key);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(key: string): number {
  const [y, m, d] = parseKey(key);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Whole days from `a` to `b` (b − a). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = parseKey(a);
  const [by, bm, bd] = parseKey(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / (24 * HOUR_MS));
}

/** The instant `hour` o'clock on day `key` in `timeZone`; hours ≥ 24 roll
 * into the next day (28 = 4am the day after). DST-correct. */
export function zonedTime(key: string, hour: number, timeZone: string): number {
  const day = addDays(key, Math.floor(hour / 24));
  const h = String(hour % 24).padStart(2, '0');
  return Date.parse(zonedLocalToUtcIso(`${day}T${h}:00`, timeZone)!);
}

/** Minutes since local midnight. */
function localMinutes(ms: number, timeZone: string): number {
  let f = clockFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
    clockFormatters.set(timeZone, f);
  }
  const parts = f.formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

// ------------------------------------------------------------- windows ---

/** The span of time a filter covers, or null for "any time". An empty
 * window (start === end) means the chosen dates are already over. */
export function resolveWhenWindow(filter: WhenFilter, now: number, timeZone: string): TimeWindow | null {
  const today = dayKey(now, timeZone);
  const from = (start: number, end: number): TimeWindow => {
    const s = Math.max(now, start);
    return { start: s, end: Math.max(s, end) };
  };
  switch (filter.preset) {
    case 'any':
      return null;
    case 'now':
      return { start: now, end: now + NOW_LOOKAHEAD_MS };
    case 'today':
      return from(now, zonedTime(today, 24, timeZone));
    case 'tonight': {
      const base = localMinutes(now, timeZone) < NIGHT_ENDS_HOUR * 60 ? addDays(today, -1) : today;
      return from(zonedTime(base, EVENING_HOUR, timeZone), zonedTime(base, 24 + NIGHT_ENDS_HOUR, timeZone));
    }
    case 'tomorrow': {
      const day = addDays(today, 1);
      return from(zonedTime(day, 0, timeZone), zonedTime(day, 24, timeZone));
    }
    case 'weekend': {
      // Friday 5pm → Monday 00:00 — this weekend if we're in it, else the next.
      const wd = weekdayOf(today);
      const friday = wd === 5 || wd === 6 || wd === 0 ? addDays(today, -((wd + 2) % 7)) : addDays(today, 5 - wd);
      return from(zonedTime(friday, EVENING_HOUR, timeZone), zonedTime(addDays(friday, 3), 0, timeZone));
    }
    case 'week':
      return from(now, zonedTime(addDays(today, 7), 0, timeZone));
    case 'dates': {
      let a = filter.from ?? today;
      let b = filter.to ?? a;
      if (b < a) [a, b] = [b, a];
      return from(zonedTime(a, 0, timeZone), zonedTime(addDays(b, 1), 0, timeZone));
    }
  }
}

/** The window's last day. A window that only runs into the small hours
 * (Tonight ends 4am) belongs to the night it started, not the next day —
 * same overnight rule as eventDayKeys. */
function windowLastDay(window: TimeWindow, timeZone: string): string {
  return dayKey(Math.max(window.start, window.end - OVERNIGHT_SPILL_MS), timeZone);
}

/** Every day the window covers, as day keys (capped). */
export function windowDays(window: TimeWindow, timeZone: string, max = 62): string[] {
  if (window.end <= window.start) return [];
  const first = dayKey(window.start, timeZone);
  const last = windowLastDay(window, timeZone);
  const out: string[] = [];
  for (let key = first; key <= last && out.length < max; key = addDays(key, 1)) out.push(key);
  return out;
}

/** The rough window to send to the DB (it filters raw rows; the exact rule
 * runs client-side with eventMatchesWhen). */
export function serverWindow(window: TimeWindow): { startsAfter: string; endsBefore: string } {
  return {
    startsAfter: new Date(window.start - SERVER_PAD_MS).toISOString(),
    endsBefore: new Date(Math.max(window.end, window.start + 1)).toISOString(),
  };
}

// -------------------------------------------------------------- events ---

/** Either the DB row's or the app model's field names. */
export type TimedEvent = {
  start_time?: string;
  end_time?: string | null;
  event_kind?: string | null;
  startTime?: string;
  endTime?: string | null;
  kind?: string | null;
};

function fields(event: TimedEvent) {
  return {
    start: (event.startTime ?? event.start_time)!,
    end: event.endTime ?? event.end_time ?? null,
    kind: event.kind ?? event.event_kind ?? null,
  };
}

export function isExhibitionEvent(event: TimedEvent): boolean {
  return fields(event).kind === 'exhibition';
}

/** When an event is really going on: all-day rows re-anchored to local
 * midnights, unknown ends given the 3h grace, open-ended shows unbounded. */
export function eventInterval(event: TimedEvent, timeZone: string): TimeWindow & { allDay: boolean } {
  const { start, end, kind } = fields(event);
  if (end && isAllDay(start, end)) {
    // A daytime thing: from 6am, so "all day Saturday" isn't part of
    // Friday night's small hours.
    return {
      start: zonedTime(start.slice(0, 10), ALL_DAY_START_HOUR, timeZone),
      end: zonedTime(addDays(end.slice(0, 10), 1), 0, timeZone),
      allDay: true,
    };
  }
  const s = Date.parse(start);
  if (end) return { start: s, end: Math.max(s, Date.parse(end)), allDay: false };
  return { start: s, end: kind === 'exhibition' ? Infinity : s + IN_PROGRESS_GRACE_MS, allDay: false };
}

export function eventOverlapsWindow(event: TimedEvent, window: TimeWindow, timeZone: string): boolean {
  if (window.end <= window.start) return false;
  const iv = eventInterval(event, timeZone);
  return iv.start < window.end && iv.end > window.start;
}

/** Does the event run during any of the chosen parts of the day? */
export function matchesTimeOfDay(event: TimedEvent, tod: TimeOfDay[] | undefined, timeZone: string): boolean {
  if (!tod || tod.length === 0) return true;
  const iv = eventInterval(event, timeZone);
  // Shows and all-day happenings are daytime things.
  if (isExhibitionEvent(event) || iv.allDay) return tod.some((t) => t !== 'late');
  // Runs a day or more: on at every hour.
  if (iv.end - iv.start >= 24 * HOUR_MS) return true;
  let startMin = localMinutes(iv.start, timeZone);
  // Small hours belong to the night before.
  if (startMin < 5 * 60) startMin += 24 * 60;
  const hasRealEnd = fields(event).end != null;
  const endMin = hasRealEnd ? startMin + Math.max(1, Math.round((iv.end - iv.start) / 60000)) : startMin + 1;
  return tod.some((t) => {
    const [a, b] = TOD_RANGES[t];
    return startMin < b && endMin > a;
  });
}

export function eventMatchesWhen(
  event: TimedEvent,
  window: TimeWindow | null,
  tod: TimeOfDay[] | undefined,
  timeZone: string
): boolean {
  if (!window) return true;
  return eventOverlapsWindow(event, window, timeZone) && matchesTimeOfDay(event, tod, timeZone);
}

/** The day an event is listed under: its start, or the window's first day
 * if it was already going when the window opened. A late-night start past
 * the window's last day (1am in "Tonight") stays with that night. */
export function agendaDayKey(event: TimedEvent, window: TimeWindow | null, timeZone: string, now: number = Date.now()): string {
  const iv = eventInterval(event, timeZone);
  const key = dayKey(Math.max(iv.start, window?.start ?? now), timeZone);
  if (!window || window.end <= window.start) return key;
  const last = windowLastDay(window, timeZone);
  return key > last ? last : key;
}

/** The day keys an event is on during [fromKey, toKey], inclusive — one
 * for a gig, several for a festival or a show's run. */
export function eventDayKeys(event: TimedEvent, fromKey: string, toKey: string, timeZone: string, max = 62): string[] {
  const iv = eventInterval(event, timeZone);
  const first = dayKey(iv.start, timeZone);
  // A night out that runs to 3am belongs to the night it started, not to
  // the next day too — so the small hours don't count as another day.
  const tail = iv.allDay ? 1 : OVERNIGHT_SPILL_MS;
  const last = Number.isFinite(iv.end) ? dayKey(Math.max(iv.start, iv.end - tail), timeZone) : toKey;
  const out: string[] = [];
  for (let key = first < fromKey ? fromKey : first; key <= last && key <= toKey && out.length < max; key = addDays(key, 1)) {
    out.push(key);
  }
  return out;
}

// ------------------------------------------------------------ calendars ---

export const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Day keys for a month view: whole weeks (Sunday first) covering it. */
export function monthGridKeys(year: number, month0: number): { key: string; inMonth: boolean }[] {
  const first = new Date(Date.UTC(year, month0, 1)).toISOString().slice(0, 10);
  const daysInMonth = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  const lead = weekdayOf(first);
  const total = Math.ceil((lead + daysInMonth) / 7) * 7;
  const start = addDays(first, -lead);
  return Array.from({ length: total }, (_, i) => {
    const key = addDays(start, i);
    return { key, inMonth: i >= lead && i < lead + daysInMonth };
  });
}

/** The Sunday-first week containing `key`. */
export function weekKeys(key: string): string[] {
  const start = addDays(key, -weekdayOf(key));
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function keyParts(key: string): { year: number; month0: number; day: number } {
  const [y, m, d] = parseKey(key);
  return { year: y, month0: m - 1, day: d };
}

// -------------------------------------------------------------- labels ---

function keyToNoonUtc(key: string): Date {
  const [y, m, d] = parseKey(key);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/** "Sat, Dec 13" (or with `long`, "Saturday, Dec 13"). */
export function formatDayKey(key: string, opts: { long?: boolean; weekday?: boolean } = {}): string {
  return new Intl.DateTimeFormat('en-US', {
    ...(opts.weekday === false ? {} : { weekday: opts.long ? 'long' : 'short' }),
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(keyToNoonUtc(key));
}

/** "Today", "Tomorrow", or "Saturday, Dec 13". */
export function formatDayHeading(key: string, now: number, timeZone: string): string {
  const today = dayKey(now, timeZone);
  if (key === today) return 'Today';
  if (key === addDays(today, 1)) return 'Tomorrow';
  return formatDayKey(key, { long: true });
}

export function formatMonthLabel(year: number, month0: number): string {
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month0, 15))
  );
}

/** The pill's text: "Any time", "Tonight", "Sat, Dec 13 · Evening". */
export function whenLabel(filter: WhenFilter, now: number, timeZone: string): string {
  let base: string;
  if (filter.preset === 'any') base = 'Any time';
  else if (filter.preset === 'dates') {
    const today = dayKey(now, timeZone);
    const a = filter.from ?? today;
    const b = filter.to ?? a;
    const one = (key: string) =>
      key === today ? 'Today' : key === addDays(today, 1) ? 'Tomorrow' : formatDayKey(key);
    base = a === b ? one(a) : `${formatDayKey(a, { weekday: false })} – ${formatDayKey(b, { weekday: false })}`;
  } else base = WHEN_PRESETS.find((p) => p.key === filter.preset)?.label ?? 'Any time';
  const tod = whenAllowsTimeOfDay(filter) ? (filter.tod ?? []) : [];
  if (tod.length === 0 || tod.length === TIME_OF_DAY.length) return base;
  const names = TIME_OF_DAY.filter((t) => tod.includes(t.key)).map((t) => t.label);
  return `${base} · ${names.length <= 2 ? names.join(' & ') : `${names.length} times of day`}`;
}

export function isAnyTime(filter: WhenFilter | null | undefined): boolean {
  return !filter || filter.preset === 'any';
}

export function sameWhen(a: WhenFilter, b: WhenFilter): boolean {
  return (
    a.preset === b.preset &&
    (a.from ?? '') === (b.from ?? '') &&
    (a.to ?? '') === (b.to ?? '') &&
    [...(a.tod ?? [])].sort().join() === [...(b.tod ?? [])].sort().join()
  );
}

// ----------------------------------------------------------------- URL ---
// ?when=tonight · ?when=2026-12-13 · ?when=2026-12-13~2026-12-20, plus
// optional &tod=evening,late.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PRESET_KEYS = new Set<string>(WHEN_PRESETS.map((p) => p.key));
const TOD_KEYS = new Set<string>(TIME_OF_DAY.map((t) => t.key));

export function whenToParams(filter: WhenFilter): { when: string | null; tod: string | null } {
  if (filter.preset === 'any') return { when: null, tod: null };
  const when =
    filter.preset === 'dates'
      ? filter.to && filter.to !== filter.from
        ? `${filter.from}~${filter.to}`
        : (filter.from ?? null)
      : filter.preset;
  const tod = whenAllowsTimeOfDay(filter) && filter.tod?.length ? filter.tod.join(',') : null;
  return { when, tod };
}

export function whenFromParams(when: string | null, tod: string | null): WhenFilter | null {
  if (!when) return null;
  const todList = (tod ?? '')
    .split(',')
    .filter((t): t is TimeOfDay => TOD_KEYS.has(t));
  const withTod = (f: WhenFilter): WhenFilter => (todList.length ? { ...f, tod: todList } : f);
  if (PRESET_KEYS.has(when)) return withTod({ preset: when as WhenPreset });
  const [a, b] = when.split('~');
  if (!DAY_RE.test(a) || (b != null && !DAY_RE.test(b))) return null;
  return withTod({ preset: 'dates', from: a, to: b ?? a });
}

/** A saved filter that has gone stale (its dates are past) falls back to
 * "any time" rather than quietly showing nothing. */
export function freshWhen(filter: WhenFilter, now: number, timeZone: string): WhenFilter {
  if (filter.preset !== 'dates') return filter;
  const last = filter.to ?? filter.from;
  return last && last < dayKey(now, timeZone) ? ANY_TIME : filter;
}
