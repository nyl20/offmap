import type { SupabaseClient } from '@supabase/supabase-js';

import type {
  CommunitySubmissionRow,
  CommunitySubmissionStatus,
  EventRow,
  EventWithVenueRow,
  FeedbackCommentRow,
  FeedbackCommentWithAuthorRow,
  FeedbackKind,
  FeedbackPostRow,
  FeedbackPostWithAuthorRow,
  FeedbackVisibility,
  CohostInviteRow,
  CohostStatus,
  EventCohostRow,
  EventInteractionKind,
  NotificationWithContextRow,
  OrganizerApplicationRow,
  OrganizerDropRow,
  OrganizerMapPin,
  OrganizerPhotoRow,
  OrganizerRefStatsRow,
  OrganizerDailyStatsRow,
  OrganizerEventStatsRow,
  OrganizerRow,
  OrganizerStatus,
  PhotoCommentRow,
  PhotoCommentWithAuthorRow,
  PhotoRow,
  PhotoWithUploaderRow,
  SavedRouteInput,
  SavedRouteRow,
  ProfileRow,
  ReviewRow,
  VenueRow,
} from './types';

// Every function here takes a SupabaseClient instance rather than
// constructing one itself, so client lifecycle/env-var concerns stay in each
// consuming app (apps/web today, apps/mobile potentially later) while the
// query logic is shared. RLS already scopes reads correctly (venues and
// events are both restricted to can_display=true) — see
// supabase/migrations_archive/20260621000000_init_schema.sql and
// 20260801000000_add_venue_can_display.sql — so no extra filtering is
// needed here beyond what each query is actually asking for.

// venues!inner (not a plain embed) so a market filter on the embedded
// column actually restricts the top-level events rows, matching the
// precedent already established in
// data/ingestion/api/server.js's /api/categories route
// (`select('category, venues!inner(longitude, latitude)')`). Every event
// already has a `not null references venues(id)`, so this is behaviorally
// identical to a plain embed for every existing caller.
// Event lists order by is_featured desc, sort_demoted asc, then time:
// sort_demoted (generated column, 20261204000000_add_events_sort_demoted.sql)
// is true for non-featured NYC Parks events, so every other source sorts
// ahead of them while featured events stay on top regardless of source.
const EVENT_WITH_VENUE_SELECT = `
  id, venue_id, title, description, categories, sub_categories, start_time, end_time, event_kind,
  price_text, is_free, image_url, community_image_path, rating_avg, rating_count,
  source_url, ticket_url, organizer_name, is_featured,
  age_restriction, source_name, external_id, tags, organizer_id, going_count, cta_label,
  series_key, series_count, series_last_start, series_weekdays,
  venues!inner (
    id, name, address, address_line, city, region, neighborhood,
    website_url, venue_opening_hours, latitude, longitude, image_url,
    community_image_path, is_permanent, is_host_only, live_event_count
  )
`;

/** A time window as ISO strings — see @offmap/shared's when.ts
 * (serverWindow) for how the app builds one. */
export type EventTimeWindow = { startsAfter: string; endsBefore: string };

const IN_PROGRESS_GRACE_MS = 3 * 60 * 60 * 1000;

// Overlap with a window, same rule as the nearby_events / search_events
// RPCs: still going on at startsAfter (3h grace for an unknown end, open-
// ended exhibitions never end) and starting before endsBefore.
function withTimeWindow<Q extends { or: (f: string) => Q; lt: (c: string, v: string) => Q }>(query: Q, window: EventTimeWindow): Q {
  const graceIso = new Date(new Date(window.startsAfter).getTime() - IN_PROGRESS_GRACE_MS).toISOString();
  return query
    .lt('start_time', window.endsBefore)
    .or(
      `end_time.gte.${window.startsAfter},and(end_time.is.null,start_time.gte.${graceIso}),and(end_time.is.null,event_kind.eq.exhibition)`
    );
}

export type GetUpcomingEventsOptions = {
  category?: string;
  limit?: number;
  /** A time window ("When" filter): events going on at any point in
   * [startsAfter, endsBefore). Without it: everything starting from now. */
  window?: EventTimeWindow;
  /** 'start' = plain chronological (an agenda); default = featured first. */
  order?: 'featured' | 'start';
  /** Only regular events, leaving exhibitions out. */
  excludeExhibitions?: boolean;
  /** Scopes to one market (see @offmap/shared's MARKET_SLUGS) — omit for an
   * explicitly ID-scoped or already geo-scoped caller that doesn't need it. */
  market?: string;
};

export async function getUpcomingEvents(
  supabase: SupabaseClient,
  { category, limit = 24, market, window, order = 'featured', excludeExhibitions = false }: GetUpcomingEventsOptions = {}
): Promise<EventWithVenueRow[]> {
  let query = supabase.from('events').select(EVENT_WITH_VENUE_SELECT);
  // Without a window, only each series' next occurrence (series_next,
  // 20261226000000_event_series_display.sql), so a daily listing takes one
  // slot, not every slot. With a window the global "next" may fall outside
  // it, so callers collapse with collapseSeries() from @offmap/shared.
  query = window
    ? withTimeWindow(query, window)
    : query.gte('start_time', new Date().toISOString()).eq('series_next', true);
  if (excludeExhibitions) query = query.eq('event_kind', 'event');
  if (order === 'featured') {
    query = query.order('is_featured', { ascending: false }).order('sort_demoted', { ascending: true });
  }
  query = query.order('start_time', { ascending: true }).limit(limit);

  if (category) {
    query = query.contains('categories', [category]);
  }
  // Text search lives in searchEvents() (stemming, synonyms, categories).
  if (market) {
    query = query.eq('venues.market', market);
  }

  const { data, error } = await query;
  if (error) throw new Error(`getUpcomingEvents failed: ${error.message}`);
  return (data ?? []) as unknown as EventWithVenueRow[];
}

export async function getEventsByIds(
  supabase: SupabaseClient,
  ids: number[]
): Promise<EventWithVenueRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from('events').select(EVENT_WITH_VENUE_SELECT).in('id', ids);
  if (error) throw new Error(`getEventsByIds failed: ${error.message}`);
  return (data ?? []) as unknown as EventWithVenueRow[];
}

// Upcoming events at these venues, plus exhibitions there that have already
// opened but not yet closed — a venue page should list a show for its whole
// run, not only until its opening day. Callers split the two with
// isOnView() from @offmap/shared. With a window ("When" filter), only
// what's going on during it.
export async function getEventsByVenueIds(
  supabase: SupabaseClient,
  venueIds: number[],
  window?: EventTimeWindow
): Promise<EventWithVenueRow[]> {
  if (venueIds.length === 0) return [];
  if (window) {
    const { data, error } = await withTimeWindow(
      supabase.from('events').select(EVENT_WITH_VENUE_SELECT).in('venue_id', venueIds),
      window
    )
      .order('is_featured', { ascending: false })
      .order('sort_demoted', { ascending: true })
      .order('start_time', { ascending: true });
    if (error) throw new Error(`getEventsByVenueIds failed: ${error.message}`);
    return (data ?? []) as unknown as EventWithVenueRow[];
  }
  // "Going on" = not over yet: upcoming, exhibitions on view, and events
  // already in progress (3h grace when end_time is unknown). Same rule as
  // venues.live_event_count (refresh_venue_live_event_counts), so a venue's
  // "N more here" count matches what its page lists.
  const now = new Date();
  const nowIso = now.toISOString();
  const graceIso = new Date(now.getTime() - IN_PROGRESS_GRACE_MS).toISOString();
  const { data, error } = await supabase
    .from('events')
    .select(EVENT_WITH_VENUE_SELECT)
    .in('venue_id', venueIds)
    .or(`end_time.gte.${nowIso},and(end_time.is.null,start_time.gte.${graceIso})`)
    .order('is_featured', { ascending: false })
    .order('sort_demoted', { ascending: true })
    .order('start_time', { ascending: true });
  if (error) throw new Error(`getEventsByVenueIds failed: ${error.message}`);
  return (data ?? []) as unknown as EventWithVenueRow[];
}

export type GetExhibitionsOnViewOptions = {
  market?: string;
  venueIds?: number[];
  limit?: number;
  /** On view at some point during this window, rather than right now. */
  window?: EventTimeWindow;
};

// Exhibitions open right now (opened on or before today, closing later),
// soonest-closing first so "last chance" shows lead. getUpcomingEvents
// deliberately keeps its start_time >= now filter — a show is "upcoming"
// until it opens and "on view" after; this is the second half.
export async function getExhibitionsOnView(
  supabase: SupabaseClient,
  { market, venueIds, limit = 24, window }: GetExhibitionsOnViewOptions = {}
): Promise<EventWithVenueRow[]> {
  if (venueIds && venueIds.length === 0) return [];
  const now = new Date().toISOString();
  let query = supabase
    .from('events')
    .select(EVENT_WITH_VENUE_SELECT)
    .eq('event_kind', 'exhibition')
    .lte('start_time', window ? window.endsBefore : now)
    .gte('end_time', window ? window.startsAfter : now)
    .order('is_featured', { ascending: false })
    .order('sort_demoted', { ascending: true })
    .order('end_time', { ascending: true })
    .limit(limit);
  if (venueIds) query = query.in('venue_id', venueIds);
  if (market) query = query.eq('venues.market', market);
  const { data, error } = await query;
  if (error) throw new Error(`getExhibitionsOnView failed: ${error.message}`);
  return (data ?? []) as unknown as EventWithVenueRow[];
}

