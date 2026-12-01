import type { SupabaseClient } from '@supabase/supabase-js';

import type {
  CommunitySubmissionRow,
  EventRow,
  EventWithVenueRow,
  FeedbackCommentRow,
  FeedbackCommentWithAuthorRow,
  FeedbackKind,
  FeedbackPostRow,
  FeedbackPostWithAuthorRow,
  FeedbackVisibility,
  PhotoCommentRow,
  PhotoCommentWithAuthorRow,
  PhotoRow,
  PhotoWithUploaderRow,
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
const EVENT_WITH_VENUE_SELECT = `
  id, venue_id, title, description, categories, sub_categories, start_time, end_time,
  price_text, is_free, image_url, community_image_path, rating_avg, rating_count,
  source_url, ticket_url, organizer_name, is_featured,
  age_restriction, source_name, external_id, tags,
  venues!inner (
    id, name, address, address_line, city, region, neighborhood,
    website_url, venue_opening_hours, latitude, longitude, image_url,
    community_image_path, is_permanent
  )
`;

export type GetUpcomingEventsOptions = {
  category?: string;
  search?: string;
  limit?: number;
  /** Scopes to one market (see @offmap/shared's MARKET_SLUGS) — omit for an
   * explicitly ID-scoped or already geo-scoped caller that doesn't need it. */
  market?: string;
};

export async function getUpcomingEvents(
  supabase: SupabaseClient,
  { category, search, limit = 24, market }: GetUpcomingEventsOptions = {}
): Promise<EventWithVenueRow[]> {
  let query = supabase
    .from('events')
    .select(EVENT_WITH_VENUE_SELECT)
    .gte('start_time', new Date().toISOString())
    .order('is_featured', { ascending: false })
    .order('start_time', { ascending: true })
    .limit(limit);

  if (category) {
    query = query.contains('categories', [category]);
  }
  if (search && search.trim()) {
    query = query.textSearch('search_vector', search.trim(), {
      type: 'websearch',
      config: 'english',
    });
  }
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

export async function getEventsByVenueIds(
  supabase: SupabaseClient,
  venueIds: number[]
): Promise<EventWithVenueRow[]> {
  if (venueIds.length === 0) return [];
  const { data, error } = await supabase
    .from('events')
    .select(EVENT_WITH_VENUE_SELECT)
    .in('venue_id', venueIds)
    .gte('start_time', new Date().toISOString())
    .order('is_featured', { ascending: false })
    .order('start_time', { ascending: true });
  if (error) throw new Error(`getEventsByVenueIds failed: ${error.message}`);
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

const VENUE_SELECT = `
  id, name, address, address_line, city, region, neighborhood,
  categories, sub_categories, is_permanent, website_url,
  venue_opening_hours, description, phone, image_url, community_image_path,
  rating_avg, rating_count, latitude, longitude, is_featured, market
`;

export type GetVenuesOptions = {
  onlyGeocoded?: boolean;
  category?: string;
  search?: string;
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
  { onlyGeocoded, category, search, market }: Pick<GetVenuesOptions, 'onlyGeocoded' | 'category' | 'search' | 'market'>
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
    .order('is_featured', { ascending: false })
    .order('id', { ascending: true });
  if (onlyGeocoded) {
    query = query.not('latitude', 'is', null).not('longitude', 'is', null);
  }
  if (category) {
    query = query.contains('categories', [category]);
  }
  // venues has no search_vector column (unlike events) — a plain ILIKE on
  // name is enough for the "search places by name" case this serves.
  if (search && search.trim()) {
    query = query.ilike('name', `%${search.trim()}%`);
  }
  if (market) {
    query = query.eq('market', market);
  }
  return query;
}

export async function getVenues(
  supabase: SupabaseClient,
  { onlyGeocoded = true, category, search, limit, market }: GetVenuesOptions = {}
): Promise<VenueRow[]> {
  if (limit != null) {
    const { data, error } = await applyVenueFilters(supabase, { onlyGeocoded, category, search, market }).limit(limit);
    if (error) throw new Error(`getVenues failed: ${error.message}`);
    return (data ?? []) as unknown as VenueRow[];
  }

  const rows: VenueRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await applyVenueFilters(supabase, { onlyGeocoded, category, search, market }).range(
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
  { lat, lng, radiusMeters, startsAfter }: GetNearbyEventsOptions
): Promise<EventRow[]> {
  const { data, error } = await supabase.rpc('nearby_events', {
    lat,
    lng,
    radius_meters: radiusMeters,
    ...(startsAfter ? { starts_after: startsAfter } : {}),
  });
  if (error) throw new Error(`getNearbyEvents failed: ${error.message}`);
  return (data ?? []) as EventRow[];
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
  patch: Partial<Pick<ProfileRow, 'display_name' | 'avatar_url'>>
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
    })
    .select()
    .single();
  if (error) throw new Error(`insertCommunitySubmission failed: ${error.message}`);
  return data as CommunitySubmissionRow;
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
  if (error) throw new Error(`insertReview failed: ${error.message}`);
  return data as ReviewRow;
}

export async function updateReview(
  supabase: SupabaseClient,
  reviewId: number,
  patch: { rating?: number; body?: string | null }
): Promise<ReviewRow> {
  const { data, error } = await supabase.from('reviews').update(patch).eq('id', reviewId).select().single();
  if (error) throw new Error(`updateReview failed: ${error.message}`);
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
  if (error) throw new Error(`insertPhotoComment failed: ${error.message}`);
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
