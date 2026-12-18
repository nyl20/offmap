import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { OrganizerRow } from '@offmap/db';
import {
  CATEGORY_IDS,
  ORGANIZER_SOURCE_NAME,
  buildEventSearchText,
  getMarket,
  normalizeEventTitle,
  normalizeSocialUrl,
  organizerSocialLinks,
  zonedLocalToUtcIso,
  type MarketConfig,
} from '@offmap/shared';

// Shared by POST /api/organizer/events and PATCH /api/organizer/events/[id].
// The editor always sends the whole event, so create and edit validate the
// same shape.

export type OrganizerEventPayload = {
  title: string;
  description: string | null;
  /** datetime-local strings in the organizer's market time zone. */
  startLocal: string;
  endLocal: string | null;
  eventKind: 'event' | 'exhibition';
  categories: string[];
  subCategories: string[];
  priceText: string | null;
  isFree: boolean;
  ageRestriction: string | null;
  ticketUrl: string | null;
  ctaLabel: string | null;
  /** user-photos bucket path under organizer-event/{uid}/{uid}/. */
  imagePath: string | null;
  venue: { id: number } | { name: string; address: string };
  /** Scheduled "drop": hidden until this local time. */
  publishLocal: string | null;
  /** Create-only: repeat this event. */
  repeat: { freq: RepeatFreq; count: number } | null;
  /** Organizer ids invited to co-host (max 5). */
  cohostIds: string[];
};

export type RepeatFreq = 'weekly' | 'biweekly' | 'monthly';
const REPEAT_FREQS: RepeatFreq[] = ['weekly', 'biweekly', 'monthly'];
const MAX_REPEAT = 12;
const MAX_COHOSTS = 5;

export const AGE_OPTIONS = ['All ages', '18+', '21+'] as const;

export class PayloadError extends Error {}

function str(value: unknown, max: number, field: string, { required = false, min = 0 } = {}): string | null {
  if (value == null || value === '') {
    if (required) throw new PayloadError(`${field} is required.`);
    return null;
  }
  if (typeof value !== 'string') throw new PayloadError(`${field} is invalid.`);
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw new PayloadError(`${field} is required.`);
    return null;
  }
  if (trimmed.length < min) throw new PayloadError(`${field} is too short.`);
  if (trimmed.length > max) throw new PayloadError(`${field} is too long (max ${max} characters).`);
  return trimmed;
}

export type ValidatedEvent = {
  payload: OrganizerEventPayload;
  startIso: string;
  endIso: string | null;
  publishIso: string | null;
  market: MarketConfig;
};

