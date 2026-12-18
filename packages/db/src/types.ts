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
  // Hosts events but isn't a destination (library, rec center, generic room,
  // area/address name): its events show, but it's never listed as a place.
  is_host_only: boolean;
  // Displayable events here that are on now or upcoming (exhibitions on
  // view, events in progress, everything ahead). Refreshed every 15 min by
  // refresh_venue_live_event_counts() — 20261213000000_venue_series_evidence.sql.
  live_event_count: number;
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
  // Representative category when a human/reviewed pass has set one; null
  // otherwise. Read via venuePrimaryCategory() from @offmap/shared.
  primary_category?: string | null;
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
  /** 'exhibition' = a museum/gallery show with a date range (start = opening
   * day, end = closing day), shown while on view rather than only until it
   * starts. See supabase/migrations/20261203000000_add_exhibitions.sql. */
  event_kind: 'event' | 'exhibition';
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
  // 20261206000000_add_organizers.sql — set when an approved organizer
  // posted (or claimed) this event; null for every scraped event.
  organizer_id: string | null;
  going_count: number;
  /** Organizer-chosen CTA text ("Get on the list"); null = derived label. */
  cta_label: string | null;
  // 20261226000000_event_series_display.sql — repeating listings (same
  // venue + title, or an organizer series) share a series_key. Optional so
  // rows built elsewhere (organizer forms, mobile) needn't carry them.
  series_key?: string | null;
  /** Live occurrences in the series (1 = a one-off). */
  series_count?: number | null;
  series_last_start?: string | null;
  /** Local weekdays the series falls on, bit 0 = Sunday. */
  series_weekdays?: number | null;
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
  | 'is_host_only'
  | 'live_event_count'
>;

export type EventWithVenueRow = EventRow & {
  venues: EventVenueRow | null;
};

export type ProfileRow = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  /** The user's ranked browse categories; null = canonical order. See resolveCategoryOrder(). */
  category_order: string[] | null;
  /** The city (MarketSlug) the site opens to while signed in; null = never set. */
  default_market: string | null;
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

// See supabase/migrations/20261222000000_saved_routes.sql. `stops` is the
// ordered stop list from the Discover map's route planner.
export type SavedRouteStop = {
  key: string;
  label: string;
  sublabel?: string;
  lat: number;
  lng: number;
  venueId?: number;
  eventId?: number;
};

export type SavedRouteMode = 'driving' | 'walking' | 'cycling';

export type SavedRouteRow = {
  id: string;
  user_id: string;
  name: string;
  mode: SavedRouteMode;
  stops: SavedRouteStop[];
  distance_meters: number | null;
  duration_seconds: number | null;
  created_at: string;
  updated_at: string;
};

