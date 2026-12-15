import type { EventWithVenueRow, VenueRow } from '@offmap/db';

import { primaryCategory } from './categories';
import { resolveDisplayImageUrl } from './images';

// UI-facing shapes adapted from packages/db row types — trims ops-only
// columns (review_status, confidence_score, duplicate_group_id,
// source_fetched_at, etc.) that the website never needs to render, and
// normalizes venue info onto a flat, always-present shape (falling back to
// "TBA" rather than propagating nulls into every component).

export type OffmapVenue = {
  id: number;
  name: string;
  address: string;
  city: string | null;
  region: string | null;
  neighborhood: string | null;
  websiteUrl: string | null;
  openingHours: string | null;
  latitude: number | null;
  longitude: number | null;
  imageUrl: string | null;
  isPermanent: boolean;
  isHostOnly: boolean;
  // Displayable events here that are on now or upcoming, this one included.
  liveEventCount: number;
};

export type OffmapEvent = {
  id: number;
  title: string;
  description: string | null;
  categories: string[];
  category: ReturnType<typeof primaryCategory>;
  subCategories: string[];
  startTime: string;
  endTime: string | null;
  kind: 'event' | 'exhibition';
  priceText: string | null;
  isFree: boolean;
  imageUrl: string | null;
  websiteUrl: string;
  ticketUrl: string | null;
  organizerName: string | null;
  ageRestriction: string | null;
  sourceName: string | null;
  externalId: string | null;
  tags: string[];
  isFeatured: boolean;
  /** Set when an approved organizer posted/claimed this event. */
  organizerId: string | null;
  goingCount: number;
  ctaLabel: string | null;
  /** Shared by every date of a repeating listing; null = unknown. */
  seriesKey: string | null;
  /** Set when this listing repeats (more than one live date). */
  series: EventSeries | null;
  venue: OffmapVenue;
};

export type EventSeries = {
  /** Live dates, this one included. */
  count: number;
  lastStart: string | null;
  /** Local weekdays the dates fall on, bit 0 = Sunday. */
  weekdays: number | null;
};

/** Keeps the first item of each series, in the given order — one card or pin
 * per repeating listing. Items without a key are all kept. Generic over the
 * shape so it works on raw rows (before a limit is applied) and on
 * OffmapEvents. */
export function collapseSeries<T>(items: T[], keyOf: (item: T) => string | null | undefined): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = keyOf(item);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** EventSeries from a raw events row; null for a one-off. */
export function seriesFromRow(row: {
  series_count?: number | null;
  series_last_start?: string | null;
  series_weekdays?: number | null;
}): EventSeries | null {
  const count = row.series_count ?? 1;
  return count > 1 ? { count, lastStart: row.series_last_start ?? null, weekdays: row.series_weekdays ?? null } : null;
}

export const rowSeriesKey = (row: { series_key?: string | null }) => row.series_key;
export const eventSeriesKey = (event: Pick<OffmapEvent, 'seriesKey'>) => event.seriesKey;

// Source platforms we can consistently expect to produce flyer-style
// (portrait/square) artwork. Everything else — Luma, Eventbrite, and
// generic/og:image fallbacks — tends to be a wide landscape crop.
export function getPosterAspect(sourceName: string | null): 'portrait' | 'landscape' {
  if (!sourceName) return 'landscape';
  if (sourceName === 'Resident Advisor' || sourceName === 'Partiful' || sourceName.startsWith('instagram/')) {
    return 'portrait';
  }
  return 'landscape';
}

export function toOffmapVenue(row: VenueRow | EventWithVenueRow['venues']): OffmapVenue {
  return {
    id: row?.id ?? 0,
    name: row?.name ?? 'TBA',
    address: row?.address ?? '',
    city: row?.city ?? null,
    region: row?.region ?? null,
    neighborhood: row?.neighborhood ?? null,
    websiteUrl: row?.website_url ?? null,
    openingHours: row?.venue_opening_hours ?? null,
    latitude: row?.latitude ?? null,
    longitude: row?.longitude ?? null,
    imageUrl: row?.image_url ?? null,
    isPermanent: row?.is_permanent ?? false,
    isHostOnly: row?.is_host_only ?? false,
    liveEventCount: row?.live_event_count ?? 0,
  };
}