export async function getEventById(
  supabase: SupabaseClient,
  id: number | string
): Promise<EventWithVenueRow | null> {
  const { data, error } = await supabase
    .from('events')
    .select(EVENT_WITH_VENUE_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`getEventById failed: ${error.message}`);
  return (data ?? null) as unknown as EventWithVenueRow | null;
}

export type SeriesOccurrence = { id: number; start_time: string; end_time: string | null };

/** The dates of a repeating listing that aren't over yet (3h grace for an
 * unknown end, as in getEventsByVenueIds), for the event page's "More
 * dates". Shares series_key with the event; see
 * 20261226000000_event_series_display.sql. */
export async function getSeriesOccurrences(
  supabase: SupabaseClient,
  seriesKey: string,
  limit = 60
): Promise<SeriesOccurrence[]> {
  const now = new Date();
  const graceIso = new Date(now.getTime() - IN_PROGRESS_GRACE_MS).toISOString();
  const { data, error } = await supabase
    .from('events')
    .select('id, start_time, end_time')
    .eq('series_key', seriesKey)
    .or(`end_time.gte.${now.toISOString()},and(end_time.is.null,start_time.gte.${graceIso})`)
    .order('start_time', { ascending: true })
    .limit(limit);
  if (error) throw new Error(`getSeriesOccurrences failed: ${error.message}`);
  return (data ?? []) as SeriesOccurrence[];
}

const VENUE_SELECT = `
  id, name, address, address_line, city, region, neighborhood,
  categories, sub_categories, primary_category, is_permanent, is_host_only, live_event_count, website_url,
  venue_opening_hours, description, phone, image_url, community_image_path,
  rating_avg, rating_count, latitude, longitude, is_featured, market
`;

export type GetVenuesOptions = {
  onlyGeocoded?: boolean;
  category?: string;
  /** Caps to a single page instead of exhaustively paginating — for preview
   * rails/drilldowns that only need a bounded list, not "every venue". */
  limit?: number;
  /** Scopes to one market (see @offmap/shared's MARKET_SLUGS) — omit for an
   * explicitly ID-scoped caller (saved venues, etc.) that doesn't need it. */
  market?: string;
};

// PostgREST caps a single response at 1000 rows by default — the venues
// table already has more than that, so an unbounded call (no `limit`, e.g.
// Discover's "every venue for the map") paginates via .range() rather than
// silently truncating (bit the Discover map once already).
const PAGE_SIZE = 1000;

function applyVenueFilters(
  supabase: SupabaseClient,
  { onlyGeocoded, category, market }: Pick<GetVenuesOptions, 'onlyGeocoded' | 'category' | 'market'>
) {
  // is_featured puts manually-pinned venues first within a category; .order('id')
  // after it is required for correctness, not just presentation — without an
  // explicit stable final sort, PostgREST doesn't guarantee row order is
  // consistent across separate .range() calls, so getVenues's pagination
  // below can silently skip/repeat rows once the table exceeds PAGE_SIZE
  // (the venues table already does). Applies even to the .limit() path so
  // both call shapes return the same first page.
  let query = supabase
    .from('venues')
    .select(VENUE_SELECT)
    // Only permanent, standing places belong in the main places list/map —
    // a venue that exists only because a one-off event was held there
    // shows up via that event's own location instead (see getUpcomingEvents/
    // getEventById's embedded venue), never as a standalone place here.
    .eq('is_permanent', true)
    // …and not a venue that only hosts events (a library branch, a rec
    // center, a "Multi-Use Room", an area/address name) — its events still
    // show with their own pins, but it isn't a place people browse to. See
    // supabase/migrations/20261212000000_add_venue_host_only.sql.
    .eq('is_host_only', false)
    .order('is_featured', { ascending: false })
    .order('id', { ascending: true });
  if (onlyGeocoded) {
    query = query.not('latitude', 'is', null).not('longitude', 'is', null);
  }
  if (category) {
    query = query.contains('categories', [category]);
  }
  // Text search lives in searchVenues() below (stemming, synonyms, typos).
  if (market) {
    query = query.eq('market', market);
  }
  return query;
}

export async function getVenues(
  supabase: SupabaseClient,
  { onlyGeocoded = true, category, limit, market }: GetVenuesOptions = {}
): Promise<VenueRow[]> {
  if (limit != null) {
    const { data, error } = await applyVenueFilters(supabase, { onlyGeocoded, category, market }).limit(limit);
    if (error) throw new Error(`getVenues failed: ${error.message}`);
    return (data ?? []) as unknown as VenueRow[];
  }

  const rows: VenueRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await applyVenueFilters(supabase, { onlyGeocoded, category, market }).range(
      from,
      from + PAGE_SIZE - 1
    );
    if (error) throw new Error(`getVenues failed: ${error.message}`);
    rows.push(...((data ?? []) as unknown as VenueRow[]));
    if (!data || data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return rows;
}

// ── Search ──────────────────────────────────────────────────────────────────
// The query arrives already split into units by expandQuery() from
// @offmap/shared (this package can't import it — shared depends on db). The
// shape is structural, so pass expandQuery's result straight through. The
// matching and ranking rules live in the RPCs:
// supabase/migrations/20261215000000_search_vectors_and_rpcs.sql.

export type SearchQueryInput = {
  text: string;
  units: { text: string; terms: string[]; categories: string[]; subCategories: string[] }[];
};

export type SearchOptions = {
  limit?: number;
  market?: string;
};

export async function searchVenues(
  supabase: SupabaseClient,
  query: SearchQueryInput,
  { limit = 24, market }: SearchOptions = {}
): Promise<VenueRow[]> {
  const { data, error } = await supabase
    .rpc('search_venues', { p_query: query.text, p_units: query.units, p_market: market ?? null, p_limit: limit })
    .select(VENUE_SELECT);
  if (error) throw new Error(`searchVenues failed: ${error.message}`);
  return (data ?? []) as unknown as VenueRow[];
}

/** Just the ids of matching places — for callers that already hold the rows
 * (Discover's pins) and only need to know which ones the server matched. */
export async function searchVenueIds(
  supabase: SupabaseClient,
  query: SearchQueryInput,
  { limit = 24, market }: SearchOptions = {}
): Promise<number[]> {
  const { data, error } = await supabase
    .rpc('search_venues', { p_query: query.text, p_units: query.units, p_market: market ?? null, p_limit: limit })
    .select('id');
  if (error) throw new Error(`searchVenueIds failed: ${error.message}`);
  return ((data ?? []) as unknown as { id: number }[]).map((r) => r.id);
}

export async function searchEvents(
  supabase: SupabaseClient,
  query: SearchQueryInput,
  { limit = 24, market, window }: SearchOptions & { window?: EventTimeWindow } = {}
): Promise<EventWithVenueRow[]> {
  const base = { p_query: query.text, p_units: query.units, p_market: market ?? null, p_limit: limit };
  const run = (args: Record<string, unknown>) => supabase.rpc('search_events', args).select(EVENT_WITH_VENUE_SELECT);
  // Window params only when there's a window; before migration
  // 20261223000000 they don't exist, so fall back (callers filter exactly).
  let { data, error } = await run(window ? { ...base, p_starts_after: window.startsAfter, p_ends_before: window.endsBefore } : base);
  if (error && window && error.code === 'PGRST202') ({ data, error } = await run(base));
  if (error) throw new Error(`searchEvents failed: ${error.message}`);
  return (data ?? []) as unknown as EventWithVenueRow[];
}

export async function getVenuesByIds(supabase: SupabaseClient, ids: number[]): Promise<VenueRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from('venues').select(VENUE_SELECT).in('id', ids);
  if (error) throw new Error(`getVenuesByIds failed: ${error.message}`);
  return (data ?? []) as unknown as VenueRow[];
}

export async function getVenueById(
  supabase: SupabaseClient,
  id: number | string
): Promise<VenueRow | null> {
  const { data, error } = await supabase
    .from('venues')
    .select(VENUE_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`getVenueById failed: ${error.message}`);
  return (data ?? null) as unknown as VenueRow | null;
}

const DUPLICATE_VENUE_RADIUS_METERS = 75;

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const earthRadiusMeters = 6371000;
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(a));
}

