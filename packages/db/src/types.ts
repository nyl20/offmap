// Hand-written row types matching the live schema in supabase/migrations_archive.
// No `supabase gen types typescript` yet — no Supabase CLI project link exists
// in this repo. Re-generate from the CLI once one does; until then keep these
// in sync with supabase/migrations_archive/20260621000000_init_schema.sql,
// 20260626000000_add_categories.sql, 20260626110000_add_venue_permanence.sql,
// 20260703000000_add_venue_enrichment_fields.sql,
// 20261002000000_add_is_featured.sql,
// 20261118040000_add_venue_market.sql,
// 20261118050000_add_event_sources_market.sql,
// 20261118060000_add_venue_geocode_retry_tracking.sql,
// 20261201000000_add_reviews_and_photos.sql,
// 20261201020000_add_feedback_board.sql, and
// 20261202000000_add_photo_social_and_been_there.sql by hand.

// Plain inlined literal union, not an import of MarketSlug from
// @offmap/shared — @offmap/shared depends on @offmap/db (see both packages'
// package.json), so the reverse import would be circular. Keep this in sync
// with packages/shared/src/markets.ts's MARKET_SLUGS by hand.
export type VenueMarket = 'nyc' | 'metro-detroit';

export type VenueRow = {
  id: number;
  name: string;
  address: string;
  address_line: string | null;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  country: string | null;
  neighborhood: string | null;
  latitude: number | null;
  longitude: number | null;
  venue_opening_hours: string | null;
  is_permanent: boolean;
  website_url: string | null;
  description: string | null;
  phone: string | null;
  image_url: string | null;
  // Bucket-relative Storage path of the oldest non-hidden community photo
  // for this venue, kept current by a trigger
  // (20261201000000_add_reviews_and_photos.sql) — null until someone
  // uploads one. Not a full URL; resolve with resolveDisplayImageUrl from
  // @offmap/shared. image_url (scraper-owned) always wins when present.
  community_image_path: string | null;
  rating_avg: number | null;
  rating_count: number;
  categories: string[];
  sub_categories: string[];
  is_featured: boolean;
  market: VenueMarket;
};

export type EventRow = {
  id: number;
  venue_id: number;
  title: string;
  description: string | null;
  categories: string[];
  sub_categories: string[];
  start_time: string;
  end_time: string | null;
  price_text: string | null;
  is_free: boolean;
  image_url: string | null;
  community_image_path: string | null;
  rating_avg: number | null;
  rating_count: number;
  source_url: string;
  ticket_url: string | null;
  organizer_name: string | null;
  is_featured: boolean;
  age_restriction: string | null;
  source_name: string | null;
  external_id: string | null;
  tags: string[];
};

// Minimal venue shape embedded in an event-with-venue join — just enough for
// address/hours/website on an event detail page, not the full VenueRow.
export type EventVenueRow = Pick<
  VenueRow,
  | 'id'
  | 'name'
  | 'address'
  | 'address_line'
  | 'city'
  | 'region'
  | 'neighborhood'
  | 'website_url'
  | 'venue_opening_hours'
  | 'latitude'
  | 'longitude'
  | 'image_url'
  | 'community_image_path'
  | 'is_permanent'
>;

export type EventWithVenueRow = EventRow & {
  venues: EventVenueRow | null;
};

export type ProfileRow = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  created_at: string;
};

export type SavedEventRow = {
  user_id: string;
  event_id: number;
  created_at: string;
};

export type SavedVenueRow = {
  user_id: string;
  venue_id: number;
  created_at: string;
};

// ======================================================= reviews/photos ====
// See supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql.
// Exactly one of venue_id/event_id is set on both row types (enforced by a
// check constraint, not expressed in these TS types).

export type ReviewRow = {
  id: number;
  venue_id: number | null;
  event_id: number | null;
  author_id: string;
  rating: number;
  body: string | null;
  is_hidden: boolean;
  created_at: string;
  edited_at: string | null;
};

export type PhotoRow = {
  id: number;
  venue_id: number | null;
  event_id: number | null;
  review_id: number | null;
  uploaded_by_user_id: string;
  storage_path: string;
  width: number | null;
  height: number | null;
  like_count: number;
  is_hidden: boolean;
  created_at: string;
};

// uploaded_by_user_id references profiles(id) (not auth.users(id) directly —
// see 20261202000000_add_photo_social_and_been_there.sql's FK retarget),
// specifically so PostgREST can embed profiles!inner(username), same
// reasoning as FeedbackPostWithAuthorRow.
export type PhotoWithUploaderRow = PhotoRow & {
  profiles: { username: string };
};

// ========================================= photo likes/comments ====
// See supabase/migrations_archive/20261202000000_add_photo_social_and_been_there.sql.

export type PhotoCommentRow = {
  id: number;
  photo_id: number;
  author_id: string;
  body: string;
  is_hidden: boolean;
  created_at: string;
};

export type PhotoCommentWithAuthorRow = PhotoCommentRow & {
  profiles: { username: string };
};

// ===================================================== been there ====
// See supabase/migrations_archive/20261202000000_add_photo_social_and_been_there.sql.
// A separate marker from saved_venues/saved_events, not a variant of it.

export type BeenVenueRow = {
  user_id: string;
  venue_id: number;
  created_at: string;
};

export type BeenEventRow = {
  user_id: string;
  event_id: number;
  created_at: string;
};

// ================================================= feedback board ====
// See supabase/migrations_archive/20261201020000_add_feedback_board.sql.

export type FeedbackKind = 'feature' | 'bug';
export type FeedbackVisibility = 'public' | 'dev_only';

export type FeedbackPostRow = {
  id: number;
  kind: FeedbackKind;
  title: string;
  description: string;
  author_id: string;
  is_anonymous: boolean;
  visibility: FeedbackVisibility;
  image_path: string | null;
  upvote_count: number;
  is_hidden: boolean;
  created_at: string;
};

// profiles is never null here because author_id references profiles(id)
// (not auth.users(id) directly, unlike reviews.author_id) specifically so
// PostgREST can embed it — see the migration header comment.
export type FeedbackPostWithAuthorRow = FeedbackPostRow & {
  profiles: { username: string };
};

export type CommunitySubmissionKind = 'event' | 'place';
export type CommunitySubmissionStatus = 'pending' | 'promoted' | 'discarded';

export type CommunitySubmissionRow = {
  id: number;
  kind: CommunitySubmissionKind;
  name: string;
  link: string;
  address: string;
  start_time: string | null;
  price_text: string | null;
  description: string | null;
  submitted_by_user_id: string | null;
  status: CommunitySubmissionStatus;
  image_storage_path: string | null;
  created_at: string;
};

export type FeedbackCommentRow = {
  id: number;
  feedback_post_id: number;
  author_id: string;
  body: string;
  is_anonymous: boolean;
  is_hidden: boolean;
  created_at: string;
};

export type FeedbackCommentWithAuthorRow = FeedbackCommentRow & {
  profiles: { username: string };
};