type VenueRoleFields = Pick<OffmapVenue, 'isPermanent' | 'isHostOnly' | 'liveEventCount'>;

// A destination: green map pin, full venue page, save/review/photos.
export function isPlace(venue: Pick<OffmapVenue, 'isPermanent' | 'isHostOnly'>): boolean {
  return venue.isPermanent && !venue.isHostOnly;
}

// Whether /venue/[id] renders: every Place, plus any other venue (a café
// hosting a book club, a library branch) while something is on there — as
// a light "event location" page listing what's happening.
export function venueHasPage(venue: VenueRoleFields): boolean {
  return isPlace(venue) || venue.liveEventCount > 0;
}

// Other live events at this event's venue (the event itself excluded), for
// "N more here" links on event/exhibit cards.
export function otherEventsAtVenue(venue: Pick<OffmapVenue, 'liveEventCount'>): number {
  return Math.max(venue.liveEventCount - 1, 0);
}

// Whether an event/exhibit card should link to its venue: always for a
// Place, and for any other venue only when it has other things going on
// (otherwise the venue page would just repeat this one event).
export function eventCardLinksVenue(venue: VenueRoleFields): boolean {
  return isPlace(venue) || otherEventsAtVenue(venue) > 0;
}

// Same rule for a raw venues row (VenueRow / EventVenueRow).
export function venueRowHasPage(row: {
  is_permanent: boolean;
  is_host_only: boolean;
  live_event_count?: number | null;
}): boolean {
  return (row.is_permanent && !row.is_host_only) || (row.live_event_count ?? 0) > 0;
}

export function toOffmapEvent(row: EventWithVenueRow): OffmapEvent {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    categories: row.categories,
    category: primaryCategory(row.categories),
    subCategories: row.sub_categories,
    startTime: row.start_time,
    endTime: row.end_time,
    kind: row.event_kind ?? 'event',
    priceText: row.price_text,
    isFree: row.is_free,
    // Falls back to the venue's own photo when the event itself has none —
    // the venue image is already in the DB (just scraped from a different
    // path), so this is a free improvement over showing the no-image tile.
    imageUrl: row.image_url ?? row.venues?.image_url ?? null,
    websiteUrl: row.ticket_url ?? row.source_url,
    // Only a *distinct* ticket link counts as one: insert_event defaults
    // ticket_url to source_url when the scraper had no separate ticket page,
    // and showing "Buy Tickets"/"RSVP" for what is really just the listing
    // page overpromises — getEventCtaLabel falls back to "View Event" here.
    ticketUrl: row.ticket_url && row.ticket_url !== row.source_url ? row.ticket_url : null,
    organizerName: row.organizer_name,
    ageRestriction: row.age_restriction,
    sourceName: row.source_name,
    externalId: row.external_id,
    tags: row.tags,
    isFeatured: row.is_featured,
    organizerId: row.organizer_id ?? null,
    goingCount: row.going_count ?? 0,
    ctaLabel: row.cta_label ?? null,
    seriesKey: row.series_key ?? null,
    series: seriesFromRow(row),
    venue: toOffmapVenue(row.venues),
  };
}

/** toOffmapEvent, but a community-uploaded event photo (community_image_path)
 * wins over the venue-photo fallback when the event has no scraped image.
 * Separate from toOffmapEvent (rather than an optional parameter) because
 * that one is passed straight to `.map()`, which would hand it the index. */
export function toOffmapEventWithCommunityPhoto(row: EventWithVenueRow, supabaseUrl: string): OffmapEvent {
  const event = toOffmapEvent(row);
  if (!row.image_url && row.community_image_path) {
    event.imageUrl = resolveDisplayImageUrl(row, supabaseUrl) ?? event.imageUrl;
  }
  return event;
}