// The ingestion pipeline can end up with more than one venues row for the
// same real-world place (see 20261124000000_fix_venue_purge_duplicate_churn.sql
// for how) — each incarnation gets its own id, and events scraped while one
// incarnation was live only ever reference that incarnation's id. A venue
// page looking up events by a single id can then come up empty even though
// the place clearly has events (they just show up fine in event search,
// which has no venue_id dependency). This finds every venue row sharing the
// same identity signature merge_duplicate_venues uses (20260710000000) —
// identical normalized_venue_name within 75m — so callers can query events
// across the whole cluster instead of just the one id venue search/a link
// happened to resolve to.
export async function getDuplicateVenueIds(supabase: SupabaseClient, venueId: number): Promise<number[]> {
  const { data: target, error: targetError } = await supabase
    .from('venues')
    .select('normalized_venue_name, latitude, longitude')
    .eq('id', venueId)
    .maybeSingle();
  if (targetError) throw new Error(`getDuplicateVenueIds failed: ${targetError.message}`);
  if (!target?.normalized_venue_name || target.latitude == null || target.longitude == null) {
    return [venueId];
  }

  const { data: candidates, error: candidatesError } = await supabase
    .from('venues')
    .select('id, latitude, longitude')
    .eq('normalized_venue_name', target.normalized_venue_name)
    .not('latitude', 'is', null)
    .not('longitude', 'is', null);
  if (candidatesError) throw new Error(`getDuplicateVenueIds failed: ${candidatesError.message}`);

  const ids = (candidates ?? [])
    .filter(
      (v) =>
        haversineMeters(target.latitude!, target.longitude!, v.latitude!, v.longitude!) <=
        DUPLICATE_VENUE_RADIUS_METERS
    )
    .map((v) => v.id as number);

  return ids.length > 0 ? ids : [venueId];
}

export type GetNearbyEventsOptions = {
  lat: number;
  lng: number;
  radiusMeters: number;
  startsAfter?: string;
  /** Needs migration 20261223000000 (nearby_events' ends_before). */
  endsBefore?: string;
};

// Calls the existing nearby_events(lat, lng, radius_meters, starts_after) SQL
// RPC (supabase/migrations_archive/20260621000000_init_schema.sql) rather than
// hand-rolling a bounding-box query — it's already public-callable and
// internally filters can_display. Returns bare event rows (setof events, no
// venue join); callers with an already-loaded venues list (e.g. Discover,
// which fetches getVenues() once) should look up venue_id against that list
// instead of issuing a second query.
export async function getNearbyEvents(
  supabase: SupabaseClient,
  { lat, lng, radiusMeters, startsAfter, endsBefore }: GetNearbyEventsOptions
): Promise<EventRow[]> {
  const base = { lat, lng, radius_meters: radiusMeters, ...(startsAfter ? { starts_after: startsAfter } : {}) };
  let { data, error } = await supabase.rpc('nearby_events', endsBefore ? { ...base, ends_before: endsBefore } : base);
  // Before migration 20261223000000 there's no ends_before: fall back to
  // the open-ended call (callers filter the window exactly client-side).
  if (error && endsBefore && error.code === 'PGRST202') {
    ({ data, error } = await supabase.rpc('nearby_events', base));
  }
  if (error) throw new Error(`getNearbyEvents failed: ${error.message}`);
  return (data ?? []) as EventRow[];
}

/** Events per local day ("YYYY-MM-DD" → count) for the date picker's
 * busy-day dots — event_day_counts RPC (migration 20261223000000). */
export async function getEventDayCounts(
  supabase: SupabaseClient,
  { market, from, to, timeZone, category }: { market: string; from: string; to: string; timeZone: string; category?: string | null }
): Promise<Map<string, number>> {
  const { data, error } = await supabase.rpc('event_day_counts', {
    p_market: market,
    p_from: from,
    p_to: to,
    p_tz: timeZone,
    p_category: category ?? null,
  });
  if (error) throw new Error(`getEventDayCounts failed: ${error.message}`);
  return new Map(((data ?? []) as { day: string; events: number }[]).map((r) => [r.day, r.events]));
}

// =========================================================== profiles ====
// Unlike venues/events, these are user-scoped — RLS restricts reads to
// "public read access to profiles" and writes to auth.uid() = id (see
// supabase/migrations_archive/20260621000000_init_schema.sql), so callers must pass
// a SupabaseClient carrying the signed-in user's session, not the anon
// client used for public venue/event reads.

export async function getProfile(supabase: SupabaseClient, userId: string): Promise<ProfileRow | null> {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (error) throw new Error(`getProfile failed: ${error.message}`);
  return (data ?? null) as ProfileRow | null;
}

export async function updateProfile(
  supabase: SupabaseClient,
  userId: string,
  patch: Partial<Pick<ProfileRow, 'display_name' | 'avatar_url' | 'category_order' | 'default_market'>>
): Promise<ProfileRow> {
  const { data, error } = await supabase.from('profiles').update(patch).eq('id', userId).select().single();
  if (error) throw new Error(`updateProfile failed: ${error.message}`);
  return data as ProfileRow;
}

// ============================================ community_submissions ====
// User-submitted "add an event/place" leads (mobile's "+" tab, web's
// /suggest page) — a staging table, not a direct write to venues/events;
// see supabase/migrations_archive/20261118030000_add_community_submissions.sql.
// RLS restricts insert/select to auth.uid() = submitted_by_user_id, so
// supabase here must carry the signed-in user's session.

export type CommunitySubmissionInput = {
  kind: 'event' | 'place';
  name: string;
  link: string;
  address: string;
  startTime: string | null;
  priceText: string | null;
  description: string | null;
  submittedByUserId: string;
  // Optional category chips (max 3) — a hint for review, not a final answer.
  categoryHints?: string[] | null;
};

export async function insertCommunitySubmission(
  supabase: SupabaseClient,
  input: CommunitySubmissionInput
): Promise<CommunitySubmissionRow> {
  const { data, error } = await supabase
    .from('community_submissions')
    .insert({
      kind: input.kind,
      name: input.name,
      link: input.link,
      address: input.address,
      start_time: input.startTime,
      price_text: input.priceText,
      description: input.description,
      submitted_by_user_id: input.submittedByUserId,
      ...(input.categoryHints && input.categoryHints.length ? { category_hints: input.categoryHints } : {}),
    })
    .select()
    .single();
  if (error) throwWriteError('insertCommunitySubmission', error, 'suggestion');
  return data as CommunitySubmissionRow;
}

// The signed-in user's submissions that a human has approved — i.e.
// promoted into real venues/events rows. Pending and discarded rows are
// deliberately excluded: the profile page only credits suggestions that
// actually made it onto the map. RLS ("Users view own community
// submissions") already scopes this to the caller's own rows.
export async function getApprovedSubmissionsByUser(
  supabase: SupabaseClient,
  userId: string
): Promise<Pick<CommunitySubmissionRow, 'id' | 'kind' | 'name' | 'created_at'>[]> {
  const { data, error } = await supabase
    .from('community_submissions')
    .select('id, kind, name, created_at')
    .eq('submitted_by_user_id', userId)
    .eq('status', 'promoted')
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getApprovedSubmissionsByUser failed: ${error.message}`);
  return (data ?? []) as Pick<CommunitySubmissionRow, 'id' | 'kind' | 'name' | 'created_at'>[];
}

// Every submission the signed-in user made, newest first, with the listing
// each approved one became — drives the profile's "Your suggestions" list.
export type MySubmissionRow = Pick<
  CommunitySubmissionRow,
  'id' | 'kind' | 'name' | 'status' | 'created_at' | 'image_storage_path' | 'venue_id' | 'event_id'
> & {
  venues: { id: number; name: string; image_url: string | null; community_image_path: string | null } | null;
  events: { id: number; title: string; image_url: string | null; community_image_path: string | null } | null;
};

const MY_SUBMISSION_SELECT =
  'id, kind, name, status, created_at, image_storage_path, venue_id, event_id, ' +
  'venues (id, name, image_url, community_image_path), ' +
  'events (id, title, image_url, community_image_path)';

export async function getMySubmissions(supabase: SupabaseClient, userId: string): Promise<MySubmissionRow[]> {
  const { data, error } = await supabase
    .from('community_submissions')
    .select(MY_SUBMISSION_SELECT)
    .eq('submitted_by_user_id', userId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getMySubmissions failed: ${error.message}`);
  return (data ?? []) as unknown as MySubmissionRow[];
}

// Approved submissions the user hasn't been thanked for yet — the confetti
// popup shows these once, then calls markSubmissionsCelebrated.
export async function getUncelebratedSubmissions(supabase: SupabaseClient, userId: string): Promise<MySubmissionRow[]> {
  const { data, error } = await supabase
    .from('community_submissions')
    .select(MY_SUBMISSION_SELECT)
    .eq('submitted_by_user_id', userId)
    .eq('status', 'promoted')
    .is('celebrated_at', null)
    .order('reviewed_at', { ascending: true });
  if (error) throw new Error(`getUncelebratedSubmissions failed: ${error.message}`);
  return (data ?? []) as unknown as MySubmissionRow[];
}

export async function markSubmissionsCelebrated(supabase: SupabaseClient, ids: number[]): Promise<void> {
  if (!ids.length) return;
  const { error } = await supabase.rpc('mark_submissions_celebrated', { p_ids: ids });
  if (error) throw new Error(`markSubmissionsCelebrated failed: ${error.message}`);
}