export type SavedRouteInput = {
  name: string;
  mode: SavedRouteMode;
  stops: SavedRouteStop[];
  distance_meters: number | null;
  duration_seconds: number | null;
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
// 'duplicate' = already on the map: linked to an existing listing, but no
// points and no "shared by" sticker. See 20261227000000_community_submission_review.sql.
export type CommunitySubmissionStatus = 'pending' | 'promoted' | 'duplicate' | 'discarded';

export type SubmissionCheckStatus = 'pass' | 'warn' | 'fail';

export type SubmissionCheck = {
  id: string;
  label: string;
  status: SubmissionCheckStatus;
  detail: string;
  evidence?: string | null;
};

export type SubmissionVerdict = 'verified' | 'likely' | 'needs_look' | 'suggest_reject';

export type SubmissionImageCandidate = {
  source: 'submitter_photo' | 'website' | 'logo';
  url: string;
  // Storage path inside user-photos, for the submitter's own photo.
  storagePath?: string | null;
};

// Written by data/ingestion/db/submission-checks.js. Every proposed field
// carries where it came from, so the admin can see what the user said vs.
// what we found.
export type SubmissionProposal = {
  name: string;
  // Events: the venue to hang the event on (existing venue id when one sits
  // at the address, else a name for a new one).
  venueName: string | null;
  venueId: number | null;
  address: string | null;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  lat: number | null;
  lng: number | null;
  neighborhood: string | null;
  market: string | null;
  websiteUrl: string | null;
  phone: string | null;
  openingHours: string | null;
  description: string | null;
  categories: string[];
  subCategories: string[];
  isHostOnly: boolean;
  images: SubmissionImageCandidate[];
  eventSourceUrl: string | null;
  eventSourceRender: boolean;
  sources: Record<string, string>;
};

export type SubmissionDuplicate = {
  venueId: number;
  name: string;
  address: string | null;
  reason: string;
  canDisplay: boolean;
};

export type SubmissionReviewData = {
  verdict: SubmissionVerdict;
  checks: SubmissionCheck[];
  proposed: SubmissionProposal;
  duplicates: SubmissionDuplicate[];
  version: number;
};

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
  venue_id: number | null;
  event_id: number | null;
  category_hints: string[] | null;
  review_data: SubmissionReviewData | null;
  checked_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  celebrated_at: string | null;
  followed_up_at: string | null;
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

// ============================================================ organizers ====
// See supabase/migrations/20261206000000_add_organizers.sql. status is only
// ever changed by an admin (organizers_guard trigger), never by the owner.

export type OrganizerStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

export type OrganizerType =
  | 'promoter_collective'
  | 'musician_dj'
  | 'venue_business'
  | 'gallery_museum'
  | 'nonprofit_community'
  | 'brand'
  | 'other';

export type OrganizerRow = {
  id: string;
  slug: string;
  display_name: string;
  organizer_type: OrganizerType;
  bio: string | null;
  categories: string[];
  market: VenueMarket;
  home_venue_id: number | null;
  website_url: string | null;
  instagram_handle: string | null;
  tiktok_handle: string | null;
  soundcloud_url: string | null;
  spotify_url: string | null;
  youtube_url: string | null;
  bandcamp_url: string | null;
  facebook_url: string | null;
  avatar_path: string | null;
  banner_path: string | null;
  accent_color: string | null;
  status: OrganizerStatus;
  verified: boolean;
  // 20261207000000_organizer_extras.sql
  map_pin_style: 'default' | 'emoji' | 'logo';
  map_pin_emoji: string | null;
  show_music_player: boolean;
  pinned_event_id: number | null;
  follower_count: number;
  weekly_digest: boolean;
  last_digest_sent_at: string | null;
  submitted_at: string;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type EventFrequency = 'one_off' | 'monthly' | 'few_per_month' | 'weekly_plus';
export type AudienceSize = 'under_50' | '50_200' | '200_1000' | '1000_plus';

export type OrganizerApplicationRow = {
  organizer_id: string;
  contact_email: string;
  contact_phone: string | null;
  event_frequency: EventFrequency | null;
  typical_audience_size: AudienceSize | null;
  ticketing_platforms: string[];
  past_event_links: string[];
  venue_relationship: string | null;
  anything_else: string | null;
  agreed_guidelines_at: string;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type EventInteractionKind = 'view' | 'link_click' | 'directions_click' | 'share' | 'social_click';

/** One row of organizer_event_stats(): an event the caller organizes plus its metrics. */
export type OrganizerEventStatsRow = {
  event_id: number;
  title: string;
  start_time: string;
  end_time: string | null;
  review_status: string;
  can_display: boolean;
  venue_name: string;
  image_url: string | null;
  community_image_path: string | null;
  source_name: string | null;
  publish_at: string | null;
  series_id: string | null;
  views: number;
  unique_viewers: number;
  link_clicks: number;
  social_clicks: number;
  directions_clicks: number;
  shares: number;
  saves: number;
  going: number;
  been: number;
  going_total: number;
  rating_avg: number | null;
  rating_count: number;
};

export type OrganizerDailyStatsRow = {
  day: string;
  views: number;
  link_clicks: number;
  saves: number;
  going: number;
};

// ======================================================= organizer extras ====
// See supabase/migrations/20261207000000_organizer_extras.sql.

export type NotificationKind =
  | 'new_event'
  | 'cohost_invite'
  | 'organizer_approved'
  | 'organizer_rejected'
  | 'organizer_suspended'
  | 'submission_approved'
  | 'submission_duplicate';

export type NotificationRow = {
  id: number;
  user_id: string;
  kind: NotificationKind;
  organizer_id: string | null;
  event_id: number | null;
  venue_id: number | null;
  submission_id: number | null;
  body: string | null;
  read_at: string | null;
  created_at: string;
};

export type NotificationWithContextRow = NotificationRow & {
  organizers: Pick<OrganizerRow, 'slug' | 'display_name' | 'avatar_path'> | null;
  events: { id: number; title: string; start_time: string } | null;
  venues: { id: number; name: string } | null;
};

export type CohostStatus = 'pending' | 'accepted' | 'declined';

export type EventCohostRow = {
  event_id: number;
  organizer_id: string;
  status: CohostStatus;
  organizers: Pick<OrganizerRow, 'id' | 'slug' | 'display_name' | 'avatar_path' | 'verified'> | null;
};

export type CohostInviteRow = {
  event_id: number;
  title: string;
  start_time: string;
  host_name: string;
  host_slug: string;
  status: CohostStatus;
};

export type OrganizerDropRow = { event_id: number; title: string; publish_at: string; start_time: string };

export type OrganizerPhotoRow = {
  photo_id: number;
  storage_path: string;
  width: number | null;
  height: number | null;
  event_id: number;
  event_title: string;
  event_visible: boolean;
  created_at: string;
};

export type OrganizerRefStatsRow = { ref: string; views: number; link_clicks: number };

export type OrganizerMapPin = Pick<OrganizerRow, 'id' | 'map_pin_style' | 'map_pin_emoji' | 'avatar_path' | 'accent_color'>;
