const NY_TIME_ZONE = 'America/New_York';

// A handful of scraped sources (nycgovparks, some Eventbrite listings) stamp
// an event as 00:00:00 UTC → 23:59:59 UTC the same or a following day to
// mean "date only, no specific time" rather than a real midnight start —
// detect that pattern and label it "All day" instead of a misleading
// literal time.
export function isAllDay(startTime: string, endTime: string | null): boolean {
  const start = new Date(startTime);
  if (start.getUTCHours() !== 0 || start.getUTCMinutes() !== 0) return false;
  if (!endTime) return false;
  const end = new Date(endTime);
  return end.getUTCHours() === 23 && end.getUTCMinutes() >= 55;
}

function formatShortDate(date: Date, now: Date): string {
  const sameYear =
    new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: NY_TIME_ZONE }).format(date) ===
    new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: NY_TIME_ZONE }).format(now);
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: NY_TIME_ZONE,
  }).format(date);
}

/** An exhibition that has opened and not yet closed. */
export function isOnView(
  event: { kind?: string | null; event_kind?: string | null; startTime?: string; start_time?: string; endTime?: string | null; end_time?: string | null },
  now: Date = new Date()
): boolean {
  const kind = event.kind ?? event.event_kind;
  const start = event.startTime ?? event.start_time;
  const end = event.endTime ?? event.end_time;
  if (kind !== 'exhibition' || !start || !end) return false;
  return new Date(start) <= now && new Date(end) >= now;
}

// Exhibitions are dated by day, not by clock time (start = opening day at
// local midnight, end = closing day at 23:59 — see
// data/ingestion/scrapers/lib/exhibitions.js), so the event formatter's
// "Wed, Sep 10 · 12:00 AM – 11:59 PM" would be meaningless. Instead:
//   on view now  → "On view through Jan 23"
//   opens later  → "Opens Jan 30 · through Mar 14"
export function formatExhibitionDates(startTime: string, endTime: string | null, now: Date = new Date()): string {
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : null;
  if (start > now) {
    const opens = `Opens ${formatShortDate(start, now)}`;
    return end ? `${opens} · through ${formatShortDate(end, now)}` : opens;
  }
  return end ? `On view through ${formatShortDate(end, now)}` : 'On view';
}

export function formatEventDateTime(startTime: string, endTime: string | null, kind?: string | null): string {
  if (kind === 'exhibition') return formatExhibitionDates(startTime, endTime);

  if (isAllDay(startTime, endTime)) {
    const start = new Date(startTime);
    const end = new Date(endTime as string);
    const dateFmt: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' };
    const startDate = new Intl.DateTimeFormat('en-US', dateFmt).format(start);
    const endDate = new Intl.DateTimeFormat('en-US', dateFmt).format(end);
    return startDate === endDate ? `${startDate} · All day` : `${startDate} – ${endDate} · All day`;
  }

  const dateFmt: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', timeZone: NY_TIME_ZONE };
  const timeFmt: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone: NY_TIME_ZONE };

  const start = new Date(startTime);
  const date = new Intl.DateTimeFormat('en-US', dateFmt).format(start);
  const startTimeLabel = new Intl.DateTimeFormat('en-US', timeFmt).format(start);

  if (!endTime) return `${date} · ${startTimeLabel}`;

  const end = new Date(endTime);
  const endTimeLabel = new Intl.DateTimeFormat('en-US', timeFmt).format(end);
  return `${date} · ${startTimeLabel} – ${endTimeLabel}`;
}

export function formatPrice(priceText: string | null, isFree: boolean): string {
  if (isFree) return 'Free';
  if (!priceText || priceText === '0') return 'See website';
  return priceText;
}

// Matches bare 24-hour HH:MM tokens (e.g. the "13:00"/"18:00" in "We-Su
// 13:00-18:00") without touching day-range tokens like "We-Su" or "PH".
const TIME_TOKEN = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;

function to12Hour(hh: string, mm: string): string {
  const h = Number(hh);
  const period = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${period}`;
}

// venue_opening_hours is free text scraped from OSM (usually OSM
// opening_hours syntax, e.g. "We-Su 13:00-18:00") — this is a best-effort
// passthrough, not a full opening_hours parser. Tidies the semicolon
// separators used to join multiple day-ranges, and converts 24-hour time
// tokens to 12-hour AM/PM (this app displays times in 12-hour form
// everywhere else — see formatEventDateTime — so raw military time here
// would be inconsistent).
export function formatVenueHours(openingHours: string | null): string | null {
  if (!openingHours) return null;
  return openingHours.replace(/;\s*/g, '  ·  ').replace(TIME_TOKEN, (_match, hh, mm) => to12Hour(hh, mm));
}

// venue_opening_hours arrives as one free-text string with day-ranges already
// joined by " · " (see formatVenueHours above) — this just re-splits that
// back into rows for a panel list. Returns [] (not [''] / not the raw
// string) when there's nothing to show, so callers can render a single
// "Not listed" fallback instead of an empty list item.
export function splitVenueHoursRows(openingHours: string | null): string[] {
  const formatted = formatVenueHours(openingHours);
  if (!formatted) return [];
  return formatted
    .split('·')
    .map((line) => line.trim())
    .filter(Boolean);
}

// Picks CTA copy for an event's primary action button based on what's
// actually known about it, rather than the generic "Website" label every
// event got before — "Buy Tickets" implies a real purchase flow, so it's
// reserved for a genuine ticket_url on a paid event.
export function getEventCtaLabel(event: { ticketUrl: string | null; isFree: boolean; ctaLabel?: string | null }): string {
  // Organizer-chosen label ("Get on the list") wins when set.
  if (event.ctaLabel) return event.ctaLabel;
  if (event.ticketUrl && !event.isFree) return 'Buy Tickets';
  if (event.ticketUrl && event.isFree) return 'RSVP';
  return 'View Event';
}

export function getCurrentWeekdayLabel(): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: NY_TIME_ZONE }).format(new Date());
}

export function buildDirectionsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

const RELATIVE_TIME_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 60 * 60 * 24 * 365],
  ['month', 60 * 60 * 24 * 30],
  ['week', 60 * 60 * 24 * 7],
  ['day', 60 * 60 * 24],
  ['hour', 60 * 60],
  ['minute', 60],
];

const relativeTimeFormatter = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });

// No "time ago" formatter existed anywhere in this codebase before photo
// likes/comments needed one — the existing reviews UI shows a plain
// toLocaleDateString() instead. Intl.RelativeTimeFormat is native (no new
// dependency); "just now" covers anything under a minute since
// RelativeTimeFormat has no unit smaller than 'second' that reads naturally
// for that case.
export function formatRelativeTime(isoString: string): string {
  const diffSeconds = Math.round((new Date(isoString).getTime() - Date.now()) / 1000);
  const absSeconds = Math.abs(diffSeconds);

  if (absSeconds < 60) return 'just now';

  for (const [unit, unitSeconds] of RELATIVE_TIME_UNITS) {
    if (absSeconds >= unitSeconds) {
      return relativeTimeFormatter.format(Math.round(diffSeconds / unitSeconds), unit);
    }
  }

  return relativeTimeFormatter.format(Math.round(diffSeconds / 60), 'minute');
}