// "shared by @username" for a listing's detail page. Public (anon) RPC that
// only reveals the username of the earliest approved submitter.
export async function getListingCredit(
  supabase: SupabaseClient,
  kind: 'venue' | 'event',
  id: number
): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_listing_credit', { p_kind: kind, p_id: id });
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return (row as { username?: string } | null)?.username ?? null;
}

// image_storage_path is set in a second call after uploadSubmissionPhoto
// resolves, once the submission's real id (embedded in the Storage path)
// exists — same insert-then-attach-photo order as updateFeedbackPost above.
// Scoped to exactly this one field: the "Users attach a photo to own
// pending submission" RLS policy (20261202010000_add_community_submission_photo.sql)
// is the actual enforcement; submitters were never meant to edit the rest
// of their own submission after creation, and this function doesn't offer
// a way to.
export async function updateCommunitySubmission(
  supabase: SupabaseClient,
  submissionId: number,
  patch: { imageStoragePath: string | null }
): Promise<CommunitySubmissionRow> {
  const { data, error } = await supabase
    .from('community_submissions')
    .update({ image_storage_path: patch.imageStoragePath })
    .eq('id', submissionId)
    .select()
    .single();
  if (error) throw new Error(`updateCommunitySubmission failed: ${error.message}`);
  return data as CommunitySubmissionRow;
}

// ====================================================== saved_events ====
// Postgres unique-violation (23505) on the (user_id, event_id) primary key
// means "already saved" — a race between two taps of the same save button
// rather than a real failure, so it's swallowed instead of thrown.

export async function getSavedEventIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('saved_events').select('event_id').eq('user_id', userId);
  if (error) throw new Error(`getSavedEventIds failed: ${error.message}`);
  return (data ?? []).map((row) => (row as { event_id: number }).event_id);
}

export async function getSavedEvents(supabase: SupabaseClient, userId: string): Promise<EventWithVenueRow[]> {
  const ids = await getSavedEventIds(supabase, userId);
  return getEventsByIds(supabase, ids);
}

export async function isEventSaved(supabase: SupabaseClient, userId: string, eventId: number): Promise<boolean> {
  const { data, error } = await supabase
    .from('saved_events')
    .select('event_id')
    .eq('user_id', userId)
    .eq('event_id', eventId)
    .maybeSingle();
  if (error) throw new Error(`isEventSaved failed: ${error.message}`);
  return data != null;
}

export async function saveEvent(supabase: SupabaseClient, userId: string, eventId: number): Promise<void> {
  const { error } = await supabase.from('saved_events').insert({ user_id: userId, event_id: eventId });
  if (error && error.code !== '23505') throw new Error(`saveEvent failed: ${error.message}`);
}

export async function unsaveEvent(supabase: SupabaseClient, userId: string, eventId: number): Promise<void> {
  const { error } = await supabase.from('saved_events').delete().eq('user_id', userId).eq('event_id', eventId);
  if (error) throw new Error(`unsaveEvent failed: ${error.message}`);
}

// ====================================================== saved_venues ====

export async function getSavedVenueIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('saved_venues').select('venue_id').eq('user_id', userId);
  if (error) throw new Error(`getSavedVenueIds failed: ${error.message}`);
  return (data ?? []).map((row) => (row as { venue_id: number }).venue_id);
}

/** A saved id plus when it was saved — for "recently saved" ordering. */
export type SavedEntry = { id: number; savedAt: string };

export async function getSavedEventEntries(supabase: SupabaseClient, userId: string): Promise<SavedEntry[]> {
  const { data, error } = await supabase.from('saved_events').select('event_id, created_at').eq('user_id', userId);
  if (error) throw new Error(`getSavedEventEntries failed: ${error.message}`);
  return (data ?? []).map((row) => {
    const r = row as { event_id: number; created_at: string };
    return { id: r.event_id, savedAt: r.created_at };
  });
}

export async function getSavedVenueEntries(supabase: SupabaseClient, userId: string): Promise<SavedEntry[]> {
  const { data, error } = await supabase.from('saved_venues').select('venue_id, created_at').eq('user_id', userId);
  if (error) throw new Error(`getSavedVenueEntries failed: ${error.message}`);
  return (data ?? []).map((row) => {
    const r = row as { venue_id: number; created_at: string };
    return { id: r.venue_id, savedAt: r.created_at };
  });
}

export async function getSavedVenues(supabase: SupabaseClient, userId: string): Promise<VenueRow[]> {
  const ids = await getSavedVenueIds(supabase, userId);
  return getVenuesByIds(supabase, ids);
}

export async function saveVenue(supabase: SupabaseClient, userId: string, venueId: number): Promise<void> {
  const { error } = await supabase.from('saved_venues').insert({ user_id: userId, venue_id: venueId });
  if (error && error.code !== '23505') throw new Error(`saveVenue failed: ${error.message}`);
}

export async function unsaveVenue(supabase: SupabaseClient, userId: string, venueId: number): Promise<void> {
  const { error } = await supabase.from('saved_venues').delete().eq('user_id', userId).eq('venue_id', venueId);
  if (error) throw new Error(`unsaveVenue failed: ${error.message}`);
}

// ====================================================== saved_routes ====
// Multi-stop routes from the Discover map's route planner. RLS scopes every
// query to the signed-in user, and user_id defaults to auth.uid() on insert.

const SAVED_ROUTE_SELECT = 'id, user_id, name, mode, stops, distance_meters, duration_seconds, created_at, updated_at';

export async function getSavedRoutes(supabase: SupabaseClient): Promise<SavedRouteRow[]> {
  const { data, error } = await supabase
    .from('saved_routes')
    .select(SAVED_ROUTE_SELECT)
    .order('updated_at', { ascending: false });
  if (error) throw new Error(`getSavedRoutes failed: ${error.message}`);
  return (data ?? []) as SavedRouteRow[];
}

export async function getSavedRoute(supabase: SupabaseClient, id: string): Promise<SavedRouteRow | null> {
  const { data, error } = await supabase.from('saved_routes').select(SAVED_ROUTE_SELECT).eq('id', id).maybeSingle();
  if (error) throw new Error(`getSavedRoute failed: ${error.message}`);
  return (data as SavedRouteRow | null) ?? null;
}

export async function saveRoute(supabase: SupabaseClient, route: SavedRouteInput): Promise<SavedRouteRow> {
  const { data, error } = await supabase.from('saved_routes').insert(route).select(SAVED_ROUTE_SELECT).single();
  if (error) throw new Error(`saveRoute failed: ${error.message}`);
  return data as SavedRouteRow;
}

export async function updateSavedRoute(supabase: SupabaseClient, id: string, route: SavedRouteInput): Promise<SavedRouteRow> {
  const { data, error } = await supabase
    .from('saved_routes')
    .update(route)
    .eq('id', id)
    .select(SAVED_ROUTE_SELECT)
    .single();
  if (error) throw new Error(`updateSavedRoute failed: ${error.message}`);
  return data as SavedRouteRow;
}

export async function deleteSavedRoute(supabase: SupabaseClient, id: string): Promise<void> {
  const { error } = await supabase.from('saved_routes').delete().eq('id', id);
  if (error) throw new Error(`deleteSavedRoute failed: ${error.message}`);
}

// ================================================= blocked content ====
// reviews.body and photo_comments.body are checked against a word list by a
// database trigger (supabase/migrations/20261221000000_text_content_filter.sql),
// which rejects the write with SQLSTATE 'OMBLK'. Callers already show
// err.message, so this turns that into something a user can act on instead
// of "insertReview failed: blocked_content".

export class ContentBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentBlockedError';
  }
}

function throwWriteError(
  fnName: string,
  error: { code?: string; message: string },
  what: 'review' | 'comment' | 'suggestion'
): never {
  if (error.code === 'OMBLK') {
    throw new ContentBlockedError(
      `Your ${what} includes language that isn't allowed here. Please edit it and try again.`
    );
  }
  throw new Error(`${fnName} failed: ${error.message}`);
}

// =========================================================== reviews ====
// See supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql. Reads
// are public (RLS: not is_hidden OR auth.uid() = author_id); writes require
// an authenticated client — auto-publish, no approval queue.

export type ReviewTarget = { venueId: number; eventId?: undefined } | { eventId: number; venueId?: undefined };

export type InsertReviewInput = ReviewTarget & {
  authorId: string;
  rating: number;
  body: string | null;
};

export async function getReviewsForVenue(supabase: SupabaseClient, venueId: number): Promise<ReviewRow[]> {
  const { data, error } = await supabase
    .from('reviews')
    .select('*')
    .eq('venue_id', venueId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getReviewsForVenue failed: ${error.message}`);
  return (data ?? []) as ReviewRow[];
}

export async function getReviewsForEvent(supabase: SupabaseClient, eventId: number): Promise<ReviewRow[]> {
  const { data, error } = await supabase
    .from('reviews')
    .select('*')
    .eq('event_id', eventId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getReviewsForEvent failed: ${error.message}`);
  return (data ?? []) as ReviewRow[];
}

