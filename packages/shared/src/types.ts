import type { EventWithVenueRow, VenueRow } from '@offmap/db';

import { primaryCategory } from './categories';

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
  venue: OffmapVenue;
};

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
  };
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
    venue: toOffmapVenue(row.venues),
  };
}