export function validateEventPayload(raw: unknown, organizer: OrganizerRow, userId: string): ValidatedEvent {
  if (!raw || typeof raw !== 'object') throw new PayloadError('Invalid request body.');
  const body = raw as Record<string, unknown>;
  const market = getMarket(organizer.market) ?? getMarket('nyc')!;

  const title = str(body.title, 140, 'Title', { required: true, min: 3 })!;
  const description = str(body.description, 3000, 'Description');

  const startLocal = str(body.startLocal, 16, 'Start time', { required: true })!;
  const startIso = zonedLocalToUtcIso(startLocal, market.timezone);
  if (!startIso) throw new PayloadError('Start time is invalid.');
  const endLocal = str(body.endLocal, 16, 'End time');
  const endIso = endLocal ? zonedLocalToUtcIso(endLocal, market.timezone) : null;
  if (endLocal && !endIso) throw new PayloadError('End time is invalid.');
  if (endIso && endIso <= startIso) throw new PayloadError('End time must be after the start time.');

  const eventKind = body.eventKind === 'exhibition' ? 'exhibition' : 'event';
  if (eventKind === 'exhibition' && !endIso) throw new PayloadError('Exhibitions need a closing date.');

  const categories = Array.isArray(body.categories) ? body.categories.filter((c): c is string => typeof c === 'string') : [];
  if (categories.length === 0) throw new PayloadError('Pick at least one category.');
  if (categories.length > 3) throw new PayloadError('Pick up to three categories.');
  if (!categories.every((c) => (CATEGORY_IDS as readonly string[]).includes(c))) {
    throw new PayloadError('Unknown category.');
  }

  const subCategories = (Array.isArray(body.subCategories) ? body.subCategories : [])
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && c.length <= 40)
    .slice(0, 6);

  const priceText = str(body.priceText, 60, 'Price');
  const isFree = body.isFree === true;

  const ageRestriction = str(body.ageRestriction, 20, 'Age restriction');
  if (ageRestriction && !(AGE_OPTIONS as readonly string[]).includes(ageRestriction)) {
    throw new PayloadError('Unknown age restriction.');
  }

  const ticketRaw = str(body.ticketUrl, 500, 'Ticket link');
  const ticketUrl = ticketRaw ? normalizeSocialUrl(ticketRaw) : null;
  if (ticketRaw && !ticketUrl) throw new PayloadError('Ticket link must be a valid web address.');

  const ctaLabel = str(body.ctaLabel, 24, 'Button label', { min: 2 });

  const imagePath = str(body.imagePath, 300, 'Image');
  if (imagePath && !imagePath.startsWith(`organizer-event/${userId}/${userId}/`)) {
    throw new PayloadError('Image is invalid.');
  }

  const venueRaw = body.venue as Record<string, unknown> | undefined;
  let venue: OrganizerEventPayload['venue'];
  if (venueRaw && typeof venueRaw.id === 'number' && Number.isInteger(venueRaw.id)) {
    venue = { id: venueRaw.id };
  } else if (venueRaw) {
    venue = {
      name: str(venueRaw.name, 120, 'Venue name', { required: true, min: 2 })!,
      address: str(venueRaw.address, 200, 'Venue address', { required: true, min: 5 })!,
    };
  } else {
    throw new PayloadError('Pick a venue or enter an address.');
  }

  const publishLocal = str(body.publishLocal, 16, 'Release time');
  const publishIso = publishLocal ? zonedLocalToUtcIso(publishLocal, market.timezone) : null;
  if (publishLocal && !publishIso) throw new PayloadError('Release time is invalid.');
  if (publishIso && publishIso >= startIso) throw new PayloadError('The drop has to release before the event starts.');

  let repeat: OrganizerEventPayload['repeat'] = null;
  const repeatRaw = body.repeat as { freq?: unknown; count?: unknown } | null | undefined;
  if (repeatRaw && typeof repeatRaw === 'object') {
    const freq = repeatRaw.freq as RepeatFreq;
    const count = Number(repeatRaw.count);
    if (!REPEAT_FREQS.includes(freq)) throw new PayloadError('Unknown repeat option.');
    if (!Number.isInteger(count) || count < 2 || count > MAX_REPEAT) {
      throw new PayloadError(`Repeat between 2 and ${MAX_REPEAT} times.`);
    }
    repeat = { freq, count };
  }

  const cohostIds = [
    ...new Set(
      (Array.isArray(body.cohostIds) ? body.cohostIds : []).filter(
        (id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) && id !== organizer.id
      )
    ),
  ];
  if (cohostIds.length > MAX_COHOSTS) throw new PayloadError(`Up to ${MAX_COHOSTS} co-hosts.`);

  return {
    publishIso,
    payload: {
      publishLocal,
      repeat,
      cohostIds,
      title,
      description,
      startLocal,
      endLocal,
      eventKind,
      categories,
      subCategories,
      priceText,
      isFree,
      ageRestriction,
      ticketUrl,
      ctaLabel,
      imagePath,
      venue,
    },
    startIso,
    endIso,
    market,
  };
}

// ================================================================ venues ===

type MapboxFeature = {
  place_name: string;
  text: string;
  address?: string;
  place_type: string[];
  center: [number, number];
  properties?: { address?: string };
  context?: { id: string; text: string; short_code?: string }[];
};