export async function insertReview(supabase: SupabaseClient, input: InsertReviewInput): Promise<ReviewRow> {
  const { data, error } = await supabase
    .from('reviews')
    .insert({
      venue_id: input.venueId ?? null,
      event_id: input.eventId ?? null,
      author_id: input.authorId,
      rating: input.rating,
      body: input.body,
    })
    .select()
    .single();
  if (error) throwWriteError('insertReview', error, 'review');
  return data as ReviewRow;
}

export async function updateReview(
  supabase: SupabaseClient,
  reviewId: number,
  patch: { rating?: number; body?: string | null }
): Promise<ReviewRow> {
  const { data, error } = await supabase.from('reviews').update(patch).eq('id', reviewId).select().single();
  if (error) throwWriteError('updateReview', error, 'review');
  return data as ReviewRow;
}

export async function deleteReview(supabase: SupabaseClient, reviewId: number): Promise<void> {
  const { error } = await supabase.from('reviews').delete().eq('id', reviewId);
  if (error) throw new Error(`deleteReview failed: ${error.message}`);
}

// =============================================== venue_event_photos ====
// review_id attaches a photo to a review; omit it for a standalone "add a
// photo" contribution. storage_path is bucket-relative (see insertReview's
// migration) — callers upload to the 'user-photos' Storage bucket
// themselves first and pass the resulting path here.

export type InsertPhotoInput = ReviewTarget & {
  uploadedByUserId: string;
  storagePath: string;
  reviewId?: number;
  width?: number;
  height?: number;
};

// profiles!inner(username) requires uploaded_by_user_id -> profiles(id) (see
// the FK retarget in 20261202000000_add_photo_social_and_been_there.sql) —
// same embed shape as FEEDBACK_POST_SELECT. Widening these selects is
// structurally additive: existing callers that only destructure PhotoRow's
// original fields keep compiling unchanged.
const PHOTO_WITH_UPLOADER_SELECT = '*, profiles!inner (username)';

export async function getPhotosForVenue(supabase: SupabaseClient, venueId: number): Promise<PhotoWithUploaderRow[]> {
  const { data, error } = await supabase
    .from('venue_event_photos')
    .select(PHOTO_WITH_UPLOADER_SELECT)
    .eq('venue_id', venueId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getPhotosForVenue failed: ${error.message}`);
  return (data ?? []) as unknown as PhotoWithUploaderRow[];
}

export async function getPhotosForEvent(supabase: SupabaseClient, eventId: number): Promise<PhotoWithUploaderRow[]> {
  const { data, error } = await supabase
    .from('venue_event_photos')
    .select(PHOTO_WITH_UPLOADER_SELECT)
    .eq('event_id', eventId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getPhotosForEvent failed: ${error.message}`);
  return (data ?? []) as unknown as PhotoWithUploaderRow[];
}

