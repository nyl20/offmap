import type { SavedRouteRow, VenueRow } from '@offmap/db';
import { venuePrimaryCategory, type OffmapEvent } from '@offmap/shared';

// Pure helpers behind the Saved page's search / sort / neighborhood chips and
// its time groups. Kept free of React so they're easy to reason about.

export type SavedEvent = OffmapEvent & { savedAt: string };
export type SavedPlace = VenueRow & { savedAt: string };

export type SortKey = 'recent' | 'soonest' | 'az';

export const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'recent', label: 'Recently saved' },
  { key: 'soonest', label: 'Soonest first' },
  { key: 'az', label: 'A–Z' },
];

const NY_TIME_ZONE = 'America/New_York';
// Same "still going on" grace the DB uses when end_time is unknown
// (getEventsByVenueIds / refresh_venue_live_event_counts).
const IN_PROGRESS_GRACE_MS = 3 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const dayKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: NY_TIME_ZONE });

function dayKey(date: Date) {
  return dayKeyFormat.format(date); // YYYY-MM-DD in NY time
}

function normalize(text: string | null | undefined) {
  return (text ?? '').toLocaleLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

function haystackMatches(query: string, parts: (string | null | undefined)[]) {
  const q = normalize(query).trim();
  if (!q) return true;
  const hay = normalize(parts.filter(Boolean).join(' '));
  return q.split(/\s+/).every((word) => hay.includes(word));
}

export function eventMatches(event: OffmapEvent, query: string, hood: string | null) {
  if (hood && event.venue.neighborhood !== hood) return false;
  return haystackMatches(query, [
    event.title,
    event.venue.name,
    event.venue.neighborhood,
    event.category?.label,
    event.category?.shortLabel,
    event.organizerName,
  ]);
}

export function placeMatches(venue: VenueRow, query: string, hood: string | null) {
  if (hood && venue.neighborhood !== hood) return false;
  const category = venuePrimaryCategory(venue);
  return haystackMatches(query, [venue.name, venue.neighborhood, venue.address, category?.label, category?.shortLabel]);
}

export function routeMatches(route: SavedRouteRow, query: string, hood: string | null) {
  if (hood && !route.stops.some((stop) => stop.sublabel?.includes(hood))) return false;
  return haystackMatches(query, [route.name, ...route.stops.map((stop) => `${stop.label} ${stop.sublabel ?? ''}`)]);
}

/** Neighborhoods across saved events and places, most-saved first. */
export function neighborhoodCounts(events: OffmapEvent[], places: VenueRow[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const name of [...events.map((e) => e.venue.neighborhood), ...places.map((p) => p.neighborhood)]) {
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function byRecent(a: { savedAt: string }, b: { savedAt: string }) {
  return b.savedAt.localeCompare(a.savedAt);
}

export function sortEvents(events: SavedEvent[], sort: SortKey): SavedEvent[] {
  const copy = [...events];
  if (sort === 'recent') return copy.sort(byRecent);
  if (sort === 'az') return copy.sort((a, b) => a.title.localeCompare(b.title));
  return copy.sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export function sortPlaces(places: SavedPlace[], sort: SortKey): SavedPlace[] {
  const copy = [...places];
  if (sort === 'az') return copy.sort((a, b) => a.name.localeCompare(b.name));
  // A place has no date — "soonest" means "something on there soonest-ish",
  // approximated by how much is happening, then recency.
  if (sort === 'soonest') return copy.sort((a, b) => b.live_event_count - a.live_event_count || byRecent(a, b));
  return copy.sort(byRecent);
}

export type TimeGroupKey = 'today' | 'week' | 'onView' | 'later';

export const TIME_GROUP_LABEL: Record<TimeGroupKey, string> = {
  today: 'Today',
  week: 'This week',
  onView: 'On view now',
  later: 'Later on',
};

export type TimeGroups = { upcoming: { key: TimeGroupKey; events: SavedEvent[] }[]; past: SavedEvent[] };

function eventEnd(event: OffmapEvent): number | null {
  if (event.endTime) return new Date(event.endTime).getTime();
  // An exhibition with no closing date is open-ended.
  if (event.kind === 'exhibition') return null;
  return new Date(event.startTime).getTime() + IN_PROGRESS_GRACE_MS;
}

/** Splits saved events into upcoming time buckets (in the given order) and
 * past ones. Order inside each bucket is preserved from the input. */
export function groupEventsByTime(events: SavedEvent[], now: Date): TimeGroups {
  const nowMs = now.getTime();
  const today = dayKey(now);
  const buckets: Record<TimeGroupKey, SavedEvent[]> = { today: [], week: [], onView: [], later: [] };
  const past: SavedEvent[] = [];

  for (const event of events) {
    const start = new Date(event.startTime);
    const end = eventEnd(event);
    if (end != null && end < nowMs) {
      past.push(event);
    } else if (event.kind === 'exhibition' && start.getTime() <= nowMs) {
      buckets.onView.push(event);
    } else if (dayKey(start) <= today) {
      // Starts today, or already underway.
      buckets.today.push(event);
    } else if (start.getTime() - nowMs < WEEK_MS) {
      buckets.week.push(event);
    } else {
      buckets.later.push(event);
    }
  }

  const order: TimeGroupKey[] = ['today', 'week', 'onView', 'later'];
  return {
    upcoming: order.filter((key) => buckets[key].length > 0).map((key) => ({ key, events: buckets[key] })),
    // Most recently missed first.
    past: past.sort((a, b) => b.startTime.localeCompare(a.startTime)),
  };
}

export function shortStopLabel(label: string) {
  return label.split(',')[0].trim();
}