// Server-side geocode (never trusts client coordinates). Same Mapbox v5
// endpoint and bbox/proximity hints as lib/geocoding.ts's interactive picker.
export async function geocodeVenueAddress(address: string, market: MarketConfig) {
  const token = process.env.MAPBOX_ACCESS_TOKEN ?? process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN;
  if (!token) throw new Error('Server missing a Mapbox token');
  const { minLng, minLat, maxLng, maxLat } = market.geocodeBbox;
  const params = new URLSearchParams({
    access_token: token,
    limit: '1',
    types: 'address,poi',
    country: 'us',
    bbox: `${minLng},${minLat},${maxLng},${maxLat}`,
    proximity: market.geocodeProximity.join(','),
  });
  const res = await fetch(
    `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(address)}.json?${params.toString()}`
  );
  if (!res.ok) throw new Error('Geocoding request failed');
  const data = (await res.json()) as { features?: MapboxFeature[] };
  const f = data.features?.[0];
  if (!f) return null;

  const ctx = (prefix: string) => f.context?.find((c) => c.id.startsWith(prefix));
  const isAddress = f.place_type.includes('address');
  const addressLine = isAddress ? [f.address, f.text].filter(Boolean).join(' ') : (f.properties?.address ?? null);
  const city = ctx('locality')?.text ?? ctx('place')?.text ?? null;
  const regionCtx = ctx('region');
  const region = regionCtx?.short_code?.replace(/^US-/, '') ?? regionCtx?.text ?? null;
  const postal = ctx('postcode')?.text ?? null;
  const [lng, lat] = f.center;
  const formatted = [addressLine, city, [region, postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  return { lat, lng, addressLine, city, region, postal, formatted: formatted || f.place_name.replace(/, United States$/, '') };
}

export async function resolveVenueId(
  admin: SupabaseClient,
  venue: OrganizerEventPayload['venue'],
  ctx: { market: MarketConfig; categories: string[]; userId: string }
): Promise<number> {
  if ('id' in venue) {
    const { data, error } = await admin.from('venues').select('id, market').eq('id', venue.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new PayloadError('That venue no longer exists — pick another.');
    if (data.market !== ctx.market.slug) throw new PayloadError(`That venue isn’t in ${ctx.market.displayName}.`);
    return data.id as number;
  }

  const geo = await geocodeVenueAddress(venue.address, ctx.market);
  if (!geo || !geo.addressLine || !geo.city) {
    throw new PayloadError('We couldn’t find that address — try the full street address.');
  }

  const { data, error } = await admin.rpc('upsert_venue', {
    p_name: venue.name,
    p_address: geo.formatted,
    p_address_line: geo.addressLine,
    p_city: geo.city,
    p_region: geo.region,
    p_postal_code: geo.postal,
    p_country: 'US',
    p_normalized_venue_name: normalizeEventTitle(venue.name),
    p_venue_opening_hours: null,
    p_categories: ctx.categories,
    p_sub_categories: [],
    p_lat: geo.lat,
    p_lng: geo.lng,
    p_geocode_provider: 'mapbox',
    p_geocode_confidence: 1.0,
    p_submitted_by_user_id: ctx.userId,
    p_website_url: null,
    p_image_url: null,
    p_description: null,
    p_market: ctx.market.slug,
  });
  if (error) throw new Error(`upsert_venue failed: ${error.message}`);
  return data as number;
}

// ================================================================ events ===

function publicImageUrl(path: string | null): string | null {
  if (!path) return null;
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '');
  return `${base}/storage/v1/object/public/user-photos/${path}`;
}

// No ticket link → fall back to the organizer's own best link, with an
// honest button label (not "Buy Tickets"/"RSVP").
function resolveLink(payload: OrganizerEventPayload, organizer: OrganizerRow) {
  if (payload.ticketUrl) return { ticketUrl: payload.ticketUrl, ctaLabel: payload.ctaLabel };
  const fallback = organizerSocialLinks(organizer)[0];
  if (!fallback) throw new PayloadError('Add a ticket or info link (or a social link on your profile).');
  return { ticketUrl: fallback.url, ctaLabel: payload.ctaLabel ?? 'More info' };
}

/** Column values an organizer controls — written on create and on every edit. */
export function organizerEventColumns(v: ValidatedEvent, organizer: OrganizerRow, venueId: number) {
  const { payload } = v;
  const link = resolveLink(payload, organizer);
  return {
    venue_id: venueId,
    title: payload.title,
    normalized_title: normalizeEventTitle(payload.title),
    description: payload.description,
    category: payload.categories[0],
    categories: payload.categories,
    sub_categories: payload.subCategories,
    search_text: buildEventSearchText(payload.title, payload.description, organizer.display_name, payload.subCategories),
    start_time: v.startIso,
    end_time: v.endIso,
    timezone: v.market.timezone,
    event_kind: payload.eventKind,
    price_text: payload.isFree ? null : payload.priceText,
    is_free: payload.isFree,
    age_restriction: payload.ageRestriction,
    ticket_url: link.ticketUrl,
    cta_label: link.ctaLabel,
    organizer_name: organizer.display_name,
    image_url: publicImageUrl(payload.imagePath),
    organizer_id: organizer.id,
    publish_at: v.publishIso,
  };
}

// ================================================================ series ===

function shiftLocal(local: string, freq: RepeatFreq, i: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local)!;
  const [y, mo, d] = [+m[1], +m[2] - 1, +m[3]];
  let date: Date;
  if (freq === 'monthly') {
    // Same day of month, clamped (Jan 31 → Feb 28).
    const lastDay = new Date(Date.UTC(y, mo + i + 1, 0)).getUTCDate();
    date = new Date(Date.UTC(y, mo + i, Math.min(d, lastDay)));
  } else {
    date = new Date(Date.UTC(y, mo, d + i * (freq === 'weekly' ? 7 : 14)));
  }
  return `${date.toISOString().slice(0, 10)}T${m[4]}:${m[5]}`;
}

/** One ValidatedEvent per occurrence, wall-clock times shifted (DST-safe). */
export function expandSeries(v: ValidatedEvent): ValidatedEvent[] {
  const { repeat } = v.payload;
  if (!repeat) return [v];
  const out: ValidatedEvent[] = [];
  for (let i = 0; i < repeat.count; i++) {
    const startLocal = shiftLocal(v.payload.startLocal, repeat.freq, i);
    const endLocal = v.payload.endLocal ? shiftLocal(v.payload.endLocal, repeat.freq, i) : null;
    out.push({
      ...v,
      payload: { ...v.payload, startLocal, endLocal },
      startIso: zonedLocalToUtcIso(startLocal, v.market.timezone)!,
      endIso: endLocal ? zonedLocalToUtcIso(endLocal, v.market.timezone) : null,
      // A dropped series releases all at once, at the first drop time.
      publishIso: v.publishIso,
    });
  }
  return out;
}

export function recurrenceRule(repeat: OrganizerEventPayload['repeat']): string | null {
  if (!repeat) return null;
  if (repeat.freq === 'monthly') return `FREQ=MONTHLY;COUNT=${repeat.count}`;
  return `FREQ=WEEKLY;INTERVAL=${repeat.freq === 'weekly' ? 1 : 2};COUNT=${repeat.count}`;
}

// ============================================================== co-hosts ===

/** Makes event_cohosts match `cohostIds`: invites new (approved) organizers, removes dropped ones. */
export async function syncCohosts(admin: SupabaseClient, eventId: number, cohostIds: string[]): Promise<void> {
  const { data: existing, error } = await admin.from('event_cohosts').select('organizer_id').eq('event_id', eventId);
  if (error) throw new Error(error.message);
  const have = new Set((existing ?? []).map((r) => r.organizer_id as string));
  const want = new Set(cohostIds);

  const toRemove = [...have].filter((id) => !want.has(id));
  if (toRemove.length) {
    const { error: delErr } = await admin.from('event_cohosts').delete().eq('event_id', eventId).in('organizer_id', toRemove);
    if (delErr) throw new Error(delErr.message);
  }

  const toAdd = [...want].filter((id) => !have.has(id));
  if (toAdd.length) {
    const { data: approved, error: orgErr } = await admin.from('organizers').select('id').in('id', toAdd).eq('status', 'approved');
    if (orgErr) throw new Error(orgErr.message);
    const rows = (approved ?? []).map((o) => ({ event_id: eventId, organizer_id: o.id as string }));
    if (rows.length) {
      const { error: insErr } = await admin.from('event_cohosts').insert(rows);
      if (insErr) throw new Error(insErr.message);
    }
  }
}

/**
 * Creates the event, or claims an unowned scraped listing of the same
 * occurrence (same venue + normalized title + start — insert_event's own
 * dedup key) so the map doesn't show it twice. Returns the event id.
 */
export async function createOrganizerEvent(
  admin: SupabaseClient,
  v: ValidatedEvent,
  organizer: OrganizerRow,
  venueId: number,
  series: { seriesId: string; rule: string | null } | null = null
): Promise<{ id: number; claimed: boolean }> {
  const columns = {
    ...organizerEventColumns(v, organizer, venueId),
    ...(series ? { series_id: series.seriesId, recurrence_rule: series.rule } : {}),
  };
  const now = new Date().toISOString();

  const { data: twin, error: twinError } = await admin
    .from('events')
    .select('id')
    .eq('venue_id', venueId)
    .eq('normalized_title', columns.normalized_title ?? '')
    .eq('start_time', v.startIso)
    .in('review_status', ['candidate', 'approved'])
    .is('organizer_id', null)
    .limit(1)
    .maybeSingle();
  if (twinError) throw new Error(twinError.message);

  if (twin) {
    const { error } = await admin
      .from('events')
      .update({ ...columns, review_status: 'approved', last_verified_at: now })
      .eq('id', twin.id);
    if (error) throw new Error(`Claiming event failed: ${error.message}`);
    return { id: twin.id as number, claimed: true };
  }

  const { data, error } = await admin
    .from('events')
    .insert({
      ...columns,
      tags: [],
      // Unique, never fetched: organizer events have no external listing.
      source_url: `offmap-organizer:${crypto.randomUUID()}`,
      source_name: ORGANIZER_SOURCE_NAME,
      source_fetched_at: now,
      last_verified_at: now,
      review_status: 'approved',
      submitted_by_user_id: organizer.id,
    })
    .select('id')
    .single();
  if (error) throw new Error(`Creating event failed: ${error.message}`);
  return { id: data.id as number, claimed: false };
}

export async function refreshEventDisplay(admin: SupabaseClient, eventId: number): Promise<boolean> {
  const { data, error } = await admin.rpc('refresh_event_display', { p_event_id: eventId });
  if (error) throw new Error(`refresh_event_display failed: ${error.message}`);
  return data === true;
}

/** Loads an event only if `organizerId` owns it. */
export async function getOwnedEvent(admin: SupabaseClient, eventId: number, organizerId: string) {
  const { data, error } = await admin
    .from('events')
    .select(
      'id, title, description, start_time, end_time, event_kind, categories, sub_categories, price_text, is_free, age_restriction, ticket_url, cta_label, image_url, review_status, venue_id, publish_at, series_id, venues (id, name, address), event_cohosts (organizer_id, status, organizers (id, slug, display_name))'
    )
    .eq('id', eventId)
    .eq('organizer_id', organizerId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as unknown as OwnedEventRow | null;
}

export type OwnedEventRow = {
  id: number;
  title: string;
  description: string | null;
  start_time: string;
  end_time: string | null;
  event_kind: 'event' | 'exhibition';
  categories: string[];
  sub_categories: string[];
  price_text: string | null;
  is_free: boolean;
  age_restriction: string | null;
  ticket_url: string | null;
  cta_label: string | null;
  image_url: string | null;
  review_status: string;
  venue_id: number;
  publish_at: string | null;
  series_id: string | null;
  venues: { id: number; name: string; address: string } | null;
  event_cohosts: { organizer_id: string; status: string; organizers: { id: string; slug: string; display_name: string } | null }[];
};