// Every photo a given user has ever uploaded, across every venue/event —
// used by Their Map's "shared pictures" toggle. Callers group client-side by
// venue_id/event_id (each row already carries both) to get one entry per
// place, since there's no existing precedent for doing that grouping in SQL
// here (see getDuplicateVenueIds's own client-side grouping for the same
// reasoning).
export async function getPhotosByUploader(supabase: SupabaseClient, userId: string): Promise<PhotoWithUploaderRow[]> {
  const { data, error } = await supabase
    .from('venue_event_photos')
    .select(PHOTO_WITH_UPLOADER_SELECT)
    .eq('uploaded_by_user_id', userId)
    .eq('is_hidden', false)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getPhotosByUploader failed: ${error.message}`);
  return (data ?? []) as unknown as PhotoWithUploaderRow[];
}

export async function insertPhoto(supabase: SupabaseClient, input: InsertPhotoInput): Promise<PhotoRow> {
  const { data, error } = await supabase
    .from('venue_event_photos')
    .insert({
      venue_id: input.venueId ?? null,
      event_id: input.eventId ?? null,
      review_id: input.reviewId ?? null,
      uploaded_by_user_id: input.uploadedByUserId,
      storage_path: input.storagePath,
      width: input.width ?? null,
      height: input.height ?? null,
    })
    .select()
    .single();
  if (error) throw new Error(`insertPhoto failed: ${error.message}`);
  return data as PhotoRow;
}

// Uploader-only, enforced by the "Users manage own photos" RLS policy (and
// the Storage policy keyed on the path's uploader segment). The row goes
// first: once it's gone the photo is off every page, and its likes/comments/
// reports cascade with it. The file is removed after — if that step fails
// the photo is already unreachable, so it only logs, never throws.
export async function deletePhoto(supabase: SupabaseClient, photo: Pick<PhotoRow, 'id' | 'storage_path'>): Promise<void> {
  const { data, error } = await supabase.from('venue_event_photos').delete().eq('id', photo.id).select('id');
  if (error) throw new Error(`deletePhoto failed: ${error.message}`);
  if (!data || data.length === 0) throw new Error('deletePhoto failed: you can only delete photos you uploaded.');
  const { error: storageError } = await supabase.storage.from('user-photos').remove([photo.storage_path]);
  if (storageError) console.error(`deletePhoto: row removed but file cleanup failed: ${storageError.message}`);
}

// =================================================== content_reports ====
// Insert-only from the client — no corresponding getter, RLS has no select
// policy for this table (see the migration). Reviewed via Studio/SQL.

export type ReportContentInput = {
  reporterId: string;
  reviewId?: number;
  photoId?: number;
  photoCommentId?: number;
  reason: 'spam' | 'offensive' | 'not_relevant' | 'other';
  note?: string | null;
};

export async function reportContent(supabase: SupabaseClient, input: ReportContentInput): Promise<void> {
  const { error } = await supabase.from('content_reports').insert({
    reporter_id: input.reporterId,
    review_id: input.reviewId ?? null,
    photo_id: input.photoId ?? null,
    photo_comment_id: input.photoCommentId ?? null,
    reason: input.reason,
    note: input.note ?? null,
  });
  // 23505 = unique violation on (target, reporter_id) — already reported by
  // this user, not a real failure.
  if (error && error.code !== '23505') throw new Error(`reportContent failed: ${error.message}`);
}

// ============================================== feedback board ====
// See supabase/migrations_archive/20261201020000_add_feedback_board.sql. Board
// reads are public for visibility='public' rows (RLS also folds in the
// caller's own dev_only/hidden rows when signed in); writes require an
// authenticated client.

const FEEDBACK_POST_SELECT = `
  id, kind, title, description, author_id, is_anonymous, visibility,
  image_path, upvote_count, is_hidden, created_at,
  profiles!inner (username)
`;

export type GetFeedbackPostsOptions = { kind?: FeedbackKind };

// Sorted upvote_count desc, created_at asc (ties broken oldest-first) —
// top-3 trophies and "the rest" are both just slices of this one result, no
// separate ranking query. Callers should filter client-side on `visibility`
// to separate the public ranked board from the signed-in caller's own
// dev_only rows (which RLS includes in this same result but which were
// never meant to be ranked against public submissions).
export async function getFeedbackPosts(
  supabase: SupabaseClient,
  { kind }: GetFeedbackPostsOptions = {}
): Promise<FeedbackPostWithAuthorRow[]> {
  let query = supabase
    .from('feedback_posts')
    .select(FEEDBACK_POST_SELECT)
    .order('upvote_count', { ascending: false })
    .order('created_at', { ascending: true });
  if (kind) query = query.eq('kind', kind);
  const { data, error } = await query;
  if (error) throw new Error(`getFeedbackPosts failed: ${error.message}`);
  return (data ?? []) as unknown as FeedbackPostWithAuthorRow[];
}

export type MyFeedbackPostRow = Pick<
  FeedbackPostRow,
  'id' | 'kind' | 'title' | 'upvote_count' | 'visibility' | 'is_hidden' | 'created_at'
>;

// The signed-in user's own posts (any visibility, hidden included — RLS's
// owner policy lets authors read all of their own rows), newest first. Feeds
// the profile page's stats + "your notices" strip.
export async function getFeedbackPostsByAuthor(
  supabase: SupabaseClient,
  authorId: string
): Promise<MyFeedbackPostRow[]> {
  const { data, error } = await supabase
    .from('feedback_posts')
    .select('id, kind, title, upvote_count, visibility, is_hidden, created_at')
    .eq('author_id', authorId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`getFeedbackPostsByAuthor failed: ${error.message}`);
  return (data ?? []) as MyFeedbackPostRow[];
}

export async function getFeedbackPostById(
  supabase: SupabaseClient,
  id: number
): Promise<FeedbackPostWithAuthorRow | null> {
  const { data, error } = await supabase
    .from('feedback_posts')
    .select(FEEDBACK_POST_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`getFeedbackPostById failed: ${error.message}`);
  return (data ?? null) as unknown as FeedbackPostWithAuthorRow | null;
}

export type InsertFeedbackPostInput = {
  kind: FeedbackKind;
  title: string;
  description: string;
  authorId: string;
  isAnonymous: boolean;
  visibility: FeedbackVisibility;
};

export async function insertFeedbackPost(
  supabase: SupabaseClient,
  input: InsertFeedbackPostInput
): Promise<FeedbackPostRow> {
  const { data, error } = await supabase
    .from('feedback_posts')
    .insert({
      kind: input.kind,
      title: input.title,
      description: input.description,
      author_id: input.authorId,
      is_anonymous: input.isAnonymous,
      visibility: input.visibility,
    })
    .select()
    .single();
  if (error) throw new Error(`insertFeedbackPost failed: ${error.message}`);
  return data as FeedbackPostRow;
}

// imagePath is set in a second call after uploadFeedbackPhoto resolves,
// once the post's real id (embedded in the Storage path) exists — mirrors
// reviews-section.tsx's insert-review-then-attach-photo order.
export async function updateFeedbackPost(
  supabase: SupabaseClient,
  postId: number,
  patch: { title?: string; description?: string; visibility?: FeedbackVisibility; imagePath?: string | null }
): Promise<FeedbackPostRow> {
  const { data, error } = await supabase
    .from('feedback_posts')
    .update({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
      ...(patch.imagePath !== undefined ? { image_path: patch.imagePath } : {}),
    })
    .eq('id', postId)
    .select()
    .single();
  if (error) throw new Error(`updateFeedbackPost failed: ${error.message}`);
  return data as FeedbackPostRow;
}

export async function deleteFeedbackPost(supabase: SupabaseClient, postId: number): Promise<void> {
  const { error } = await supabase.from('feedback_posts').delete().eq('id', postId);
  if (error) throw new Error(`deleteFeedbackPost failed: ${error.message}`);
}

const FEEDBACK_COMMENT_SELECT = `
  id, feedback_post_id, author_id, body, is_anonymous, is_hidden, created_at,
  profiles!inner (username)
`;

export async function getFeedbackComments(
  supabase: SupabaseClient,
  feedbackPostId: number
): Promise<FeedbackCommentWithAuthorRow[]> {
  const { data, error } = await supabase
    .from('feedback_comments')
    .select(FEEDBACK_COMMENT_SELECT)
    .eq('feedback_post_id', feedbackPostId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`getFeedbackComments failed: ${error.message}`);
  return (data ?? []) as unknown as FeedbackCommentWithAuthorRow[];
}

export type InsertFeedbackCommentInput = {
  feedbackPostId: number;
  authorId: string;
  body: string;
  isAnonymous: boolean;
};

export async function insertFeedbackComment(
  supabase: SupabaseClient,
  input: InsertFeedbackCommentInput
): Promise<FeedbackCommentRow> {
  const { data, error } = await supabase
    .from('feedback_comments')
    .insert({
      feedback_post_id: input.feedbackPostId,
      author_id: input.authorId,
      body: input.body,
      is_anonymous: input.isAnonymous,
    })
    .select()
    .single();
  if (error) throw new Error(`insertFeedbackComment failed: ${error.message}`);
  return data as FeedbackCommentRow;
}

export async function deleteFeedbackComment(supabase: SupabaseClient, commentId: number): Promise<void> {
  const { error } = await supabase.from('feedback_comments').delete().eq('id', commentId);
  if (error) throw new Error(`deleteFeedbackComment failed: ${error.message}`);
}

// ================================================ feedback_votes ====
// Postgres unique-violation (23505) on the (feedback_post_id, voter_id)
// primary key means "already upvoted" — swallowed, same as saveEvent.

export async function getMyFeedbackVoteIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('feedback_votes').select('feedback_post_id').eq('voter_id', userId);
  if (error) throw new Error(`getMyFeedbackVoteIds failed: ${error.message}`);
  return (data ?? []).map((row) => (row as { feedback_post_id: number }).feedback_post_id);
}

export async function upvoteFeedbackPost(supabase: SupabaseClient, userId: string, postId: number): Promise<void> {
  const { error } = await supabase.from('feedback_votes').insert({ voter_id: userId, feedback_post_id: postId });
  if (error && error.code !== '23505') throw new Error(`upvoteFeedbackPost failed: ${error.message}`);
}

export async function removeFeedbackVote(supabase: SupabaseClient, userId: string, postId: number): Promise<void> {
  const { error } = await supabase
    .from('feedback_votes')
    .delete()
    .eq('voter_id', userId)
    .eq('feedback_post_id', postId);
  if (error) throw new Error(`removeFeedbackVote failed: ${error.message}`);
}

// ======================================================= photo_likes ====
// See supabase/migrations_archive/20261202000000_add_photo_social_and_been_there.sql.
// Same shape as feedback_votes above — a toggle whose mere row existence is
// the like; venue_event_photos.like_count is the only aggregate ever read.

export async function getMyPhotoLikeIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('photo_likes').select('photo_id').eq('user_id', userId);
  if (error) throw new Error(`getMyPhotoLikeIds failed: ${error.message}`);
  return (data ?? []).map((row) => (row as { photo_id: number }).photo_id);
}

export async function likePhoto(supabase: SupabaseClient, userId: string, photoId: number): Promise<void> {
  const { error } = await supabase.from('photo_likes').insert({ user_id: userId, photo_id: photoId });
  if (error && error.code !== '23505') throw new Error(`likePhoto failed: ${error.message}`);
}

export async function unlikePhoto(supabase: SupabaseClient, userId: string, photoId: number): Promise<void> {
  const { error } = await supabase.from('photo_likes').delete().eq('user_id', userId).eq('photo_id', photoId);
  if (error) throw new Error(`unlikePhoto failed: ${error.message}`);
}

// ===================================================== photo_comments ====
// Flat, no threading — same shape as feedback_comments. author_id already
// references profiles(id) directly (no FK retarget needed, unlike the
// photo row's own uploaded_by_user_id), so this embed works natively.

const PHOTO_COMMENT_SELECT = `
  id, photo_id, author_id, body, is_hidden, created_at,
  profiles!inner (username)
`;

export async function getPhotoComments(supabase: SupabaseClient, photoId: number): Promise<PhotoCommentWithAuthorRow[]> {
  const { data, error } = await supabase
    .from('photo_comments')
    .select(PHOTO_COMMENT_SELECT)
    .eq('photo_id', photoId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`getPhotoComments failed: ${error.message}`);
  return (data ?? []) as unknown as PhotoCommentWithAuthorRow[];
}

export type InsertPhotoCommentInput = {
  photoId: number;
  authorId: string;
  body: string;
};

export async function insertPhotoComment(
  supabase: SupabaseClient,
  input: InsertPhotoCommentInput
): Promise<PhotoCommentRow> {
  const { data, error } = await supabase
    .from('photo_comments')
    .insert({ photo_id: input.photoId, author_id: input.authorId, body: input.body })
    .select()
    .single();
  if (error) throwWriteError('insertPhotoComment', error, 'comment');
  return data as PhotoCommentRow;
}

export async function deletePhotoComment(supabase: SupabaseClient, commentId: number): Promise<void> {
  const { error } = await supabase.from('photo_comments').delete().eq('id', commentId);
  if (error) throw new Error(`deletePhotoComment failed: ${error.message}`);
}

// ======================================================== been there ====
// See supabase/migrations_archive/20261202000000_add_photo_social_and_been_there.sql.
// A separate marker from saved_venues/saved_events — same owner-CRUD RLS
// shape and the same exact query shape, just a different table/meaning.

export async function getBeenVenueIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('been_venues').select('venue_id').eq('user_id', userId);
  if (error) throw new Error(`getBeenVenueIds failed: ${error.message}`);
  return (data ?? []).map((row) => (row as { venue_id: number }).venue_id);
}

export async function markVenueBeen(supabase: SupabaseClient, userId: string, venueId: number): Promise<void> {
  const { error } = await supabase.from('been_venues').insert({ user_id: userId, venue_id: venueId });
  if (error && error.code !== '23505') throw new Error(`markVenueBeen failed: ${error.message}`);
}

export async function unmarkVenueBeen(supabase: SupabaseClient, userId: string, venueId: number): Promise<void> {
  const { error } = await supabase.from('been_venues').delete().eq('user_id', userId).eq('venue_id', venueId);
  if (error) throw new Error(`unmarkVenueBeen failed: ${error.message}`);
}

export async function getBeenEventIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('been_events').select('event_id').eq('user_id', userId);
  if (error) throw new Error(`getBeenEventIds failed: ${error.message}`);
  return (data ?? []).map((row) => (row as { event_id: number }).event_id);
}

// Direct single-target check, mirroring isEventSaved — used by mobile's
// inline been-toggle in event/[id].tsx, which checks one event at a time
// rather than loading the full list (unlike web's been.ts, which caches the
// whole set up front for every card on a page at once).
export async function isEventBeen(supabase: SupabaseClient, userId: string, eventId: number): Promise<boolean> {
  const { data, error } = await supabase
    .from('been_events')
    .select('event_id')
    .eq('user_id', userId)
    .eq('event_id', eventId)
    .maybeSingle();
  if (error) throw new Error(`isEventBeen failed: ${error.message}`);
  return data != null;
}

export async function markEventBeen(supabase: SupabaseClient, userId: string, eventId: number): Promise<void> {
  const { error } = await supabase.from('been_events').insert({ user_id: userId, event_id: eventId });
  if (error && error.code !== '23505') throw new Error(`markEventBeen failed: ${error.message}`);
}

export async function unmarkEventBeen(supabase: SupabaseClient, userId: string, eventId: number): Promise<void> {
  const { error } = await supabase.from('been_events').delete().eq('user_id', userId).eq('event_id', eventId);
  if (error) throw new Error(`unmarkEventBeen failed: ${error.message}`);
}

// ============================================================ organizers ====
// See supabase/migrations/20261206000000_add_organizers.sql. RLS: anyone
// reads approved organizers; owners read/write their own row (status is
// admin-only, enforced by trigger); applications are owner + admin only.

export async function getMyOrganizer(supabase: SupabaseClient, userId: string): Promise<OrganizerRow | null> {
  const { data, error } = await supabase.from('organizers').select('*').eq('id', userId).maybeSingle();
  if (error) throw new Error(`getMyOrganizer failed: ${error.message}`);
  return (data ?? null) as OrganizerRow | null;
}

export async function getOrganizerById(supabase: SupabaseClient, id: string): Promise<OrganizerRow | null> {
  const { data, error } = await supabase.from('organizers').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(`getOrganizerById failed: ${error.message}`);
  return (data ?? null) as OrganizerRow | null;
}

export async function getOrganizerBySlug(supabase: SupabaseClient, slug: string): Promise<OrganizerRow | null> {
  const { data, error } = await supabase.from('organizers').select('*').eq('slug', slug).maybeSingle();
  if (error) throw new Error(`getOrganizerBySlug failed: ${error.message}`);
  return (data ?? null) as OrganizerRow | null;
}

export async function isOrganizerSlugTaken(supabase: SupabaseClient, slug: string, exceptId?: string): Promise<boolean> {
  // Only approved rows (plus the caller's own) are visible under RLS, so a
  // pending applicant's slug can slip past this; the unique index is the
  // real guard and its 23505 is surfaced by upsertOrganizer.
  let query = supabase.from('organizers').select('id').eq('slug', slug);
  if (exceptId) query = query.neq('id', exceptId);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(`isOrganizerSlugTaken failed: ${error.message}`);
  return data != null;
}

export type OrganizerProfileInput = Partial<
  Omit<OrganizerRow, 'id' | 'status' | 'verified' | 'submitted_at' | 'approved_at' | 'created_at' | 'updated_at'>
>;

export async function upsertOrganizer(
  supabase: SupabaseClient,
  userId: string,
  input: OrganizerProfileInput & { status?: OrganizerStatus }
): Promise<OrganizerRow> {
  const { data, error } = await supabase
    .from('organizers')
    .upsert({ ...input, id: userId }, { onConflict: 'id' })
    .select()
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('That page link is taken — try another.');
    throw new Error(`Saving organizer profile failed: ${error.message}`);
  }
  return data as OrganizerRow;
}

export type OrganizerApplicationInput = Omit<
  OrganizerApplicationRow,
  'organizer_id' | 'review_note' | 'reviewed_by' | 'reviewed_at' | 'created_at' | 'updated_at'
>;

export async function getMyOrganizerApplication(
  supabase: SupabaseClient,
  userId: string
): Promise<OrganizerApplicationRow | null> {
  const { data, error } = await supabase.from('organizer_applications').select('*').eq('organizer_id', userId).maybeSingle();
  if (error) throw new Error(`getMyOrganizerApplication failed: ${error.message}`);
  return (data ?? null) as OrganizerApplicationRow | null;
}

export async function upsertOrganizerApplication(
  supabase: SupabaseClient,
  userId: string,
  input: OrganizerApplicationInput
): Promise<void> {
  const { error } = await supabase
    .from('organizer_applications')
    .upsert({ ...input, organizer_id: userId }, { onConflict: 'organizer_id' });
  if (error) throw new Error(`Saving application failed: ${error.message}`);
}

// Upcoming, displayable events for a public organizer page: their own plus
// ones they accepted a co-host invite for.
export async function getOrganizerUpcomingEvents(
  supabase: SupabaseClient,
  organizerId: string
): Promise<EventWithVenueRow[]> {
  const { data: cohosted } = await supabase
    .from('event_cohosts')
    .select('event_id')
    .eq('organizer_id', organizerId)
    .eq('status', 'accepted');
  const cohostIds = (cohosted ?? []).map((r) => r.event_id as number);
  const now = new Date().toISOString();
  const upcoming = `end_time.gte.${now},start_time.gte.${now}`;
  const [own, co] = await Promise.all([
    supabase.from('events').select(EVENT_WITH_VENUE_SELECT).eq('organizer_id', organizerId).or(upcoming).order('start_time').limit(50),
    cohostIds.length
      ? supabase.from('events').select(EVENT_WITH_VENUE_SELECT).in('id', cohostIds).or(upcoming).order('start_time').limit(50)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (own.error) throw new Error(`getOrganizerUpcomingEvents failed: ${own.error.message}`);
  const rows = [...(own.data ?? []), ...(co.data ?? [])] as unknown as EventWithVenueRow[];
  return rows.sort((a, b) => a.start_time.localeCompare(b.start_time));
}

export async function getOrganizerEventStats(
  supabase: SupabaseClient,
  range: { from?: string | null; to?: string | null } = {}
): Promise<OrganizerEventStatsRow[]> {
  const { data, error } = await supabase.rpc('organizer_event_stats', {
    p_from: range.from ?? null,
    p_to: range.to ?? null,
  });
  if (error) throw new Error(`organizer_event_stats failed: ${error.message}`);
  return (data ?? []).map((r: OrganizerEventStatsRow) => ({
    ...r,
    rating_avg: r.rating_avg == null ? null : Number(r.rating_avg),
  }));
}

export async function getOrganizerDailyStats(
  supabase: SupabaseClient,
  range: { from: string; to: string }
): Promise<OrganizerDailyStatsRow[]> {
  const { data, error } = await supabase.rpc('organizer_daily_stats', { p_from: range.from, p_to: range.to });
  if (error) throw new Error(`organizer_daily_stats failed: ${error.message}`);
  return (data ?? []) as OrganizerDailyStatsRow[];
}

// ===================================================================== admin ====

export type PendingOrganizerRow = OrganizerRow & {
  organizer_applications: OrganizerApplicationRow | null;
  profiles: { username: string } | null;
};

export async function getOrganizersForReview(
  supabase: SupabaseClient,
  statuses: OrganizerStatus[]
): Promise<PendingOrganizerRow[]> {
  const { data, error } = await supabase
    .from('organizers')
    .select('*, organizer_applications (*), profiles (username)')
    .in('status', statuses)
    .order('submitted_at', { ascending: true });
  if (error) throw new Error(`getOrganizersForReview failed: ${error.message}`);
  return (data ?? []) as unknown as PendingOrganizerRow[];
}

export async function reviewOrganizer(
  supabase: SupabaseClient,
  input: { organizerId: string; status: OrganizerStatus; note?: string | null; verified?: boolean | null }
): Promise<void> {
  const { error } = await supabase.rpc('admin_review_organizer', {
    p_organizer_id: input.organizerId,
    p_status: input.status,
    p_note: input.note ?? null,
    p_verified: input.verified ?? null,
  });
  if (error) throw new Error(`Review failed: ${error.message}`);
}

export type SubmissionForReviewRow = CommunitySubmissionRow & { submitter_username: string | null };

// Admin-only (RLS "Admins view all community submissions"). The submitter FK
// points at auth.users, not profiles, so usernames come from a second query.
export async function getSubmissionsForReview(
  supabase: SupabaseClient,
  statuses: CommunitySubmissionStatus[]
): Promise<SubmissionForReviewRow[]> {
  const { data, error } = await supabase
    .from('community_submissions')
    .select('*')
    .in('status', statuses)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`getSubmissionsForReview failed: ${error.message}`);
  const rows = (data ?? []) as CommunitySubmissionRow[];
  const ids = [...new Set(rows.map((r) => r.submitted_by_user_id).filter((v): v is string => !!v))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: profiles } = await supabase.from('profiles').select('id, username').in('id', ids);
    for (const p of (profiles ?? []) as { id: string; username: string }[]) names.set(p.id, p.username);
  }
  return rows.map((r) => ({ ...r, submitter_username: r.submitted_by_user_id ? names.get(r.submitted_by_user_id) ?? null : null }));
}

export async function reviewSubmission(
  supabase: SupabaseClient,
  input: {
    id: number;
    status: CommunitySubmissionStatus;
    venueId?: number | null;
    eventId?: number | null;
    note?: string | null;
  }
): Promise<void> {
  const { error } = await supabase.rpc('admin_review_submission', {
    p_id: input.id,
    p_status: input.status,
    p_venue_id: input.venueId ?? null,
    p_event_id: input.eventId ?? null,
    p_note: input.note ?? null,
  });
  if (error) throw new Error(`Review failed: ${error.message}`);
}

export async function isCurrentUserAdmin(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_admin');
  if (error) return false;
  return data === true;
}

// ============================================================ going / tracking ====

export async function getGoingEventIds(supabase: SupabaseClient, userId: string): Promise<number[]> {
  const { data, error } = await supabase.from('event_going').select('event_id').eq('user_id', userId);
  if (error) throw new Error(`getGoingEventIds failed: ${error.message}`);
  return (data ?? []).map((r) => r.event_id as number);
}

export async function markGoing(supabase: SupabaseClient, userId: string, eventId: number): Promise<void> {
  const { error } = await supabase.from('event_going').insert({ user_id: userId, event_id: eventId });
  if (error && error.code !== '23505') throw new Error(`markGoing failed: ${error.message}`);
}

export async function unmarkGoing(supabase: SupabaseClient, userId: string, eventId: number): Promise<void> {
  const { error } = await supabase.from('event_going').delete().eq('user_id', userId).eq('event_id', eventId);
  if (error) throw new Error(`unmarkGoing failed: ${error.message}`);
}

export async function getEventGoingCount(supabase: SupabaseClient, eventId: number): Promise<number> {
  const { data, error } = await supabase.from('events').select('going_count').eq('id', eventId).maybeSingle();
  if (error) throw new Error(`getEventGoingCount failed: ${error.message}`);
  return (data?.going_count as number | undefined) ?? 0;
}

// Fire-and-forget: tracking must never break the page, so errors are
// swallowed. Deduped server-side to one row per visitor/event/kind/day.
export async function trackEventInteraction(
  supabase: SupabaseClient,
  input: { eventId: number; kind: EventInteractionKind; sessionId: string | null; ref?: string | null }
): Promise<void> {
  try {
    await supabase.rpc('track_event_interaction', {
      p_event_id: input.eventId,
      p_kind: input.kind,
      p_session_id: input.sessionId,
      p_ref: input.ref ?? null,
    });
  } catch {
    // ignore
  }
}

// Venue picker for the organizer event editor — displayable venues whose
// name matches. Escapes PostgREST's ilike wildcards in the user's text.
export async function searchVenuesByName(
  supabase: SupabaseClient,
  query: string,
  market: string
): Promise<Pick<VenueRow, 'id' | 'name' | 'address' | 'neighborhood'>[]> {
  const q = query.trim().replace(/[%_,()]/g, ' ');
  if (q.length < 2) return [];
  const { data, error } = await supabase
    .from('venues')
    .select('id, name, address, neighborhood')
    .eq('market', market)
    .ilike('name', `%${q}%`)
    .order('name')
    .limit(8);
  if (error) throw new Error(`searchVenuesByName failed: ${error.message}`);
  return (data ?? []) as Pick<VenueRow, 'id' | 'name' | 'address' | 'neighborhood'>[];
}

// ======================================================= organizer extras ====
// See supabase/migrations/20261207000000_organizer_extras.sql.

// ---- follows
export async function getFollowedOrganizerIds(supabase: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await supabase.from('organizer_follows').select('organizer_id').eq('user_id', userId);
  if (error) throw new Error(`getFollowedOrganizerIds failed: ${error.message}`);
  return (data ?? []).map((r) => r.organizer_id as string);
}

export async function followOrganizer(supabase: SupabaseClient, userId: string, organizerId: string): Promise<void> {
  const { error } = await supabase.from('organizer_follows').insert({ user_id: userId, organizer_id: organizerId });
  if (error && error.code !== '23505') throw new Error(`followOrganizer failed: ${error.message}`);
}

export async function unfollowOrganizer(supabase: SupabaseClient, userId: string, organizerId: string): Promise<void> {
  const { error } = await supabase.from('organizer_follows').delete().eq('user_id', userId).eq('organizer_id', organizerId);
  if (error) throw new Error(`unfollowOrganizer failed: ${error.message}`);
}

// ---- notifications
export async function getMyNotifications(supabase: SupabaseClient, limit = 50): Promise<NotificationWithContextRow[]> {
  const { data, error } = await supabase
    .from('notifications')
    .select('*, organizers (slug, display_name, avatar_path), events (id, title, start_time), venues (id, name)')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`getMyNotifications failed: ${error.message}`);
  return (data ?? []) as unknown as NotificationWithContextRow[];
}

export async function getUnreadNotificationCount(supabase: SupabaseClient): Promise<number> {
  const { count, error } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .is('read_at', null);
  if (error) return 0;
  return count ?? 0;
}

export async function markAllNotificationsRead(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
  if (error) throw new Error(`markAllNotificationsRead failed: ${error.message}`);
}

// ---- co-hosts
export async function getEventCohosts(supabase: SupabaseClient, eventId: number): Promise<EventCohostRow[]> {
  const { data, error } = await supabase
    .from('event_cohosts')
    .select('event_id, organizer_id, status, organizers (id, slug, display_name, avatar_path, verified)')
    .eq('event_id', eventId);
  if (error) throw new Error(`getEventCohosts failed: ${error.message}`);
  return (data ?? []) as unknown as EventCohostRow[];
}

export async function getMyCohostInvites(supabase: SupabaseClient): Promise<CohostInviteRow[]> {
  const { data, error } = await supabase.rpc('my_cohost_invites');
  if (error) throw new Error(`my_cohost_invites failed: ${error.message}`);
  return (data ?? []) as CohostInviteRow[];
}

export async function respondToCohostInvite(
  supabase: SupabaseClient,
  input: { eventId: number; organizerId: string; status: Extract<CohostStatus, 'accepted' | 'declined'> }
): Promise<void> {
  const { error } = await supabase
    .from('event_cohosts')
    .update({ status: input.status })
    .eq('event_id', input.eventId)
    .eq('organizer_id', input.organizerId);
  if (error) throw new Error(`Responding to invite failed: ${error.message}`);
}

export async function searchOrganizers(
  supabase: SupabaseClient,
  query: string,
  excludeId?: string
): Promise<Pick<OrganizerRow, 'id' | 'slug' | 'display_name' | 'avatar_path'>[]> {
  const q = query.trim().replace(/[%_,()]/g, ' ');
  if (q.length < 2) return [];
  let req = supabase
    .from('organizers')
    .select('id, slug, display_name, avatar_path')
    .eq('status', 'approved')
    .or(`display_name.ilike.%${q}%,slug.ilike.%${q}%`)
    .limit(8);
  if (excludeId) req = req.neq('id', excludeId);
  const { data, error } = await req;
  if (error) throw new Error(`searchOrganizers failed: ${error.message}`);
  return (data ?? []) as Pick<OrganizerRow, 'id' | 'slug' | 'display_name' | 'avatar_path'>[];
}

// ---- drops, photo wall, traffic sources, map pins
export async function getOrganizerUpcomingDrops(supabase: SupabaseClient, organizerId: string): Promise<OrganizerDropRow[]> {
  const { data, error } = await supabase.rpc('organizer_upcoming_drops', { p_organizer_id: organizerId });
  if (error) throw new Error(`organizer_upcoming_drops failed: ${error.message}`);
  return (data ?? []) as OrganizerDropRow[];
}

export async function getOrganizerPhotoWall(supabase: SupabaseClient, organizerId: string, limit = 24): Promise<OrganizerPhotoRow[]> {
  const { data, error } = await supabase.rpc('organizer_photo_wall', { p_organizer_id: organizerId, p_limit: limit });
  if (error) throw new Error(`organizer_photo_wall failed: ${error.message}`);
  return (data ?? []) as OrganizerPhotoRow[];
}

export async function getOrganizerRefStats(
  supabase: SupabaseClient,
  range: { from?: string | null; to?: string | null } = {}
): Promise<OrganizerRefStatsRow[]> {
  const { data, error } = await supabase.rpc('organizer_ref_stats', { p_from: range.from ?? null, p_to: range.to ?? null });
  if (error) throw new Error(`organizer_ref_stats failed: ${error.message}`);
  return ((data ?? []) as OrganizerRefStatsRow[]).map((r) => ({ ...r, views: Number(r.views), link_clicks: Number(r.link_clicks) }));
}

/** Approved organizers that chose a custom map pin (small list; RLS hides the rest). */
export async function getOrganizerMapPins(supabase: SupabaseClient): Promise<OrganizerMapPin[]> {
  const { data, error } = await supabase
    .from('organizers')
    .select('id, map_pin_style, map_pin_emoji, avatar_path, accent_color')
    .eq('status', 'approved')
    .neq('map_pin_style', 'default');
  if (error) return [];
  return (data ?? []) as OrganizerMapPin[];
}

export async function setPinnedEvent(supabase: SupabaseClient, organizerId: string, eventId: number | null): Promise<void> {
  const { error } = await supabase.from('organizers').update({ pinned_event_id: eventId }).eq('id', organizerId);
  if (error) throw new Error(`Pinning failed: ${error.message}`);
}
